/**
 * ATLAES check before the law firm (owner, 15 Dec 2026): a claim on the
 * law-firm route (DRV refund, bAV cash-out, VBL via the firm) is not
 * handed to the firm at submission any more. Ops compare the passport,
 * signatures, the certified A1002 and the other uploads with the data the
 * client entered, then either
 *   - approve it: released to the firm now, or on the earliest filing date
 *     (file_from) when that is later, or
 *   - request a correction: the client gets an e-mail and a task in their
 *     account; their upload (optionally replacing one claim document, e.g.
 *     the A1002) puts the claim back up for the check.
 * Ops can also replace a document themselves; a pack the firm already
 * built is then discarded and rebuilt on its next download.
 *
 * The rules live in claim-review-rules.ts; the release itself in
 * LawFirmService (releaseIfReady / withdrawRelease / resetSubmissionPack).
 */

import { randomUUID } from 'crypto';
import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { db } from '../utils/db';
import { logger } from '../utils/logger';
import { uploadFile } from '../utils/s3';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  REVIEW_STATUS_LABELS,
  resolveCaseType,
  type ClaimReviewStatus,
} from '../drizzle/schema/claims';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { leads } from '../drizzle/schema/leads';
import type { OpenCustomerTask } from '../drizzle/schema/client-updates';
import { claimCase } from './client-updates/case-columns';
import { accountUrl } from './client-updates';
import {
  sendClaimCorrectionRequestEmail,
  sendFileFromConfirmEmail,
  sendOpsClaimAttentionEmail,
} from './email';
import { mailBrandForClaim } from './mail-brand';
import { adminClaimUrl } from './claim-holds';
import { isStopped } from './firm-stop';
import {
  cleanChecklist,
  DOCUMENT_ROLE_LABELS,
  fileFromConfirmDue,
  futureFileFrom,
  isoToday,
  isReplaceableRole,
  releaseBlockMessage,
  replaceableRolesFor,
  reviewChecklistFor,
  type ReleaseBlock,
  type ReplaceableDocumentRole,
  type ReviewChecklistItem,
} from './claim-review-rules';
import { GPR_ELIG_SIGNUP_TYPE } from './leads/gpr-eligibility';
import { isSurvivorClaim } from './survivor-claim';
import { StaffTaskSources } from './staff-tasks/sources';
import { hasEffectiveWithdrawal } from './contract-withdrawal';
import { getOrder, isOrderFirst, missingPapersOf, ORDER_FIRST } from './orders';
import { markOrderPaperStep, startCheckIfComplete } from './order-papers';
import {
  openUncheckedUploads,
  syncUploadTask,
  UNCHECKED_REASON_LABELS,
} from './unchecked-uploads';

const roleLabel = (role: string): string =>
  DOCUMENT_ROLE_LABELS[role as ReplaceableDocumentRole] ?? role;

type ClaimRow = typeof claimsTable.$inferSelect;
type Actor = {
  triggeredBy: 'user' | 'system' | 'admin';
  userId: string | null;
};

const BUTTON_UPLOAD = 'Upload requested documents';
const UPLOAD_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
const OPEN_STATUSES = ['submitted', 'processing'];

export interface ReviewState {
  claimId: string;
  applicable: boolean;
  status: ClaimReviewStatus | null;
  statusLabel: string | null;
  statusAt: Date | null;
  approvedBy: string | null;
  checklist: ReviewChecklistItem[];
  checked: Record<string, true>;
  note: string | null;
  fileFrom: string | null;
  fileFromConfirmSentAt: Date | null;
  /** The correction asked of the client, while open. */
  correction: {
    taskId: string;
    text: string;
    dueDate: string | null;
    documentRole: string | null;
    documentLabel: string | null;
    receivedAt: string | null;
    /** account: GPR upload task; email: the client replies with it. */
    channel: 'account' | 'email';
  } | null;
  release: {
    released: boolean;
    releasedAt: Date | null;
    downloadedAt: Date | null;
    firmSubmittedAt: Date | null;
    /** The firm sees “Versand gesperrt” since then; null: no stop. */
    stoppedAt: Date | null;
    block: ReleaseBlock | null;
    blockMessage: string | null;
  };
  /** A firm pack exists and the firm has not sent it: ops may reset it. */
  canResetPack: boolean;
  /** Surviving-spouse claim: no automatic pack, never released by itself. */
  packByHand: boolean;
  /** The order (services/orders.ts); null for other services. */
  order: { placedAt: Date; earlyStart: boolean | null } | null;
  /** Papers still to come after the order: no check, no release. */
  papersMissing: { role: string; label: string }[];
  /** Uploads staff have to look at before approval and release. */
  uncheckedUploads: {
    documentId: string;
    label: string;
    fileName: string;
    reason: string;
  }[];
  replaceableRoles: { role: ReplaceableDocumentRole; label: string }[];
}

function claimantName(row: Pick<ClaimRow, 'firstName' | 'lastName'>): string {
  return (
    [row.firstName, row.lastName].filter(Boolean).join(' ').trim() ||
    'a claimant'
  );
}

function routeOf(row: ClaimRow): 'law_firm' | 'direct' {
  // Same rule as defaultHandlingRoute: bAV and DRV default to the firm.
  if (row.handlingRoute === 'law_firm' || row.handlingRoute === 'direct')
    return row.handlingRoute;
  const caseType = resolveCaseType(row);
  return caseType === 'bav_cashout' || caseType === 'drv_refund'
    ? 'law_firm'
    : 'direct';
}

/** The claim's open customer task (claims.open_customer_task). */
async function openTaskOf(claimId: string): Promise<OpenCustomerTask | null> {
  const [r] = await db
    .select({ task: claimCase.openCustomerTask })
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .limit(1);
  return (r?.task as OpenCustomerTask | null | undefined) ?? null;
}

function reviewTask(task: OpenCustomerTask | null): OpenCustomerTask | null {
  return task && task.source === 'review' ? task : null;
}

/** Sets or clears the open customer task inside a transaction. */
async function setOpenTask(
  tx: any,
  claimId: string,
  task: OpenCustomerTask | null
): Promise<void> {
  await tx
    .update(claimCase)
    .set({ openCustomerTask: task })
    .where(eq(claimCase.id, claimId));
}

/** The account task page of a customer task. */
function taskUrl(taskId: string): string {
  return `${accountUrl()}/tasks/${encodeURIComponent(taskId)}`;
}

export class ClaimReviewService {
  // ------------------------------------------------------------------ reads

  private static async row(claimId: string): Promise<ClaimRow> {
    const [row] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!row) throw new Error('Claim not found');
    return row;
  }

  private static async record(
    tx: any,
    row: ClaimRow,
    actor: Actor,
    action: string,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    await tx.insert(claimWorkflowStates).values({
      claimId: row.id,
      state: row.workflowState ?? row.status ?? 'submitted',
      previousState: row.workflowState ?? row.status ?? 'submitted',
      triggeredBy: actor.triggeredBy,
      metadata: { action, ...details },
    });
    await tx.insert(auditLogs).values({
      userId: actor.userId,
      action: `claim_${action}`,
      resource: 'claim',
      resourceId: row.id,
      details,
    });
  }

  static async getState(claimId: string): Promise<ReviewState> {
    const row = await this.row(claimId);
    const caseType = resolveCaseType(row);
    const survivor = isSurvivorClaim(row);
    const { gateInputOf, releaseBlockOf } = await import('./law-firm');
    const gate = gateInputOf(row);
    const block = await releaseBlockOf(row);
    const task = reviewTask(await openTaskOf(claimId));
    let approvedBy: string | null = null;
    if (row.reviewApprovedBy) {
      const [u] = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, row.reviewApprovedBy))
        .limit(1);
      approvedBy = u?.email ?? null;
    }
    const status = (row.reviewStatus ?? null) as ClaimReviewStatus | null;
    const order = caseType === 'drv_refund' ? await getOrder(claimId) : null;
    const uploads = await openUncheckedUploads(row);
    return {
      claimId: row.id,
      applicable: routeOf(row) === 'law_firm' && row.status !== 'draft',
      status,
      statusLabel: status ? REVIEW_STATUS_LABELS[status] : null,
      statusAt: row.reviewStatusAt ?? null,
      approvedBy,
      checklist: reviewChecklistFor(caseType, survivor),
      checked: cleanChecklist(caseType, row.reviewChecklist, survivor),
      note: row.reviewNote ?? null,
      fileFrom: row.fileFrom ?? null,
      fileFromConfirmSentAt: row.fileFromConfirmSentAt ?? null,
      correction: task
        ? {
            taskId: task.id,
            text: task.text,
            dueDate: task.dueDate,
            documentRole: task.documentRole ?? null,
            documentLabel: isReplaceableRole(task.documentRole, survivor)
              ? DOCUMENT_ROLE_LABELS[task.documentRole]
              : null,
            receivedAt: task.documentsReceivedAt ?? null,
            channel: mailBrandForClaim(row) === 'gpr' ? 'account' : 'email',
          }
        : null,
      release: {
        released: !!row.lawFirmReleasedAt,
        releasedAt: row.lawFirmReleasedAt ?? null,
        downloadedAt: row.lawFirmDownloadedAt ?? null,
        firmSubmittedAt: row.lawFirmSubmittedAt ?? null,
        stoppedAt: isStopped(row) ? row.lawFirmStoppedAt : null,
        block,
        blockMessage: block ? releaseBlockMessage(block, gate) : null,
      },
      canResetPack: !!row.submissionPackS3Key && !row.lawFirmSubmittedAt,
      packByHand: survivor,
      order: order
        ? { placedAt: order.placedAt, earlyStart: order.earlyStart }
        : null,
      papersMissing: (row.status === 'draft'
        ? []
        : await missingPapersOf(row)
      ).map((role) => ({ role, label: roleLabel(role) })),
      uncheckedUploads: uploads.map((u) => ({
        documentId: u.documentId,
        label: roleLabel(u.role),
        fileName: u.fileName,
        reason: UNCHECKED_REASON_LABELS[u.reason],
      })),
      replaceableRoles: replaceableRolesFor(survivor).map((role) => ({
        role,
        label: DOCUMENT_ROLE_LABELS[role],
      })),
    };
  }

  // ------------------------------------------------------------ the check

  /**
   * Puts a submitted law-firm claim up for the check (status 'pending')
   * when it has none yet, and tells ops. For a DRV refund the earliest
   * filing date is taken from the eligibility check the client attested
   * to (gpr-elig-signup lead, PROCEED_FROM_DATE) unless one is set.
   *
   * An order whose certified A1002 is still to come (services/orders.ts)
   * only gets its filing date: there is nothing to check yet, so no task
   * and no mail. startWhenComplete starts the check with the upload.
   */
  static async startReview(claimId: string, actor: Actor): Promise<void> {
    const row = await this.row(claimId);
    if (row.reviewStatus) return;
    const fileFrom =
      row.fileFrom ??
      (resolveCaseType(row) === 'drv_refund'
        ? await this.fileFromLead(row.userId)
        : null);
    const now = new Date();
    if ((await missingPapersOf(row)).length > 0) {
      if (fileFrom && !row.fileFrom)
        await db
          .update(claimsTable)
          .set({ fileFrom, updatedAt: now })
          .where(
            and(eq(claimsTable.id, claimId), isNull(claimsTable.fileFrom))
          );
      return;
    }
    const updated = await db.transaction(async (tx: any) => {
      const [u] = await tx
        .update(claimsTable)
        .set({
          reviewStatus: 'pending',
          reviewStatusAt: now,
          ...(fileFrom && !row.fileFrom ? { fileFrom } : {}),
          updatedAt: now,
        })
        .where(
          and(eq(claimsTable.id, claimId), isNull(claimsTable.reviewStatus))
        )
        .returning({ id: claimsTable.id });
      if (!u) return false;
      await this.record(tx, row, actor, 'review_pending', {
        fileFrom: fileFrom ?? null,
      });
      await StaffTaskSources.reviewStarted(
        tx,
        claimId,
        actor.triggeredBy === 'admin' ? actor.userId : null
      );
      return true;
    });
    if (!updated) return;
    await sendOpsClaimAttentionEmail({
      subject: `Check before the law firm: ${claimantName(row)} (claim ${claimId.slice(0, 8)})`,
      summary: 'A submitted claim is waiting for the ATLAES check',
      detailLines: [
        'Compare the passport, signatures and uploads with the data the client entered, then approve the claim or ask the client for a correction. The law firm only sees it after approval.',
        ...(fileFrom
          ? [
              `Earliest filing date: ${fileFrom}. An approved claim goes to the firm on that day.`,
            ]
          : []),
      ],
      claimUrl: adminClaimUrl(claimId),
      brand: mailBrandForClaim(row),
    }).catch(() => false);
  }

  /**
   * The papers of an ordered claim may be complete now: starts the check,
   * or opens the staff task of one that was waiting for them. No-op while
   * something is missing and for claims that need no check.
   */
  static async startWhenComplete(claimId: string, actor: Actor): Promise<void> {
    const row = await this.row(claimId);
    if (
      !isOrderFirst(row) ||
      routeOf(row) !== 'law_firm' ||
      !OPEN_STATUSES.includes(row.status ?? '') ||
      (await missingPapersOf(row)).length > 0 ||
      (await hasEffectiveWithdrawal(claimId))
    )
      return;
    if (!row.reviewStatus) return this.startReview(claimId, actor);
    await StaffTaskSources.reviewChanged(db, claimId, {
      actorId: actor.triggeredBy === 'admin' ? actor.userId : null,
      reason: 'The missing papers arrived',
    });
  }

  /**
   * The latest filing date still to come across the client's eligibility
   * sign-ups: those linked to the account and those made with its current
   * e-mail, also when they are linked to another account (the client may
   * have two). A date too many only holds the claim, and ops can clear it;
   * a missed one could send the claim to the firm too early.
   */
  private static async fileFromLead(userId: string): Promise<string | null> {
    const [u] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!u) return null;
    const email = u.email?.trim().toLowerCase();
    const rows: { fileFrom: string | null }[] = await db
      .select({ fileFrom: leads.fileFrom })
      .from(leads)
      .where(
        and(
          eq(leads.type, GPR_ELIG_SIGNUP_TYPE),
          eq(leads.result, 'PROCEED_FROM_DATE'),
          or(
            eq(leads.userId, userId),
            email ? eq(leads.email, email) : undefined
          )
        )
      );
    const today = isoToday();
    const dates = rows
      .map((r) => futureFileFrom(r.fileFrom, today))
      .filter((d): d is string => d !== null)
      .sort();
    return dates.at(-1) ?? null;
  }

  /**
   * Ops approve the claim. A correction task still open is closed. The
   * claim goes to the firm now, or on its filing date (daily cron).
   */
  static async approve(
    claimId: string,
    adminUserId: string,
    input: { checklist?: unknown } = {}
  ): Promise<{ released: boolean; block: ReleaseBlock | null }> {
    const row = await this.row(claimId);
    if (!OPEN_STATUSES.includes(row.status ?? '')) {
      throw new Error('Invalid review: only a submitted claim can be approved');
    }
    if (routeOf(row) !== 'law_firm') {
      throw new Error(
        'Invalid review: the claim is not routed via the law firm'
      );
    }
    if (row.reviewStatus === 'approved') {
      throw new Error('Invalid review: the claim is already approved');
    }
    const missing = await missingPapersOf(row);
    if (missing.length > 0) {
      throw new Error(
        `Invalid review: still missing: ${missing.map(roleLabel).join(', ')}`
      );
    }
    const unchecked = await openUncheckedUploads(row);
    if (unchecked.length > 0) {
      throw new Error(
        `Invalid review: verify these uploads first: ${unchecked
          .map((u) => roleLabel(u.role))
          .join(', ')}`
      );
    }
    const checked = cleanChecklist(
      resolveCaseType(row),
      input.checklist,
      isSurvivorClaim(row)
    );
    const task = reviewTask(await openTaskOf(claimId));
    const now = new Date();
    await db.transaction(async (tx: any) => {
      await tx
        .update(claimsTable)
        .set({
          reviewStatus: 'approved',
          reviewStatusAt: now,
          reviewApprovedBy: adminUserId,
          reviewChecklist: checked,
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      if (task) await setOpenTask(tx, claimId, null);
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_approved',
        { checked: Object.keys(checked), closedTask: task?.id ?? null }
      );
      await StaffTaskSources.reviewChanged(tx, claimId, {
        actorId: adminUserId,
        reason: 'Claim approved',
      });
    });
    const { LawFirmService } = await import('./law-firm');
    return LawFirmService.releaseIfReady(claimId, adminUserId);
  }

  /**
   * Ops ask the client for a correction. The client gets an e-mail and a
   * task in their account; with `documentRole` their upload replaces that
   * claim document. A case already with the firm (not yet sent by it) is
   * taken back and its pack discarded.
   */
  static async requestCorrection(
    claimId: string,
    adminUserId: string,
    input: {
      message: string;
      documentRole?: string | null;
      dueDate?: string | null;
    }
  ): Promise<{
    taskId: string;
    emailed: boolean;
    withdrawn: boolean;
    channel: 'account' | 'email';
  }> {
    const row = await this.row(claimId);
    if (!OPEN_STATUSES.includes(row.status ?? '')) {
      throw new Error('Invalid review: the claim is not open');
    }
    if (routeOf(row) !== 'law_firm') {
      throw new Error(
        'Invalid review: the claim is not routed via the law firm'
      );
    }
    if (row.lawFirmSubmittedAt) {
      throw new Error(
        'Invalid review: the firm already sent this case to the provider'
      );
    }
    const message = input.message.trim();
    if (!message) throw new Error('Invalid review: say what needs correcting');
    const role = input.documentRole ? input.documentRole : null;
    if (role && !isReplaceableRole(role, isSurvivorClaim(row))) {
      throw new Error('Invalid review: unknown document type');
    }
    const due = input.dueDate?.trim() || null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
      throw new Error('Invalid review: due date must be YYYY-MM-DD');
    }
    const existing = await openTaskOf(claimId);
    if (existing && existing.source !== 'review') {
      throw new Error(
        'Invalid review: another client task is open; close it first'
      );
    }

    // Out of the firm's portal first: nothing wrong may be sent meanwhile.
    const { LawFirmService } = await import('./law-firm');
    const { withdrawn } = await LawFirmService.withdrawRelease(
      claimId,
      adminUserId,
      'correction requested in the ATLAES check'
    );

    const task: OpenCustomerTask = {
      id: randomUUID(),
      text: message,
      dueDate: due,
      button: BUTTON_UPLOAD,
      contactLogId: null,
      createdAt: new Date().toISOString(),
      source: 'review',
      documentRole: role,
    };
    const now = new Date();
    await db.transaction(async (tx: any) => {
      await tx
        .update(claimsTable)
        .set({
          reviewStatus: 'changes_requested',
          reviewStatusAt: now,
          reviewApprovedBy: null,
          reviewNote: message,
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      await setOpenTask(tx, claimId, task);
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_changes_requested',
        {
          note: message,
          documentRole: role,
          dueDate: due,
          taskId: task.id,
          withdrawn,
        }
      );
      await StaffTaskSources.reviewChanged(tx, claimId, {
        actorId: adminUserId,
        reason: 'Correction requested from the client',
      });
    });

    const { ClientMessagesService } = await import('./client-messages');
    const ctx = await ClientMessagesService.getContext(claimId);
    // Only GPR clients have an account with tasks and uploads (apps/gpr).
    // CompanyPension (bAV) clients reply to the e-mail with the document;
    // ops add it with "Replace a document".
    const channel: 'account' | 'email' =
      mailBrandForClaim(row) === 'gpr' ? 'account' : 'email';
    let emailed = false;
    if (ctx?.to) {
      emailed = await sendClaimCorrectionRequestEmail(ctx.to, {
        firstName: row.firstName,
        message,
        documentLabel:
          role && isReplaceableRole(role, isSurvivorClaim(row))
            ? DOCUMENT_ROLE_LABELS[role]
            : null,
        dueDate: due,
        taskUrl: channel === 'account' ? taskUrl(task.id) : null,
        replyTo: ctx.replyTo,
        brand: ctx.brand,
      }).catch(() => false);
    }
    return { taskId: task.id, emailed, withdrawn, channel };
  }

  /**
   * The client uploaded a file against a correction task (called from
   * ClientUpdatesService.uploadTaskDocument). With a document role the
   * upload replaces that claim document; the claim is up for the check
   * again and ops are told.
   */
  static async onCorrectionUploaded(
    claimId: string,
    task: OpenCustomerTask,
    documentId: string,
    userId: string,
    fileName: string
  ): Promise<void> {
    const row = await this.row(claimId);
    const role = isReplaceableRole(task.documentRole, isSurvivorClaim(row))
      ? task.documentRole
      : null;
    const now = new Date();
    await db.transaction(async (tx: any) => {
      if (role) {
        await tx
          .delete(claimDocuments)
          .where(
            and(
              eq(claimDocuments.claimId, claimId),
              eq(claimDocuments.documentRole, role)
            )
          );
        await tx
          .insert(claimDocuments)
          .values({ claimId, documentId, documentRole: role });
        await markOrderPaperStep(tx, row, role);
      }
      // Conditional in SQL: an approval made meanwhile is not undone.
      await tx
        .update(claimsTable)
        .set({ reviewStatus: 'pending', reviewStatusAt: now, updatedAt: now })
        .where(
          and(
            eq(claimsTable.id, claimId),
            eq(claimsTable.reviewStatus, 'changes_requested')
          )
        );
      await this.record(
        tx,
        row,
        { triggeredBy: 'user', userId },
        'review_correction_received',
        { taskId: task.id, documentId, documentRole: role, fileName }
      );
      await StaffTaskSources.correctionReceived(tx, claimId, task.id);
      if (role)
        await syncUploadTask(tx, claimId, {
          actorId: null,
          reason: 'Replaced by the client',
        });
    });
    await sendOpsClaimAttentionEmail({
      subject: `Correction received: ${claimantName(row)} (claim ${claimId.slice(0, 8)})`,
      summary: 'The client uploaded the requested correction',
      detailLines: [
        `${claimantName(row)} uploaded ${fileName} for: "${task.text}".`,
        role
          ? `It replaces the claim's ${DOCUMENT_ROLE_LABELS[role]}.`
          : 'It is on the claim page under the client task documents.',
        'Check it, then approve the claim or ask again.',
      ],
      claimUrl: adminClaimUrl(claimId),
      brand: mailBrandForClaim(row),
    }).catch(() => false);
    if (role) await startCheckIfComplete(claimId, 'user', userId);
  }

  /** Ops close a correction task without an upload (e.g. sorted by phone). */
  static async closeCorrection(
    claimId: string,
    adminUserId: string
  ): Promise<void> {
    const row = await this.row(claimId);
    const task = reviewTask(await openTaskOf(claimId));
    if (!task) return;
    const now = new Date();
    await db.transaction(async (tx: any) => {
      await setOpenTask(tx, claimId, null);
      await tx
        .update(claimsTable)
        .set({
          ...(row.reviewStatus === 'changes_requested'
            ? { reviewStatus: 'pending', reviewStatusAt: now }
            : {}),
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_correction_closed',
        { taskId: task.id }
      );
      // Nothing left to check of an upload: the application itself again.
      if (
        row.reviewStatus === 'changes_requested' &&
        (await missingPapersOf(row, tx)).length === 0
      )
        await StaffTaskSources.reviewStarted(tx, claimId, adminUserId);
    });
  }

  // ------------------------------------------------------ filing date

  /** Ops set or clear the earliest filing date. */
  static async setFileFrom(
    claimId: string,
    adminUserId: string,
    fileFrom: string | null
  ): Promise<{ released: boolean; block: ReleaseBlock | null }> {
    const row = await this.row(claimId);
    if (fileFrom !== null && !/^\d{4}-\d{2}-\d{2}$/.test(fileFrom)) {
      throw new Error('Invalid date: use YYYY-MM-DD');
    }
    if (
      row.lawFirmReleasedAt &&
      !isStopped(row) &&
      fileFrom &&
      fileFrom > isoToday()
    ) {
      throw new Error(
        'Invalid date: the case is already with the firm; ask the client for a correction first if it must wait'
      );
    }
    const now = new Date();
    await db.transaction(async (tx: any) => {
      await tx
        .update(claimsTable)
        .set({
          fileFrom,
          ...(fileFrom !== row.fileFrom ? { fileFromConfirmSentAt: null } : {}),
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_file_from_set',
        { fileFrom, previous: row.fileFrom ?? null }
      );
    });
    const { LawFirmService } = await import('./law-firm');
    return LawFirmService.releaseIfReady(claimId, adminUserId);
  }

  // ------------------------------------------------------ documents

  /**
   * Ops replace one of the claim's documents (e.g. a better passport scan
   * the client e-mailed). A firm pack not yet sent is discarded.
   */
  static async replaceDocument(
    claimId: string,
    adminUserId: string,
    file: File,
    role: string
  ): Promise<{ documentId: string; packReset: boolean }> {
    const row = await this.row(claimId);
    if (!isReplaceableRole(role, isSurvivorClaim(row))) {
      throw new Error('Invalid document: unknown document type');
    }
    if (row.lawFirmSubmittedAt) {
      throw new Error(
        'Invalid document: the firm already sent this case to the provider'
      );
    }
    if (file.size > UPLOAD_MAX_BYTES) {
      throw new Error('Invalid file: size exceeds 10MB limit');
    }
    if (!UPLOAD_TYPES.has(file.type)) {
      throw new Error('Invalid file: allowed types are PDF, JPG, PNG');
    }
    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `claims/${claimId}/replaced/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, Buffer.from(await file.arrayBuffer()), file.type);
    const documentId = await db.transaction(async (tx: any) => {
      const [doc] = await tx
        .insert(documents)
        .values({
          userId: row.userId,
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          s3Key,
          documentType: role,
          status: 'completed',
        })
        .returning();
      await tx
        .delete(claimDocuments)
        .where(
          and(
            eq(claimDocuments.claimId, claimId),
            eq(claimDocuments.documentRole, role)
          )
        );
      await tx
        .insert(claimDocuments)
        .values({ claimId, documentId: doc.id, documentRole: role });
      await markOrderPaperStep(tx, row, role);
      await tx
        .update(claimsTable)
        .set({ updatedAt: new Date() })
        .where(eq(claimsTable.id, claimId));
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_document_replaced',
        { documentRole: role, documentId: doc.id, fileName: file.name }
      );
      await syncUploadTask(tx, claimId, {
        actorId: adminUserId,
        reason: 'Replaced by staff',
      });
      return doc.id as string;
    });
    await startCheckIfComplete(claimId, 'admin', adminUserId);
    // bAV: the stored letter package encloses the uploads; rebuild it so
    // the preview shows the new file (the firm's download rebuilds anyway).
    if (resolveCaseType(row) === 'bav_cashout' && row.status !== 'draft') {
      try {
        const { BavLetterPackageService } = await import('./bav-letters');
        await BavLetterPackageService.generateAndStoreForClaim(
          claimId,
          adminUserId,
          { asAdmin: true }
        );
      } catch (error) {
        logger.warn('bAV package rebuild after document replacement failed', {
          claimId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const { LawFirmService } = await import('./law-firm');
    const { reset } = await LawFirmService.resetSubmissionPack(
      claimId,
      adminUserId,
      `${DOCUMENT_ROLE_LABELS[role]} replaced by ATLAES`
    );
    return { documentId, packReset: reset };
  }

  /** Ops discard the firm's pack by hand (it is rebuilt on download). */
  static async resetPack(
    claimId: string,
    adminUserId: string,
    reason: string
  ): Promise<{ reset: boolean }> {
    const row = await this.row(claimId);
    const { LawFirmService } = await import('./law-firm');
    const result = await LawFirmService.resetSubmissionPack(
      claimId,
      adminUserId,
      reason.trim() || 'reset by ATLAES'
    );
    if (result.reset) {
      await db.insert(claimWorkflowStates).values({
        claimId,
        state: row.workflowState ?? row.status ?? 'submitted',
        previousState: row.workflowState ?? row.status ?? 'submitted',
        triggeredBy: 'admin',
        metadata: { action: 'firm_pack_reset', note: reason.trim() || null },
      });
    }
    return result;
  }

  // ------------------------------------------------------ preview

  /**
   * The pack as the firm would get it, built on demand and stamped
   * PREVIEW on every page. Nothing is stored.
   */
  static async previewPack(
    claimId: string,
    adminUserId: string
  ): Promise<{ bytes: Uint8Array; fileName: string }> {
    const row = await this.row(claimId);
    const { LawFirmService } = await import('./law-firm');
    const built = await LawFirmService.buildPack(row, adminUserId, {
      aktenzeichen: row.lawFirmRef || 'VORSCHAU',
      date: new Date(),
      preview: true,
    });
    if (!built) throw new Error('Invalid preview: no package to show');
    const bytes = await stampPreview(built.bytes);
    const name =
      [row.lastName, row.firstName].filter(Boolean).join('_') || 'claim';
    return { bytes, fileName: `PREVIEW_${name}_${claimId.slice(0, 8)}.pdf` };
  }

  // ------------------------------------------------------ daily

  /**
   * Daily: approved claims whose filing date has come (or whose release
   * failed earlier) go to the firm; clients waiting for their filing date
   * get the "nothing changed?" mail about two months before it.
   */
  static async runDaily(now = new Date()): Promise<{
    released: number;
    confirmationsSent: number;
  }> {
    const today = isoToday(now);
    // Papers complete, but the check did not start with the upload.
    const waitingForCheck = await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.orderFlow, ORDER_FIRST),
          inArray(claimsTable.status, OPEN_STATUSES),
          isNull(claimsTable.reviewStatus)
        )
      );
    for (const { id } of waitingForCheck)
      await startCheckIfComplete(id, 'system', null);

    const due = await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.reviewStatus, 'approved'),
          inArray(claimsTable.status, OPEN_STATUSES),
          // Stopped after the download: released again by the same rules.
          or(
            isNull(claimsTable.lawFirmReleasedAt),
            isNotNull(claimsTable.lawFirmStoppedAt)
          ),
          isNull(claimsTable.lawFirmSubmittedAt),
          isNull(claimsTable.submissionHold),
          or(isNull(claimsTable.fileFrom), lte(claimsTable.fileFrom, today))
        )
      );
    let released = 0;
    const { LawFirmService } = await import('./law-firm');
    for (const { id } of due) {
      try {
        const r = await LawFirmService.releaseIfReady(id, null, now);
        if (r.released) released++;
      } catch (error) {
        logger.error('Scheduled release to the firm failed', {
          claimId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const waiting = await db
      .select()
      .from(claimsTable)
      .where(
        and(
          inArray(claimsTable.status, OPEN_STATUSES),
          // "Ready and filed from …": only once ATLAES approved it.
          eq(claimsTable.reviewStatus, 'approved'),
          isNotNull(claimsTable.fileFrom),
          isNull(claimsTable.fileFromConfirmSentAt),
          isNull(claimsTable.lawFirmSubmittedAt),
          or(
            isNull(claimsTable.lawFirmReleasedAt),
            isNotNull(claimsTable.lawFirmStoppedAt)
          ),
          sql`${claimsTable.fileFrom} > ${today}`
        )
      );
    let confirmationsSent = 0;
    const { ClientMessagesService } = await import('./client-messages');
    for (const row of waiting) {
      if (
        !fileFromConfirmDue({
          fileFrom: row.fileFrom,
          sentAt: row.fileFromConfirmSentAt,
          submittedAt: row.submittedAt,
          today,
        })
      )
        continue;
      const ctx = await ClientMessagesService.getContext(row.id);
      if (!ctx?.to) continue;
      const sent = await sendFileFromConfirmEmail(ctx.to, {
        firstName: row.firstName,
        fileFrom: row.fileFrom!,
        accountUrl: accountUrl(),
        replyTo: ctx.replyTo,
        brand: ctx.brand,
      }).catch(() => false);
      if (!sent) continue;
      await db
        .update(claimsTable)
        .set({ fileFromConfirmSentAt: now })
        .where(eq(claimsTable.id, row.id));
      await db.insert(claimWorkflowStates).values({
        claimId: row.id,
        state: row.workflowState ?? row.status ?? 'submitted',
        previousState: row.workflowState ?? row.status ?? 'submitted',
        triggeredBy: 'system',
        metadata: {
          action: 'review_file_from_confirm_sent',
          fileFrom: row.fileFrom,
        },
      });
      confirmationsSent++;
    }
    return { released, confirmationsSent };
  }
}

/** Diagonal "PREVIEW – not for submission" on every page. */
export async function stampPreview(pdf: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const text = 'PREVIEW - NOT FOR SUBMISSION';
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.min(width, height) / 14;
    const textWidth = font.widthOfTextAtSize(text, size);
    page.drawText(text, {
      x: width / 2 - (textWidth / 2) * Math.cos(Math.PI / 4),
      y: height / 2 - (textWidth / 2) * Math.sin(Math.PI / 4),
      size,
      font,
      color: rgb(0.85, 0.1, 0.1),
      opacity: 0.25,
      rotate: degrees(45),
    });
  }
  return doc.save();
}
