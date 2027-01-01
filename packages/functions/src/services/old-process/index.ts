/**
 * Comparison with the process before the platform, so that no refund is
 * paid twice (launch handover ch. 07 and 13, GPR). Staff keep the list of
 * refunds that process paid or is paying. A case on it gets no booking, and
 * a payout that is under way stops, until a manager decided:
 *
 *  - `separate`: another payment, the platform goes on;
 *  - `same`: the payout is taken back and its credit is marked as handled
 *    outside the platform; before a credit came, none is booked;
 *  - `twice`: the sender paid the refund again. The second credit is marked
 *    the same way and one task says to give it back. A payout that was sent
 *    already stays as it is, and nothing of it goes to the client again, also
 *    when the bank returns it.
 *
 * The list holds free text of old records. Account numbers in it are blanked
 * when it is saved, and the audit log gets row ids, never the text.
 */

import { and, asc, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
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
import { lockRelease } from '../payout-flow/bank-change';
import { StaffTaskSources } from '../staff-tasks/sources';
import { executionStage } from '../payout-flow/release-holds';
import {
  openStaffTask,
  showTask,
  WrongAssignmentService,
  returnedToSender,
} from '../payout-flow/wrong-assignment';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { blankBankDetails, withoutBankDetails } from './bank-details';
import {
  hitsOf,
  lockEntries,
  recordedTwice,
  waits,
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
  /** Credits for this case that are booked nowhere. */
  credits: { lineId: string; amountEur: number; valueDate: string | null }[];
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

type Credit = typeof statementLines.$inferSelect & { forClaims: string[] };

/**
 * Credits that wait for one of these cases, and those that were taken back
 * from one. With `outside` also after they were marked as handled outside.
 */
async function creditsFor(
  claimIds: string[],
  outside = false
): Promise<Credit[]> {
  if (!claimIds.length) return [];
  const rows = await db
    .select({ line: statementLines, from: assignmentCorrections.claimId })
    .from(statementLines)
    .leftJoin(
      assignmentCorrections,
      eq(assignmentCorrections.statementLineId, statementLines.id)
    )
    .where(
      or(
        eq(statementLines.status, 'unmatched'),
        outside ? eq(statementLines.status, 'outside') : undefined
      )
    );
  const byId = new Map<string, Credit>();
  for (const { line, from } of rows) {
    const c = byId.get(line.id) ?? {
      ...line,
      forClaims: [...(line.suggestedClaimIds ?? [])],
    };
    if (from) c.forClaims.push(from);
    byId.set(line.id, c);
  }
  return [...byId.values()].filter(
    (l) => l.amount != null && l.forClaims.some((id) => claimIds.includes(id))
  );
}

const list = (id: string) => `Old process list, entry ${id}`;

export class OldProcessService {
  /**
   * Adds entries; one that is on the list already is skipped. Then every
   * payout of a case on the list stops.
   */
  static async add(
    rows: OldProcessInput[],
    source: 'manual' | 'import',
    actor: Actor
  ): Promise<{
    added: number;
    known: number;
    stopped: number;
    /** Rows that had something like an account number. */
    blanked: number;
  }> {
    let blanked = 0;
    const clean = rows.map((row) => {
      const reference = row.reference && blankBankDetails(row.reference);
      const note = row.note && blankBankDetails(row.note);
      const next = {
        ...row,
        firstName: blankBankDetails(row.firstName),
        lastName: blankBankDetails(row.lastName),
        // Numbers a case is found by: nothing is written in their place.
        vsnr: row.vsnr && withoutBankDetails(row.vsnr),
        lawFirmRef: row.lawFirmRef && withoutBankDetails(row.lawFirmRef),
        reference,
        note,
      };
      const keys = Object.keys(next) as (keyof OldProcessInput)[];
      if (keys.every((k) => next[k] === row[k])) return row;
      blanked++;
      return next;
    });
    const added = await db.transaction(async (tx: any) => {
      await lockEntries(tx);
      const ids: string[] = [];
      for (const row of clean) {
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
    return { added, known: rows.length - added, stopped, blanked };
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
            reason: `${waiting
              .get(release.claimId)!
              .map((h) => list(h.entry.id))
              .join(
                '; '
              )}. A manager decides under Funds received → Old process.`,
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
    const claimIds = [...new Set(hits.map((h) => h.claim.id))];
    const [live, credits] = await Promise.all([
      liveReleases(claimIds),
      creditsFor(claimIds),
    ]);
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
            credits: credits
              .filter((l) => l.forClaims.includes(h.claim.id))
              .map((l) => ({
                lineId: l.id,
                amountEur: Number(l.amount),
                valueDate: l.valueDate,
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
      /** `same`, `twice`: the payout of the credit in question. */
      releaseId?: string | null;
      /** `twice`: the second credit, where it is booked nowhere yet. */
      lineId?: string | null;
      nothingSent?: boolean;
    },
    actor: Actor
  ): Promise<{ invoiceErrors: string[] }> {
    const h = await this.hit(entryId, claimId);
    if (input.decision === 'twice') return this.decideTwice(h, input, actor);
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
            reason: 'Paid by the old process',
            evidence: list(h.entry.id),
            nothingSent: input.nothingSent,
          },
          actor
        ));
        await this.creditOutside(h, releaseId, actor);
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
        reason: blankBankDetails(input.reason),
        decidedBy: actor.id,
      });
      await this.closeReturnTask(tx, h, actor);
      await audit(tx, actor.id, 'old_process_decided', 'claim', claimId, {
        entryId,
        decision: input.decision,
        releaseId,
        foundBy: h.by,
      });
    });
    await StaffTaskSources.payoutAlertsChanged(db, claimId);
    await this.goOn(h.claim, entryId, actor);
    return { invoiceErrors };
  }

  /** The credit of the payout that was taken back leaves the queue. */
  private static async creditOutside(
    h: EntryHit,
    releaseId: string,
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
        externalReference: list(h.entry.id),
        responsiblePerson: 'Process before the platform',
        deadline: null,
        noDeadlineReason: 'The refund was paid before.',
        handoffNote: 'Paid by the old process',
      },
      actor.id,
      {
        recordedReason: `${list(h.entry.id)}: paid by the old process`,
        duplicateEvidence: `${list(h.entry.id)}: paid by the old process`,
      }
    );
  }

  private static returnKey = (h: EntryHit) =>
    `return_to_sender:${h.entry.id}:${h.claim.id}`;

  /** Decided differently: nothing goes back to the sender. */
  private static async closeReturnTask(
    tx: any,
    h: EntryHit,
    actor: Actor
  ): Promise<void> {
    await tx
      .update(payoutTasks)
      .set({
        status: 'done',
        resolvedAt: new Date(),
        resolvedBy: actor.id,
        resolutionNote: 'A manager decided again',
      })
      .where(
        and(
          eq(payoutTasks.dedupeKey, this.returnKey(h)),
          eq(payoutTasks.status, 'open')
        )
      );
  }

  /**
   * The sender paid the refund of the old process once more, to us. Every
   * step can be repeated: the credit is put aside once, and the decision and
   * its task are written together, once.
   */
  private static async decideTwice(
    h: EntryHit,
    input: {
      reason: string;
      releaseId?: string | null;
      lineId?: string | null;
      nothingSent?: boolean;
    },
    actor: Actor
  ): Promise<{ invoiceErrors: string[] }> {
    const claimId = h.claim.id;
    const releaseId = input.releaseId ?? null;
    let lineId = releaseId ? null : (input.lineId ?? null);
    let invoiceErrors: string[] = [];
    let sent = false;
    let cameBack = false;
    if (!releaseId && !lineId) {
      const any =
        (await liveReleases([claimId])).length ||
        (await creditsFor([claimId])).length;
      throw any
        ? new PayoutFlowError(
            'Choose which payment of this case is the second one.',
            409,
            'choose_payout'
          )
        : new PayoutFlowError(
            'No second payment of this case has arrived here. Decide this when it is on a bank statement.',
            409,
            'no_credit'
          );
    }
    if (releaseId) {
      const [r] = await db
        .select({ claimId: payoutReleases.claimId })
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId));
      if (r?.claimId !== claimId)
        throw new PayoutFlowError('Release not found', 404);
      try {
        ({ invoiceErrors } = await WrongAssignmentService.undo(
          claimId,
          releaseId,
          {
            reason: 'Paid a second time by the sender',
            evidence: list(h.entry.id),
            nothingSent: input.nothingSent,
          },
          actor
        ));
        const [taken] = await db
          .select({ lineId: assignmentCorrections.statementLineId })
          .from(assignmentCorrections)
          .where(eq(assignmentCorrections.releaseId, releaseId));
        lineId = taken?.lineId ?? null;
      } catch (error) {
        // Sent, wholly or in part: recorded, not undone. The same when it
        // came back (returned-payments.ts): that is never sent again. Every
        // other refusal (a transfer nobody is sure about, the client's
        // signature) stands.
        const code = error instanceof PayoutFlowError ? error.code : null;
        cameBack =
          code === 'return_open' ||
          code === 'return_short' ||
          code === 'return_to_sender';
        if (!cameBack && code !== 'execution_begun') throw error;
        sent = true;
      }
    }
    if (lineId) await this.keepForSender(h, lineId, actor);
    const task = await db.transaction(async (tx: any) => {
      // Release, claim, list: the order of a booking.
      const locked = releaseId
        ? await lockRelease(tx, claimId, releaseId)
        : null;
      if (!locked)
        await tx
          .select({ id: claimsTable.id })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
          .for('update');
      await lockEntries(tx);
      const [now] = await hitsOf([h.claim], tx, [h.entry.id]);
      const d = now?.decision;
      if (
        d?.decision === 'twice' &&
        d.releaseId === releaseId &&
        d.statementLineId === lineId
      )
        return null;
      await tx.insert(oldProcessDecisions).values({
        entryId: h.entry.id,
        claimId,
        decision: 'twice',
        releaseId,
        statementLineId: lineId,
        reason: blankBankDetails(input.reason),
        decidedBy: actor.id,
      });
      if (sent) {
        // What is left of it, and what the bank may return later: stopped
        // for good, and one task is enough.
        await WrongAssignmentService.stopIn(
          tx,
          claimId,
          releaseId!,
          { kind: 'old_process', reason: `${list(h.entry.id)}: paid twice.` },
          actor
        );
      }
      if (releaseId)
        await WrongAssignmentService.closeStopTask(
          tx,
          releaseId,
          actor,
          'Paid twice by the sender'
        );
      await audit(tx, actor.id, 'old_process_decided', 'claim', claimId, {
        entryId: h.entry.id,
        decision: 'twice',
        releaseId,
        statementLineId: lineId,
        sent,
        foundBy: h.by,
      });
      const [line] = lineId
        ? await tx
            .select()
            .from(statementLines)
            .where(eq(statementLines.id, lineId))
        : [];
      const amount = locked?.release.amountReceivedEur ?? line?.amount;
      const day = locked?.release.valueDate ?? line?.valueDate;
      const paid = (locked?.lines ?? [])
        .filter((l) => l.kind === 'client' && l.status === 'paid')
        .reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0);
      const detail = `The old process paid this refund already (${entryText(h.entry)}), and the sender paid it again: EUR ${Number(amount).toFixed(2)}, value date ${day}. This money belongs to the sender. ${
        cameBack
          ? 'It was already sent to the client, and a payment came back. Check under “Returned payment” how much of it is with the law firm. Nothing is sent to the client again.'
          : sent
            ? `EUR ${(paid / 100).toFixed(2)} of it was already sent to the client: clarify how it is recovered. Nothing more is paid out, also when the bank returns a transfer.`
            : 'It is not booked and not paid to the client.'
      } Arrange the return with the law firm and close this task when the money is back with the sender.`;
      const values = {
        claimId,
        releaseId,
        kind: 'return_to_sender' as const,
        dedupeKey: this.returnKey(h),
        urgent: true,
        detail,
      };
      const made = await openStaffTask(tx, values);
      if (made) return made;
      // Decided once before, then differently, and now again.
      const [again] = await tx
        .update(payoutTasks)
        .set({
          releaseId,
          detail,
          status: 'open',
          resolvedAt: null,
          resolvedBy: null,
          resolutionNote: null,
        })
        .where(eq(payoutTasks.dedupeKey, values.dedupeKey))
        .returning();
      return again;
    });
    await showTask(task);
    await StaffTaskSources.payoutAlertsChanged(db, claimId);
    await this.goOn(h.claim, h.entry.id, actor);
    return { invoiceErrors };
  }

  /**
   * The second credit leaves the queue for good. Its return is followed by
   * the task `return_to_sender`, so the handoff itself asks for nothing.
   */
  private static async keepForSender(
    h: EntryHit,
    lineId: string,
    actor: Actor
  ): Promise<void> {
    const { OutsideHandoffService } = await import('../outside-handoffs');
    const { handoffsOf } = await import('../outside-handoffs/view');
    const read = async () =>
      (await creditsFor([h.claim.id], true)).find((l) => l.id === lineId);
    const line = await read();
    if (!line)
      throw new PayoutFlowError(
        'This payment does not wait for this case any more; reload',
        409
      );
    const text = 'Paid a second time by the sender: goes back';
    if (line.status === 'unmatched')
      await OutsideHandoffService.handOver(
        'statement_line',
        lineId,
        {
          externalReference: list(h.entry.id),
          responsiblePerson: 'The sender of the payment',
          deadline: null,
          noDeadlineReason: 'A task follows the return.',
          handoffNote: text,
        },
        actor.id,
        {
          recordedReason: `${list(h.entry.id)}: ${text}`,
          duplicateEvidence: `${list(h.entry.id)}: ${text}`,
        }
      ).catch(async (error: unknown) => {
        // Somebody else was faster with the same decision.
        if ((await read())?.status !== 'outside') throw error;
      });
    if (
      !(await handoffsOf('statement_line', [lineId])).get(lineId)
        ?.acknowledgedAt
    )
      await OutsideHandoffService.acknowledge(
        'statement_line',
        lineId,
        `${text}, see the task`,
        actor.id
      ).catch(async (error: unknown) => {
        if (
          !(await handoffsOf('statement_line', [lineId])).get(lineId)
            ?.acknowledgedAt
        )
          throw error;
      });
  }

  /** Lets the payouts of a case go on when nothing on the list waits. */
  private static async goOn(
    claim: ClaimPerson,
    entryId: string,
    actor: Actor
  ): Promise<void> {
    if ((await hitsOf([claim])).some(waits)) return;
    for (const { release } of await liveReleases([claim.id]))
      if (
        release.assignmentStopKind === 'old_process' &&
        !(await recordedTwice(db, release.id)) &&
        !(await returnedToSender(db, release.id))
      )
        await WrongAssignmentService.resume(
          claim.id,
          release.id,
          { reason: `Not the refund of the old process (${list(entryId)})` },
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
          removedReason: blankBankDetails(reason),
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
        {}
      );
      for (const h of hits) await this.closeReturnTask(tx, h, actor);
    });
    for (const h of hits) {
      await StaffTaskSources.payoutAlertsChanged(db, h.claim.id);
      await this.goOn(h.claim, entryId, actor);
    }
  }
}
