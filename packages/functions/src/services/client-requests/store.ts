/**
 * The requests to a client: every write goes through here. For other
 * services; each function runs in the caller's transaction, keeps the
 * history and the staff tasks in line, and sends nothing.
 *
 *   openRequest     a new request; with `sourceKey` once per cause
 *   returnRequest   something came back from the client → received
 *   acceptRequest   staff took it → accepted
 *   closeRequest    settled another way, with a reason → closed
 *   closeRequests   the same for all active ones of some kinds of a claim
 *   reopenRequest   the next round, with a reason → open
 *
 * While a `correction` is open, a claim in the ATLAES check stays
 * "changes requested"; with the last one back it is up for the check again.
 * To ask for a correction use ClaimReviewService.requestCorrection: it also
 * takes the case back from the law firm.
 */

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import { whenTableExists } from '../../utils/missing-table';
import { StaffTaskSources } from '../staff-tasks/sources';
import type { Executor } from '../staff-tasks/store';
import {
  buttonFor,
  isActive,
  type RequestAccepts,
  type RequestAction,
  type RequestKind,
} from './rules';

export class ClientRequestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
    readonly code?: string
  ) {
    super(message);
    this.name = 'ClientRequestError';
  }
}

/** Who did it. `actorId` null: the system. */
export interface By {
  actorId: string | null;
  byClient?: boolean;
}

export interface NewRequest {
  claimId: string;
  kind: RequestKind;
  /** What the client reads. */
  text: string;
  title?: string | null;
  accepts?: RequestAccepts;
  button?: string;
  /** The claim document an upload replaces … */
  documentRole?: string | null;
  /** … unless only this page or field is wanted. */
  part?: string | null;
  /** The client's date and the real one, YYYY-MM-DD. */
  dueDate?: string | null;
  officeDeadline?: string | null;
  contactLogId?: string | null;
  letterId?: string | null;
  formDocumentId?: string | null;
  /** One request per cause, e.g. `kontenklaerung:<claimId>`. */
  sourceKey?: string | null;
}

export async function addEvent(
  tx: Executor,
  r: Pick<ClientRequestRow, 'id' | 'round'>,
  action: RequestAction,
  by: By,
  text: string | null = null,
  details: Record<string, unknown> | null = null
): Promise<void> {
  await tx.insert(clientRequestEvents).values({
    requestId: r.id,
    round: r.round,
    action,
    actorId: by.actorId,
    byClient: !!by.byClient,
    text,
    details,
    // Several in one transaction keep their order.
    createdAt: new Date(),
  });
}

export async function patchRequest(
  tx: Executor,
  id: string,
  patch: Partial<typeof clientRequests.$inferInsert>
): Promise<ClientRequestRow> {
  const [row] = await tx
    .update(clientRequests)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(clientRequests.id, id))
    .returning();
  return row;
}

/** Locked for the rest of the transaction. */
export async function lockRequest(
  tx: Executor,
  id: string
): Promise<ClientRequestRow> {
  const [row] = await tx
    .select()
    .from(clientRequests)
    .where(eq(clientRequests.id, id))
    .for('update')
    .limit(1);
  if (!row) throw new ClientRequestError('Request not found', 404);
  return row;
}

/** Staff tasks, and for corrections the claim's place in the ATLAES check. */
export async function settled(
  tx: Executor,
  request: Pick<ClientRequestRow, 'id' | 'claimId' | 'kind'>,
  by: By,
  reason: string,
  opts: { movedDate?: string } = {}
): Promise<void> {
  const { claimId } = request;
  const who = { actorId: by.byClient ? null : by.actorId, reason };
  if (request.kind === 'correction') {
    const [n] = await tx
      .select({
        open: sql<number>`count(*) filter (where ${clientRequests.state} = 'open')::int`,
        received: sql<number>`count(*) filter (where ${clientRequests.state} = 'received')::int`,
      })
      .from(clientRequests)
      .where(
        and(
          eq(clientRequests.claimId, claimId),
          eq(clientRequests.kind, 'correction')
        )
      );
    const now = new Date();
    const [from, to] = n.open
      ? (['pending', 'changes_requested'] as const)
      : (['changes_requested', 'pending'] as const);
    // Conditional in SQL: an approval made meanwhile is not undone.
    await tx
      .update(claimsTable)
      .set({ reviewStatus: to, reviewStatusAt: now, updatedAt: now })
      .where(
        and(eq(claimsTable.id, claimId), eq(claimsTable.reviewStatus, from))
      );
    // Nothing left to check of what came back: the application itself.
    if (!n.open && !n.received)
      await StaffTaskSources.reviewStarted(tx, claimId, who.actorId);
  }
  if (opts.movedDate)
    await StaffTaskSources.requestsChanged(tx, claimId, who, opts);
  await StaffTaskSources.reviewChanged(tx, claimId, who);
}

const askedReason = (r: Pick<ClientRequestRow, 'kind'>) =>
  r.kind === 'correction'
    ? 'Correction requested from the client'
    : 'Asked the client';

export async function openRequest(
  tx: Executor,
  input: NewRequest,
  by: By
): Promise<{ request: ClientRequestRow; created: boolean }> {
  const accepts = input.accepts ?? 'files';
  const [row] = await tx
    .insert(clientRequests)
    .values({
      claimId: input.claimId,
      kind: input.kind,
      title: input.title?.trim() || null,
      text: input.text.trim(),
      accepts,
      button: input.button ?? buttonFor(accepts),
      documentRole: input.documentRole ?? null,
      part: input.part?.trim() || null,
      dueDate: input.dueDate ?? null,
      officeDeadline: input.officeDeadline ?? null,
      contactLogId: input.contactLogId ?? null,
      letterId: input.letterId ?? null,
      formDocumentId: input.formDocumentId ?? null,
      sourceKey: input.sourceKey ?? null,
      requestedBy: by.actorId,
    })
    .onConflictDoNothing({ target: clientRequests.sourceKey })
    .returning();
  if (!row) {
    const [found] = await tx
      .select()
      .from(clientRequests)
      .where(eq(clientRequests.sourceKey, input.sourceKey!))
      .limit(1);
    return { request: found, created: false };
  }
  await addEvent(tx, row, 'opened', by, row.text, {
    dueDate: row.dueDate,
    officeDeadline: row.officeDeadline,
  });
  await settled(tx, row, by, askedReason(row));
  return { request: row, created: true };
}

/** The client sent something. More of the same round may follow. */
export async function returnRequest(
  tx: Executor,
  id: string,
  by: By,
  what: { answer: string } | { documentId: string; fileName: string }
): Promise<ClientRequestRow> {
  const before = await lockRequest(tx, id);
  if (!isActive(before.state))
    throw new ClientRequestError('This request is closed', 409, 'closed');
  const row = await patchRequest(tx, id, {
    state: 'received',
    receivedAt: before.receivedAt ?? new Date(),
    // Nothing left to wait for.
    expectedDate: null,
  });
  if ('answer' in what) await addEvent(tx, row, 'answered', by, what.answer);
  else await addEvent(tx, row, 'uploaded', by, null, what);
  await settled(tx, row, by, 'The client answered');
  return row;
}

const ended = { helpAskedAt: null, expectedDate: null };

export async function acceptRequest(
  tx: Executor,
  id: string,
  by: By,
  note: string | null = null
): Promise<ClientRequestRow> {
  const before = await lockRequest(tx, id);
  if (before.state !== 'received')
    throw new ClientRequestError(
      before.state === 'open'
        ? 'Nothing came back from the client yet. Close it with a reason instead.'
        : 'This request is settled already',
      409,
      'wrong_state'
    );
  const row = await patchRequest(tx, id, {
    ...ended,
    state: 'accepted',
    closedAt: new Date(),
    closedBy: by.actorId,
    closeReason: note,
  });
  await addEvent(tx, row, 'accepted', by, note);
  await settled(tx, row, by, note ?? 'Accepted');
  return row;
}

export async function closeRequest(
  tx: Executor,
  id: string,
  by: By,
  reason: string
): Promise<ClientRequestRow> {
  const before = await lockRequest(tx, id);
  if (!isActive(before.state))
    throw new ClientRequestError(
      'This request is settled already',
      409,
      'wrong_state'
    );
  const row = await patchRequest(tx, id, {
    ...ended,
    state: 'closed',
    closedAt: new Date(),
    closedBy: by.actorId,
    closeReason: reason,
  });
  await addEvent(tx, row, 'closed', by, reason);
  await settled(tx, row, by, reason);
  return row;
}

/**
 * All active requests of these kinds: what came back counts as accepted,
 * the rest is closed. Returns their ids.
 */
export async function closeRequests(
  tx: Executor,
  where: { claimId: string; kinds: RequestKind[] },
  by: By,
  reason: string
): Promise<string[]> {
  // Nothing to do while the table does not exist.
  const rows = (await activeRequests(where.claimId, tx)).filter((r) =>
    where.kinds.includes(r.kind)
  );
  for (const r of rows)
    if (r.state === 'received') await acceptRequest(tx, r.id, by, reason);
    else await closeRequest(tx, r.id, by, reason);
  return rows.map((r) => r.id);
}

export async function reopenRequest(
  tx: Executor,
  id: string,
  by: By,
  input: {
    /** The client reads it. */
    reason: string;
    /** Only this page or field; null: all of it. Default: as before. */
    part?: string | null;
    accepts?: RequestAccepts;
    dueDate?: string | null;
    officeDeadline?: string | null;
  }
): Promise<ClientRequestRow> {
  const before = await lockRequest(tx, id);
  const accepts = input.accepts ?? before.accepts;
  const row = await patchRequest(tx, id, {
    ...ended,
    state: 'open',
    round: before.round + 1,
    reopenReason: input.reason,
    accepts,
    ...(accepts !== before.accepts ? { button: buttonFor(accepts) } : {}),
    ...(input.part !== undefined ? { part: input.part?.trim() || null } : {}),
    // A date that has passed would be overdue at once.
    dueDate: input.dueDate ?? null,
    ...(input.officeDeadline !== undefined
      ? { officeDeadline: input.officeDeadline }
      : {}),
    receivedAt: null,
    closedAt: null,
    closedBy: null,
    closeReason: null,
  });
  await addEvent(tx, row, 'reopened', by, input.reason, {
    part: row.part,
    dueDate: row.dueDate,
  });
  await settled(tx, row, by, askedReason(row));
  return row;
}

// ------------------------------------------------------------------- reads

/** Open or being checked, oldest first. */
export async function activeRequests(
  claimId: string,
  exec: Executor = db
): Promise<ClientRequestRow[]> {
  return (await activeRequestsOf([claimId], exec)).get(claimId) ?? [];
}

export async function activeRequestsOf(
  claimIds: string[],
  exec: Executor = db
): Promise<Map<string, ClientRequestRow[]>> {
  const out = new Map<string, ClientRequestRow[]>();
  if (!claimIds.length) return out;
  const rows: ClientRequestRow[] = await whenTableExists(
    () =>
      // A savepoint: a missing table must not end the caller's transaction.
      exec.transaction((tx: any) =>
        tx
          .select()
          .from(clientRequests)
          .where(
            and(
              inArray(clientRequests.claimId, claimIds),
              inArray(clientRequests.state, ['open', 'received'])
            )
          )
          .orderBy(asc(clientRequests.createdAt))
      ),
    []
  );
  for (const r of rows) out.set(r.claimId, [...(out.get(r.claimId) ?? []), r]);
  return out;
}

/**
 * The client has something to do on this claim. "Nothing at the moment",
 * in the account and in e-mails, only when this is false.
 */
export async function clientHasSomethingToDo(
  claimId: string,
  exec: Executor = db
): Promise<boolean> {
  return (await activeRequests(claimId, exec)).some((r) => r.state === 'open');
}
