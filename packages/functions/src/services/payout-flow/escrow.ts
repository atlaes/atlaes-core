/**
 * Escrow payout case controls (owner spec "GPR and bAV escrow payouts",
 * 30 Oct 2026) around the release flow in index.ts:
 *
 *  - client: upload a missing decision or say it has not arrived (EM),
 *    confirm receipt of the payment or report it missing (E5), download
 *    the TransferMate receipt; the account's post-signing payout status.
 *  - admin: payout hold, contact pause with next-contact date, "decision
 *    went to the client directly", the TransferMate onward transfer with
 *    its receipt, the expected arrival of a direct payment, tasks;
 *    GPR (spec v1.5, screens 5 and 6): the delay told to the client, and
 *    payment confirmations kept private until staff publish them.
 *
 * Every change re-runs the payout e-mail planner for the case.
 */

import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  isNotNull,
  notInArray,
  sql,
} from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  BANK_DETAILS_ONLY,
  currentCustomerView,
} from '../../utils/customer-view-context';
import { getPresignedUrl } from '../../utils/s3';
import { claimsTable } from '../../drizzle/schema/claims';
import { documents, users } from '../../drizzle/schema/shared';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  payoutLines,
} from '../../drizzle/schema/payout-queue';
import {
  payoutTasks,
  type PayoutTaskKind,
} from '../../drizzle/schema/payout-emails';
import {
  accountEnding,
  PayoutEmailService,
  PAYOUT_TASK_LABELS,
  taskCapability,
} from '../payout-emails';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import { OpsSettingsService } from '../ops-settings';
import {
  caseFiles,
  dayReceived,
  findingsFor,
  mustBeChecked,
  waitingDecisions,
} from './decision-check';
import {
  formalDeadline,
  isIsoDate,
  todayBerlin,
  type IsoDate,
} from './deadlines';
import { clientDueEur } from './due';
import { normaliseCurrency } from './currency-routing';
import { clientTransfer } from '../payout-queue/lines';
import { clientIsPaid, isUnsent } from '../payout-queue/unsent';
import { dailyTransferLimitEur } from '../payout-queue/config';
import { DecisionReportService } from './decision-report';
import { PayoutSummaryService } from './summary';
import {
  PayoutMissingService,
  type ProblemKind,
  type ReceiptSource,
} from './missing-payment';
import { checkPeriods } from './periods';
import { PayoutCompletionService } from './completion';
import { REFUND_TASK_KINDS } from './refund-documents';
import {
  awardFigures,
  awardState,
  isAdditionalRefund,
  suggestedPriorAward,
  type AwardBasis,
} from './additional-award';
import {
  endedCauses,
  inviteDecisions,
  stoppedByWithdrawal,
  withdrawalStops,
} from '../payout-emails/ended-claim';
import { assertDispatchAllowed } from './dispatch-check';
import { confirmedDispatches } from '../summitfx-portal/confirmed';
import type { EndedCause } from '../payout-emails/planner';
import { StaffTaskSources } from '../staff-tasks/sources';
import { invoiceErrorText } from '../invoicing/noop';
import {
  isMatchHeld,
  matchHeldNote,
  rematchPending,
  rematchReason,
} from './match-hold';
import {
  arrivedAfterMatch,
  newerUncheckedDecision,
  UNCHECKED_NOTE,
  UNCHECKED_REASON,
} from '../unchecked-decisions';
import { decisionHoldText, uncheckedOnSigned } from './decision-hold';
import { latestFirst, matchChoices, suggestedDecision } from './decision-order';
import { missingAwardsOf, zeroedAwardsOf } from './missing-awards';
import { readinessGap, readinessGated, releaseOpenToClient } from './readiness';
import { REPORT_OPEN, openTransferReports } from './release-holds';
import { lockForTransfer } from '../payout-queue/transfer-lock';
import {
  checkUpload,
  PayoutFlowError,
  needsInvoice,
  PayoutFlowService,
  type Actor,
  type ClientPayoutTask,
  payoutMethodView,
} from './index';
import {
  activeDelay,
  parseConfirmation,
  partsToConfirm,
  PayoutConfirmationService,
} from './confirmations';
import {
  clientTransferView,
  confirmationView,
  type ClientTransferView,
} from './transfer-view';

type ClaimRow = typeof claimsTable.$inferSelect;

const MAX_DECISION_PAGES = 10;

/** `documents.document_type` of evidence; never listed to the client. */
export const PAYMENT_CONFIRMATION_DOCUMENT = 'payment_confirmation';

/**
 * The client's scans or photos of the decision, in upload order, as one
 * PDF (PDF pages copied, JPG/PNG one per A4-fitting page).
 */
export async function mergeToPdf(files: File[], name: string): Promise<File> {
  const out = await PDFDocument.create();
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (f.type === 'application/pdf') {
      const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
      continue;
    }
    const img =
      f.type === 'image/png'
        ? await out.embedPng(bytes)
        : await out.embedJpg(bytes);
    // A4 portrait at 72 dpi, image scaled to fit with a small margin.
    const [w, h] = [595.28, 841.89];
    const scale = Math.min((w - 36) / img.width, (h - 36) / img.height, 1);
    const page = out.addPage([w, h]);
    page.drawImage(img, {
      x: (w - img.width * scale) / 2,
      y: (h - img.height * scale) / 2,
      width: img.width * scale,
      height: img.height * scale,
    });
  }
  return new File([await out.save()], name, { type: 'application/pdf' });
}
type ReleaseRow = typeof payoutReleases.$inferSelect;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

async function updateClaim(
  claimId: string,
  set: Partial<typeof claimsTable.$inferInsert>
): Promise<ClaimRow> {
  const [row] = await db
    .update(claimsTable)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(claimsTable.id, claimId))
    .returning();
  if (!row) throw new PayoutFlowError('Claim not found', 404);
  return row;
}

/** Pending without an answer from Lexware: it may exist there. */
const invoiceUnconfirmed = (i: {
  status: string;
  provider: string;
  providerId: string | null;
  createOutcome: string | null;
}) =>
  i.status === 'pending' &&
  !i.providerId &&
  i.provider !== 'none' &&
  i.createOutcome !== 'not_created';

export class PayoutEscrowService {
  // ---------------- client ----------------

  /** Tasks, decision request and transfer status for getClientState. */
  static async clientExtras(
    claim: ClaimRow,
    rows: ReleaseRow[],
    decisionPublished: boolean,
    /**
     * Payout spec v1.5 (GPR): no client contact before the match, so no
     * "upload your decision" request either; staff chase it internally.
     */
    gated = false
  ): Promise<{
    tasks: ClientPayoutTask[];
    decisionRequest: {
      open: boolean;
      uploadedAt: string | null;
      rejectedAt: string | null;
      notReceivedAt: string | null;
    };
    transfer: ClientTransferView | null;
  }> {
    const tasks: ClientPayoutTask[] = [];
    const live = rows.filter((r) => r.status !== 'cancelled');
    const pending = await PayoutFlowService.pendingClientUpload(claim.id);
    // EM: funds in, no verified decision, and the request is due (sent, or
    // known to have gone to the client).
    const log = await PayoutEmailService.log(claim.id);
    const requested = log.some((l) => l.template === 'EM');
    // A rejected upload asks for a new one on every case: the client
    // started it, so this is no early payout contact.
    const rejected =
      decisionPublished || pending
        ? null
        : await PayoutFlowService.rejectedClientUpload(claim.id);
    const open =
      !!rejected ||
      (!gated &&
        !decisionPublished &&
        live.length > 0 &&
        (requested || !!claim.decisionDirectToClientAt));
    if (open && !pending) {
      tasks.push({
        kind: 'upload_decision',
        id: rejected?.id ?? live[0].id,
        title: rejected
          ? 'Your upload was not the refund decision. Please upload it again'
          : 'Upload your decision letter',
        dueDate: null,
        href: '/account/payout/decision',
      });
    }

    const signed = [...live].reverse().find((r) => r.status === 'signed');
    let transfer: ClientTransferView | null = null;
    if (signed) {
      transfer = await clientTransferView(
        claim,
        signed,
        gated,
        log.some((l) => l.template === 'E4B' && l.releaseId === signed.id)
      );
      // Completed without an answer: no open task; the page still takes one.
      if (
        transfer.stage === 'sent' &&
        !signed.receiptStatus &&
        !signed.completedAt
      ) {
        tasks.push({
          kind: 'confirm_receipt',
          id: signed.id,
          title: 'Let us know when your payout arrives',
          dueDate: transfer.expectedArrival,
          href: '/account/payout/receipt',
        });
      }
    }
    // Settled by a copy published since (the firm's): nothing to check.
    const published = pending
      ? await PayoutFlowService.publishedDecision(claim.id)
      : null;
    const checking =
      pending &&
      !(
        published?.publishedAt &&
        pending.createdAt &&
        published.publishedAt > pending.createdAt
      );
    return {
      tasks,
      decisionRequest: {
        open,
        uploadedAt: checking ? iso(pending.createdAt) : null,
        rejectedAt: rejected ? iso(rejected.updatedAt) : null,
        notReceivedAt: iso(claim.decisionNotReceivedAt),
      },
      transfer,
    };
  }

  /** EM: the client uploads the decision; admin verifies and publishes. */
  static async clientUploadDecision(
    userId: string,
    files: File[],
    claimId: string | null = null
  ): Promise<{ decisionId: string }> {
    const claim = await PayoutFlowService.claimForUser(userId, claimId);
    if (!files.length)
      throw new PayoutFlowError('Please add a scan or photo of the letter.');
    if (files.length > MAX_DECISION_PAGES)
      throw new PayoutFlowError(
        `Please upload at most ${MAX_DECISION_PAGES} files.`
      );
    files.forEach((f) => checkUpload(f));
    if (await PayoutFlowService.pendingClientUpload(claim.id))
      throw new PayoutFlowError(
        'We already have your upload and are checking it.',
        409
      );
    const file =
      files.length === 1 ? files[0] : await mergeToPdf(files, 'decision.pdf');
    const view = await PayoutFlowService.recordDecision(
      claim.id,
      {
        file,
        source: 'client_upload',
        publish: false,
        // The client's copy: OCR still helps admin verify.
        runExtraction: true,
        maxBytes: MAX_DECISION_PAGES * 10 * 1024 * 1024,
      },
      { id: userId }
    );
    await PayoutEmailService.openTask(
      { claim, managerEmail: null },
      {
        task: 'decision_upload',
        key: `decision_upload:${view.id}`,
        releaseId: null,
        urgent: false,
        detail:
          'The client uploaded a copy of the decision. Check it, record who received it and when, verify the notification date and the objection deadline with Vividius and publish it.',
      }
    );
    const { decisionArrived } = await import('../drv-letters/intake');
    await decisionArrived(view.id, userId);
    return { decisionId: view.id };
  }

  /** EM: "I have not received it" — admin obtains a copy. */
  static async clientDecisionNotReceived(
    userId: string,
    claimId: string | null = null
  ): Promise<void> {
    const claim = await PayoutFlowService.claimForUser(userId, claimId);
    if (claim.decisionNotReceivedAt) return;
    await updateClaim(claim.id, { decisionNotReceivedAt: new Date() });
    await PayoutFlowService.audit(
      { id: userId },
      'payout_decision_not_received',
      claim.id,
      {}
    );
    await PayoutEmailService.openTask(
      { claim, managerEmail: null },
      {
        task: 'missing_decision',
        key: `decision_not_received:${claim.id}`,
        releaseId: null,
        urgent: false,
        detail:
          'The client says the decision has not arrived. Obtain a copy through the law firm or the issuing institution.',
      }
    );
  }

  /** E5: receipt confirmed, or reported missing (opens an investigation). */
  static async clientReceipt(
    userId: string,
    releaseId: string,
    status: 'confirmed' | 'not_received',
    report: { problem?: ProblemKind; note?: string | null } = {}
  ): Promise<void> {
    const claim = await PayoutFlowService.claimOfItem(
      userId,
      payoutReleases,
      releaseId
    );
    await this.applyReceipt(claim, releaseId, status, {
      actor: { id: userId },
      by: 'client',
      source: 'account',
      ...report,
    });
  }

  /**
   * v1.6 §7 and H02: customer service records what the client said by
   * e-mail or phone — "Record receipt" or "Mark as not received" — from
   * Open or History. Only an explicit confirmation completes the payout.
   */
  static async staffReceipt(
    claimId: string,
    releaseId: string,
    status: 'confirmed' | 'not_received',
    input: {
      source?: ReceiptSource;
      problem?: ProblemKind;
      note?: string | null;
    },
    actor: Actor
  ): Promise<void> {
    const { claim } = await this.gatedRelease(claimId, releaseId);
    await this.applyReceipt(claim, releaseId, status, {
      actor,
      by: 'staff',
      source: input.source ?? 'email',
      problem: input.problem,
      note: input.note,
    });
  }

  /** "Log update" / "Trace requested" on an open investigation. */
  static async logFollowUp(
    claimId: string,
    releaseId: string,
    input: {
      note?: string | null;
      traceRequested?: boolean;
      nextFollowUpOn?: string | null;
      owner?: string | null;
    },
    actor: Actor
  ): Promise<void> {
    await this.gatedRelease(claimId, releaseId);
    await PayoutMissingService.logUpdate(claimId, releaseId, {
      ...input,
      actorId: actor.id,
    });
    await PayoutFlowService.audit(actor, 'payout_follow_up_logged', claimId, {
      releaseId,
      traceRequested: !!input.traceRequested,
      nextFollowUpOn: input.nextFollowUpOn ?? null,
    });
  }

  private static async applyReceipt(
    claim: ClaimRow,
    releaseId: string,
    status: 'confirmed' | 'not_received',
    ctx: {
      actor: Actor;
      by: 'client' | 'staff';
      source: ReceiptSource;
      problem?: ProblemKind;
      note?: string | null;
    }
  ): Promise<void> {
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claim.id),
          eq(payoutReleases.status, 'signed')
        )
      )
      .limit(1);
    if (!r) throw new PayoutFlowError('Payout not found', 404);
    // Once: a second report joins the open investigation. It moves no money
    // and changes no status.
    if (r.receiptStatus === status) {
      if (status === 'not_received' && readinessGated(claim))
        await PayoutMissingService.reportedAgain(claim.id, r.id, {
          by: ctx.by,
          problem: ctx.problem,
          note: ctx.note,
          actorId: ctx.by === 'staff' ? ctx.actor.id : null,
        });
      return;
    }
    if (readinessGated(claim) && !(await this.isDispatched(r)))
      throw new PayoutFlowError(
        ctx.by === 'client'
          ? 'Your transfer has not been sent yet.'
          : 'The transfer to the client is not recorded as sent yet.',
        409
      );
    const [changed] = await db
      .update(payoutReleases)
      .set({
        receiptStatus: status,
        receiptStatusAt: new Date(),
        // Any earlier delay is over; a missing payment needs a new date.
        delayReason: null,
        delayUpdateBy: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payoutReleases.id, r.id),
          sql`${payoutReleases.receiptStatus} is distinct from ${status}`
        )
      )
      .returning({ id: payoutReleases.id });
    // The same report at the same moment: one investigation.
    if (!changed) return;
    await PayoutFlowService.audit(
      ctx.actor,
      status === 'confirmed'
        ? 'payout_receipt_confirmed'
        : 'payout_not_received',
      claim.id,
      {
        releaseId,
        by: ctx.by,
        ...(status === 'confirmed'
          ? { source: ctx.source }
          : { problem: ctx.problem ?? 'not_received' }),
      }
    );
    if (readinessGated(claim)) {
      if (status === 'confirmed')
        await PayoutCompletionService.receiptConfirmed(r.id, {
          by: ctx.by,
          source: ctx.source,
          actorId: ctx.actor.id,
        });
      if (status === 'confirmed')
        await PayoutMissingService.closed(claim.id, r.id, {
          source: ctx.source,
          note: ctx.note,
          actorId: ctx.by === 'staff' ? ctx.actor.id : null,
        });
      else
        await PayoutMissingService.opened(claim.id, r.id, {
          by: ctx.by,
          problem: ctx.problem,
          note: ctx.note,
          actorId: ctx.by === 'staff' ? ctx.actor.id : null,
        });
    }
    if (status === 'confirmed')
      await this.resolveTasksByKind(claim.id, ['payment_not_received'], null);
    await PayoutEmailService.run(claim.id);
  }

  static async clientReceiptUrl(
    userId: string,
    releaseId: string,
    part = 1,
    kind: 'summary' | 'proof' = 'summary'
  ): Promise<string | null> {
    const claim = await PayoutFlowService.claimOfItem(
      userId,
      payoutReleases,
      releaseId
    );
    const [r] = await db
      .select({ docId: payoutReleases.onwardReceiptDocumentId })
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claim.id)
        )
      )
      .limit(1);
    if (!r) return null;
    let docId = r.docId;
    if (readinessGated(claim)) {
      // v1.6: the platform's payment summary, once saved.
      if (part === 1 && kind === 'summary') {
        const url = await PayoutSummaryService.clientUrl(
          claim.id,
          claim.userId,
          releaseId
        );
        if (url) return url;
      }
      // Evidence is private until staff published it. A receipt of the
      // 30 Oct flow stays available if the client was sent it.
      const row = (
        await PayoutConfirmationService.forReleases([releaseId])
      ).find(
        (c) => c.part === part && c.publishedAt && (kind !== 'proof' || c.proof)
      );
      const shared =
        !row &&
        (await PayoutEmailService.log(claim.id)).some(
          (l) => l.template === 'E4B' && l.releaseId === releaseId
        );
      docId = row?.documentId ?? (shared ? r.docId : null);
    }
    if (!docId) return null;
    // From here on it is the bank's own document, whatever was asked for:
    // it can show the full account number.
    if (currentCustomerView())
      throw new PayoutFlowError(
        BANK_DETAILS_ONLY.error,
        403,
        BANK_DETAILS_ONLY.code
      );
    const [doc] = await db
      .select({ s3Key: documents.s3Key })
      .from(documents)
      .where(and(eq(documents.id, docId), eq(documents.userId, claim.userId)))
      .limit(1);
    return doc ? getPresignedUrl(doc.s3Key, 900) : null;
  }

  // ---------------- admin ----------------

  static async setPayoutHold(
    claimId: string,
    reason: string | null,
    actor: Actor
  ): Promise<void> {
    const text = reason?.trim() || null;
    await db.transaction(async (tx) => {
      // Locked: a "sent" report of the firm comes before or after.
      await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (!text) {
        const releases = await tx
          .select({ id: payoutReleases.id })
          .from(payoutReleases)
          .where(eq(payoutReleases.claimId, claimId));
        const said = await openTransferReports(
          releases.map((r) => r.id),
          tx
        );
        if (said.length)
          throw new PayoutFlowError(REPORT_OPEN, 409, 'transfer_reported');
      }
      const [saved] = await tx
        .update(claimsTable)
        .set({
          payoutHoldReason: text,
          payoutHoldAt: text ? new Date() : null,
          payoutHoldBy: text ? actor.id : null,
          updatedAt: new Date(),
        })
        .where(eq(claimsTable.id, claimId))
        .returning({ id: claimsTable.id });
      if (!saved) throw new PayoutFlowError('Claim not found', 404);
    });
    await PayoutFlowService.audit(
      actor,
      text ? 'payout_hold_set' : 'payout_hold_cleared',
      claimId,
      { reason: text }
    );
    // A release signed while the hold was set got no transfer lines
    // (PayoutQueueService.onReleased skips held claims); queue it now, as
    // clearReview does, so the firm sees it and E3 can go out.
    if (!text) {
      const signed = await db
        .select({ id: payoutReleases.id })
        .from(payoutReleases)
        .where(
          and(
            eq(payoutReleases.claimId, claimId),
            eq(payoutReleases.status, 'signed')
          )
        );
      if (signed.length) {
        const { PayoutQueueService } = await import('../payout-queue');
        for (const r of signed) {
          try {
            await PayoutQueueService.onReleased(r.id);
          } catch (error) {
            logger.error('Payout: queueing after hold cleared failed', {
              claimId,
              releaseId: r.id,
              ...toErrorMeta(error),
            });
          }
        }
      }
    }
    await PayoutEmailService.run(claimId);
  }

  /**
   * Client travelling, ill or otherwise unavailable: routine payout
   * reminders pause until the next-contact date. Deadline alerts and
   * payment confirmations continue.
   */
  static async setContactPause(
    claimId: string,
    input: { reason: string; nextContactDate: IsoDate | null } | null,
    actor: Actor
  ): Promise<void> {
    if (input) {
      if (!input.reason.trim())
        throw new PayoutFlowError('Enter why contact is paused');
      if (input.nextContactDate && !isIsoDate(input.nextContactDate))
        throw new PayoutFlowError('Invalid next contact date');
    }
    await updateClaim(claimId, {
      contactPauseReason: input ? input.reason.trim() : null,
      contactPausedAt: input ? new Date() : null,
      nextContactDate: input?.nextContactDate ?? null,
    });
    await PayoutFlowService.audit(
      actor,
      input ? 'payout_contact_paused' : 'payout_contact_resumed',
      claimId,
      input ?? {}
    );
    await PayoutEmailService.run(claimId);
  }

  /** The decision went to the client directly: EM goes at once. */
  static async setDecisionDirectToClient(
    claimId: string,
    direct: boolean,
    actor: Actor
  ): Promise<void> {
    await updateClaim(claimId, {
      decisionDirectToClientAt: direct ? new Date() : null,
    });
    await PayoutFlowService.audit(
      actor,
      'payout_decision_direct_to_client',
      claimId,
      { direct }
    );
    await PayoutEmailService.run(claimId);
  }

  private static async signedRelease(
    claimId: string,
    releaseId: string
  ): Promise<ReleaseRow> {
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claimId)
        )
      )
      .limit(1);
    if (!r) throw new PayoutFlowError('Release not found', 404);
    if (r.status !== 'signed')
      throw new PayoutFlowError('The payout is not authorised yet', 409);
    return r;
  }

  /** Nothing is sent, so nothing is recorded, while a withdrawal is open. */
  private static async refuseWithdrawn(
    claimId: string,
    releaseId: string,
    exec: Pick<typeof db, 'select'> = db
  ): Promise<void> {
    if (await withdrawalStops(claimId, releaseId, exec))
      throw new PayoutFlowError(
        'The client has withdrawn from the contract. Nothing may be sent, and no payment is recorded, until the withdrawal is settled.',
        409,
        'claim_withdrawn'
      );
  }

  /**
   * Route B: the TransferMate onward payment. E4B goes once the amount,
   * currency, date, expected arrival and the client's receipt are all
   * recorded. Before payment is recorded as sent these can be corrected;
   * afterwards only through admin with an audit trail.
   */
  static async recordOnwardTransfer(
    claimId: string,
    releaseId: string,
    input: {
      amount?: number | null;
      currency?: string | null;
      transferDate?: IsoDate | null;
      expectedArrival?: IsoDate | null;
      receipt?: File | null;
      /** A manager records what had left before the hold (bank-change.ts). */
      duringHold?: boolean;
      /**
       * From the SummitFX portal: its own checks and record, in the same
       * transaction (services/summitfx-portal).
       */
      portal?: (tx: any) => Promise<void>;
      /**
       * Set by the route for a manager only. A dispatch SummitFX confirmed
       * is corrected with it and a reason, or not at all.
       */
      correction?: { reason: string | null };
    },
    actor: Actor
  ): Promise<ReleaseRow> {
    const r = await this.signedRelease(claimId, releaseId);
    if (r.route !== 'B')
      throw new PayoutFlowError(
        'Only TransferMate payouts have an onward transfer',
        409
      );
    const claim = await PayoutFlowService.getClaim(claimId);
    const gated = readinessGated(claim);
    if (gated && input.receipt)
      throw new PayoutFlowError(
        'Upload the evidence as a payment confirmation; it stays private until you publish it.'
      );
    // Before a receipt is stored; GPR checks again on the locked row.
    if (!gated && !r.onwardTransferDate)
      await this.refuseWithdrawn(claimId, r.id);
    const set: Partial<typeof payoutReleases.$inferInsert> = {
      onwardRecordedAt: new Date(),
      onwardRecordedBy: actor.id,
      updatedAt: new Date(),
    };
    if (input.amount !== undefined && input.amount !== null) {
      if (!(input.amount > 0))
        throw new PayoutFlowError('Enter the amount sent');
      set.onwardAmount = input.amount.toFixed(2);
    }
    if (input.currency) {
      const c = normaliseCurrency(input.currency);
      if (!/^[A-Z]{3}$/.test(c)) throw new PayoutFlowError('Invalid currency');
      set.onwardCurrency = c;
    }
    for (const [k, v] of [
      ['transfer date', input.transferDate],
      ['expected arrival', input.expectedArrival],
    ] as const)
      if (v && !isIsoDate(v)) throw new PayoutFlowError(`Invalid ${k}`);
    if (input.transferDate) set.onwardTransferDate = input.transferDate;
    if (input.expectedArrival) set.expectedArrivalDate = input.expectedArrival;
    if (input.receipt) {
      checkUpload(input.receipt);
      set.onwardReceiptDocumentId = await PayoutFlowService.storeFile(
        claim,
        'transfermate',
        {
          name: input.receipt.name,
          type: input.receipt.type,
          bytes: Buffer.from(await input.receipt.arrayBuffer()),
        },
        'transfer_receipt',
        'transfer_receipt'
      );
    }
    if (gated) {
      // The date tells the client the money is on its way: all or nothing.
      const next = { ...r, ...set };
      if (
        !next.onwardAmount ||
        !next.onwardCurrency ||
        !next.onwardTransferDate
      )
        throw new PayoutFlowError(
          'Enter the amount, the currency and the transfer date'
        );
      if (next.onwardTransferDate > todayBerlin())
        throw new PayoutFlowError('The transfer date is in the future');
    }
    // While the portal is on, its dispatch is the only source.
    const portalOnly =
      gated &&
      !input.portal &&
      !input.duringHold &&
      (await OpsSettingsService.summitFxPortal({ fresh: true })).enabled;
    const row: ReleaseRow = await db.transaction(async (tx: any) => {
      if (gated) {
        // Exclusive first: two of these at once must not both hold a share.
        const [locked] = await tx
          .select({
            onwardOn: payoutReleases.onwardTransferDate,
            amount: payoutReleases.onwardAmount,
            currency: payoutReleases.onwardCurrency,
            expectedArrival: payoutReleases.expectedArrivalDate,
          })
          .from(payoutReleases)
          .where(eq(payoutReleases.id, r.id))
          .for('update');
        const state = await lockForTransfer(tx, r.id);
        if (!state.signed || state.instructionVersion !== r.instructionVersion)
          throw new PayoutFlowError(
            'The payment instruction has changed meanwhile; reload',
            409,
            'instruction_changed'
          );
        // Correcting a payment that is already recorded stays possible. The
        // locked row decides: a return may have taken the record away since.
        if (state.held && !input.duringHold && !locked.onwardOn)
          throw new PayoutFlowError(
            'This payout is on hold. Nothing may be sent; if the payment had already gone out, a manager records it on the hold.',
            409,
            'payout_hold'
          );
        // The portal has its own check and words for this.
        if (!input.portal && !input.duringHold && !locked.onwardOn)
          await this.refuseWithdrawn(claimId, r.id, tx);
        if (portalOnly && !locked.onwardOn)
          throw new PayoutFlowError(
            'SummitFX confirms this payment in the payment portal. It is not recorded here.',
            409,
            'portal_only'
          );
        // The portal checks both itself (summitfx-portal, dispatchProblem).
        if (!input.portal && !input.duringHold)
          await assertDispatchAllowed(
            tx,
            { id: r.id, account: state.account },
            locked,
            set.onwardCurrency ?? null
          );
        if (
          !input.portal &&
          locked.onwardOn &&
          (await confirmedDispatches(tx, [r.id])).has(r.id)
        ) {
          const reason = input.correction?.reason?.trim();
          if (!input.correction)
            throw new PayoutFlowError(
              'SummitFX confirmed this payment. Only a manager can correct it, with a reason.',
              403,
              'dispatch_confirmed'
            );
          if (!reason)
            throw new PayoutFlowError(
              'Give the reason for correcting what SummitFX confirmed',
              400,
              'reason_required'
            );
          const before = {
            amount: locked.amount,
            currency: locked.currency,
            transferDate: locked.onwardOn,
            expectedArrival: locked.expectedArrival,
          };
          await PayoutFlowService.audit(
            actor,
            'summitfx_dispatch_corrected',
            claimId,
            {
              releaseId,
              reason,
              before,
              after: {
                amount: set.onwardAmount ?? before.amount,
                currency: set.onwardCurrency ?? before.currency,
                transferDate: set.onwardTransferDate ?? before.transferDate,
                expectedArrival:
                  set.expectedArrivalDate ?? before.expectedArrival,
              },
            },
            tx
          );
        }
        await input.portal?.(tx);
      }
      const [updated] = await tx
        .update(payoutReleases)
        .set(set)
        .where(eq(payoutReleases.id, r.id))
        .returning();
      return updated;
    });
    await PayoutFlowService.audit(
      actor,
      'payout_onward_transfer_recorded',
      claimId,
      {
        releaseId,
        amount: set.onwardAmount,
        currency: set.onwardCurrency,
        transferDate: set.onwardTransferDate,
        expectedArrival: set.expectedArrivalDate,
        receiptDocumentId: set.onwardReceiptDocumentId,
      }
    );
    if (
      row.onwardAmount &&
      row.onwardCurrency &&
      row.onwardTransferDate &&
      (gated || (row.expectedArrivalDate && row.onwardReceiptDocumentId))
    )
      await this.resolveTasksByKind(
        claimId,
        ['transfer_record_incomplete', 'email_fields_missing'],
        actor.id
      );
    if (gated && !r.onwardTransferDate)
      await PayoutConfirmationService.onClientTransferSent(releaseId);
    if (gated) {
      // v1.6 §1: the onward payment is the dispatch; the platform saves the
      // Exchange & Payment Summary. Changed figures replace it.
      const changed =
        !!r.onwardTransferDate &&
        (r.onwardAmount !== row.onwardAmount ||
          r.onwardCurrency !== row.onwardCurrency ||
          r.onwardTransferDate !== row.onwardTransferDate ||
          r.expectedArrivalDate !== row.expectedArrivalDate);
      try {
        if (changed)
          await PayoutSummaryService.replace(
            releaseId,
            'Onward transfer details changed',
            { id: actor.id }
          );
        else
          await PayoutSummaryService.onDispatched(releaseId, { id: actor.id });
      } catch (error) {
        logger.error('[Escrow] payment summary failed', toErrorMeta(error));
      }
    }
    await PayoutEmailService.run(claimId);
    return row;
  }

  /** Direct payment: admin-entered expected arrival (schedules E5). */
  static async setExpectedArrival(
    claimId: string,
    releaseId: string,
    date: IsoDate | null,
    actor: Actor
  ): Promise<void> {
    if (date && !isIsoDate(date)) throw new PayoutFlowError('Invalid date');
    const r = await this.signedRelease(claimId, releaseId);
    if (r.onwardTransferDate && (await confirmedDispatches(db, [r.id])).size)
      throw new PayoutFlowError(
        'SummitFX confirmed this payment. A manager corrects the arrival date together with the payment details.',
        409,
        'dispatch_confirmed'
      );
    await db
      .update(payoutReleases)
      .set({ expectedArrivalDate: date, updatedAt: new Date() })
      .where(eq(payoutReleases.id, r.id));
    await PayoutFlowService.audit(
      actor,
      'payout_expected_arrival_set',
      claimId,
      {
        releaseId,
        date,
      }
    );
    await PayoutEmailService.run(claimId);
  }

  // ---------------- GPR: delay and confirmations (spec v1.5) ----------------

  private static async isDispatched(r: ReleaseRow): Promise<boolean> {
    if (r.route === 'B') return !!r.onwardTransferDate;
    return !!(await PayoutConfirmationService.transferOf(r.id))?.completedOn;
  }

  private static async gatedRelease(
    claimId: string,
    releaseId: string
  ): Promise<{ claim: ClaimRow; r: ReleaseRow }> {
    const claim = await PayoutFlowService.getClaim(claimId);
    if (!readinessGated(claim))
      throw new PayoutFlowError(
        'This applies to Germany Pension Refund payouts only',
        409
      );
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claimId)
        )
      )
      .limit(1);
    if (!r || r.status === 'cancelled')
      throw new PayoutFlowError('Payout not found', 404);
    return { claim, r };
  }

  /**
   * Tells the client why the payout takes longer and when the next update
   * comes. Before the signature it replaces the estimate on the screens;
   * afterwards the client also gets the delay e-mail, once per date.
   */
  static async setDelay(
    claimId: string,
    releaseId: string,
    input: { reason: string; updateBy: IsoDate } | null,
    actor: Actor
  ): Promise<void> {
    const { r } = await this.gatedRelease(claimId, releaseId);
    let reason: string | null = null;
    if (input) {
      reason = input.reason.replace(/\s+/g, ' ').trim();
      if (!reason)
        throw new PayoutFlowError('Enter the reason the client will read');
      if (!/[.!?]$/.test(reason)) reason += '.';
      if (reason.length > 300)
        throw new PayoutFlowError('Keep the reason under 300 characters');
      if (!isIsoDate(input.updateBy)) throw new PayoutFlowError('Invalid date');
      if (input.updateBy <= todayBerlin())
        throw new PayoutFlowError(
          'The next update must be after today, on a day you can keep'
        );
      if (r.receiptStatus !== 'not_received' && (await this.isDispatched(r)))
        throw new PayoutFlowError('This payout has already been sent', 409);
    }
    await db
      .update(payoutReleases)
      .set({
        delayReason: reason,
        delayUpdateBy: input?.updateBy ?? null,
        delaySetAt: new Date(),
        delaySetBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(payoutReleases.id, r.id));
    await PayoutFlowService.audit(actor, 'payout_delay_set', claimId, {
      releaseId,
      reason,
      updateBy: input?.updateBy ?? null,
    });
    await PayoutEmailService.run(claimId);
  }

  /**
   * v1.6 §3: create the payment summary again after a failure, or replace
   * a wrong one (the old version is withdrawn and kept). The planner
   * e-mails the client only if it has not done so yet.
   */
  static async createSummary(
    claimId: string,
    releaseId: string,
    reason: string | null,
    actor: Actor
  ): Promise<void> {
    const { r } = await this.gatedRelease(claimId, releaseId);
    if (r.status !== 'signed')
      throw new PayoutFlowError(
        'The client has not authorised this payout',
        409
      );
    const row = reason?.trim()
      ? await PayoutSummaryService.replace(r.id, reason.trim(), actor)
      : await PayoutSummaryService.onDispatched(r.id, actor);
    if (!row)
      throw new PayoutFlowError(
        'The transfer to the client is not recorded as sent yet.',
        409
      );
    if (row.status === 'pending')
      throw new PayoutFlowError(
        'The summary is being created at the moment. If it is not there in ten minutes, create it again.',
        409,
        'summary_pending'
      );
    if (row.status === 'failed')
      throw new PayoutFlowError(
        `The summary could not be created: ${row.error ?? 'unknown error'}`,
        409
      );
    await PayoutEmailService.run(claimId);
  }

  /** Wrong summary: the client loses access at once; the file is kept. */
  static async withdrawSummary(
    claimId: string,
    releaseId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    const { r } = await this.gatedRelease(claimId, releaseId);
    if (!reason.trim()) throw new PayoutFlowError('Enter a reason');
    const n = await PayoutSummaryService.withdraw(r.id, reason.trim(), actor);
    if (!n) throw new PayoutFlowError('No summary to withdraw', 404);
  }

  /** Stores the evidence of a transfer; the client does not see it yet. */
  static async addConfirmation(
    claimId: string,
    releaseId: string,
    input: Parameters<typeof parseConfirmation>[0] & {
      part: number;
      file: File | null;
    },
    actor: Actor
  ): Promise<string> {
    const { claim, r } = await this.gatedRelease(claimId, releaseId);
    if (r.status !== 'signed')
      throw new PayoutFlowError(
        'The client has not authorised this payout',
        409
      );
    const transfer = await PayoutConfirmationService.transferOf(r.id);
    if (
      !Number.isInteger(input.part) ||
      input.part < 1 ||
      input.part > partsToConfirm(r, transfer)
    )
      throw new PayoutFlowError('Choose which transfer this confirms');
    const parsed = parseConfirmation(input, r.route === 'B');
    if (!parsed.ok) throw new PayoutFlowError(parsed.error);
    if (!input.file) throw new PayoutFlowError('Add the confirmation document');
    checkUpload(input.file);
    const current = await PayoutConfirmationService.forReleases([r.id]);
    if (current.some((c) => c.part === input.part && c.publishedAt))
      throw new PayoutFlowError(
        'A confirmation is already published for this transfer. Withdraw it first.',
        409
      );
    const bytes = Buffer.from(await input.file.arrayBuffer());
    // No claim-document role: the claim's document list is the client's too.
    const documentId = await PayoutFlowService.storeFile(
      claim,
      'confirmation',
      { name: input.file.name, type: input.file.type, bytes },
      PAYMENT_CONFIRMATION_DOCUMENT,
      null
    );
    const row = await PayoutConfirmationService.add(
      r.id,
      { ...parsed.value, part: input.part, documentId, bytes },
      actor.id
    );
    await PayoutFlowService.audit(
      actor,
      'payout_confirmation_uploaded',
      claimId,
      { releaseId, confirmationId: row.id, part: row.part, documentId }
    );
    return row.id;
  }

  /** "Publish & notify client": only evidence that matches the record. */
  static async publishConfirmation(
    claimId: string,
    releaseId: string,
    confirmationId: string,
    actor: Actor
  ): Promise<void> {
    const { r } = await this.gatedRelease(claimId, releaseId);
    const row = (await PayoutConfirmationService.forReleases([r.id])).find(
      (c) => c.id === confirmationId
    );
    if (!row) throw new PayoutFlowError('Confirmation not found', 404);
    if (row.publishedAt) return;
    const problems = await PayoutConfirmationService.problems(
      row,
      r,
      await PayoutConfirmationService.transferOf(r.id)
    );
    if (problems.length)
      throw new PayoutFlowError(problems.join(' '), 409, 'mismatch');
    // v1.6 §7: next to a saved summary, published evidence is a separate
    // proof of payment (in an investigation); the client is e-mailed once.
    const proof = (await PayoutSummaryService.live([r.id])).some(
      (x) => x.status === 'ready'
    );
    if (
      !(await PayoutConfirmationService.markPublished(row.id, actor.id, proof))
    )
      return;
    await PayoutFlowService.audit(
      actor,
      proof ? 'payout_proof_published' : 'payout_confirmation_published',
      claimId,
      { releaseId, confirmationId, part: row.part }
    );
    await PayoutEmailService.run(claimId);
  }

  static async withdrawConfirmation(
    claimId: string,
    releaseId: string,
    confirmationId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    const { r } = await this.gatedRelease(claimId, releaseId);
    if (!reason.trim()) throw new PayoutFlowError('Enter a reason');
    const n = await PayoutConfirmationService.withdraw(
      r.id,
      { id: confirmationId },
      actor.id
    );
    if (!n) throw new PayoutFlowError('Confirmation not found', 404);
    await PayoutFlowService.audit(
      actor,
      'payout_confirmation_withdrawn',
      claimId,
      { releaseId, confirmationId, reason: reason.trim() }
    );
    await PayoutEmailService.run(claimId);
  }

  /**
   * The payment partner's transfer came back: on hold until a manager
   * authorises a new one (returned-payments.ts).
   */
  static async onwardReturned(
    claimId: string,
    releaseId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    const { r } = await this.gatedRelease(claimId, releaseId);
    if (r.route !== 'B' || !r.onwardTransferDate)
      throw new PayoutFlowError('No onward transfer is recorded', 409);
    const { ReturnedPaymentService } = await import('./returned-payments');
    await ReturnedPaymentService.record(
      claimId,
      releaseId,
      { reason, source: 'staff' },
      actor
    );
  }

  static async resolveTasksByKind(
    claimId: string,
    kinds: PayoutTaskKind[],
    actorId: string | null,
    /** Dedupe keys of alerts that stay open. */
    except: string[] = []
  ): Promise<void> {
    await db
      .update(payoutTasks)
      .set({
        status: 'done',
        resolvedAt: new Date(),
        resolvedBy: actorId,
        resolutionNote: 'Resolved by the recorded outcome',
      })
      .where(
        and(
          eq(payoutTasks.claimId, claimId),
          eq(payoutTasks.status, 'open'),
          inArray(payoutTasks.kind, kinds),
          except.length ? notInArray(payoutTasks.dedupeKey, except) : undefined
        )
      );
    await StaffTaskSources.payoutAlertsChanged(db, claimId);
  }

  /** Admin claim page: escrow controls, e-mails and tasks. */
  static async adminView(claimId: string) {
    const claim = await PayoutFlowService.getClaim(claimId);
    const [emails, taskRows] = await Promise.all([
      PayoutEmailService.log(claimId),
      PayoutEmailService.tasks({ claimId }),
    ]);
    const releases = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId))
      .orderBy(desc(payoutReleases.createdAt));
    const returnsOpen = new Set(
      (
        await db
          .select({ id: payoutReturns.releaseId })
          .from(payoutReturns)
          .where(
            and(
              eq(payoutReturns.claimId, claimId),
              isNull(payoutReturns.closedAt)
            )
          )
      ).map((r) => r.id)
    );
    // Latest Lexware invoice per release (through its funds receipt).
    const invoiceRows = releases.length
      ? await db
          .select({
            id: invoices.id,
            releaseId: fundsReceipts.payoutReleaseId,
            provider: invoices.provider,
            providerId: invoices.providerId,
            createOutcome: invoices.createOutcome,
            status: invoices.status,
            invoiceNumber: invoices.invoiceNumber,
            lastError: invoices.lastError,
            createdAt: invoices.createdAt,
          })
          .from(invoices)
          .innerJoin(
            fundsReceipts,
            eq(invoices.fundsReceiptId, fundsReceipts.id)
          )
          .where(
            and(
              eq(invoices.kind, 'invoice'),
              inArray(
                fundsReceipts.payoutReleaseId,
                releases.map((r) => r.id)
              )
            )
          )
          .orderBy(desc(invoices.createdAt))
      : [];
    const invoiceOf = (releaseId: string) => {
      const row = invoiceRows.find((i) => i.releaseId === releaseId);
      return row
        ? {
            status: row.status,
            invoiceNumber: row.invoiceNumber ?? null,
            error:
              row.status === 'pending' ? invoiceErrorText(row.lastError) : null,
            unconfirmed: invoiceUnconfirmed(row),
          }
        : null;
    };
    // Documents no live release shows: a cancellation Lexware has not
    // confirmed, or the invoice of a cancelled release that is still open.
    const cancelled = new Set(
      releases.filter((r) => r.status === 'cancelled').map((r) => r.id)
    );
    const openDocuments = [
      ...invoiceRows
        .filter(
          (i) =>
            ['pending', 'issued'].includes(i.status) &&
            cancelled.has(i.releaseId ?? '')
        )
        .map((i) => ({ ...i, kind: 'invoice' as const })),
      ...(
        await db
          .select()
          .from(invoices)
          .where(
            and(
              eq(invoices.claimId, claimId),
              eq(invoices.kind, 'cancellation'),
              eq(invoices.status, 'pending')
            )
          )
      ).map((i) => ({ ...i, kind: 'cancellation' as const })),
    ].map((i) => ({
      id: i.id,
      kind: i.kind,
      invoiceNumber: i.invoiceNumber ?? null,
      error: invoiceErrorText(i.lastError),
      unconfirmed: i.status === 'pending' && invoiceUnconfirmed(i),
    }));
    // Spec v1.5: GPR releases wait for the decision to be matched to them.
    const gated = readinessGated(claim);
    const decisions = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claimId),
          isNotNull(payoutDecisions.publishedAt)
        )
      )
      .orderBy(desc(payoutDecisions.createdAt));
    const published = gated ? latestFirst(decisions).at(0) : decisions.at(0);
    const award = gated && published ? awardState(published, releases) : null;
    const awardOf = (d: (typeof decisions)[number]) => {
      const own = gated ? awardState(d, releases) : null;
      return own && own.kind !== 'first'
        ? {
            state: own.kind,
            basis: (d.awardBasis as AwardBasis | null) ?? null,
            priorAwardEur:
              d.priorAwardEur !== null ? Number(d.priorAwardEur) : null,
            suggestedPriorEur: suggestedPriorAward(decisions, releases),
            figures: awardFigures(d),
          }
        : null;
    };
    const unchecked = gated ? await newerUncheckedDecision(claimId) : null;
    // Every file nobody has checked yet, newest first.
    const pending = (await waitingDecisions(claimId)).filter(
      (d) => d.source === 'client_upload' || mustBeChecked(claim)
    );
    const allLines = await db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.claimId, claimId));
    const clientLines = allLines.filter((l) => l.kind === 'client');
    const linesOf = (releaseId: string) =>
      allLines.filter((l) => l.payoutReleaseId === releaseId);
    const { InvoicingService } = await import('../invoicing');
    const typedNumbers = new Map<string, string | null>();
    for (const r of releases)
      typedNumbers.set(r.id, await InvoicingService.handTypedNumber(r.id));
    // Matched, but the claim is rejected or withdrawn: a manager decides.
    const ended = new Map<string, EndedCause[]>();
    for (const r of releases)
      if (r.status === 'open' && r.matchedAt)
        ended.set(r.id, await endedCauses(claim, r.id));
    const invited = await inviteDecisions(claimId);
    const { overridesOfReleases } =
      await import('../statement-import/bookings');
    const overrides = await overridesOfReleases(releases.map((r) => r.id));
    // Who approved a match by hand; 'auto' and 'backfill' are no people.
    const approverIds = releases.flatMap((r) =>
      r.matchedBy && r.matchNote ? [r.matchedBy] : []
    );
    const approvers = new Map(
      approverIds.length
        ? (
            await db
              .select({ id: users.id, email: users.email })
              .from(users)
              .where(inArray(sql`${users.id}::text`, approverIds))
          ).map((u) => [u.id, u.email])
        : []
    );
    const transferOf = (releaseId: string) =>
      clientTransfer(
        clientLines.filter((l) => l.payoutReleaseId === releaseId)
      );
    const withdrawn = await stoppedByWithdrawal(
      releases.filter(
        (r) =>
          r.status === 'open' ||
          (r.status === 'signed' && isUnsent(r, linesOf(r.id)))
      )
    );
    const reported = new Set(
      (await openTransferReports(releases.map((r) => r.id))).map(
        (r) => r.releaseId
      )
    );
    const limit = dailyTransferLimitEur();
    const evidence = await PayoutConfirmationService.forReleases(
      releases.map((r) => r.id)
    );
    const summaries = (
      await Promise.all(releases.map((r) => PayoutSummaryService.history(r.id)))
    ).flat();
    const mailLog = await PayoutEmailService.log(claimId);
    const investigations = await PayoutMissingService.forReleases(
      claimId,
      releases.map((r) => r.id)
    );
    const urlOf = async (documentId: string | null | undefined) => {
      if (!documentId) return null;
      const [doc] = await db
        .select({ s3Key: documents.s3Key })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      return doc ? getPresignedUrl(doc.s3Key, 900) : null;
    };
    const publishedAmount =
      published?.refundAmountEur != null
        ? Number(published.refundAmountEur)
        : null;
    const pendingUploads = await Promise.all(
      pending.map(async (p) => ({
        decisionId: p.id,
        byClient: p.source === 'client_upload',
        uploadedAt: iso(p.createdAt),
        documentUrl: await urlOf(p.documentId),
        rejectionWording:
          (p.extraction as { rejectionWording?: boolean } | null)
            ?.rejectionWording === true,
        // What was recorded with it, for the form.
        receivedAt: p.source === 'client_upload' ? null : p.receivedAt,
        atlaesReceivedAt: dayReceived(p),
        recipient: p.recipient,
        notificationDate: p.notificationDate,
        objectionDeadline: p.deadlineVerifiedAt ? p.objectionDeadline : null,
        decisionDate: p.decisionDate,
        office: p.office,
        refundAmountEur:
          p.refundAmountEur === null ? null : Number(p.refundAmountEur),
        findings: await findingsFor(claim, p, releases),
      }))
    );
    return {
      today: todayBerlin(),
      readinessGated: gated,
      pendingUploads,
      // For an admin app that does not know the list yet.
      pendingUpload: pendingUploads[0] ?? null,
      // DRV: a decision can be recorded from a file of the case.
      decisionFiles: mustBeChecked(claim) ? await caseFiles(claimId) : [],
      // Seen by the manager who completes: awards somebody set to 0.00.
      zeroedAwards: gated ? await zeroedAwardsOf(claimId) : [],
      // Earlier decisions whose money is missing; the latest is below.
      openAwards:
        gated && claim.status === 'processing'
          ? (await missingAwardsOf(claim)).flatMap((m) => {
              const d = decisions.find(
                (x: { id: string }) => x.id === m.decisionId
              );
              return d && d.id !== published?.id
                ? [
                    {
                      decisionId: d.id,
                      decisionDate: d.decisionDate,
                      missingEur: m.missingEur,
                      refundAmountEur:
                        d.refundAmountEur === null
                          ? null
                          : Number(d.refundAmountEur),
                      award: awardOf(d),
                    },
                  ]
                : [];
            })
          : [],
      // The published decision and its verified deadline (editable).
      decision: published
        ? {
            decisionId: published.id,
            // GPR: closed to the client until matched (spec v1.5), and on
            // an ended claim until a manager decided (as getClientState).
            openToClient:
              !gated ||
              releases.some(
                (r) =>
                  r.decisionId === published.id &&
                  releaseOpenToClient(gated, r) &&
                  !ended.get(r.id)?.length
              ),
            endedUndecided: releases.some(
              (r) => r.decisionId === published.id && !!ended.get(r.id)?.length
            ),
            receivedAt: published.receivedAt,
            reviewBy: published.clientReviewBy,
            reviewOutcome: published.reviewOutcome ?? null,
            notificationDate: published.notificationDate ?? null,
            formalDeadline:
              claim.caseType === 'bav_cashout'
                ? null
                : formalDeadline(published, todayBerlin()),
            deadlineVerifiedAt: iso(published.deadlineVerifiedAt),
            documentUrl: await urlOf(published.documentId),
            refundAmountEur: publishedAmount,
            // Further decision on a case already paid out (spec v1.5).
            award: awardOf(published),
            periods: published.periods ?? [],
            // Not 'ok': the client sees no table (spec v1.5, screen 1).
            periodsCheck: checkPeriods(
              published.periods ?? [],
              publishedAmount
            ),
          }
        : null,
      // Client reports on the decision, newest first.
      reports: await DecisionReportService.forAdmin(claimId),
      hold: claim.payoutHoldAt
        ? { reason: claim.payoutHoldReason, at: iso(claim.payoutHoldAt) }
        : null,
      contactPause: claim.contactPausedAt
        ? {
            reason: claim.contactPauseReason,
            at: iso(claim.contactPausedAt),
            nextContactDate: claim.nextContactDate ?? null,
          }
        : null,
      decisionDirectToClientAt: iso(claim.decisionDirectToClientAt),
      decisionNotReceivedAt: iso(claim.decisionNotReceivedAt),
      transfers: await Promise.all(
        releases
          .filter((r) => r.status === 'signed')
          .map(async (r) => ({
            releaseId: r.id,
            route: r.route,
            invitedAt: iso(r.invitedAt),
            signedAt: iso(r.signedAt),
            onwardAmount:
              r.onwardAmount !== null ? Number(r.onwardAmount) : null,
            onwardCurrency: r.onwardCurrency ?? r.account?.currency ?? null,
            onwardTransferDate: r.onwardTransferDate ?? null,
            // Not sent yet, and the client withdrew: nothing to record.
            withdrawalOpen:
              r.route === 'B' &&
              !r.onwardTransferDate &&
              (await withdrawalStops(claimId, r.id)),
            // GPR: no dispatch is recorded before the firm's funding is.
            waitsForFunding:
              gated &&
              r.route === 'B' &&
              !r.onwardTransferDate &&
              !transferOf(r.id)?.completedOn,
            hasReceipt: !!r.onwardReceiptDocumentId,
            expectedArrivalDate: r.expectedArrivalDate ?? null,
            receiptStatus: r.receiptStatus ?? null,
            receiptStatusAt: iso(r.receiptStatusAt),
            completedAt: iso(r.completedAt),
            completionReason: r.completionReason ?? null,
            completion: r.completion ?? null,
            accountEnding: accountEnding(r.account ?? null),
            partsToConfirm: partsToConfirm(r, transferOf(r.id)),
            // Handover v1.6: the platform's summary, every version, and
            // whether the one e-mail went out.
            summaries: await Promise.all(
              summaries
                .filter((x) => x.releaseId === r.id)
                .map(async (x) => ({
                  id: x.id,
                  version: x.version,
                  kind: x.kind,
                  status: x.status,
                  dispatchedOn: x.dispatchedOn,
                  fileName: x.fileName,
                  readyAt: iso(x.readyAt),
                  error: x.error,
                  withdrawnAt: iso(x.withdrawnAt),
                  withdrawnReason: x.withdrawnReason,
                  url: await urlOf(x.documentId),
                }))
            ),
            investigation: investigations.get(r.id) ?? null,
            summaryEmail: (() => {
              const row = mailLog.find(
                (l) =>
                  l.releaseId === r.id &&
                  (l.template === 'E4S' || l.template === 'E4R')
              );
              return row
                ? {
                    template: row.template,
                    status: row.status,
                    at: iso(row.createdAt),
                  }
                : null;
            })(),
            confirmations: await Promise.all(
              evidence
                .filter((c) => c.releaseId === r.id)
                .map(async (c) => ({
                  id: c.id,
                  ...confirmationView(c),
                  publishedAt: iso(c.publishedAt),
                  documentUrl: await urlOf(c.documentId),
                  problems: c.publishedAt
                    ? []
                    : await PayoutConfirmationService.problems(
                        c,
                        r,
                        transferOf(r.id)
                      ),
                }))
            ),
          }))
      ),
      openDocuments,
      // Every live release, for the admin controls that unblock it: the
      // Lexware invoice (its number is needed before the client can sign)
      // and the payout-details review (holds the
      // transfer lines until cleared).
      releases: releases
        .filter((r) => r.status !== 'cancelled')
        .map((r) => ({
          releaseId: r.id,
          status: r.status,
          // Its bank statement was refused and a manager had it booked.
          statementOverride: overrides.get(r.id) ?? null,
          amountReceivedEur: Number(r.amountReceivedEur),
          valueDate: r.valueDate ?? null,
          // Additional refund: what earlier payouts already charged.
          additional: isAdditionalRefund(r)
            ? { priorFees: r.priorFees ?? null }
            : null,
          clientAmountEur: clientDueEur(r),
          invoiceNumber: r.invoiceNumber ?? null,
          typedInvoiceNumber: typedNumbers.get(r.id) ?? null,
          invoiceNeeded: needsInvoice(r),
          invoice: invoiceOf(r.id),
          reviewPending: r.reviewRequired && !r.reviewClearedAt,
          reviewReasons: r.reviewRequired ? (r.reviewReasons ?? []) : [],
          reviewClearedAt: iso(r.reviewClearedAt),
          accountConfirmedAt: iso(r.accountConfirmedAt),
          method: payoutMethodView(claim, r),
          delay: activeDelay(r),
          // An open contract withdrawal stops the payment; false once the
          // client's money and our share are out.
          withdrawalOpen: withdrawn.has(r.id),
          clientPaid: r.status === 'signed' && clientIsPaid(r, linesOf(r.id)),
          // The firm's "sent" on a stopped transfer waits for an answer.
          transferReportOpen: reported.has(r.id),
          priority: r.priorityRequestedAt
            ? { reason: r.priorityReason, at: iso(r.priorityRequestedAt) }
            : null,
          // The law firm's transfer(s) to the client or to the provider.
          transfer: (() => {
            const t = transferOf(r.id);
            return t
              ? {
                  ...t,
                  needsPlan: t.parts.length === 1 && t.total > 2 * limit,
                }
              : null;
          })(),
          readiness: {
            gated,
            matchedAt: rematchPending(r) ? null : iso(r.matchedAt),
            /** A newer decision ended the match: why, for a manager. */
            rematch: gated ? rematchReason(r) : null,
            matchedBy:
              r.matchedBy === 'auto' || r.matchedBy === 'backfill'
                ? r.matchedBy
                : r.matchedBy
                  ? 'staff'
                  : null,
            gap: gated ? readinessGap(published ?? null, r, releases) : null,
            decisionAmountEur: award?.payableEur ?? publishedAmount,
            // The difference that was seen, also after a correction.
            heldReason:
              gated && (isMatchHeld(r) || rematchPending(r))
                ? r.matchHeldReason
                : unchecked && !r.matchedAt
                  ? UNCHECKED_REASON
                  : null,
            // Set while only a manager may match (match-hold.ts).
            managerNote:
              unchecked && !r.matchedAt
                ? UNCHECKED_NOTE
                : gated &&
                    isMatchHeld(r) &&
                    readinessGap(published ?? null, r, releases) === null
                  ? matchHeldNote(r)
                  : null,
            // Matched before it arrived: the client is not invited yet.
            uncheckedSinceMatch:
              r.status === 'open' &&
              !r.invitedAt &&
              arrivedAfterMatch(unchecked, r.matchedAt),
            // Signed: an unchecked newer decision stops nothing, but the
            // manager who lets the payout go on should know of it.
            uncheckedNote:
              unchecked && r.status === 'signed'
                ? uncheckedOnSigned(unchecked)
                : null,
            // Held, and more than one decision: the manager says which one
            // the payment belongs to.
            decisionChoices:
              gated && r.status === 'open' && !r.matchedAt
                ? matchChoices(decisions, releases, r.id).map((d) => ({
                    decisionId: d.id,
                    decisionDate: d.decisionDate ?? null,
                    amountEur:
                      d.refundAmountEur === null
                        ? null
                        : Number(d.refundAmountEur),
                    suggested:
                      d.id === suggestedDecision(decisions, releases, r)?.id,
                  }))
                : [],
            // A newer decision comes first, whatever else is decided here.
            decisionHold: gated ? decisionHoldText(r, unchecked) : null,
            // Why the client is not invited although matched; [] = no such
            // reason, or a manager decided to invite anyway.
            endedCauses: ended.get(r.id) ?? [],
            // Matched by hand, with a reason: who and why.
            approval:
              r.matchedAt && !rematchPending(r) && r.matchedBy && r.matchNote
                ? {
                    by: approvers.get(r.matchedBy) ?? null,
                    reason: r.matchNote,
                  }
                : null,
            inviteDecisions: invited.get(r.id) ?? [],
          },
        })),
      emails: emails.map((e) => ({
        id: e.id,
        template: e.template,
        status: e.status,
        recipient: e.recipient,
        bcc: e.bcc,
        sentAt: iso(e.sentAt),
        templateVersion: e.templateVersion,
      })),
      tasks: taskRows.map(({ task }) => ({
        id: task.id,
        kind: task.kind,
        label: PAYOUT_TASK_LABELS[task.kind as PayoutTaskKind] ?? task.kind,
        urgent: task.urgent,
        // Ends with the missing item, not by hand.
        closesItself:
          gated && (REFUND_TASK_KINDS as readonly string[]).includes(task.kind),
        // Settles money: who may do it, and a note is required.
        managerCapability: taskCapability(
          task.kind,
          !!task.releaseId && returnsOpen.has(task.releaseId)
        ),
        detail: task.detail,
        status: task.status,
        createdAt: iso(task.createdAt),
        resolvedAt: iso(task.resolvedAt),
        resolutionNote: task.resolutionNote,
      })),
    };
  }
}
