import { and, eq, isNull, notInArray, or, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { documents } from '../drizzle/schema/shared';
import { payoutDecisions } from '../drizzle/schema/payout';

/** Stored under a person's id, but shown elsewhere under other rules. */
const NOT_IN_OWN_LIST = [
  // Transfer evidence: on the payout once staff published it.
  'payment_confirmation',
  // Uploaded by the law firm: only in its portal, by rights.
  'drv_letter',
  'correspondence',
];

/** The documents a person uploaded for their own case, oldest first. */
export function listOwnDocuments(userId: string) {
  return db
    .select({
      id: documents.id,
      fileName: documents.fileName,
      fileType: documents.fileType,
      fileSize: documents.fileSize,
      documentType: documents.documentType,
      status: documents.status,
      createdAt: documents.createdAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.userId, userId),
        // A decision staff recorded is internal until it is published.
        sql`not exists (select 1 from ${payoutDecisions} where ${payoutDecisions.documentId} = ${documents.id} and ${payoutDecisions.publishedAt} is null and ${payoutDecisions.createdBy} is distinct from ${documents.userId} and ${documents.documentType} = 'drv_refund_decision')`,
        or(
          isNull(documents.documentType),
          notInArray(documents.documentType, NOT_IN_OWN_LIST)
        )
      )
    )
    .orderBy(documents.createdAt);
}
