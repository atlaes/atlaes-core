/**
 * The minutes between a deploy and its migrations (0075, 0076): the new
 * code runs, its tables and columns do not exist yet. Reads show the single
 * task of before; nothing is written, and whoever tries is told to come
 * back. Can go once 0076 has run everywhere.
 */

import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import type { ClientRequestRow } from '../../drizzle/schema/client-requests';
import { BUTTON_UPLOAD, isRealDate } from './rules';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Rows written before 28 Sep 2026 hold JSON inside a JSON string. */
function decoded(task: unknown): Record<string, unknown> | null {
  try {
    const t = typeof task === 'string' ? JSON.parse(task) : task;
    return t && typeof t === 'object' ? t : null;
  } catch {
    return null;
  }
}

/** 0 or 1 request per claim, from claims.open_customer_task. */
export async function requestsBeforeMigration(
  where: { claimIds: string[] } | { requestId: string; userId: string },
  exec: Pick<typeof db, 'select'> = db
): Promise<ClientRequestRow[]> {
  const task = sql<unknown>`open_customer_task`;
  const rows: { claimId: string; task: unknown }[] = await exec
    .select({ claimId: claimsTable.id, task })
    .from(claimsTable)
    .where(
      'claimIds' in where
        ? and(inArray(claimsTable.id, where.claimIds), isNotNull(task))
        : and(eq(claimsTable.userId, where.userId), isNotNull(task))
    );
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const time = (v: unknown) => {
    const d = new Date(text(v) ?? NaN);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  return rows.flatMap(({ claimId, task: stored }) => {
    const t = decoded(stored);
    const id = text(t?.id);
    if ('requestId' in where && id !== where.requestId) return [];
    if (!t || !id || !UUID.test(id) || !text(t.text)) return [];
    const received = text(t.documentsReceivedAt);
    const due = text(t.dueDate);
    const createdAt = time(t.createdAt) ?? new Date();
    return [
      {
        id,
        claimId,
        kind:
          t.source === 'review'
            ? 'correction'
            : t.contactLogId
              ? 'drv_request'
              : 'evidence',
        title: null,
        text: text(t.text)!,
        accepts: 'files',
        button: text(t.button) ?? BUTTON_UPLOAD,
        documentRole: text(t.documentRole),
        part: null,
        dueDate: due && isRealDate(due) ? due : null,
        officeDeadline: null,
        state: received ? 'received' : 'open',
        round: 1,
        reopenReason: null,
        contactLogId: text(t.contactLogId),
        letterId: null,
        formDocumentId: null,
        sourceKey: null,
        helpAskedAt: null,
        expectedDate: null,
        importNote: null,
        emailedRound: 0,
        requestedBy: null,
        createdAt,
        receivedAt: received ? (time(received) ?? createdAt) : null,
        closedAt: null,
        closedBy: null,
        closeReason: null,
        updatedAt: createdAt,
      } satisfies ClientRequestRow,
    ];
  });
}
