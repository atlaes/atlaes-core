/**
 * Versions of a claim's documents (handover v1.2 ch. 06 "Preserve previous
 * versions internally"). `claim_documents` is always what is current, so
 * everything that reads it (packs, previews, the client's account) gets
 * only that. A file that is replaced moves to `claim_document_versions`,
 * seen by staff only.
 */

import { and, desc, eq, notInArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimDocuments } from '../drizzle/schema/claims';
import {
  claimDocumentVersions,
  type ClaimDocumentVersionRow,
} from '../drizzle/schema/client-requests';
import { clientTaskDocuments } from '../drizzle/schema/client-updates';
import { documents, users } from '../drizzle/schema/shared';
import { onceMigrated } from './client-requests/store';
import { whenTableExists } from '../utils/missing-table';

type Executor = Pick<typeof db, 'select' | 'insert' | 'delete'>;

/**
 * Makes `documentId` a current file of this role. The files that were
 * current become earlier versions, except those in `keep` (sent in the
 * same round) and the file itself.
 */
export async function putCurrentDocument(
  tx: Executor,
  input: {
    claimId: string;
    role: string;
    documentId: string;
    /** Staff member or client who replaced it. */
    by: string | null;
    reason: string;
    requestId?: string | null;
    keep?: string[];
  }
): Promise<{ superseded: number }> {
  const stay = [input.documentId, ...(input.keep ?? [])];
  const ofRole = and(
    eq(claimDocuments.claimId, input.claimId),
    eq(claimDocuments.documentRole, input.role)
  );
  const old: { documentId: string; createdAt: Date | null }[] = await tx
    .delete(claimDocuments)
    .where(and(ofRole, notInArray(claimDocuments.documentId, stay)))
    .returning({
      documentId: claimDocuments.documentId,
      createdAt: claimDocuments.createdAt,
    });
  if (old.length)
    await onceMigrated(() =>
      tx.insert(claimDocumentVersions).values(
        old.map((o) => ({
          claimId: input.claimId,
          documentId: o.documentId,
          documentRole: input.role,
          addedAt: o.createdAt,
          supersededBy: input.by,
          replacedByDocumentId: input.documentId,
          requestId: input.requestId ?? null,
          reason: input.reason,
        }))
      )
    );
  const [there] = await tx
    .select({ id: claimDocuments.id })
    .from(claimDocuments)
    .where(and(ofRole, eq(claimDocuments.documentId, input.documentId)))
    .limit(1);
  if (!there)
    await tx.insert(claimDocuments).values({
      claimId: input.claimId,
      documentId: input.documentId,
      documentRole: input.role,
      // Not the time of the transaction: files put in place together keep
      // their order for everything that sorts by it.
      createdAt: sql`clock_timestamp()`,
    });
  return { superseded: old.length };
}

/** Takes one file out of the claim's documents; nothing takes its place. */
export async function makeEarlier(
  tx: Executor,
  input: {
    claimId: string;
    documentId: string;
    by: string;
    reason: string;
    requestId?: string | null;
  }
): Promise<void> {
  const old: { role: string; createdAt: Date | null }[] = await tx
    .delete(claimDocuments)
    .where(
      and(
        eq(claimDocuments.claimId, input.claimId),
        eq(claimDocuments.documentId, input.documentId)
      )
    )
    .returning({
      role: claimDocuments.documentRole,
      createdAt: claimDocuments.createdAt,
    });
  if (old.length)
    await onceMigrated(() =>
      tx.insert(claimDocumentVersions).values(
        old.map((o) => ({
          claimId: input.claimId,
          documentId: input.documentId,
          documentRole: o.role,
          addedAt: o.createdAt,
          supersededBy: input.by,
          requestId: input.requestId ?? null,
          reason: input.reason,
        }))
      )
    );
}

export interface EarlierVersion extends Pick<
  ClaimDocumentVersionRow,
  | 'id'
  | 'documentId'
  | 'documentRole'
  | 'addedAt'
  | 'supersededAt'
  | 'replacedByDocumentId'
  | 'requestId'
  | 'reason'
> {
  fileName: string;
  fileType: string;
  fileSize: number | null;
  supersededBy: string | null;
}

/** Newest first. Staff only. */
export async function earlierVersions(
  claimId: string
): Promise<EarlierVersion[]> {
  return whenTableExists(
    () =>
      db
        .select({
          id: claimDocumentVersions.id,
          documentId: claimDocumentVersions.documentId,
          documentRole: claimDocumentVersions.documentRole,
          addedAt: claimDocumentVersions.addedAt,
          supersededAt: claimDocumentVersions.supersededAt,
          replacedByDocumentId: claimDocumentVersions.replacedByDocumentId,
          requestId: claimDocumentVersions.requestId,
          reason: claimDocumentVersions.reason,
          fileName: documents.fileName,
          fileType: documents.fileType,
          fileSize: documents.fileSize,
          supersededBy: users.email,
        })
        .from(claimDocumentVersions)
        .innerJoin(
          documents,
          eq(documents.id, claimDocumentVersions.documentId)
        )
        .leftJoin(users, eq(users.id, claimDocumentVersions.supersededBy))
        .where(eq(claimDocumentVersions.claimId, claimId))
        .orderBy(desc(claimDocumentVersions.supersededAt)),
    []
  );
}

/**
 * A file of this claim that is not one of its current documents, for its
 * download by staff: an earlier version, or what the client sent for a
 * request.
 */
export async function claimFileForStaff(
  claimId: string,
  documentId: string
): Promise<{
  s3Key: string;
  fileName: string;
  fileType: string;
  /** What it was on the claim; the document's own type for a sent file. */
  documentRole: string;
} | null> {
  const [sent, earlier] = await Promise.all([
    db
      .select({ id: clientTaskDocuments.documentId })
      .from(clientTaskDocuments)
      .where(
        and(
          eq(clientTaskDocuments.claimId, claimId),
          eq(clientTaskDocuments.documentId, documentId)
        )
      )
      .limit(1),
    whenTableExists<{ role: string }[]>(
      () =>
        db
          .select({ role: claimDocumentVersions.documentRole })
          .from(claimDocumentVersions)
          .where(
            and(
              eq(claimDocumentVersions.claimId, claimId),
              eq(claimDocumentVersions.documentId, documentId)
            )
          )
          .limit(1),
      []
    ),
  ]);
  if (!sent.length && !earlier.length) return null;
  const [doc] = await db
    .select({
      s3Key: documents.s3Key,
      fileName: documents.fileName,
      fileType: documents.fileType,
      documentType: documents.documentType,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  if (!doc) return null;
  const { documentType, ...file } = doc;
  return { ...file, documentRole: earlier[0]?.role ?? documentType ?? '' };
}
