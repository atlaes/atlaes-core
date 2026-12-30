/**
 * A document the client uploaded for a request: stored with the request and
 * put in front of staff. The one place an upload path calls.
 *
 * `documentId` is the key of the upload. Calling it again for the same
 * document changes nothing: no second row, no second task, and a document
 * staff checked stays checked.
 */

import { sql } from 'drizzle-orm';
import { StaffTaskSources } from './staff-tasks/sources';

export interface ReturnedDocument {
  claimId: string;
  /** Of the request it was uploaded for. */
  requestId: string;
  documentId: string;
  uploadedBy: string;
}

/**
 * Names only the columns every version of the table has: right after a
 * deploy the client's upload arrives before the migrations ran, and must be
 * stored all the same.
 */
const link = (exec: any, d: ReturnedDocument) =>
  exec.execute(sql`
    insert into claims.client_task_documents
      (claim_id, customer_task_id, document_id, uploaded_by)
    select ${d.claimId}::uuid, ${d.requestId}::uuid, ${d.documentId}::uuid, ${d.uploadedBy}::uuid
    where not exists (
      select 1 from claims.client_task_documents where document_id = ${d.documentId}::uuid
    )`);

/**
 * `check: false`: another check has its own task for this upload (a
 * correction of the ATLAES check). A request that has a "correction_review"
 * task gets no second one in any case (StaffTaskSources).
 */
export async function documentReturned(
  exec: any,
  d: ReturnedDocument,
  opts: { check?: boolean } = {}
): Promise<void> {
  await link(exec, d);
  if (opts.check === false) return;
  await StaffTaskSources.returnedDocuments(exec, d.claimId, d.requestId, {
    actorId: null,
    reason: 'Document uploaded',
  });
}
