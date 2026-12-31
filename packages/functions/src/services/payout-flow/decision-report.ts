/**
 * "Report a missing period or amount" (refund decision & payout release
 * spec v1.5, screen 1a). The client writes a draft, uploads files one by
 * one and submits once. Submitting needs a description and either a file
 * or the explicit "no evidence" statement; it saves the report and
 * completes the review together, files no objection and never blocks the
 * payout. Documents can still be added to a submitted report.
 */

import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { deleteFile, getPresignedUrl } from '../../utils/s3';
import { documents } from '../../drizzle/schema/shared';
import { claimDocuments } from '../../drizzle/schema/claims';
import {
  payoutCustomerInputs,
  payoutDecisions,
} from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { sendOpsLawFirmActivityEmail } from '../email';
import { mailBrandForClaim } from '../mail-brand';
import { adminCaseUrl } from '../client-updates';
import { PayoutEmailService } from '../payout-emails';
import { StaffTaskSources } from '../staff-tasks/sources';
import { formalDeadline, todayBerlin } from './deadlines';
import {
  checkUpload,
  claimantName,
  hasFormalDeadline,
  PayoutFlowError,
  PayoutFlowService,
  type Actor,
} from '.';

type InputRow = typeof payoutCustomerInputs.$inferSelect;

const MAX_FILES = 20;
const MAX_TEXT = 5000;
const CLOSED = 'This review is no longer open';

export interface ReportFile {
  id: string;
  name: string;
  size: number | null;
}

export interface ReportDraftView {
  description: string;
  noEvidence: boolean;
  files: ReportFile[];
}

export interface ReportView {
  id: string;
  decisionId: string | null;
  createdAt: string | null;
  status: string;
  description: string;
  /** Files are on the report, or staff still need evidence. */
  evidence: 'received' | 'needed';
  files: ReportFile[];
}

export interface AdminReportView extends ReportView {
  noEvidence: boolean;
  files: (ReportFile & { url: string | null })[];
}

const idsOf = (r: InputRow) => (r.documentIds ?? []) as string[];

async function filesOf(
  rows: InputRow[]
): Promise<Map<string, ReportFile & { s3Key: string }>> {
  const ids = [...new Set(rows.flatMap(idsOf))];
  if (!ids.length) return new Map();
  const docs = await db
    .select({
      id: documents.id,
      name: documents.fileName,
      size: documents.fileSize,
      s3Key: documents.s3Key,
    })
    .from(documents)
    .where(inArray(documents.id, ids));
  return new Map(docs.map((d) => [d.id, d]));
}

function view(
  row: InputRow,
  files: Map<string, ReportFile & { s3Key: string }>
): ReportView {
  const own = idsOf(row).flatMap((id) => {
    const f = files.get(id);
    return f ? [{ id: f.id, name: f.name, size: f.size ?? null }] : [];
  });
  const at = row.submittedAt ?? row.createdAt;
  return {
    id: row.id,
    decisionId: row.decisionId ?? null,
    createdAt: at ? at.toISOString() : null,
    status: row.status,
    description: row.description,
    evidence: own.length ? 'received' : 'needed',
    files: own,
  };
}

const count = (k: number) => `${k} file${k === 1 ? '' : 's'}`;

export class DecisionReportService {
  // ---------------- reading ----------------

  private static async draftRow(decisionId: string): Promise<InputRow | null> {
    const [row] = await db
      .select()
      .from(payoutCustomerInputs)
      .where(
        and(
          eq(payoutCustomerInputs.decisionId, decisionId),
          eq(payoutCustomerInputs.status, 'draft')
        )
      )
      .limit(1);
    return row ?? null;
  }

  static async draft(decisionId: string): Promise<ReportDraftView | null> {
    const row = await this.draftRow(decisionId);
    if (!row) return null;
    const v = view(row, await filesOf([row]));
    if (!v.description && !row.noEvidence && !v.files.length) return null;
    return {
      description: v.description,
      // An upload that finished last replaces the statement.
      noEvidence: row.noEvidence && !v.files.length,
      files: v.files,
    };
  }

  /** Latest submitted report of the case. */
  static async latest(claimId: string): Promise<ReportView | null> {
    const [row] = await this.submittedRows(claimId, 1);
    return row ? view(row, await filesOf([row])) : null;
  }

  private static submittedRows(
    claimId: string,
    limit: number
  ): Promise<InputRow[]> {
    return db
      .select()
      .from(payoutCustomerInputs)
      .where(
        and(
          eq(payoutCustomerInputs.claimId, claimId),
          ne(payoutCustomerInputs.status, 'draft')
        )
      )
      .orderBy(desc(payoutCustomerInputs.createdAt))
      .limit(limit);
  }

  static async forAdmin(claimId: string): Promise<AdminReportView[]> {
    const rows = await this.submittedRows(claimId, 50);
    const files = await filesOf(rows);
    return Promise.all(
      rows.map(async (row) => {
        const v = view(row, files);
        return {
          ...v,
          noEvidence: row.noEvidence,
          files: await Promise.all(
            v.files.map(async (f) => ({
              ...f,
              url: await getPresignedUrl(files.get(f.id)!.s3Key, 900),
            }))
          ),
        };
      })
    );
  }

  // ---------------- draft ----------------

  private static async openDraft(
    userId: string,
    decisionId: string
  ): Promise<{
    claim: Awaited<ReturnType<typeof PayoutFlowService.getClaim>>;
    row: InputRow;
  }> {
    const { claim, decision } = await PayoutFlowService.decisionForUser(
      userId,
      decisionId
    );
    if (decision.reviewOutcome) throw new PayoutFlowError(CLOSED, 409);
    await db
      .insert(payoutCustomerInputs)
      .values({
        claimId: claim.id,
        decisionId,
        kind: 'missing_periods',
        description: '',
        status: 'draft',
        createdBy: userId,
      })
      .onConflictDoNothing();
    const row = await this.draftRow(decisionId);
    if (!row) throw new PayoutFlowError(CLOSED, 409);
    return { claim, row };
  }

  static async saveDraft(
    userId: string,
    decisionId: string,
    patch: { description: string; noEvidence: boolean }
  ): Promise<void> {
    const { row } = await this.openDraft(userId, decisionId);
    await db
      .update(payoutCustomerInputs)
      .set({
        description: patch.description.slice(0, MAX_TEXT),
        noEvidence: patch.noEvidence,
      })
      .where(
        and(
          eq(payoutCustomerInputs.id, row.id),
          eq(payoutCustomerInputs.status, 'draft')
        )
      );
  }

  static async addDraftFile(
    userId: string,
    decisionId: string,
    file: File
  ): Promise<ReportFile> {
    checkUpload(file);
    const { claim, row } = await this.openDraft(userId, decisionId);
    if (idsOf(row).length >= MAX_FILES)
      throw new PayoutFlowError(`Too many files (max ${MAX_FILES}).`);
    // Attached to the case (staff, law firm) only on submission.
    const id = await PayoutFlowService.storeFile(
      claim,
      'payslips',
      {
        name: file.name,
        type: file.type,
        bytes: Buffer.from(await file.arrayBuffer()),
      },
      'payslip',
      null
    );
    // Appended in SQL: several uploads can finish at the same time.
    const added = await db
      .update(payoutCustomerInputs)
      .set({
        documentIds: sql`coalesce(${payoutCustomerInputs.documentIds}, '[]'::jsonb) || to_jsonb(${id}::text)`,
        noEvidence: false,
      })
      .where(
        and(
          eq(payoutCustomerInputs.id, row.id),
          eq(payoutCustomerInputs.status, 'draft')
        )
      )
      .returning({ id: payoutCustomerInputs.id });
    if (!added.length) {
      await this.deleteDocuments([id]);
      throw new PayoutFlowError(CLOSED, 409);
    }
    return { id, name: file.name, size: file.size };
  }

  static async removeDraftFile(
    userId: string,
    decisionId: string,
    documentId: string
  ): Promise<void> {
    const { row } = await this.openDraft(userId, decisionId);
    if (!idsOf(row).includes(documentId)) return;
    const removed = await db
      .update(payoutCustomerInputs)
      .set({
        documentIds: sql`${payoutCustomerInputs.documentIds} - ${documentId}::text`,
      })
      .where(
        and(
          eq(payoutCustomerInputs.id, row.id),
          eq(payoutCustomerInputs.status, 'draft')
        )
      )
      .returning({ id: payoutCustomerInputs.id });
    if (removed.length) await this.deleteDocuments([documentId]);
  }

  /** The client confirmed the decision instead: the draft is dropped. */
  static async discardDraft(decisionId: string): Promise<void> {
    const gone = await db
      .delete(payoutCustomerInputs)
      .where(
        and(
          eq(payoutCustomerInputs.decisionId, decisionId),
          eq(payoutCustomerInputs.status, 'draft')
        )
      )
      .returning();
    await this.deleteDocuments(gone.flatMap(idsOf));
  }

  private static async deleteDocuments(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const rows = await db
      .delete(documents)
      .where(inArray(documents.id, ids))
      .returning({ s3Key: documents.s3Key });
    for (const r of rows) {
      await deleteFile(r.s3Key).catch((error) =>
        logger.warn('Payout: report file not deleted', toErrorMeta(error))
      );
    }
  }

  // ---------------- submission ----------------

  static async submit(
    userId: string,
    decisionId: string,
    input: { description: string; noEvidence: boolean; files?: File[] }
  ): Promise<{ inputId: string }> {
    const text = input.description.trim();
    if (!text)
      throw new PayoutFlowError('Please describe what is missing or wrong.');
    if (text.length > MAX_TEXT)
      throw new PayoutFlowError('Description is too long.');
    const files = input.files ?? [];
    files.forEach((f) => checkUpload(f));
    for (const f of files) await this.addDraftFile(userId, decisionId, f);

    const { claim, decision } = await PayoutFlowService.decisionForUser(
      userId,
      decisionId
    );
    const { row: draft } = await this.openDraft(userId, decisionId);
    // Only a verified date is passed on (bAV: the calculated one).
    const deadline = hasFormalDeadline(claim)
      ? formalDeadline(decision, todayBerlin()).date
      : decision.objectionDeadline;

    // The report and the completed review are saved together, or not at all.
    const report = await db.transaction(async (tx) => {
      const [reviewed] = await tx
        .update(payoutDecisions)
        .set({
          reviewOutcome: 'disputed',
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(payoutDecisions.id, decisionId),
            isNull(payoutDecisions.reviewOutcome)
          )
        )
        .returning({ id: payoutDecisions.id });
      if (!reviewed) throw new PayoutFlowError(CLOSED, 409);
      const [row] = await tx
        .update(payoutCustomerInputs)
        .set({
          status: 'open',
          description: text,
          noEvidence: input.noEvidence,
          objectionDeadline: deadline,
          submittedAt: new Date(),
        })
        .where(
          and(
            eq(payoutCustomerInputs.id, draft.id),
            eq(payoutCustomerInputs.status, 'draft')
          )
        )
        .returning();
      if (!row) throw new PayoutFlowError(CLOSED, 409);
      const ids = idsOf(row);
      if (!ids.length && !input.noEvidence)
        throw new PayoutFlowError(
          'Please upload a payslip, or tell us that you have no evidence at the moment.',
          400,
          'evidence_required'
        );
      if (ids.length) {
        await tx.insert(claimDocuments).values(
          ids.map((documentId) => ({
            claimId: claim.id,
            documentId,
            documentRole: 'payslip',
          }))
        );
        if (row.noEvidence)
          await tx
            .update(payoutCustomerInputs)
            .set({ noEvidence: false })
            .where(eq(payoutCustomerInputs.id, row.id));
      }
      return row;
    });

    const documentIds = idsOf(report);
    const deadlineText =
      deadline ?? 'not verified yet, check with Vividius now';
    const evidence = documentIds.length
      ? count(documentIds.length)
      : 'none, the client has no evidence of the deduction at the moment';
    await sendOpsLawFirmActivityEmail({
      brand: mailBrandForClaim(claim),
      subject: `Missing periods reported: ${claimantName(claim)}`,
      summary: `${claimantName(claim)} reported a missing period or amount on the refund decision.`,
      detailLines: [
        `Objection deadline: ${deadlineText}.`,
        `Evidence uploaded: ${evidence}.`,
        `Client's description: ${text}`,
        'Check the affected months and the employee deductions. No automatic objection or letter, and no promise to the client. The payout continues.',
      ],
      claimUrl: adminCaseUrl(claim.id),
    }).catch(() => false);
    await PayoutFlowService.audit(
      { id: userId },
      'payout_bescheid_disputed',
      claim.id,
      {
        decisionId,
        inputId: report.id,
        documentIds,
        noEvidence: !documentIds.length,
        objectionDeadline: deadline,
      }
    );
    // A reported issue is an admin task, never agreement; it does not
    // block payout authorisation by itself (admin can set a payout hold).
    await PayoutEmailService.openTask(
      { claim, managerEmail: null },
      {
        task: 'review_issue',
        key: `review_issue:${report.id}`,
        releaseId: null,
        urgent: false,
        detail: `The client reported a missing or wrong period or amount (evidence: ${evidence}; objection deadline: ${deadlineText}). Set a payout hold if the payout must wait.`,
      }
    ).catch(() => false);
    await PayoutEmailService.run(claim.id);
    return { inputId: report.id };
  }

  /** "Add documents": stays available after the payout. */
  static async addDocuments(
    userId: string,
    inputId: string,
    files: File[]
  ): Promise<void> {
    if (!files.length) throw new PayoutFlowError('Please choose a file.');
    files.forEach((f) => checkUpload(f));
    const claim = await PayoutFlowService.claimOfItem(
      userId,
      payoutCustomerInputs,
      inputId
    );
    const [row] = await db
      .select()
      .from(payoutCustomerInputs)
      .where(
        and(
          eq(payoutCustomerInputs.id, inputId),
          eq(payoutCustomerInputs.claimId, claim.id),
          ne(payoutCustomerInputs.status, 'draft')
        )
      )
      .limit(1);
    if (!row) throw new PayoutFlowError('Report not found', 404);
    if (idsOf(row).length + files.length > MAX_FILES)
      throw new PayoutFlowError(`Too many files (max ${MAX_FILES}).`);
    const ids: string[] = [];
    for (const f of files) {
      ids.push(
        await PayoutFlowService.storeFile(
          claim,
          'payslips',
          {
            name: f.name,
            type: f.type,
            bytes: Buffer.from(await f.arrayBuffer()),
          },
          'payslip',
          'payslip'
        )
      );
    }
    // New evidence is checked again, also on a report already closed.
    await db
      .update(payoutCustomerInputs)
      .set({
        documentIds: sql`coalesce(${payoutCustomerInputs.documentIds}, '[]'::jsonb) || ${JSON.stringify(ids)}::jsonb`,
        noEvidence: false,
        status: 'open',
        resolvedAt: null,
        resolvedBy: null,
      })
      .where(eq(payoutCustomerInputs.id, inputId));
    await PayoutFlowService.audit(
      { id: userId },
      'payout_report_documents_added',
      claim.id,
      { inputId, documentIds: ids }
    );
    await PayoutEmailService.openTask(
      { claim, managerEmail: null },
      {
        task: 'review_issue',
        key: `review_issue:${inputId}:${ids[0]}`,
        releaseId: null,
        urgent: false,
        detail: `The client added ${count(ids.length)} to the report on the refund decision. Check the affected months and the employee deductions.`,
      }
    ).catch(() => false);
  }

  // ---------------- staff ----------------

  /** Checked by staff: closes the report and its tasks. */
  static async resolve(
    inputId: string,
    note: string | null,
    actor: Actor
  ): Promise<void> {
    const done = {
      status: 'done',
      resolvedAt: new Date(),
      resolvedBy: actor.id,
      resolutionNote: note,
    };
    const [r] = await db
      .update(payoutCustomerInputs)
      .set(done)
      .where(
        and(
          eq(payoutCustomerInputs.id, inputId),
          ne(payoutCustomerInputs.status, 'draft')
        )
      )
      .returning();
    if (!r) throw new PayoutFlowError('Report not found', 404);
    await db
      .update(payoutTasks)
      .set(done)
      .where(
        and(
          eq(payoutTasks.claimId, r.claimId),
          eq(payoutTasks.status, 'open'),
          sql`${payoutTasks.dedupeKey} like ${`review_issue:${inputId}%`}`
        )
      );
    await StaffTaskSources.payoutAlertsChanged(db, r.claimId);
    await PayoutFlowService.audit(
      actor,
      'payout_customer_input_resolved',
      r.claimId,
      { inputId }
    );
  }
}
