/**
 * Bank change after signing (launch handover v1.2 ch. 08, "Bank changes
 * after signature"). GPR escrow payouts only.
 *
 *   request    any case worker, at once: a hold on this release. No line of
 *              it can be recorded, split, exported or handed to SummitFX.
 *   reconcile  manager: records what the firm had already sent and that
 *              nothing else is under way. Needed after 'uncertain'. A
 *              transfer of a replaced instruction can be recorded too, or
 *              taken back; while one is recorded nothing is let through.
 *   reopen     only while nothing was sent: the signed instruction is filed
 *              as superseded, the open client transfer leaves the queue, and
 *              the client enters an account and signs again. Match, funds,
 *              invoice and the transfer to ATLAES stay.
 *   lift       manager only, after a check of the instruction in force.
 *              Neither a signature nor a review nor a closed task lifts it.
 *
 * Every step locks the release first, then the claim, then its lines, the
 * order `lockForTransfer` (payout-queue/transfer-lock.ts) uses too: a
 * transfer is recorded either before the hold, and then counts as sent, or
 * not at all.
 */

import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutInstructions,
  payoutReleaseHolds,
  type PayoutHoldExecution,
  type PayoutReleaseHold,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { users } from '../../drizzle/schema/shared';
import { PayoutEmailService } from '../payout-emails';
import { todayBerlin } from './deadlines';
import { clientDueEur } from './due';
import { rematchPending } from './match-hold';
import { isStoppedByAssignment, readinessGated } from './readiness';
import {
  doublePaymentRisk,
  executionStage,
  openTransferReports,
  replacedSentCents,
  replacedTransfers,
  type ExecutionStage,
} from './release-holds';
import {
  TransferReportService,
  setReplacedSent,
  type TransferReportView,
} from './transfer-reports';
import { PayoutFlowError, PayoutFlowService, type Actor } from './index';

type ReleaseRow = typeof payoutReleases.$inferSelect;
type LineRow = typeof payoutLines.$inferSelect;

export interface ReleaseHoldView {
  id: string;
  kind: PayoutReleaseHold['kind'];
  reason: string;
  firmReason: string | null;
  execution: PayoutHoldExecution;
  placedAt: string;
  placedBy: string | null;
  reconciledAt: string | null;
  reconciledBy: string | null;
  reconcileNote: string | null;
  reopenedAt: string | null;
  reopenedBy: string | null;
  reopenNote: string | null;
  liftedAt: string | null;
  liftedBy: string | null;
  liftNote: string | null;
}

export interface BankChangeView {
  /** The hold in force, else null. */
  hold: ReleaseHoldView | null;
  history: ReleaseHoldView[];
  stage: ExecutionStage;
  sentEur: number;
  outstandingEur: number;
  /** Instruction in force; above 1 it replaced a signed one. */
  instructionVersion: number;
  signed: boolean;
  superseded: {
    version: number;
    documentNumber: string | null;
    signedAt: string | null;
    supersededAt: string;
    /** The SummitFX list with this account was downloaded. */
    listedAt: string | null;
  }[];
  /** The SummitFX list with the account in force was downloaded. */
  listedAt: string | null;
  /** Transfers of replaced instructions; `sentOn`: it went out after all. */
  replaced: {
    lineId: string;
    part: number;
    parts: number;
    amountEur: number;
    sentOn: string | null;
  }[];
  /** "Sent" clicks of the law firm that were refused, newest first. */
  reports: TransferReportView[];
  /** Why the step is not possible now, in words for staff; null = it is. */
  blocked: {
    request: string | null;
    reopen: string | null;
    lift: string | null;
  };
}

/** What lifting the hold left in place, if the payout still waits. */
export type RemainingBlock =
  | 'payout_hold'
  | 'details_review'
  | 'release_hold'
  | 'not_signed';

const SENT_TEXT: Record<Exclude<ExecutionStage, 'nothing_sent'>, string> = {
  part_sent:
    'Part of this payout has already been sent. The rest stays stopped; the client cannot sign a new instruction for it.',
  funded:
    'The payment partner already has the money. Settle with them first whether the payment to the client can still be stopped; if the money comes back, the law firm takes its transfer back in the portal.',
  sent: 'This payout has already been sent. Follow it up as a payment enquiry.',
};
const CHECK_FIRST =
  'It is not clear whether a transfer is under way. A manager checks with the law firm and records the result first.';

export function requestProblem(
  r: Pick<ReleaseRow, 'status' | 'heldAt' | 'instructionVersion'>,
  stage: ExecutionStage
): string | null {
  if (r.status === 'cancelled') return 'This release is cancelled.';
  if (r.heldAt) return 'This release is already on hold.';
  if (r.status === 'open')
    return 'The client has not signed yet and can still change the bank details in the account.';
  return stage === 'sent' ? SENT_TEXT.sent : null;
}

export function reopenProblem(
  r: Pick<ReleaseRow, 'status'>,
  hold: Pick<
    PayoutReleaseHold,
    'execution' | 'reconciledAt' | 'reopenedAt'
  > | null,
  stage: ExecutionStage,
  claimHeld: boolean,
  /** `doublePaymentRisk` */
  risk: string | null
): string | null {
  if (!hold) return 'Place the bank change hold first.';
  if (risk) return risk;
  if (hold.reopenedAt)
    return r.status === 'open'
      ? 'The client can already enter a new account and sign.'
      : 'The client has already signed the new instruction.';
  if (stage !== 'nothing_sent') return SENT_TEXT[stage];
  if (hold.execution === 'uncertain' && !hold.reconciledAt) return CHECK_FIRST;
  if (claimHeld)
    return 'The whole case has a payout hold, so the client could not sign. A manager lifts that one first.';
  return null;
}

export function liftProblem(
  r: Pick<ReleaseRow, 'status' | 'reviewRequired'>,
  hold: Pick<
    PayoutReleaseHold,
    'execution' | 'reconciledAt' | 'reopenedAt'
  > | null,
  /** `doublePaymentRisk` */
  risk: string | null
): string | null {
  if (!hold) return 'There is no hold on this release.';
  if (risk) return risk;
  if (hold.execution === 'uncertain' && !hold.reconciledAt) return CHECK_FIRST;
  if (r.status !== 'signed')
    return 'The client has not signed the new instruction yet.';
  if (r.reviewRequired)
    return 'The new bank details still need their review ("Mark details reviewed").';
  return null;
}

const requireNote = (note: string, message: string): string => {
  const text = note.trim();
  if (!text) throw new PayoutFlowError(message);
  return text;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Release, claim and lines, locked in this order everywhere. */
export async function lockRelease(
  tx: any,
  claimId: string,
  releaseId: string
): Promise<{
  release: ReleaseRow;
  claim: typeof claimsTable.$inferSelect;
  lines: LineRow[];
  holds: PayoutReleaseHold[];
  risk: string | null;
}> {
  const [release] = await tx
    .select()
    .from(payoutReleases)
    .where(
      and(eq(payoutReleases.id, releaseId), eq(payoutReleases.claimId, claimId))
    )
    .for('update');
  if (!release) throw new PayoutFlowError('Release not found', 404);
  const [claim] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (!readinessGated(claim))
    throw new PayoutFlowError(
      'This applies to Germany Pension Refund payouts only',
      409
    );
  const lines = await tx
    .select()
    .from(payoutLines)
    .where(eq(payoutLines.payoutReleaseId, releaseId))
    .orderBy(asc(payoutLines.part))
    .for('update');
  const holds = await tx
    .select()
    .from(payoutReleaseHolds)
    .where(eq(payoutReleaseHolds.releaseId, releaseId))
    .orderBy(asc(payoutReleaseHolds.placedAt));
  const reports = await openTransferReports([releaseId], tx);
  return {
    release,
    claim,
    lines,
    holds,
    risk: doublePaymentRisk(holds, reports.length),
  };
}

const openHold = (holds: PayoutReleaseHold[]) =>
  holds.find((h) => h.kind === 'bank_change' && !h.liftedAt) ?? null;

export class BankChangeService {
  /**
   * The client asked for another account: stop this release now. Repeating
   * it returns the hold that is in force.
   */
  static async request(
    claimId: string,
    releaseId: string,
    input: {
      reason: string;
      /** German, shown to the law firm next to the block. */
      firmReason?: string | null;
      execution: PayoutHoldExecution;
    },
    actor: Actor
  ): Promise<{ holdId: string; created: boolean }> {
    const reason = requireNote(input.reason, 'Enter why the payout is stopped');
    const result = await db.transaction(async (tx: any) => {
      const { release, lines, holds } = await lockRelease(
        tx,
        claimId,
        releaseId
      );
      const current = openHold(holds);
      if (current) return { holdId: current.id, created: false };
      const problem = requestProblem(
        { ...release, heldAt: null },
        executionStage(release, lines)
      );
      if (problem)
        throw new PayoutFlowError(problem, 409, 'bank_change_not_possible');
      const now = new Date();
      const [hold] = await tx
        .insert(payoutReleaseHolds)
        .values({
          claimId,
          releaseId,
          kind: 'bank_change',
          reason,
          firmReason: input.firmReason?.trim() || null,
          execution: input.execution,
          placedBy: actor.id,
          placedAt: now,
        })
        .returning();
      await tx
        .update(payoutReleases)
        .set({ heldAt: release.heldAt ?? now, updatedAt: now })
        .where(eq(payoutReleases.id, releaseId));
      await PayoutFlowService.audit(
        actor,
        'payout_bank_change_requested',
        claimId,
        {
          releaseId,
          holdId: hold.id,
          reason,
          execution: input.execution,
          stage: executionStage(release, lines),
        },
        tx
      );
      return { holdId: hold.id as string, created: true };
    });
    if (result.created) await PayoutEmailService.run(claimId);
    return result;
  }

  /**
   * What the law firm had really sent when the hold came. Each transfer is
   * recorded on its line as if the firm had done it, so it can never be
   * paid again; the rest of the release stays stopped.
   */
  static async reconcile(
    claimId: string,
    releaseId: string,
    input: {
      note: string;
      /**
       * Null takes the record back, for a transfer of a replaced
       * instruction only (its money came back, or it was a mistake).
       */
      sent: { lineId: string; paidOn: string | null }[];
      /** Managed conversion: the partner had already paid the client. */
      onward?: {
        amount: number;
        currency: string;
        transferDate: string;
      } | null;
    },
    actor: Actor
  ): Promise<void> {
    const note = requireNote(input.note, 'Enter what the check showed');
    const before = await db.transaction(async (tx: any) => {
      const state = await lockRelease(tx, claimId, releaseId);
      const hold = openHold(state.holds);
      if (!hold)
        throw new PayoutFlowError('There is no hold on this release.', 409);
      return {
        hold,
        lines: state.lines,
        replaced: new Set(replacedTransfers(state.holds).map((l) => l.id)),
      };
    });
    const known = new Map(before.lines.map((l) => [l.id, l]));
    for (const s of input.sent) {
      if (!known.has(s.lineId) && !before.replaced.has(s.lineId))
        throw new PayoutFlowError('Transfer not found', 404);
      if (known.has(s.lineId) && !s.paidOn)
        throw new PayoutFlowError(
          'The law firm takes this transfer back in the portal.',
          409
        );
      if (s.paidOn && s.paidOn > todayBerlin())
        throw new PayoutFlowError('The transfer date is in the future');
    }
    // In the order of the parts; one already recorded stays as it is.
    const sent = input.sent
      .filter((s) => known.has(s.lineId))
      .sort((a, b) => known.get(a.lineId)!.part - known.get(b.lineId)!.part);
    for (const s of sent)
      await this.markSent(releaseId, s.lineId, s.paidOn!, actor);
    if (input.onward) {
      const { PayoutEscrowService } = await import('./escrow');
      await PayoutEscrowService.recordOnwardTransfer(
        claimId,
        releaseId,
        { ...input.onward, duringHold: true, correction: { reason: note } },
        actor
      );
    }
    await db.transaction(async (tx: any) => {
      const { holds } = await lockRelease(tx, claimId, releaseId);
      const hold = openHold(holds);
      if (hold?.id !== before.hold.id)
        throw new PayoutFlowError('The hold changed meanwhile; reload', 409);
      for (const s of input.sent)
        if (!known.has(s.lineId))
          await setReplacedSent(tx, releaseId, s.lineId, s.paidOn);
      await TransferReportService.close(
        input.sent.filter((s) => s.paidOn).map((s) => s.lineId),
        { outcome: 'sent', note },
        actor.id,
        tx
      );
      await tx
        .update(payoutReleaseHolds)
        .set({
          reconciledAt: new Date(),
          reconciledBy: actor.id,
          reconcileNote: note,
        })
        .where(eq(payoutReleaseHolds.id, hold.id));
      await PayoutFlowService.audit(
        actor,
        'payout_bank_change_reconciled',
        claimId,
        {
          releaseId,
          holdId: hold.id,
          note,
          sent: input.sent,
          onward: input.onward ?? null,
        },
        tx
      );
    });
    await PayoutEmailService.run(claimId);
  }

  /** Records on its line, for the law firm, a transfer that went out. */
  static async markSent(
    releaseId: string,
    lineId: string,
    paidOn: string,
    actor: Actor
  ): Promise<void> {
    const [line] = await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.id, lineId),
          eq(payoutLines.payoutReleaseId, releaseId)
        )
      )
      .limit(1);
    if (!line)
      throw new PayoutFlowError('This transfer changed meanwhile; reload', 409);
    if (!line.lawFirmId)
      throw new PayoutFlowError('This transfer has no law firm', 409);
    const { PayoutQueueError, PayoutQueueService } =
      await import('../payout-queue');
    try {
      await PayoutQueueService.markLinePaid({
        firmId: line.lawFirmId,
        lineId,
        paidOn,
        actorId: actor.id,
        duringHold: true,
        // It went out; the daily limit cannot undo that.
        confirmOverrun: true,
      });
    } catch (error) {
      if (error instanceof PayoutQueueError)
        throw new PayoutFlowError(error.message, 409);
      if (error instanceof Error && /^Invalid/.test(error.message))
        throw new PayoutFlowError(error.message);
      throw error;
    }
  }

  /**
   * The request is verified and nothing was sent: the client enters an
   * account and signs a new instruction. The hold stays. Repeating it
   * changes nothing.
   */
  static async reopen(
    claimId: string,
    releaseId: string,
    input: {
      /** How the request was verified, and that nothing was sent. */
      note: string;
    },
    actor: Actor
  ): Promise<{ reopened: boolean }> {
    const note = requireNote(
      input.note,
      'Enter how you verified the request with the client'
    );
    let version = 0;
    const reopened = await db.transaction(async (tx: any) => {
      const { release, claim, lines, holds, risk } = await lockRelease(
        tx,
        claimId,
        releaseId
      );
      const hold = openHold(holds);
      if (hold?.reopenedAt && release.status === 'open') return false;
      const problem = reopenProblem(
        release,
        hold,
        executionStage(release, lines),
        !!claim.payoutHoldAt,
        risk
      );
      if (problem || !hold)
        throw new PayoutFlowError(
          problem ?? 'Release not found',
          409,
          'reopen_not_possible'
        );
      if (release.status !== 'signed')
        throw new PayoutFlowError('This release is not signed', 409);
      const now = new Date();
      await tx.insert(payoutInstructions).values({
        claimId,
        releaseId,
        version: release.instructionVersion,
        holdId: hold.id,
        zeDocumentNumber: release.zeDocumentNumber,
        zeDocumentId: release.zeDocumentId,
        zeS3Key: release.zeS3Key,
        zeSha256: release.zeSha256,
        route: release.route,
        account: release.account,
        routeChoice: release.routeChoice,
        signedAt: release.signedAt,
        signerIp: release.signerIp,
        auditRecord: release.auditRecord,
        providerListedAt: release.providerListedAt,
        supersededAt: now,
        supersededBy: actor.id,
      });
      // The file stays on the case, under a name nobody takes for the
      // instruction in force.
      if (release.zeDocumentId)
        await tx
          .update(claimDocuments)
          .set({ documentRole: 'zahlungserklaerung_superseded' })
          .where(
            and(
              eq(claimDocuments.claimId, claimId),
              eq(claimDocuments.documentId, release.zeDocumentId)
            )
          );
      const removed = lines.filter((l) => l.kind === 'client');
      if (removed.length)
        await tx.delete(payoutLines).where(
          inArray(
            payoutLines.id,
            removed.map((l) => l.id)
          )
        );
      await tx
        .update(payoutReleaseHolds)
        .set({
          reopenedAt: now,
          reopenedBy: actor.id,
          reopenNote: note,
          removedLines: removed.map((l) => ({
            id: l.id,
            part: l.part,
            parts: l.parts,
            amount: l.amount,
            plannedOn: l.plannedOn,
          })),
        })
        .where(eq(payoutReleaseHolds.id, hold.id));
      version = release.instructionVersion + 1;
      await tx
        .update(payoutReleases)
        .set({
          status: 'open',
          instructionVersion: version,
          reopenedAt: now,
          oldReminders: false,
          zeDocumentNumber: null,
          zeDocumentId: null,
          zeS3Key: null,
          zeSha256: null,
          signedAt: null,
          signerIp: null,
          auditRecord: null,
          providerListedAt: null,
          // Account, method, conversion estimate and SummitFX clearance
          // belong to the old instruction.
          account: null,
          accountConfirmedAt: null,
          route: null,
          routeChoice: null,
          routing: null,
          reviewRequired: false,
          reviewReasons: [],
          reviewClearedAt: null,
          reviewClearedBy: null,
          expectedArrivalDate: null,
          delayReason: null,
          delayUpdateBy: null,
          updatedAt: now,
        })
        .where(eq(payoutReleases.id, releaseId));
      // The claim names its latest signed instruction.
      const others: ReleaseRow[] = await tx
        .select()
        .from(payoutReleases)
        .where(
          and(
            eq(payoutReleases.claimId, claimId),
            ne(payoutReleases.id, releaseId),
            ne(payoutReleases.status, 'cancelled')
          )
        )
        .orderBy(desc(payoutReleases.signedAt));
      const latest = others
        .filter((r) => r.status === 'signed' && r.signedAt)
        .sort((a, b) => b.signedAt!.getTime() - a.signedAt!.getTime())[0];
      await tx
        .update(claimsTable)
        .set({
          ...(claim.payoutReleaseId === releaseId
            ? {
                payoutReleasedAt: latest?.signedAt ?? null,
                payoutReleaseId: latest?.id ?? null,
                payoutZeDocumentId: latest?.zeDocumentId ?? null,
                payoutZeS3Key: latest?.zeS3Key ?? null,
              }
            : {}),
          payoutDetailsReviewRequired: others.some(
            (r) => r.reviewRequired && !r.reviewClearedAt
          ),
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      await PayoutFlowService.audit(
        actor,
        'payout_instruction_superseded',
        claimId,
        {
          releaseId,
          holdId: hold.id,
          note,
          version: release.instructionVersion,
          documentNumber: release.zeDocumentNumber,
          removedLines: removed.map((l) => l.id),
        },
        tx
      );
      return true;
    });
    if (reopened) {
      await PayoutFlowService.notifyCanContinue(
        claimId,
        releaseId,
        `reopen:${version}`
      );
      await PayoutEmailService.run(claimId);
    }
    return { reopened };
  }

  /**
   * A manager checked the instruction in force. `seen` is what the page
   * showed: a hold is never lifted for an instruction nobody looked at.
   * The transfer then enters the queue once, unless something else still
   * stops it. Repeating it changes nothing.
   */
  static async lift(
    claimId: string,
    releaseId: string,
    input: {
      note: string;
      seen: { holdId: string; instructionVersion: number };
    },
    actor: Actor
  ): Promise<{ lifted: boolean; remaining: RemainingBlock[] }> {
    const note = requireNote(input.note, 'Enter what you checked');
    const result = await db.transaction(async (tx: any) => {
      const { release, claim, holds, risk } = await lockRelease(
        tx,
        claimId,
        releaseId
      );
      const seen = holds.find((h) => h.id === input.seen.holdId);
      if (!seen) throw new PayoutFlowError('Hold not found', 404);
      const others = holds.some((h) => h.id !== seen.id && !h.liftedAt);
      const remaining: RemainingBlock[] = [
        ...(claim.payoutHoldAt ? (['payout_hold'] as const) : []),
        ...(claim.payoutDetailsReviewRequired
          ? (['details_review'] as const)
          : []),
        ...(others ? (['release_hold'] as const) : []),
        ...(release.status !== 'signed' ? (['not_signed'] as const) : []),
      ];
      if (seen.liftedAt) return { lifted: false, remaining };
      if (release.instructionVersion !== input.seen.instructionVersion)
        throw new PayoutFlowError(
          'The payment instruction has changed since you opened this page. Reload it and check the new one.',
          409,
          'instruction_changed'
        );
      const problem = liftProblem(release, seen, risk);
      if (problem) throw new PayoutFlowError(problem, 409, 'lift_not_possible');
      const now = new Date();
      await tx
        .update(payoutReleaseHolds)
        .set({ liftedAt: now, liftedBy: actor.id, liftNote: note })
        .where(eq(payoutReleaseHolds.id, seen.id));
      if (!others)
        await tx
          .update(payoutReleases)
          .set({
            // Also stopped as a wrong assignment, or to be matched again:
            // that ends by itself.
            heldAt:
              isStoppedByAssignment(release) || rematchPending(release)
                ? release.heldAt
                : null,
            updatedAt: now,
          })
          .where(eq(payoutReleases.id, releaseId));
      await PayoutFlowService.audit(
        actor,
        'payout_bank_change_lifted',
        claimId,
        {
          releaseId,
          holdId: seen.id,
          note,
          instructionVersion: release.instructionVersion,
          documentNumber: release.zeDocumentNumber,
          remaining,
        },
        tx
      );
      return { lifted: true, remaining };
    });
    if (result.lifted) {
      try {
        const { PayoutQueueService } = await import('../payout-queue');
        // Checks every other block itself and never adds a line twice.
        await PayoutQueueService.onReleased(releaseId);
      } catch (error) {
        logger.error('Payout: queueing after the bank change failed', {
          claimId,
          releaseId,
          ...toErrorMeta(error),
        });
      }
      await PayoutEmailService.run(claimId);
    }
    return result;
  }

  /** For staff: one entry per live release of the claim. */
  static async views(claimId: string): Promise<Record<string, BankChangeView>> {
    const claim = await PayoutFlowService.getClaim(claimId);
    if (!readinessGated(claim)) return {};
    const [releases, lines, holds, old] = await Promise.all([
      PayoutFlowService.releases(claimId),
      db.select().from(payoutLines).where(eq(payoutLines.claimId, claimId)),
      db
        .select()
        .from(payoutReleaseHolds)
        .where(eq(payoutReleaseHolds.claimId, claimId))
        .orderBy(desc(payoutReleaseHolds.placedAt)),
      db
        .select()
        .from(payoutInstructions)
        .where(eq(payoutInstructions.claimId, claimId))
        .orderBy(desc(payoutInstructions.version)),
    ]);
    const reports = await TransferReportService.views(claimId);
    const ids = [
      ...new Set(
        holds.flatMap((h) =>
          [h.placedBy, h.reconciledBy, h.reopenedBy, h.liftedBy].filter(
            (x): x is string => !!x
          )
        )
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
    const view = (h: PayoutReleaseHold): ReleaseHoldView => ({
      id: h.id,
      kind: h.kind,
      reason: h.reason,
      firmReason: h.firmReason,
      execution: h.execution,
      placedAt: h.placedAt.toISOString(),
      placedBy: by(h.placedBy),
      reconciledAt: iso(h.reconciledAt),
      reconciledBy: by(h.reconciledBy),
      reconcileNote: h.reconcileNote,
      reopenedAt: iso(h.reopenedAt),
      reopenedBy: by(h.reopenedBy),
      reopenNote: h.reopenNote,
      liftedAt: iso(h.liftedAt),
      liftedBy: by(h.liftedBy),
      liftNote: h.liftNote,
    });
    const cents = (v: string) => Math.round(Number(v) * 100);
    const out: Record<string, BankChangeView> = {};
    for (const r of releases) {
      if (r.status === 'cancelled') continue;
      const mine = lines.filter((l) => l.payoutReleaseId === r.id);
      const own = holds.filter((h) => h.releaseId === r.id);
      const hold = openHold(own);
      const stage = executionStage(r, mine);
      const sent = mine
        .filter((l) => l.kind === 'client' && l.status === 'paid')
        .reduce((s, l) => s + cents(l.amount), replacedSentCents(own));
      const said = reports.get(r.id) ?? [];
      const risk = doublePaymentRisk(
        own,
        said.filter((x) => !x.resolvedAt).length
      );
      out[r.id] = {
        hold: hold ? view(hold) : null,
        history: own.filter((h) => h.liftedAt).map(view),
        stage,
        sentEur: sent / 100,
        outstandingEur:
          Math.max(0, Math.round(clientDueEur(r) * 100) - sent) / 100,
        instructionVersion: r.instructionVersion,
        signed: r.status === 'signed',
        superseded: old
          .filter((i) => i.releaseId === r.id)
          .map((i) => ({
            version: i.version,
            documentNumber: i.zeDocumentNumber,
            signedAt: iso(i.signedAt),
            supersededAt: i.supersededAt.toISOString(),
            listedAt: iso(i.providerListedAt),
          })),
        listedAt: iso(r.providerListedAt),
        replaced: replacedTransfers(own).map((l) => ({
          lineId: l.id,
          part: l.part,
          parts: l.parts,
          amountEur: Number(l.amount),
          sentOn: l.sentOn ?? null,
        })),
        reports: said,
        blocked: {
          request: requestProblem(
            // A hold for a returned payment does not stop a bank change.
            { ...r, heldAt: hold ? r.heldAt : null },
            stage
          ),
          reopen: reopenProblem(r, hold, stage, !!claim.payoutHoldAt, risk),
          lift: liftProblem(r, hold, risk),
        },
      };
    }
    return out;
  }
}
