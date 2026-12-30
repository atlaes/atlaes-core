/**
 * Comparison with the process before the platform, so that no refund is
 * paid twice (launch handover ch. 07 and 13, GPR). Staff keep the list of
 * refunds that process paid or is paying. A case on it gets no booking, and
 * a payout that is under way stops, until a manager decided:
 *
 *  - `separate`: another payment, the platform goes on;
 *  - `same`: the payout is taken back and its credit is marked as handled
 *    outside the platform; before a credit came, none is booked.
 */

import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines, statementLines } from '../../drizzle/schema/payout-queue';
import {
  assignmentCorrections,
  oldProcessDecisions,
  oldProcessPayments,
  type OldProcessDecision,
} from '../../drizzle/schema/money-corrections';
import { PayoutFlowError } from '../payout-flow';
import { readinessGated } from '../payout-flow/readiness';
import { executionStage } from '../payout-flow/release-holds';
import { WrongAssignmentService } from '../payout-flow/wrong-assignment';
import {
  hitsOf,
  lockEntries,
  waits,
  waitText,
  type ClaimPerson,
  type EntryHit,
} from './blocks';
import {
  entryText,
  oldProcessHash,
  type OldProcessHit,
  type OldProcessInput,
} from './match';

type Actor = { id: string };
type ClaimRow = typeof claimsTable.$inferSelect;
type Release = typeof payoutReleases.$inferSelect;

export interface OldProcessCase {
  claimId: string;
  name: string;
  by: OldProcessHit;
  /** Nothing is booked or paid until a manager decides (again). */
  waiting: boolean;
  decision: {
    decision: OldProcessDecision;
    reason: string;
    by: string | null;
    at: string;
  } | null;
  /** Payouts of the case here; `sent`: the client has the money. */
  payouts: {
    releaseId: string;
    amountEur: number;
    valueDate: string;
    stopped: boolean;
    sent: boolean;
  }[];
}

export interface OldProcessEntry {
  id: string;
  firstName: string;
  lastName: string;
  vsnr: string | null;
  lawFirmRef: string | null;
  amountEur: number | null;
  receivedOn: string | null;
  reference: string | null;
  note: string | null;
  source: 'manual' | 'import';
  addedAt: string;
  addedBy: string | null;
  cases: OldProcessCase[];
}

const audit = (
  tx: any,
  actorId: string,
  action: string,
  resource: 'claim' | 'old_process_payment',
  resourceId: string,
  details: Record<string, unknown>
) =>
  tx
    .insert(auditLogs)
    .values({ userId: actorId, action, resource, resourceId, details });

/** GPR cases with a mandate, whatever law firm they are with. */
const gprClaims = async (ids?: string[]): Promise<ClaimRow[]> =>
  (
    (await db
      .select()
      .from(claimsTable)
      .where(
        and(
          ne(claimsTable.status, 'draft'),
          ids ? inArray(claimsTable.id, ids) : undefined
        )
      )) as ClaimRow[]
  ).filter((c) => resolveCaseType(c) === 'drv_refund' && readinessGated(c));

async function liveReleases(claimIds: string[]) {
  if (!claimIds.length) return [];
  const [releases, lines] = await Promise.all([
    db
      .select()
      .from(payoutReleases)
      .where(
        and(
          inArray(payoutReleases.claimId, claimIds),
          ne(payoutReleases.status, 'cancelled')
        )
      )
      .orderBy(asc(payoutReleases.valueDate)) as Promise<Release[]>,
    db
      .select()
      .from(payoutLines)
      .where(inArray(payoutLines.claimId, claimIds)) as Promise<
      (typeof payoutLines.$inferSelect)[]
    >,
  ]);
  return releases.map((release) => ({
    release,
    sent:
      executionStage(
        release,
        lines.filter((l) => l.payoutReleaseId === release.id)
      ) === 'sent',
  }));
}

export class OldProcessService {
  /**
   * Adds entries; one that is on the list already is skipped. Then every
   * payout of a case on the list stops.
   */
  static async add(
    rows: OldProcessInput[],
    source: 'manual' | 'import',
    actor: Actor
  ): Promise<{ added: number; known: number; stopped: number }> {
    const added = await db.transaction(async (tx: any) => {
      await lockEntries(tx);
      const ids: string[] = [];
      for (const row of rows) {
        const [entry] = await tx
          .insert(oldProcessPayments)
          .values({
            ...row,
            amount: row.amount == null ? null : row.amount.toFixed(2),
            dedupeHash: oldProcessHash(row),
            source,
            createdBy: actor.id,
          })
          .onConflictDoNothing()
          .returning({ id: oldProcessPayments.id });
        if (entry) ids.push(entry.id);
      }
      for (const id of ids)
        await audit(
          tx,
          actor.id,
          'old_process_added',
          'old_process_payment',
          id,
          { source }
        );
      return ids.length;
    });
    // Also for entries known before: an earlier check may have broken off.
    const { stopped } = await this.sweep(actor);
    return { added, known: rows.length - added, stopped };
  }

  /**
   * Stops the payouts of cases that wait for a decision. Runs after every
   * change of the list and daily, for cases whose data changed.
   */
  static async sweep(
    actor: Actor | null = null
  ): Promise<{ stopped: number; failed: number }> {
    const live = (await db
      .selectDistinct({ claimId: payoutReleases.claimId })
      .from(payoutReleases)
      .where(
        and(
          ne(payoutReleases.status, 'cancelled'),
          isNull(payoutReleases.assignmentStoppedAt)
        )
      )) as { claimId: string }[];
    if (!live.length) return { stopped: 0, failed: 0 };
    const waiting = new Map<string, EntryHit[]>();
    for (const h of await hitsOf(await gprClaims(live.map((l) => l.claimId))))
      if (waits(h))
        waiting.set(h.claim.id, [...(waiting.get(h.claim.id) ?? []), h]);
    let stopped = 0;
    let failed = 0;
    for (const { release, sent } of await liveReleases([...waiting.keys()])) {
      if (sent || release.assignmentStoppedAt) continue;
      try {
        const done = await WrongAssignmentService.stop(
          release.claimId,
          release.id,
          {
            kind: 'old_process',
            reason: waitText(waiting.get(release.claimId)!),
          },
          actor
        );
        if (done.stopped) stopped++;
      } catch (error) {
        failed++;
        logger.error('Old process: payout not stopped', {
          releaseId: release.id,
          ...toErrorMeta(error),
        });
      }
    }
    return { stopped, failed };
  }

  /** The whole list; entries that wait for a decision first. */
  static async list(): Promise<OldProcessEntry[]> {
    const rows = await db
      .select({ entry: oldProcessPayments, by: users.email })
      .from(oldProcessPayments)
      .leftJoin(users, eq(users.id, oldProcessPayments.createdBy))
      .where(isNull(oldProcessPayments.removedAt))
      .orderBy(desc(oldProcessPayments.createdAt), oldProcessPayments.lastName);
    if (!rows.length) return [];
    const hits = await hitsOf(await gprClaims());
    const live = await liveReleases([...new Set(hits.map((h) => h.claim.id))]);
    const deciders = [
      ...new Set(
        hits.map((h) => h.decision?.decidedBy).filter((x): x is string => !!x)
      ),
    ];
    const names = new Map<string, string>(
      deciders.length
        ? (
            await db
              .select({ id: users.id, email: users.email })
              .from(users)
              .where(inArray(users.id, deciders))
          ).map((u) => [u.id, u.email])
        : []
    );
    const entries = rows.map(
      ({ entry: e, by }): OldProcessEntry => ({
        id: e.id,
        firstName: e.firstName,
        lastName: e.lastName,
        vsnr: e.vsnr,
        lawFirmRef: e.lawFirmRef,
        amountEur: e.amount == null ? null : Number(e.amount),
        receivedOn: e.receivedOn,
        reference: e.reference,
        note: e.note,
        source: e.source,
        addedAt: e.createdAt.toISOString(),
        addedBy: by,
        cases: hits
          .filter((h) => h.entry.id === e.id)
          .map((h) => ({
            claimId: h.claim.id,
            name: [h.claim.firstName, h.claim.lastName]
              .filter(Boolean)
              .join(' '),
            by: h.by,
            waiting: waits(h),
            decision: h.decision && {
              decision: h.decision.decision,
              reason: h.decision.reason,
              by: names.get(h.decision.decidedBy ?? '') ?? null,
              at: h.decision.decidedAt.toISOString(),
            },
            payouts: live
              .filter((l) => l.release.claimId === h.claim.id)
              .map(({ release: r, sent }) => ({
                releaseId: r.id,
                amountEur: Number(r.amountReceivedEur),
                valueDate: r.valueDate,
                stopped: !!r.assignmentStoppedAt,
                sent,
              })),
          })),
      })
    );
    const open = (e: OldProcessEntry) =>
      e.cases.some((c) => !c.decision) ? 0 : 1;
    return entries.sort((a, b) => open(a) - open(b));
  }

  private static async hit(
    entryId: string,
    claimId: string
  ): Promise<EntryHit> {
    const [h] = await hitsOf(await gprClaims([claimId]), db, [entryId]);
    if (!h)
      throw new PayoutFlowError(
        'This entry does not fit the case any more; reload',
        404
      );
    return h;
  }

  static async decide(
    entryId: string,
    claimId: string,
    input: {
      decision: OldProcessDecision;
      reason: string;
      /** `same`: the payout that is the money already paid. */
      releaseId?: string | null;
      nothingSent?: boolean;
    },
    actor: Actor
  ): Promise<{ invoiceErrors: string[] }> {
    const h = await this.hit(entryId, claimId);
    let releaseId: string | null = null;
    let invoiceErrors: string[] = [];
    if (input.decision === 'same') {
      releaseId = input.releaseId ?? null;
      const live = await liveReleases([claimId]);
      if (!releaseId && live.length)
        throw new PayoutFlowError(
          'Choose which payout of this case is the money that was already paid.',
          409,
          'choose_payout'
        );
      if (releaseId) {
        const [r] = await db
          .select({ claimId: payoutReleases.claimId })
          .from(payoutReleases)
          .where(eq(payoutReleases.id, releaseId));
        if (r?.claimId !== claimId)
          throw new PayoutFlowError('Release not found', 404);
        // Refuses while money may be on its way; the payout stays stopped.
        ({ invoiceErrors } = await WrongAssignmentService.undo(
          claimId,
          releaseId,
          {
            reason: `Paid by the old process: ${input.reason}`,
            evidence: entryText(h.entry),
            nothingSent: input.nothingSent,
          },
          actor
        ));
        await this.creditOutside(h, releaseId, input.reason, actor);
      }
    }
    await db.transaction(async (tx: any) => {
      // Rows before the list, in the order of a booking.
      if (releaseId)
        await tx
          .select({ id: payoutReleases.id })
          .from(payoutReleases)
          .where(eq(payoutReleases.id, releaseId))
          .for('update');
      await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      await lockEntries(tx);
      await tx.insert(oldProcessDecisions).values({
        entryId,
        claimId,
        decision: input.decision,
        releaseId,
        reason: input.reason,
        decidedBy: actor.id,
      });
      await audit(tx, actor.id, 'old_process_decided', 'claim', claimId, {
        entryId,
        decision: input.decision,
        releaseId,
        reason: input.reason,
        entry: entryText(h.entry),
        foundBy: h.by,
      });
    });
    await this.goOn(h.claim, input.reason, actor);
    return { invoiceErrors };
  }

  /** The credit of the payout that was taken back leaves the queue. */
  private static async creditOutside(
    h: EntryHit,
    releaseId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    const [line] = await db
      .select({ id: statementLines.id, status: statementLines.status })
      .from(assignmentCorrections)
      .innerJoin(
        statementLines,
        eq(statementLines.id, assignmentCorrections.statementLineId)
      )
      .where(eq(assignmentCorrections.releaseId, releaseId));
    // Recorded by hand, or marked by an earlier attempt.
    if (line?.status !== 'unmatched') return;
    const { OutsideHandoffService } = await import('../outside-handoffs');
    await OutsideHandoffService.handOver(
      'statement_line',
      line.id,
      {
        externalReference: h.entry.reference ?? entryText(h.entry),
        responsiblePerson: 'Process before the platform',
        deadline: null,
        noDeadlineReason: 'The refund was paid before.',
        handoffNote: reason,
      },
      actor.id,
      { recordedReason: reason }
    );
  }

  /** Lets the payouts of a case go on when nothing on the list waits. */
  private static async goOn(
    claim: ClaimPerson,
    reason: string,
    actor: Actor
  ): Promise<void> {
    if ((await hitsOf([claim])).some(waits)) return;
    for (const { release } of await liveReleases([claim.id]))
      if (release.assignmentStopKind === 'old_process')
        await WrongAssignmentService.resume(
          claim.id,
          release.id,
          { reason: `Not the refund of the old process: ${reason}` },
          actor
        );
    // Credits that waited because of the list are checked again.
    const [row] = await db
      .select({ firm: claimsTable.lawFirmId })
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id));
    if (!row?.firm) return;
    const { StatementImportService } = await import('../statement-import');
    await StatementImportService.recheckOpenLines(row.firm, actor.id).catch(
      (error: unknown) =>
        logger.error('Old process: credits not checked again', {
          claimId: claim.id,
          ...toErrorMeta(error),
        })
    );
  }

  /** An entry made by mistake. */
  static async remove(
    entryId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    const hits = await hitsOf(await gprClaims(), db, [entryId]);
    await db.transaction(async (tx: any) => {
      await lockEntries(tx);
      const [gone] = await tx
        .update(oldProcessPayments)
        .set({
          removedAt: new Date(),
          removedBy: actor.id,
          removedReason: reason,
        })
        .where(
          and(
            eq(oldProcessPayments.id, entryId),
            isNull(oldProcessPayments.removedAt)
          )
        )
        .returning({ id: oldProcessPayments.id });
      if (!gone) throw new PayoutFlowError('Entry not found', 404);
      await audit(
        tx,
        actor.id,
        'old_process_removed',
        'old_process_payment',
        entryId,
        { reason }
      );
    });
    for (const h of hits) await this.goOn(h.claim, reason, actor);
  }
}
