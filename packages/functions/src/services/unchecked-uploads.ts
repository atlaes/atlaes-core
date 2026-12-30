/**
 * Uploads the automatic check could not confirm (handover v1.2 ch. 03):
 * the client may go on, staff look at the file, and nothing is released
 * until they have. GPR only; other services never set the reason on a
 * claim document.
 *
 *   not_recognised           read, looks like something else; the client
 *                            chose "Continue with manual verification"
 *   recognition_unavailable  the recognition service was down or could not
 *                            read the file
 *   partly_read              a passport with fields the recognition did not
 *                            find or that do not match the scan
 *
 * One staff task per claim ("upload_check") from the order on, until every
 * such file is verified or replaced.
 */

import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  type ClaimDocumentRole,
} from '../drizzle/schema/claims';
import { auditLogs, documents } from '../drizzle/schema/shared';
import { endedState, type EndedState } from './claim-ended';
import { guarded, type By } from './staff-tasks/sources';
import {
  closeForSource,
  openForSource,
  type Executor,
} from './staff-tasks/store';

export const UNCHECKED_REASONS = [
  'not_recognised',
  'recognition_unavailable',
  'partly_read',
] as const;
export type UncheckedReason = (typeof UNCHECKED_REASONS)[number];

/** Documents the platform reads automatically at the upload. */
export const RECOGNISED_ROLES: readonly ClaimDocumentRole[] = [
  'passport',
  'abmeldung',
  'deceased_passport',
  'death_certificate',
  'marriage_certificate',
];

/** Shown to staff. */
export const UNCHECKED_REASON_LABELS: Record<UncheckedReason, string> = {
  not_recognised:
    'The automatic check did not recognise this document. The client says it is the right one.',
  recognition_unavailable: 'The automatic check could not read this file.',
  partly_read:
    'The automatic check could not read every field of this passport. Compare the details with the file.',
};

const PASSPORT_ROLES: readonly ClaimDocumentRole[] = [
  'passport',
  'deceased_passport',
];
/** What a passport shows and the form asks for. */
const PASSPORT_FIELDS = [
  'firstName',
  'lastName',
  'dateOfBirth',
  'gender',
  'placeOfBirth',
  'nationality',
  'passportNumber',
  'passportIssueDate',
  'passportExpiryDate',
] as const;

const isPartlyRead = (ocrData: unknown): boolean =>
  PASSPORT_FIELDS.some((f) => {
    const value = (ocrData as Record<string, unknown>)[f];
    return typeof value !== 'string' || !value.trim();
  });

/**
 * Why staff have to look at a file being attached to a GPR claim; null when
 * it was read, or the role is never read automatically.
 */
export function uncheckedReasonOnAttach(
  role: ClaimDocumentRole,
  doc: {
    ocrData: unknown;
    uncheckedReason: string | null;
    checkedAt: Date | null;
  }
): UncheckedReason | null {
  if (!RECOGNISED_ROLES.includes(role) || doc.checkedAt) return null;
  if (doc.uncheckedReason) return doc.uncheckedReason as UncheckedReason;
  if (!doc.ocrData) return 'recognition_unavailable';
  return PASSPORT_ROLES.includes(role) && isPartlyRead(doc.ocrData)
    ? 'partly_read'
    : null;
}

export interface UncheckedUpload {
  documentId: string;
  role: ClaimDocumentRole;
  fileName: string;
  reason: UncheckedReason;
}

/** Files on this GPR claim staff still have to look at. */
export async function openUncheckedUploads(
  claim: { id: string },
  exec: Executor = db
): Promise<UncheckedUpload[]> {
  const rows = await exec
    .select({
      documentId: documents.id,
      role: claimDocuments.documentRole,
      fileName: documents.fileName,
      reason: documents.uncheckedReason,
    })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .innerJoin(claimsTable, eq(claimsTable.id, claimDocuments.claimId))
    .where(
      and(
        eq(claimDocuments.claimId, claim.id),
        eq(claimsTable.caseType, 'drv_refund'),
        isNotNull(documents.uncheckedReason),
        isNull(documents.checkedAt)
      )
    )
    .orderBy(asc(claimDocuments.createdAt), asc(documents.id));
  return rows as UncheckedUpload[];
}

const taskKey = (claimId: string) => `upload_check:${claimId}`;

/**
 * Opens or closes the staff task of a claim to match its files. Nothing is
 * opened for a draft: the client may still replace the file.
 */
export function syncUploadTask(
  exec: Executor,
  claimId: string,
  by: By
): Promise<void> {
  return guarded(exec, 'upload check', { claimId }, async (tx) => {
    const [claim] = await tx
      .select({
        status: claimsTable.status,
        ended: sql<EndedState | null>`${endedState}`,
      })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (claim?.status === 'draft') return;
    const open = claim ? await openUncheckedUploads({ id: claimId }, tx) : [];
    if (!claim || claim.ended || open.length === 0) {
      await closeForSource(
        tx,
        { dedupeKeys: [taskKey(claimId)] },
        by,
        claim?.ended === 'withdrawn' ? 'cancelled' : 'done'
      );
      return;
    }
    await openForSource(tx, {
      type: 'upload_check',
      dedupeKey: taskKey(claimId),
      source: { type: 'claim_upload', id: claimId },
      claimId,
      receivedAt: new Date(),
      rule: 'upload_not_checked',
      actorId: by.actorId,
      reopenReason: by.reason,
    });
  });
}

/** Staff looked at the file: it is the right document and readable. */
export async function verifyUpload(
  claimId: string,
  documentId: string,
  staffId: string
): Promise<void> {
  await db.transaction(async (tx: any) => {
    const upload = (await openUncheckedUploads({ id: claimId }, tx)).find(
      (u) => u.documentId === documentId
    );
    if (!upload)
      throw new Error(
        'Invalid document: this file is not waiting for a check; reload the page'
      );
    const [updated] = await tx
      .update(documents)
      .set({ checkedAt: new Date(), checkedBy: staffId })
      .where(and(eq(documents.id, documentId), isNull(documents.checkedAt)))
      .returning({ id: documents.id });
    if (!updated)
      throw new Error(
        'Invalid document: this file is not waiting for a check; reload the page'
      );
    const [claim] = await tx
      .select({ state: claimsTable.workflowState, status: claimsTable.status })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    const state = claim?.state ?? claim?.status ?? 'submitted';
    const details = {
      documentId,
      documentRole: upload.role,
      fileName: upload.fileName,
      reason: upload.reason,
    };
    await tx.insert(claimWorkflowStates).values({
      claimId,
      state,
      previousState: state,
      triggeredBy: 'admin',
      metadata: { action: 'upload_verified', ...details },
    });
    await tx.insert(auditLogs).values({
      userId: staffId,
      action: 'claim_upload_verified',
      resource: 'claim',
      resourceId: claimId,
      details,
    });
    await syncUploadTask(tx, claimId, {
      actorId: staffId,
      reason: 'Upload verified',
    });
  });
}
