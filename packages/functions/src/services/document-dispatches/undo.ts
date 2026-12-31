/**
 * What a record of forwarded documents settled, and how taking the record
 * back opens it again: the reply to the office is still due then, so the
 * step with the office, the request and its task come back with the dates
 * they had.
 */

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientRequestEvents } from '../../drizzle/schema/client-requests';
import {
  clientTaskDocuments,
  type NextOfficeAction,
} from '../../drizzle/schema/client-updates';
import {
  documentDispatches,
  documentDispatchItems,
  type DispatchUndo,
  type DocumentDispatchItemRow,
  type DocumentDispatchRow,
} from '../../drizzle/schema/document-dispatches';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { endedState } from '../claim-ended';
import {
  addEvent,
  lockRequest,
  patchRequest,
  settled,
} from '../client-requests/store';
import { claimCase } from '../client-updates/case-columns';
import { syncCallTasks } from '../office-calls/link';
import { checkKey, helpKey } from '../staff-tasks/client-requests';
import { lockTask, setReopened } from '../staff-tasks/store';

/** The note of a request that a record settled. */
export const SETTLED_NOTE = 'Forwarded to the pension office';
const REASON = 'The record of forwarded documents was taken back';

export interface Reopened {
  /** Requests that are with staff again. */
  requests: number;
  /** changed: the case has another step by now, staff look themselves. */
  officeStep: 'reopened' | 'changed' | null;
}

/** Files of a request that nobody checked yet: a record marks them. */
export async function uncheckedOf(
  tx: any,
  fileIds: string[]
): Promise<string[]> {
  if (!fileIds.length) return [];
  const rows = await tx
    .select({ id: clientTaskDocuments.id })
    .from(clientTaskDocuments)
    .where(
      and(
        inArray(clientTaskDocuments.id, fileIds),
        isNull(clientTaskDocuments.reviewedAt)
      )
    );
  return rows.map((r: { id: string }) => r.id);
}

/**
 * `stillSent`: another record that counts has this item too. The claim is
 * locked and the record marked as taken back already.
 */
export async function reopenWork(
  tx: any,
  record: DocumentDispatchRow,
  stillSent: (item: DocumentDispatchItemRow) => boolean,
  actorId: string
): Promise<Reopened> {
  const { claimId } = record;
  const [claim] = await tx
    .select({ ended: sql<string | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  // Nothing is due to an office on a case that has ended.
  if (!claim || claim.ended) return { requests: 0, officeStep: null };
  return {
    requests: await reopenRequests(tx, record, stillSent, actorId),
    officeStep: await reopenStep(tx, record, actorId),
  };
}

async function reopenStep(
  tx: any,
  record: DocumentDispatchRow,
  actorId: string
): Promise<Reopened['officeStep']> {
  const before = record.undo?.officeAction;
  if (!before) return null;
  const [row] = await tx
    .select({ action: claimCase.nextOfficeAction })
    .from(claimCase)
    .where(eq(claimCase.id, record.claimId));
  const now = row?.action as NextOfficeAction | null;
  if (now?.id !== before.id) return 'changed';
  // Opened again by someone since: theirs stands.
  if (now.status !== 'done' || now.contactLogId !== record.contactLogId)
    return now.status === 'done' ? 'changed' : null;
  await tx
    .update(claimCase)
    .set({
      // A call planned beside it since then stays.
      nextOfficeAction: { ...before, plannedCall: now.plannedCall ?? null },
      updatedAt: new Date(),
    })
    .where(eq(claimCase.id, record.claimId));
  await syncCallTasks(tx, record.claimId, { actorId });
  return 'reopened';
}

async function reopenRequests(
  tx: any,
  record: DocumentDispatchRow,
  stillSent: (item: DocumentDispatchItemRow) => boolean,
  actorId: string
): Promise<number> {
  const items: DocumentDispatchItemRow[] = await tx
    .select()
    .from(documentDispatchItems)
    .where(eq(documentDispatchItems.dispatchId, record.id));
  const unsent = items.filter((i) => i.requestId && !stillSent(i));
  const ids = [...new Set(unsent.map((i) => i.requestId!))].sort();
  if (!ids.length) return 0;
  // Also what an earlier record marked and this one sent once more.
  const undos: DispatchUndo[] = (
    await tx
      .select({ undo: documentDispatches.undo })
      .from(documentDispatches)
      .where(eq(documentDispatches.claimId, record.claimId))
  ).flatMap((r: { undo: DispatchUndo | null }) => r.undo ?? []);
  const marked = new Set(undos.flatMap((u) => u.files));
  const events = await tx
    .select()
    .from(clientRequestEvents)
    .where(
      and(
        inArray(clientRequestEvents.requestId, ids),
        eq(clientRequestEvents.action, 'forwarded')
      )
    );
  let reopened = 0;
  for (const id of ids) {
    const request = await lockRequest(tx, id);
    const event = events.find(
      (e: any) => e.requestId === id && e.details?.dispatchId === record.id
    );
    const settledByUs =
      request.state === 'accepted' && request.closeReason === SETTLED_NOTE;
    // Asked again, closed or accepted by a person since: that stands.
    if (
      event?.round !== request.round ||
      !(settledByUs || request.state === 'received')
    )
      continue;
    const files = unsent
      .filter((i) => i.requestId === id && marked.has(i.sourceId))
      .map((i) => i.sourceId);
    if (files.length)
      await tx
        .update(clientTaskDocuments)
        .set({ reviewedAt: null, reviewedBy: null })
        .where(inArray(clientTaskDocuments.id, files));
    const help = undos.map((u) => u.help[id]).find(Boolean);
    const row = settledByUs
      ? await patchRequest(tx, id, {
          state: 'received',
          closedAt: null,
          closedBy: null,
          closeReason: null,
          helpAskedAt: help ? new Date(help) : null,
        })
      : request;
    await addEvent(tx, row, 'forward_undone', { actorId }, null, {
      dispatchId: record.id,
    });
    if (!settledByUs) continue;
    reopened++;
    // With the owner and the date they had, also one that staff had moved.
    await oldTask(tx, checkKey(id), actorId);
    if (help) await oldTask(tx, helpKey(id), actorId);
    await settled(tx, row, { actorId }, REASON);
  }
  return reopened;
}

async function oldTask(
  tx: any,
  dedupeKey: string,
  actorId: string
): Promise<void> {
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, dedupeKey));
  const task = found && (await lockTask(tx, found.id));
  if (task && task.status !== 'open')
    await setReopened(tx, task, actorId, REASON);
}
