/**
 * ATLAES check before the law firm (owner, 15 Dec 2026): a claim on the
 * law-firm route (DRV refund, bAV cash-out, VBL via the firm) is not
 * handed to the firm at submission any more. Ops compare the passport,
 * signatures, the certified A1002 and the other uploads with the data the
 * client entered, then either
 *   - approve it: a GPR case then waits for a person to release it
 *     (firm-release.ts); others are released to the firm now, or on the
 *     earliest filing date (file_from) when that is later, or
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
  claimsTable,
  claimWorkflowStates,
  REVIEW_STATUS_LABELS,
  resolveCaseType,
  type ClaimReviewStatus,
} from '../drizzle/schema/claims';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { leads } from '../drizzle/schema/leads';
import type { ClientRequestRow } from '../drizzle/schema/client-requests';
import { putCurrentDocument } from './claim-document-versions';
import { readReplacedPassport } from './intake-checks';
import {
  activeRequests,
  claimEmail,
  closeRequests,
  forgetEmail,
  mustBeMigrated,
  openRequest,
  reopenRequest,
} from './client-requests/store';
import { isRealDate, type RequestAccepts } from './client-requests/rules';
import { accountUrl } from './client-updates';
import { updatesHeld } from './client-updates/withdrawal-hold';
import {
  sendClaimCorrectionRequestEmail,
  sendFileFromConfirmEmail,
  sendOpsClaimAttentionEmail,
} from './email';
import { recordSentMail } from './contact-history/sent-mail';
import { mailBrandForClaim } from './mail-brand';
import { adminClaimUrl } from './claim-holds';
import { isStopped } from './firm-stop';
import type { CheckState } from './claim-check-rules';
import {
  checksOf,
  filesChanged,
  mustBeChecked,
  recordApproval,
  type A1002View,
} from './claim-checks';
import { postedByDate } from './document-signing/pack-current';
import { openCorrectionHold } from './correction-hold-state';
import { gprGateOf, releasedByPersonOnly, withFirm } from './firm-release';
import { watchReleases } from './a1002-watch';
import { closeReleaseTaskUnlessReady } from './staff-tasks/release-ready';
import {
  cleanChecklist,
  CORRECTION_WITH_CLIENT,
  DOCUMENT_ROLE_LABELS,
  fileFromConfirmDue,
  futureFileFrom,
  IDENTITY_CHANGE_UNCHECKED,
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
import { packByHand, withSurvivorPack } from './survivor-pack';
import { StaffTaskError } from './staff-tasks';
import { StaffTaskSources } from './staff-tasks/sources';
import { FILING_DATE_DECIDED, filingDateDecided } from './filing-date-lock';
import { hasEffectiveWithdrawal } from './contract-withdrawal';
import {
  hasUncheckedChange,
  fileFromMail,
  hasIdentityWindow,
  windowForNewDate,
  type FileFromMail,
} from './identity-window/state';
import { getOrder, isOrderFirst, missingPapersOf, ORDER_FIRST } from './orders';
import { markOrderPaperStep, startCheckIfComplete } from './order-papers';
import {
  openUncheckedUploads,
  syncUploadTask,
  UNCHECKED_REASON_LABELS,
} from './unchecked-uploads';
import { syncSignatureTask } from './identity-signature-task';

const roleLabel = (role: string): string =>
  DOCUMENT_ROLE_LABELS[role as ReplaceableDocumentRole] ?? role;

type ClaimRow = typeof claimsTable.$inferSelect;
type Actor = {
  triggeredBy: 'user' | 'system' | 'admin';
  userId: string | null;
};

const UPLOAD_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
const OPEN_STATUSES = ['submitted', 'processing'];

/**
 * A GPR claim could not be released on its filing date as it stands: any
 * block of the release gate but the date itself. Asked for that date, so an
 * A1002 that is too old by then counts, too. Read now. Never for another
 * service.
 */
async function notReadyToFile(claimId: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return (
    !!row &&
    releasedByPersonOnly(row) &&
    // Open until a person releases it, also when the case was taken back.
    (!!(await openCorrectionHold(claimId)) ||
      !!(await gprGateOf(row, new Date(`${row.fileFrom}T12:00:00Z`))).block)
  );
}

/**
 * The last run before the filing date, and the e-mail is still held: it is
 * dropped, because its text would be wrong later. Staff see that in the
 * history, once per date.
 */
async function noteFilingDateNotTold(row: ClaimRow, today: string) {
  const next = new Date(`${today}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  if (row.fileFrom !== next.toISOString().slice(0, 10)) return;
  const action = 'review_file_from_confirm_missed';
  const [noted] = await db
    .select({ id: claimWorkflowStates.id })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, row.id),
        sql`${claimWorkflowStates.metadata}->>'action' = ${action}`,
        sql`${claimWorkflowStates.metadata}->>'fileFrom' = ${row.fileFrom}`
      )
    )
    .limit(1);
  if (noted) return;
  const state = row.workflowState ?? row.status ?? 'submitted';
  await db.insert(claimWorkflowStates).values({
    claimId: row.id,
    state,
    previousState: state,
    triggeredBy: 'system',
    metadata: { action, fileFrom: row.fileFrom },
  });
}

export interface ReviewCorrection {
  taskId: string;
  text: string;
  dueDate: string | null;
  documentRole: string | null;
  documentLabel: string | null;
  part: string | null;
  receivedAt: string | null;
  /** account: GPR upload task; email: the client replies with it. */
  channel: 'account' | 'email';
}

export interface CorrectionItem {
  message: string;
  documentRole?: string | null;
  /** Only this page or field of the document. */
  part?: string | null;
  accepts?: RequestAccepts;
}

export interface ReviewState {
  claimId: string;
  applicable: boolean;
  status: ClaimReviewStatus | null;
  statusLabel: string | null;
  statusAt: Date | null;
  approvedBy: string | null;
  checklist: ReviewChecklistItem[];
  checked: Record<string, true>;
  /** GPR: every point with its answer (claim-checks.ts); null for others. */
  checks: CheckState[] | null;
  /** GPR: the certification date and how long the form can be filed. */
  a1002: A1002View | null;
  /** GPR: approval does not release it; a person does. */
  releasedByPerson: boolean;
  note: string | null;
  fileFrom: string | null;
  /** After “Eligible later”: only a manager sets, changes or clears it. */
  fileFromDecided: boolean;
  fileFromConfirmSentAt: Date | null;
  /** The e-mail that still follows before that date. */
  fileFromMail: FileFromMail;
  /** The first correction asked of the client, while open. */
  correction: ReviewCorrection | null;
  /** All of them: still with the client, or back and to be checked. */
  corrections: ReviewCorrection[];
  /** Several may be open at once; else a new one replaces the last. */
  severalCorrections: boolean;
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

const openCorrections = async (claimId: string) =>
  (await activeRequests(claimId)).filter((r) => r.kind === 'correction');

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
    const byPerson = releasedByPersonOnly(row);
    const gpr = byPerson && !withFirm(row) ? await gprGateOf(row) : null;
    const checks = gpr?.checks ?? (byPerson ? await checksOf(row) : null);
    const ordinary = gpr ? null : await releaseBlockOf(row);
    const block = gpr ? gpr.block : ordinary;
    const corrections = await this.correctionsOf(row, survivor);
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
      checked: checks
        ? Object.fromEntries(
            checks.states
              .filter((s) => s.answer === 'ok')
              .map((s) => [s.key, true as const])
          )
        : cleanChecklist(caseType, row.reviewChecklist, survivor),
      checks: checks?.states ?? null,
      a1002: checks?.a1002 ?? null,
      releasedByPerson: byPerson,
      note: row.reviewNote ?? null,
      fileFrom: row.fileFrom ?? null,
      fileFromDecided: await filingDateDecided(row),
      fileFromConfirmSentAt: row.fileFromConfirmSentAt ?? null,
      fileFromMail: await fileFromMail(row),
      correction: corrections[0] ?? null,
      corrections,
      severalCorrections: mailBrandForClaim(row) === 'gpr',
      release: {
        released: !!row.lawFirmReleasedAt,
        releasedAt: row.lawFirmReleasedAt ?? null,
        downloadedAt: row.lawFirmDownloadedAt ?? null,
        firmSubmittedAt: row.lawFirmSubmittedAt ?? null,
        stoppedAt: isStopped(row) ? row.lawFirmStoppedAt : null,
        block,
        blockMessage: gpr
          ? gpr.message
          : ordinary
            ? releaseBlockMessage(ordinary, gate)
            : null,
      },
      canResetPack: !!row.submissionPackS3Key && !row.lawFirmSubmittedAt,
      packByHand: packByHand(await withSurvivorPack(row)),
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

  private static async correctionsOf(
    row: ClaimRow,
    survivor: boolean
  ): Promise<ReviewCorrection[]> {
    const channel = mailBrandForClaim(row) === 'gpr' ? 'account' : 'email';
    return (await openCorrections(row.id)).map((r) => ({
      taskId: r.id,
      text: r.reopenReason ?? r.text,
      dueDate: r.dueDate,
      documentRole: r.documentRole,
      documentLabel: isReplaceableRole(r.documentRole, survivor)
        ? DOCUMENT_ROLE_LABELS[r.documentRole]
        : null,
      part: r.part,
      receivedAt: r.receivedAt?.toISOString() ?? null,
      channel,
    }));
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
      // The check was about the person's own refund, not a late spouse's.
      (resolveCaseType(row) === 'drv_refund' && !isSurvivorClaim(row)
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
              releasedByPersonOnly(row)
                ? `Earliest filing date: ${fileFrom}. Staff release an approved claim to the firm from that day.`
                : `Earliest filing date: ${fileFrom}. An approved claim goes to the firm on that day.`,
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
  static async fileFromLead(userId: string): Promise<string | null> {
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
   * Ops approve the claim. Corrections that came back are accepted with it.
   * GPR: refused while one is still with the client; for others it is
   * closed. Refused while a point of the checklist is open: for GPR the
   * answers saved for the current files count, not what the call says;
   * others send their ticks. GPR then waits for a person to release it; other claims go to
   * the firm now, or on their filing date (daily cron).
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
    const gpr = releasedByPersonOnly(row);
    const ticks = cleanChecklist(
      resolveCaseType(row),
      input.checklist,
      isSurvivorClaim(row)
    );
    const open = gpr
      ? []
      : reviewChecklistFor(resolveCaseType(row)).filter((i) => !ticks[i.key]);
    if (open.length > 0) {
      throw new Error(
        `Invalid review: not checked yet: ${open.map((i) => i.label).join('; ')}`
      );
    }
    const now = new Date();
    await db.transaction(async (tx: any) => {
      const [locked]: ClaimRow[] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (locked.reviewStatus === 'approved') {
        throw new Error('Invalid review: the claim is already approved');
      }
      if (await hasUncheckedChange(claimId, tx))
        throw new Error(`Invalid review: ${IDENTITY_CHANGE_UNCHECKED}`);
      if (
        gpr &&
        (await activeRequests(claimId, tx)).some(
          (r) => r.kind === 'correction' && r.state === 'open'
        )
      )
        throw new Error(`Invalid review: ${CORRECTION_WITH_CLIENT}`);
      const checked = gpr ? await mustBeChecked(tx, locked) : ticks;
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
      const closed = await closeRequests(
        tx,
        { claimId, kinds: ['correction'] },
        { actorId: adminUserId },
        'Claim approved'
      );
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_approved',
        {
          checked: Object.keys(checked),
          closedTask: closed[0] ?? null,
          closedTasks: closed,
        }
      );
      if (gpr) await recordApproval(tx, claimId, adminUserId);
      await StaffTaskSources.reviewChanged(tx, claimId, {
        actorId: adminUserId,
        reason: 'Claim approved',
      });
    });
    const { LawFirmService } = await import('./law-firm');
    return LawFirmService.releaseIfReady(claimId, adminUserId);
  }

  /** A correction may be asked: open claim, with the firm but not filed. */
  private static mustBeCorrectable(row: ClaimRow): void {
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
  }

  private static dateOf(value: string | null | undefined): string | null {
    const due = value?.trim() || null;
    if (due && !isRealDate(due)) {
      throw new Error('Invalid review: due date must be YYYY-MM-DD');
    }
    return due;
  }

  /**
   * Ops ask the client for one or more corrections. The client gets one
   * e-mail and, per correction, a task in their account; with
   * `documentRole` the upload replaces that claim document, unless only a
   * `part` of it was asked for. The pack of a case already with the firm
   * (not yet sent by it) is discarded. GPR: the case is held in the portal;
   * others are taken out of it.
   *
   * Asked again for the same document, the request that is there goes into
   * its next round, so links in earlier e-mails keep working. A claim of
   * another service has one correction at a time, as its clients answer by
   * e-mail.
   */
  static async requestCorrection(
    claimId: string,
    adminUserId: string,
    input: Partial<CorrectionItem> & {
      items?: CorrectionItem[];
      dueDate?: string | null;
      /** For another service, in the transaction that asked the client. */
      onAsked?: (tx: any, requests: ClientRequestRow[]) => Promise<void>;
    }
  ): Promise<{
    taskId: string;
    taskIds: string[];
    emailed: boolean;
    withdrawn: boolean;
    channel: 'account' | 'email';
    emailedBefore?: boolean;
  }> {
    const row = await this.row(claimId);
    this.mustBeCorrectable(row);
    const survivor = isSurvivorClaim(row);
    const items = (
      input.items?.length ? input.items : [{ ...input, message: input.message }]
    ).map((i) => ({
      message: i.message?.trim() ?? '',
      role: i.documentRole || null,
      part: i.part?.trim() || null,
      accepts: i.accepts,
    }));
    for (const i of items) {
      if (!i.message)
        throw new Error('Invalid review: say what needs correcting');
      if (i.role && !isReplaceableRole(i.role, survivor)) {
        throw new Error('Invalid review: unknown document type');
      }
    }
    const due = this.dateOf(input.dueDate);
    const single = mailBrandForClaim(row) !== 'gpr';
    if (single && items.length > 1)
      throw new Error('Invalid review: ask for one correction at a time');

    await mustBeMigrated();
    const withdrawn = await this.takeBack(claimId, adminUserId);
    const by = { actorId: adminUserId };
    const note = items.map((i) => i.message).join('\n');
    const asked = await db.transaction(async (tx: any) => {
      await this.changesRequested(tx, claimId, note);
      const requests: ClientRequestRow[] = [];
      let changed = false;
      for (const i of items) {
        const active = (await activeRequests(claimId, tx)).filter(
          (r) => r.kind === 'correction' && !requests.some((x) => x.id === r.id)
        );
        // With the client exactly like this: the same call came twice.
        const same = active.find(
          (r) =>
            r.state === 'open' &&
            (r.reopenReason ?? r.text) === i.message &&
            r.documentRole === i.role &&
            r.part === i.part &&
            r.dueDate === due &&
            r.accepts === (i.accepts ?? r.accepts)
        );
        if (same) {
          requests.push(same);
          continue;
        }
        changed = true;
        const there = active.find(
          (r) =>
            single ||
            (!!i.role && r.documentRole === i.role && r.part === i.part)
        );
        const request =
          there && there.documentRole === i.role
            ? await reopenRequest(tx, there.id, by, {
                reason: i.message,
                part: i.part,
                accepts: i.accepts,
                dueDate: due,
                replacesOpen: true,
              })
            : null;
        if (there && !request)
          await closeRequests(
            tx,
            { claimId, kinds: ['correction'] },
            by,
            'Replaced by a new request'
          );
        requests.push(
          request ??
            (
              await openRequest(
                tx,
                {
                  claimId,
                  kind: 'correction',
                  text: i.message,
                  title: isReplaceableRole(i.role, survivor)
                    ? DOCUMENT_ROLE_LABELS[i.role]
                    : null,
                  documentRole: i.role,
                  part: i.part,
                  accepts: i.accepts,
                  dueDate: due,
                },
                by
              )
            ).request
        );
      }
      if (changed)
        await this.recordChangesRequested(tx, row, adminUserId, {
          note,
          requests,
          withdrawn,
        });
      await input.onAsked?.(tx, requests);
      return requests;
    });
    const sent = await this.sendCorrectionRequest(row, asked);
    return {
      taskId: asked[0].id,
      taskIds: asked.map((r) => r.id),
      withdrawn,
      ...sent,
    };
  }

  /** What came back is not right: the same correction, the next round. */
  static async reopenCorrection(
    request: ClientRequestRow,
    adminUserId: string,
    input: {
      reason: string;
      part?: string | null;
      accepts?: RequestAccepts;
      dueDate?: string | null;
    }
  ): Promise<{ emailed: boolean; withdrawn: boolean }> {
    const row = await this.row(request.claimId);
    this.mustBeCorrectable(row);
    const dueDate = this.dateOf(input.dueDate);
    const withdrawn = await this.takeBack(row.id, adminUserId);
    const reopened = await db.transaction(async (tx: any) => {
      await this.changesRequested(tx, row.id, input.reason);
      const r = await reopenRequest(
        tx,
        request.id,
        { actorId: adminUserId },
        { ...input, dueDate }
      );
      await this.recordChangesRequested(tx, row, adminUserId, {
        note: input.reason,
        requests: [r],
        withdrawn,
      });
      return r;
    });
    const { emailed } = await this.sendCorrectionRequest(row, [reopened]);
    return { emailed, withdrawn };
  }

  /** Out of the firm's portal first: nothing wrong may be sent meanwhile. */
  private static async takeBack(
    claimId: string,
    adminUserId: string
  ): Promise<boolean> {
    // GPR: held in the firm's portal, whether it has the pack or not.
    const { CorrectionHoldsService } = await import('./correction-holds');
    if (
      await CorrectionHoldsService.holdForClientCorrection(claimId, adminUserId)
    )
      return true;
    const { LawFirmService } = await import('./law-firm');
    const { withdrawn } = await LawFirmService.withdrawRelease(
      claimId,
      adminUserId,
      'correction requested in the ATLAES check'
    );
    return withdrawn;
  }

  private static async changesRequested(
    tx: any,
    claimId: string,
    note: string
  ): Promise<void> {
    const now = new Date();
    await tx
      .update(claimsTable)
      .set({
        reviewStatus: 'changes_requested',
        reviewStatusAt: now,
        reviewApprovedBy: null,
        reviewNote: note,
        updatedAt: now,
      })
      .where(eq(claimsTable.id, claimId));
  }

  private static async recordChangesRequested(
    tx: any,
    row: ClaimRow,
    adminUserId: string,
    d: { note: string; requests: ClientRequestRow[]; withdrawn: boolean }
  ): Promise<void> {
    const [first] = d.requests;
    await this.record(
      tx,
      row,
      { triggeredBy: 'admin', userId: adminUserId },
      'review_changes_requested',
      {
        note: d.note,
        documentRole: first.documentRole,
        dueDate: first.dueDate,
        taskId: first.id,
        ...(d.requests.length > 1
          ? { taskIds: d.requests.map((r) => r.id) }
          : {}),
        withdrawn: d.withdrawn,
      }
    );
    await StaffTaskSources.reviewChanged(tx, row.id, {
      actorId: adminUserId,
      reason: 'Correction requested from the client',
    });
  }

  /** One e-mail for all of them. */
  private static async sendCorrectionRequest(
    row: ClaimRow,
    asked: ClientRequestRow[]
  ): Promise<{
    emailed: boolean;
    channel: 'account' | 'email';
    /** The client has an e-mail about all of this already. */
    emailedBefore?: boolean;
  }> {
    const { ClientMessagesService } = await import('./client-messages');
    const ctx = await ClientMessagesService.getContext(row.id);
    // Only GPR clients have an account with tasks and uploads (apps/gpr).
    // CompanyPension (bAV) clients reply to the e-mail with the document;
    // ops add it with "Replace a document".
    const channel: 'account' | 'email' =
      mailBrandForClaim(row) === 'gpr' ? 'account' : 'email';
    if (!ctx?.to) return { emailed: false, channel };
    const mine = await claimEmail(asked.map((r) => r.id));
    const requests = asked.filter((r) => mine.includes(r.id));
    if (!requests.length)
      return { emailed: false, channel, emailedBefore: true };
    const survivor = isSurvivorClaim(row);
    const label = (r: ClientRequestRow) =>
      isReplaceableRole(r.documentRole, survivor)
        ? DOCUMENT_ROLE_LABELS[r.documentRole]
        : null;
    const [first] = requests;
    const several = requests.length > 1;
    const text = (r: ClientRequestRow) => r.reopenReason ?? r.text;
    const emailed = await sendClaimCorrectionRequestEmail(ctx.to, {
      firstName: row.firstName,
      message: text(first),
      ...(several
        ? {
            items: requests.map((r) =>
              [label(r), text(r)].filter(Boolean).join(': ')
            ),
          }
        : {}),
      answerOnly: requests.every((r) => r.accepts === 'text'),
      signOnly: requests.every((r) => r.accepts === 'signature'),
      documentLabel: several ? null : label(first),
      dueDate: first.dueDate,
      taskUrl:
        channel !== 'account'
          ? null
          : several
            ? accountUrl()
            : taskUrl(first.id),
      replyTo: ctx.replyTo,
      brand: ctx.brand,
    }).catch(() => false);
    if (emailed) await recordSentMail(row.id, 'correction_request_emailed');
    else await forgetEmail(mine);
    return { emailed, channel };
  }

  /**
   * The client answered a correction, inside the transaction that recorded
   * it (services/client-requests/client.ts). A file for a whole document
   * becomes the current one; the one before it is kept as an earlier
   * version. Files of the same round stand beside each other. What was sent
   * for a part of a document is kept with the request: the pages that were
   * fine stay, and staff decide.
   */
  static async onCorrectionReturned(
    tx: any,
    request: ClientRequestRow,
    userId: string,
    file: { documentId: string; fileName: string; sameRound: string[] } | null
  ): Promise<{ claim: ClaimRow; replaced: ReplaceableDocumentRole | null }> {
    const [row] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, request.claimId))
      .limit(1);
    const role =
      file &&
      !request.part &&
      isReplaceableRole(request.documentRole, isSurvivorClaim(row))
        ? request.documentRole
        : null;
    if (file && role)
      await putCurrentDocument(tx, {
        claimId: row.id,
        role,
        documentId: file.documentId,
        by: userId,
        reason: request.reopenReason ?? request.text,
        requestId: request.id,
        keep: file.sameRound,
      });
    if (role) {
      await markOrderPaperStep(tx, row, role);
      await syncUploadTask(tx, row.id, {
        actorId: null,
        reason: 'Replaced by the client',
      });
    }
    await this.record(
      tx,
      row,
      { triggeredBy: 'user', userId },
      'review_correction_received',
      {
        taskId: request.id,
        documentId: file?.documentId ?? null,
        documentRole: role,
        fileName: file?.fileName ?? null,
      }
    );
    return { claim: row, replaced: role };
  }

  /** Tells ops, once it is saved. */
  static async notifyCorrectionReturned(
    row: ClaimRow,
    request: ClientRequestRow,
    fileName: string | null,
    replaced: ReplaceableDocumentRole | null
  ): Promise<void> {
    await sendOpsClaimAttentionEmail({
      subject: `Correction received: ${claimantName(row)} (claim ${row.id.slice(0, 8)})`,
      summary: fileName
        ? 'The client uploaded the requested correction'
        : 'The client answered the requested correction',
      detailLines: [
        fileName
          ? `${claimantName(row)} uploaded ${fileName} for: "${request.text}".`
          : `${claimantName(row)} wrote an answer for: "${request.text}".`,
        replaced
          ? `It replaces the claim's ${DOCUMENT_ROLE_LABELS[replaced]}.`
          : 'It is on the claim page under the client task documents.',
        'Check it, then approve the claim or ask again.',
      ],
      claimUrl: adminClaimUrl(row.id),
      brand: mailBrandForClaim(row),
    }).catch(() => false);
    if (replaced) await startCheckIfComplete(row.id, 'user', row.userId);
  }

  /** Ops close the corrections without an upload (e.g. sorted by phone). */
  static async closeCorrection(
    claimId: string,
    adminUserId: string
  ): Promise<void> {
    const row = await this.row(claimId);
    await db.transaction(async (tx: any) => {
      const closed = await closeRequests(
        tx,
        { claimId, kinds: ['correction'] },
        { actorId: adminUserId },
        'Correction closed by ATLAES'
      );
      if (!closed.length) return;
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_correction_closed',
        { taskId: closed[0], taskIds: closed }
      );
    });
  }

  // ------------------------------------------------------ filing date

  /**
   * Ops set or clear the earliest filing date. After "Eligible later" only
   * who has `claims.decide` does, also while the date is empty.
   */
  static async setFileFrom(
    claimId: string,
    adminUserId: string,
    fileFrom: string | null,
    opts: { mayChangeDecided?: boolean } = {}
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
      // Locked: a decision at the same moment is seen here or comes after.
      const [locked]: ClaimRow[] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (
        !opts.mayChangeDecided &&
        fileFrom !== locked.fileFrom &&
        (await filingDateDecided(locked, tx))
      )
        throw new StaffTaskError(FILING_DATE_DECIDED, 403, 'role_forbidden');
      await tx
        .update(claimsTable)
        .set({
          fileFrom,
          ...(fileFrom !== row.fileFrom ? { fileFromConfirmSentAt: null } : {}),
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      if (fileFrom && fileFrom !== row.fileFrom)
        await windowForNewDate(row, fileFrom, tx);
      await this.record(
        tx,
        row,
        { triggeredBy: 'admin', userId: adminUserId },
        'review_file_from_set',
        { fileFrom, previous: row.fileFrom ?? null }
      );
      const by = {
        actorId: adminUserId,
        reason: 'The filing date was changed',
      };
      await closeReleaseTaskUnlessReady(tx, claimId, by);
      // The identity step waits again, or is open now.
      const { syncReminderTasks } =
        await import('./client-reminders/follow-up');
      await syncReminderTasks(tx, claimId, by);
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
  ): Promise<{
    documentId: string;
    packReset: boolean;
    held: boolean;
    /** The firm still has the pack with the file before. */
    kept?: 'posted' | 'ended';
  }> {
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
    const buffer = Buffer.from(await file.arrayBuffer());
    await uploadFile(s3Key, buffer, file.type);
    const { discardPack, keptBecause, packTaken, tellOpsOfDiscard } =
      await import('./pack-discard');
    const { documentId, pack } = await db.transaction(async (tx: any) => {
      const pack = await discardPack(
        tx,
        claimId,
        `${DOCUMENT_ROLE_LABELS[role]} replaced by ATLAES`,
        adminUserId
      );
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
      await putCurrentDocument(tx, {
        claimId,
        role,
        documentId: doc.id,
        by: adminUserId,
        reason: 'Replaced by ATLAES',
      });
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
      await filesChanged(tx, claimId, {
        actorId: adminUserId,
        reason: `${roleLabel(role)} replaced by ATLAES`,
      });
      if (packTaken(pack) && resolveCaseType(row) === 'drv_refund')
        await syncSignatureTask(tx, claimId, adminUserId);
      return { documentId: doc.id as string, pack };
    });
    if (role === 'passport')
      void readReplacedPassport(claimId, documentId, {
        buffer,
        name: file.name,
        type: file.type,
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
    await tellOpsOfDiscard(pack);
    return {
      documentId,
      packReset: packTaken(pack),
      held: pack.kind === 'held',
      ...keptBecause(pack),
    };
  }

  /**
   * Ops discard the firm's pack by hand (it is rebuilt on download). One the
   * firm has already: the case is held until its answer is recorded. Refused
   * for a pack that stays on file (pack-discard.ts).
   */
  static async resetPack(
    claimId: string,
    adminUserId: string,
    reason: string
  ): Promise<{ reset: boolean; held: boolean }> {
    const row = await this.row(claimId);
    const { LawFirmService } = await import('./law-firm');
    const { kept, ...result } = await LawFirmService.resetSubmissionPack(
      claimId,
      adminUserId,
      reason.trim() || 'reset by ATLAES'
    );
    if (kept)
      throw new Error(
        kept === 'posted'
          ? 'Invalid change: the application was already posted, so its pack stays on file'
          : 'Invalid change: the case has ended and the law firm has the pack, so the pack stays on file'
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
  ): Promise<{ bytes: Uint8Array; fileName: string; warnings: string[] }> {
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
    const { warnings } = built.manifest as { warnings?: string[] };
    return {
      bytes,
      fileName: `PREVIEW_${name}_${claimId.slice(0, 8)}.pdf`,
      warnings: warnings ?? [],
    };
  }

  // ------------------------------------------------------ daily

  /**
   * Daily: approved claims whose filing date has come (or whose release
   * failed earlier) go to the firm; a GPR claim gets a staff task to
   * release it instead. Clients waiting for their filing date get the
   * "nothing changed?" mail about two months before it.
   */
  static async runDaily(now = new Date()): Promise<{
    released: number;
    /** GPR claims waiting for a person to release them. */
    readyForRelease: number;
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

    let readyForRelease = 0;
    try {
      readyForRelease = await watchReleases(now);
    } catch (error) {
      logger.error('Release tasks not opened', {
        error: error instanceof Error ? error.message : String(error),
      });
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
      // Orders get the one invitation instead (services/identity-window).
      if (await hasIdentityWindow(row.id)) continue;
      const ctx = await ClientMessagesService.getContext(row.id);
      if (!ctx?.to) continue;
      // Posted already, also when only staff recorded it: nothing "will be".
      if (releasedByPersonOnly(row) && (await postedByDate([row.id])).size)
        continue;
      // Not marked as sent: once the withdrawal is recorded as not effective
      // and nothing blocks the filing, it goes out if the date is still ahead.
      if ((await updatesHeld(row.id)) || (await notReadyToFile(row.id))) {
        await noteFilingDateNotTold(row, today);
        continue;
      }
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
    return { released, readyForRelease, confirmationsSent };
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
