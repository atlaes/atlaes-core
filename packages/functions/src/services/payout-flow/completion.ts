/**
 * Completion of a payout (launch handover v1.2 ch. 09). GPR escrow only.
 *
 *  - Receipt confirmed: at once, with who confirmed, how and when.
 *  - No issue reported: ten Berlin working days after the final transfer to
 *    the beneficiary, once a later arrival estimate has passed and nothing
 *    is unresolved. Silence is never recorded as a confirmation: the
 *    receipt status stays empty.
 *
 * It ends the payout, not the claim: the claim's status stays with staff.
 * The second rule only applies to transfers from the start date a manager
 * sets (Settings, "payout_completion"); without one it does nothing.
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type PayoutCompletion,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { auditLogs } from '../../drizzle/schema/shared';
import { OpsSettingsService } from '../ops-settings';
import { addDays } from '../client-updates/schedule';
import { businessDayN, type Closures } from '../working-days';
import { clientTransfer } from '../payout-queue/lines';
import { todayBerlin, type IsoDate } from './deadlines';
import { readinessGated } from './readiness';

export const COMPLETION_WORKING_DAYS = 10;

export const COMPLETION_LABELS = {
  receipt_confirmed: 'Receipt confirmed',
  no_issue_reported: 'No issue reported',
} as const;

type ReleaseRow = typeof payoutReleases.$inferSelect;

/** Day the last euro left for the beneficiary; funding does not count. */
export function finalDispatchOn(
  r: Pick<ReleaseRow, 'route' | 'onwardTransferDate'>,
  linesCompletedOn: IsoDate | null
): IsoDate | null {
  return r.route === 'B' ? (r.onwardTransferDate ?? null) : linesCompletedOn;
}

/** First day the payout counts as completed without an answer. Pure. */
export function completionDueOn(
  dispatchedOn: IsoDate,
  expectedArrival: IsoDate | null,
  closures: Closures
): IsoDate {
  const tenth = businessDayN(dispatchedOn, COMPLETION_WORKING_DAYS, closures);
  // The estimate has to have passed.
  const after = expectedArrival ? addDays(expectedArrival, 1) : tenth;
  return after > tenth ? after : tenth;
}

export interface CompletionCase {
  signed: boolean;
  completed: boolean;
  receiptStatus: string | null;
  dispatchedOn: IsoDate | null;
  expectedArrival: IsoDate | null;
  /** Hold, returned transfer or another open payment question. */
  unresolved: boolean;
}

/** Complete it today without an answer from the client? Pure. */
export function completesWithoutAnswer(
  c: CompletionCase,
  today: IsoDate,
  startsOn: IsoDate | null,
  closures: Closures
): boolean {
  return (
    !!startsOn &&
    c.signed &&
    !c.completed &&
    !c.receiptStatus &&
    !c.unresolved &&
    !!c.dispatchedOn &&
    c.dispatchedOn >= startsOn &&
    today >= completionDueOn(c.dispatchedOn, c.expectedArrival, closures)
  );
}

/** Open alerts that mean the payment itself is in question. */
const PAYMENT_ISSUES = ['payment_not_received', 'transfer_corrected'];

const audit = (
  exec: Pick<typeof db, 'insert'>,
  action: string,
  claimId: string,
  userId: string | null,
  details: Record<string, unknown>
) =>
  exec.insert(auditLogs).values({
    userId,
    action,
    resource: 'claim',
    resourceId: claimId,
    details,
  });

async function dispatchOf(r: ReleaseRow): Promise<IsoDate | null> {
  const lines = await db
    .select()
    .from(payoutLines)
    .where(eq(payoutLines.payoutReleaseId, r.id));
  return finalDispatchOn(r, clientTransfer(lines)?.completedOn ?? null);
}

export class PayoutCompletionService {
  /**
   * The client confirmed the full receipt, in the account or to staff.
   * After an automatic completion this only adds the evidence.
   */
  static async receiptConfirmed(
    releaseId: string,
    input: { by: 'client' | 'staff'; source: string; actorId: string }
  ): Promise<void> {
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!r) return;
    const at = new Date();
    if (r.completedAt) {
      if (r.completionReason !== 'no_issue_reported') return;
      await db
        .update(payoutReleases)
        .set({
          completion: {
            dispatchedOn: null,
            ...r.completion,
            confirmedLater: {
              at: at.toISOString(),
              by: input.by,
              source: input.source,
            },
          },
        })
        .where(eq(payoutReleases.id, releaseId));
      return;
    }
    const completion: PayoutCompletion = {
      dispatchedOn: await dispatchOf(r),
      by: input.by,
      source: input.source,
      actorId: input.actorId,
    };
    await db.transaction(async (tx: any) => {
      const [done] = await tx
        .update(payoutReleases)
        .set({
          completedAt: at,
          completionReason: 'receipt_confirmed',
          completion,
        })
        .where(
          and(
            eq(payoutReleases.id, releaseId),
            isNull(payoutReleases.completedAt)
          )
        )
        .returning({ id: payoutReleases.id });
      if (done)
        await audit(tx, 'payout_completed', r.claimId, input.actorId, {
          releaseId,
          reason: 'receipt_confirmed',
          ...completion,
        });
    });
  }

  /**
   * After every action on the case and once a day: completes what is due
   * and takes a completion back when the payment turns out to be missing or
   * returned (what it was stays in the audit log). Safe to repeat.
   */
  static async sync(claimId: string, now: Date = new Date()): Promise<void> {
    try {
      for (const { release: r, completion } of await this.due(claimId, now)) {
        if (!completion) {
          await this.takeBack(r);
          continue;
        }
        await db.transaction(async (tx: any) => {
          // Not when the client answered, or a hold came, in this moment.
          const [done] = await tx
            .update(payoutReleases)
            .set({
              completedAt: now,
              completionReason: 'no_issue_reported',
              completion,
            })
            .where(
              and(
                eq(payoutReleases.id, r.id),
                eq(payoutReleases.status, 'signed'),
                isNull(payoutReleases.completedAt),
                isNull(payoutReleases.receiptStatus),
                isNull(payoutReleases.heldAt)
              )
            )
            .returning({ id: payoutReleases.id });
          if (done)
            await audit(tx, 'payout_completed', claimId, null, {
              releaseId: r.id,
              reason: 'no_issue_reported',
              ...completion,
            });
        });
      }
    } catch (error) {
      logger.error('Payout completion failed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
  }

  /** What `sync` would do now; `completion` null: take it back. Reads only. */
  static async due(
    claimId: string,
    now: Date
  ): Promise<{ release: ReleaseRow; completion: PayoutCompletion | null }[]> {
    const found: {
      release: ReleaseRow;
      completion: PayoutCompletion | null;
    }[] = [];
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim || !readinessGated(claim)) return found;
    const releases = await db
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.claimId, claimId),
          eq(payoutReleases.status, 'signed')
        )
      );
    if (!releases.length) return found;
    const { startsOn } = await OpsSettingsService.payoutCompletion();
    const undone = releases.filter((r) => r.completedAt);
    if (!startsOn && !undone.length) return found;
    const today = todayBerlin(now);
    const closures = await OpsSettingsService.closures();
    const issues = await db
      .select({ releaseId: payoutTasks.releaseId })
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, claimId),
          eq(payoutTasks.status, 'open'),
          inArray(payoutTasks.kind, PAYMENT_ISSUES)
        )
      );
    for (const r of releases) {
      const dispatchedOn = await dispatchOf(r);
      if (r.completedAt) {
        if (r.receiptStatus === 'not_received' || !dispatchedOn)
          found.push({ release: r, completion: null });
        continue;
      }
      const due = completesWithoutAnswer(
        {
          signed: true,
          completed: false,
          receiptStatus: r.receiptStatus,
          dispatchedOn,
          expectedArrival: r.expectedArrivalDate,
          unresolved:
            !!claim.payoutHoldAt ||
            !!r.heldAt ||
            issues.some((i) => !i.releaseId || i.releaseId === r.id),
        },
        today,
        startsOn,
        closures
      );
      if (!due) continue;
      const completion: PayoutCompletion = {
        dispatchedOn,
        dueOn: completionDueOn(dispatchedOn!, r.expectedArrivalDate, closures),
        expectedArrival: r.expectedArrivalDate,
        workingDays: COMPLETION_WORKING_DAYS,
      };
      found.push({ release: r, completion });
    }
    return found;
  }

  private static async takeBack(r: ReleaseRow): Promise<void> {
    await db.transaction(async (tx: any) => {
      const [open] = await tx
        .update(payoutReleases)
        .set({ completedAt: null, completionReason: null, completion: null })
        .where(
          and(
            eq(payoutReleases.id, r.id),
            eq(payoutReleases.completedAt, r.completedAt!)
          )
        )
        .returning({ id: payoutReleases.id });
      if (open)
        await audit(tx, 'payout_completion_taken_back', r.claimId, null, {
          releaseId: r.id,
          completedAt: r.completedAt!.toISOString(),
          reason: r.completionReason,
          completion: r.completion,
        });
    });
  }
}
