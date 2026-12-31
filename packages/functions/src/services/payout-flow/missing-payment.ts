/**
 * Client says the money has not arrived (payout handover v1.6 §7).
 *
 * One investigation per payout: the client's report in the account, or
 * customer service's "Mark as not received" after an e-mail, sets the
 * payout to not received once and opens the follow-up. Customer service
 * then logs updates (a trace requested from the law firm or SummitFX, a
 * new follow-up date, the owner) until the client confirms full receipt,
 * in the account or by e-mail, which closes it. Nothing here moves money
 * or rebooks a transfer; a passed estimate alone never opens a case.
 *
 * The follow-up is the existing append-only claims.refund_follow_ups
 * record (item key `not_received:<release>`); the latest entry counts.
 */

import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { payoutReleases } from '../../drizzle/schema/payout';
import { refundFollowUps } from '../../drizzle/schema/payout-emails';
import { claimCase } from '../client-updates/case-columns';
import { OpsSettingsService } from '../ops-settings';
import { nextBusinessDay } from '../working-days';
import { isIsoDate, todayBerlin, type IsoDate } from './deadlines';
import { PayoutFlowError } from '.';

export const PROBLEM_KINDS = ['not_received', 'returned', 'other'] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

export const RECEIPT_SOURCES = ['account', 'email', 'phone', 'other'] as const;
export type ReceiptSource = (typeof RECEIPT_SOURCES)[number];

const PROBLEM_TEXT: Record<ProblemKind, string> = {
  not_received: 'Payment not received',
  returned: 'Payment returned',
  other: 'Other payment issue',
};

const SOURCE_TEXT: Record<ReceiptSource, string> = {
  account: 'in the account',
  email: 'by e-mail',
  phone: 'by phone',
  other: 'another way',
};

export const followUpKey = (releaseId: string) => `not_received:${releaseId}`;

export interface FollowUpEntry {
  id: string;
  action: string | null;
  owner: string | null;
  nextFollowUpOn: string | null;
  by: string | null;
  at: string;
}

export interface Investigation {
  open: boolean;
  owner: string | null;
  nextFollowUpOn: string | null;
  entries: FollowUpEntry[];
}

const clip = (s: string | null | undefined, n: number) =>
  (s ?? '').trim().slice(0, n) || null;

export class PayoutMissingService {
  /** Default next check: the next working day (Berlin). */
  static async nextCheck(today: IsoDate = todayBerlin()): Promise<IsoDate> {
    return nextBusinessDay(today, await OpsSettingsService.closures());
  }

  private static async who(actorId: string | null): Promise<string | null> {
    if (!actorId) return null;
    const [u] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, actorId))
      .limit(1);
    return u?.email ?? null;
  }

  private static async latest(claimId: string, releaseId: string) {
    const [row] = await db
      .select()
      .from(refundFollowUps)
      .where(
        and(
          eq(refundFollowUps.claimId, claimId),
          eq(refundFollowUps.itemKey, followUpKey(releaseId))
        )
      )
      .orderBy(desc(refundFollowUps.createdAt))
      .limit(1);
    return row ?? null;
  }

  private static async add(
    claimId: string,
    releaseId: string,
    entry: {
      action: string;
      owner?: string | null;
      nextFollowUpOn: IsoDate | null;
      actorId: string | null;
    }
  ): Promise<void> {
    const prev = await this.latest(claimId, releaseId);
    await db.insert(refundFollowUps).values({
      claimId,
      itemKey: followUpKey(releaseId),
      action: entry.action.slice(0, 1000),
      // The owner carries over until someone takes the case.
      owner: clip(entry.owner, 100) ?? prev?.owner ?? null,
      nextFollowUpOn: entry.nextFollowUpOn,
      createdBy: entry.actorId,
    });
  }

  /**
   * The payout was just set to not received (client report or staff).
   * Reuses an open follow-up rather than starting a second one.
   */
  static async opened(
    claimId: string,
    releaseId: string,
    input: {
      by: 'client' | 'staff';
      problem?: ProblemKind;
      note?: string | null;
      actorId: string | null;
    }
  ): Promise<void> {
    const problem = PROBLEM_TEXT[input.problem ?? 'not_received'];
    const note = clip(input.note, 500);
    // A report always has an owner: whoever takes it, the last owner, or the
    // person who looks after the client.
    const owner =
      input.by === 'staff'
        ? await this.who(input.actorId)
        : ((await this.latest(claimId, releaseId))?.owner ??
          (await this.defaultOwner(claimId)));
    await this.add(claimId, releaseId, {
      action: `${input.by === 'client' ? 'Client reported in the account' : 'Customer service marked as not received'}: ${problem}${note ? ` — ${note}` : ''}`,
      owner,
      nextFollowUpOn: await this.nextCheck(),
      actorId: input.actorId,
    });
  }

  /**
   * The client or staff report the same missing payment again: it is noted
   * on the open investigation. The same words, or none, within ten minutes (a
   * second click) are noted once.
   */
  static async reportedAgain(
    claimId: string,
    releaseId: string,
    input: {
      by: 'client' | 'staff';
      problem?: ProblemKind;
      note?: string | null;
      actorId: string | null;
    }
  ): Promise<void> {
    const problem = PROBLEM_TEXT[input.problem ?? 'not_received'];
    const note = clip(input.note, 500);
    const what = `${problem}${note ? ` — ${note}` : ''}`;
    const prev = await this.latest(claimId, releaseId);
    if (
      prev &&
      (!note || prev.action?.endsWith(`: ${what}`)) &&
      Date.now() - prev.createdAt.getTime() < 10 * 60_000
    )
      return;
    await this.add(claimId, releaseId, {
      action: `${input.by === 'client' ? 'Client reported again in the account' : 'Customer service noted a further report'}: ${what}`,
      nextFollowUpOn:
        prev?.nextFollowUpOn && prev.nextFollowUpOn >= todayBerlin()
          ? prev.nextFollowUpOn
          : await this.nextCheck(),
      actorId: input.actorId,
    });
  }

  /** A step on the investigation that is not a report (returned payment). */
  static async noted(
    claimId: string,
    releaseId: string,
    action: string,
    actorId: string | null,
    /** Repeated after a crash: an entry from then on is not made again. */
    since?: string,
    /** Nothing is left to follow up: no next date. */
    last = false
  ): Promise<void> {
    const prev = await this.latest(claimId, releaseId);
    const values = {
      claimId,
      itemKey: followUpKey(releaseId),
      action: action.slice(0, 1000),
      owner: prev?.owner ?? (await this.defaultOwner(claimId)),
      nextFollowUpOn: last ? null : await this.nextCheck(),
      createdBy: actorId,
    };
    await db.transaction(async (tx: any) => {
      // Two runs at the same moment: the second one waits and finds it.
      await tx
        .select({ id: payoutReleases.id })
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId))
        .for('update');
      if (since) {
        const [made] = await tx
          .select({ id: refundFollowUps.id })
          .from(refundFollowUps)
          .where(
            and(
              eq(refundFollowUps.claimId, claimId),
              eq(refundFollowUps.itemKey, followUpKey(releaseId)),
              eq(refundFollowUps.action, values.action),
              gte(refundFollowUps.createdAt, new Date(since))
            )
          )
          .limit(1);
        if (made) return;
      }
      await tx
        .insert(refundFollowUps)
        .values({ ...values, createdAt: new Date() });
    });
  }

  /** The person who looks after the client, else who gets payout alerts. */
  private static async defaultOwner(claimId: string): Promise<string | null> {
    const [c] = await db
      .select({ owner: claimCase.communicationOwnerEmail })
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
      .limit(1);
    if (c?.owner) return c.owner;
    const { payout_alert } = await OpsSettingsService.staffTaskOwners();
    return this.who(payout_alert);
  }

  /** Full receipt confirmed: the follow-up ends (no next date). */
  static async closed(
    claimId: string,
    releaseId: string,
    input: {
      source: ReceiptSource;
      note?: string | null;
      actorId: string | null;
    }
  ): Promise<void> {
    const prev = await this.latest(claimId, releaseId);
    if (!prev) return;
    const note = clip(input.note, 500);
    await this.add(claimId, releaseId, {
      action: `Receipt confirmed ${SOURCE_TEXT[input.source]}${note ? ` — ${note}` : ''}`,
      nextFollowUpOn: null,
      actorId: input.actorId,
    });
  }

  /** "Log update" / "Trace requested" with the next follow-up date. */
  static async logUpdate(
    claimId: string,
    releaseId: string,
    input: {
      note?: string | null;
      traceRequested?: boolean;
      nextFollowUpOn?: string | null;
      owner?: string | null;
      actorId: string;
    }
  ): Promise<void> {
    const [r] = await db
      .select({ status: payoutReleases.receiptStatus })
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claimId)
        )
      )
      .limit(1);
    if (!r) throw new PayoutFlowError('Payout not found', 404);
    if (r.status !== 'not_received')
      throw new PayoutFlowError('Mark the payment as not received first.', 409);
    const note = clip(input.note, 900);
    if (!note && !input.traceRequested)
      throw new PayoutFlowError('Enter what happened.');
    const next = input.nextFollowUpOn || (await this.nextCheck());
    if (!isIsoDate(next) || next < todayBerlin())
      throw new PayoutFlowError('Choose a follow-up date from today onwards.');
    await this.add(claimId, releaseId, {
      action: [input.traceRequested ? 'Trace requested' : null, note]
        .filter(Boolean)
        .join(' — '),
      owner: input.owner,
      nextFollowUpOn: next,
      actorId: input.actorId,
    });
  }

  static async forReleases(
    claimId: string,
    releaseIds: string[]
  ): Promise<Map<string, Investigation>> {
    const out = new Map<string, Investigation>();
    if (!releaseIds.length) return out;
    const rows = await db
      .select({ f: refundFollowUps, by: users.email })
      .from(refundFollowUps)
      .leftJoin(users, eq(users.id, refundFollowUps.createdBy))
      .where(
        and(
          eq(refundFollowUps.claimId, claimId),
          inArray(refundFollowUps.itemKey, releaseIds.map(followUpKey))
        )
      )
      .orderBy(desc(refundFollowUps.createdAt));
    for (const id of releaseIds) {
      const mine = rows.filter((x) => x.f.itemKey === followUpKey(id));
      if (!mine.length) continue;
      const last = mine[0].f;
      out.set(id, {
        open: !!last.nextFollowUpOn,
        owner: last.owner,
        nextFollowUpOn: last.nextFollowUpOn,
        entries: mine.map((x) => ({
          id: x.f.id,
          action: x.f.action,
          owner: x.f.owner,
          nextFollowUpOn: x.f.nextFollowUpOn,
          by: x.by,
          at: x.f.createdAt.toISOString(),
        })),
      });
    }
    return out;
  }
}
