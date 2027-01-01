/**
 * The law firm clicks "Mark paid" on a transfer that is stopped or belongs
 * to a replaced instruction. The click is refused, as before, but it may
 * mean that the money has left: it is kept, a manager gets a task, and
 * nothing of the release is let through until the manager has answered
 * (`doublePaymentRisk`, release-holds.ts). GPR only. The firm gets no mail.
 */

import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import {
  payoutReleaseHolds,
  payoutTransferReports,
  type PayoutTransferReport,
  type RemovedPayoutLine,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { users } from '../../drizzle/schema/shared';
import { PAYOUT_TASK_LABELS, PayoutEmailService } from '../payout-emails';
import { StaffTaskSources } from '../staff-tasks/sources';
import { readinessGated } from './readiness';
import { withdrawalStops } from '../payout-emails/ended-claim';
import { executionStage, REPORTED_HOLD } from './release-holds';
import { PayoutFlowError, PayoutFlowService, type Actor } from './index';

const taskKey = (reportId: string) => `transfer_reported:${reportId}`;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export interface TransferReportView {
  id: string;
  lineId: string;
  kind: 'client' | 'atlaes';
  /** It belongs to an instruction that was replaced. */
  replaced: boolean;
  part: number;
  parts: number;
  amountEur: number;
  paidOn: string;
  reportedAt: string;
  reportedBy: string | null;
  outcome: 'sent' | 'not_sent' | null;
  note: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

/** Sets or takes back the day a replaced transfer went out. */
export async function setReplacedSent(
  tx: any,
  releaseId: string,
  lineId: string,
  sentOn: string | null
): Promise<boolean> {
  const holds = await tx
    .select()
    .from(payoutReleaseHolds)
    .where(eq(payoutReleaseHolds.releaseId, releaseId))
    .for('update');
  for (const h of holds) {
    const lines = (h.removedLines ?? []) as RemovedPayoutLine[];
    if (!lines.some((l) => l.id === lineId)) continue;
    await tx
      .update(payoutReleaseHolds)
      .set({
        removedLines: lines.map((l) =>
          l.id === lineId ? { ...l, sentOn } : l
        ),
      })
      .where(eq(payoutReleaseHolds.id, h.id));
    return true;
  }
  return false;
}

export class TransferReportService {
  /** Called on every refusal; the refusal itself stays with the caller. */
  static async record(input: {
    firmId: string;
    lineId: string;
    paidOn: string;
    actorId: string;
  }): Promise<void> {
    const [line] = await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.id, input.lineId),
          eq(payoutLines.lawFirmId, input.firmId)
        )
      )
      .limit(1);
    const [old] = line
      ? []
      : await db
          .select()
          .from(payoutReleaseHolds)
          .where(
            sql`${payoutReleaseHolds.removedLines} @> ${JSON.stringify([{ id: input.lineId }])}::jsonb`
          )
          .limit(1);
    const removed = old?.removedLines?.find((l) => l.id === input.lineId);
    const releaseId = line?.payoutReleaseId ?? old?.releaseId;
    if (!releaseId || (!line && !removed)) return;

    const saved = await db.transaction(async (tx: any) => {
      const [release] = await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId))
        .for('update');
      if (!release) return null;
      const [claim] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, release.claimId))
        .for('update');
      if (!readinessGated(claim) || claim.lawFirmId !== input.firmId)
        return null;
      if (removed) {
        // Recorded by staff meanwhile: nothing left to answer.
        const [now] = await tx
          .select({ lines: payoutReleaseHolds.removedLines })
          .from(payoutReleaseHolds)
          .where(eq(payoutReleaseHolds.id, old!.id));
        if (
          (now?.lines as RemovedPayoutLine[] | null)?.some(
            (l) => l.id === input.lineId && l.sentOn
          )
        )
          return null;
      }
      const details = line ?? { ...removed!, kind: 'client' as const };
      const [report]: PayoutTransferReport[] = await tx
        .insert(payoutTransferReports)
        .values({
          claimId: release.claimId,
          releaseId,
          lineId: input.lineId,
          replaced: !line,
          kind: details.kind as 'client' | 'atlaes',
          part: details.part,
          parts: details.parts,
          amount: details.amount,
          paidOn: input.paidOn,
          reportedBy: input.actorId,
        })
        .onConflictDoNothing()
        .returning();
      // The same click again: one report, one task.
      if (!report) return null;

      // A withdrawal holds the payout already: no second hold next to it.
      // The open report stops it by itself (transfer-lock.ts), also when
      // the withdrawal is settled first.
      const withdrawn = await withdrawalStops(release.claimId, releaseId, tx);
      // The hold was lifted already: stop what has not gone out yet.
      let held = false;
      if (!release.heldAt && !claim.payoutHoldAt && !withdrawn) {
        const lines = await tx
          .select()
          .from(payoutLines)
          .where(eq(payoutLines.payoutReleaseId, releaseId))
          .for('update');
        if (executionStage(release, lines) !== 'sent') {
          const now = new Date();
          await tx
            .insert(payoutReleaseHolds)
            .values({
              claimId: release.claimId,
              releaseId,
              kind: 'bank_change',
              reason: REPORTED_HOLD,
              execution: 'not_started',
              placedAt: now,
            })
            .onConflictDoNothing();
          await tx
            .update(payoutReleases)
            .set({ heldAt: now, updatedAt: now })
            .where(eq(payoutReleases.id, releaseId));
          held = true;
        }
      }
      const [task] = await tx
        .insert(payoutTasks)
        .values({
          claimId: release.claimId,
          releaseId,
          kind: 'transfer_reported',
          dedupeKey: taskKey(report.id),
          urgent: true,
          detail: `The law firm marked a transfer of EUR ${Number(report.amount).toFixed(2)} as sent on ${report.paidOn}. ${
            report.replaced
              ? 'It belongs to a payment instruction that has been replaced.'
              : withdrawn
                ? 'The payout is on hold because the client withdrew from the contract.'
                : 'The payout is on hold.'
          } The platform refused it. A manager checks with the firm whether the money left and answers the report on the payout; until then nothing more is paid.`,
        })
        .onConflictDoNothing({ target: payoutTasks.dedupeKey })
        .returning();
      await PayoutFlowService.audit(
        { id: input.actorId },
        'payout_transfer_reported',
        release.claimId,
        {
          releaseId,
          reportId: report.id,
          lineId: report.lineId,
          amount: report.amount,
          paidOn: report.paidOn,
          replaced: report.replaced,
          heldAgain: held,
          ...(withdrawn ? { withdrawn } : {}),
        },
        tx
      );
      return { task, claimId: release.claimId as string, held };
    });
    if (!saved) return;
    if (saved.task)
      await StaffTaskSources.payoutAlertOpened(
        db,
        saved.task,
        PAYOUT_TASK_LABELS.transfer_reported
      );
    if (saved.held) await PayoutEmailService.run(saved.claimId);
  }

  /** Answers the open reports about these transfers and ends their tasks. */
  static async close(
    lineIds: string[],
    input: { outcome: 'sent' | 'not_sent'; note: string },
    actorId: string,
    executor: any = db
  ): Promise<PayoutTransferReport[]> {
    if (!lineIds.length) return [];
    const now = new Date();
    const closed: PayoutTransferReport[] = await executor
      .update(payoutTransferReports)
      .set({ ...input, resolvedBy: actorId, resolvedAt: now })
      .where(
        and(
          inArray(payoutTransferReports.lineId, lineIds),
          isNull(payoutTransferReports.resolvedAt)
        )
      )
      .returning();
    for (const r of closed) {
      await executor
        .update(payoutTasks)
        .set({
          status: 'done',
          resolvedAt: now,
          resolvedBy: actorId,
          resolutionNote: input.note,
        })
        .where(
          and(
            eq(payoutTasks.dedupeKey, taskKey(r.id)),
            eq(payoutTasks.status, 'open')
          )
        );
      await PayoutFlowService.audit(
        { id: actorId },
        'payout_transfer_report_answered',
        r.claimId,
        { releaseId: r.releaseId, reportId: r.id, lineId: r.lineId, ...input },
        executor
      );
    }
    return closed;
  }

  /**
   * A manager asked the firm. 'sent': recorded on the transfer, so it is
   * never paid again. 'not_sent': the firm clicked without a transfer. The
   * hold stays either way.
   */
  static async answer(
    claimId: string,
    releaseId: string,
    reportId: string,
    input: { outcome: 'sent' | 'not_sent'; note: string; paidOn?: string },
    actor: Actor
  ): Promise<{ answered: boolean }> {
    const note = input.note.trim();
    if (!note) throw new PayoutFlowError('Enter what the check showed');
    const [report] = await db
      .select()
      .from(payoutTransferReports)
      .where(
        and(
          eq(payoutTransferReports.id, reportId),
          eq(payoutTransferReports.releaseId, releaseId),
          eq(payoutTransferReports.claimId, claimId)
        )
      )
      .limit(1);
    if (!report) throw new PayoutFlowError('Report not found', 404);
    if (report.resolvedAt) return { answered: false };
    const paidOn = input.paidOn ?? report.paidOn;
    if (input.outcome === 'sent' && !report.replaced) {
      const { BankChangeService } = await import('./bank-change');
      await BankChangeService.markSent(releaseId, report.lineId, paidOn, actor);
    }
    const answered = await db.transaction(async (tx: any) => {
      await tx
        .select({ id: payoutReleases.id })
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId))
        .for('update');
      if (input.outcome === 'sent' && report.replaced)
        await setReplacedSent(tx, releaseId, report.lineId, paidOn);
      const closed = await this.close(
        [report.lineId],
        { outcome: input.outcome, note },
        actor.id,
        tx
      );
      return closed.length > 0;
    });
    await StaffTaskSources.payoutAlertsChanged(db, claimId);
    await PayoutEmailService.run(claimId);
    return { answered };
  }

  /** Newest first, per release. */
  static async views(
    claimId: string
  ): Promise<Map<string, TransferReportView[]>> {
    const rows = await db
      .select()
      .from(payoutTransferReports)
      .where(eq(payoutTransferReports.claimId, claimId))
      .orderBy(desc(payoutTransferReports.reportedAt));
    const ids = [
      ...new Set(
        rows
          .flatMap((r) => [r.reportedBy, r.resolvedBy])
          .filter((x): x is string => !!x)
      ),
    ];
    const names = new Map(
      ids.length
        ? (
            await db
              .select({ id: users.id, email: users.email })
              .from(users)
              .where(inArray(users.id, ids))
          ).map((u) => [u.id, u.email])
        : []
    );
    const by = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    const out = new Map<string, TransferReportView[]>();
    for (const r of rows)
      out.set(r.releaseId, [
        ...(out.get(r.releaseId) ?? []),
        {
          id: r.id,
          lineId: r.lineId,
          kind: r.kind,
          replaced: r.replaced,
          part: r.part,
          parts: r.parts,
          amountEur: Number(r.amount),
          paidOn: r.paidOn,
          reportedAt: r.reportedAt.toISOString(),
          reportedBy: by(r.reportedBy),
          outcome: r.outcome,
          note: r.note,
          resolvedAt: iso(r.resolvedAt),
          resolvedBy: by(r.resolvedBy),
        },
      ]);
    return out;
  }
}
