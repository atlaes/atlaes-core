/**
 * The call after a complaint (launch task 69): one staff task of the kind
 * "call the pension office", so that it is on the call list, can be given
 * to a caller and back, and follows the normal rule when nobody answers.
 *
 *  - A concrete next step: the same person calls again on the agreed date.
 *    That is still the one complaint call, never a second one beside it.
 *  - No next step: the decision goes back to a manager. Nothing is
 *    complained about by itself.
 */

import { and, asc, desc, eq, inArray, like, or } from 'drizzle-orm';
import {
  officeComplaints,
  type OfficeComplaintRow,
} from '../../drizzle/schema/complaints';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import type { StaffTaskPriority } from '../../utils/staff-tasks';
import { lockClaim } from '../office-calls/link';
import { saveCallPlan } from '../office-calls/plans';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  setReopened,
  type Executor,
} from '../staff-tasks/store';

const CALL = 'complaint_call:';
const DECISION = 'complaint_decision:';
/** `complaint_call:<complaint>`, a follow-up with `:<form>` behind it. */
export const complaintCallKey = (id: string, requestId?: string) =>
  `${CALL}${id}${requestId ? `:${requestId}` : ''}`;
export const complaintDecisionKey = (id: string) => `${DECISION}${id}`;

export const COMPLAINT_CALL_TITLE = 'Follow up on the complaint';

/** The complaint a call belongs to; null: another call. */
export const complaintOfCall = (
  task: { dedupeKey: string | null } | null | undefined
): string | null =>
  task?.dedupeKey?.startsWith(CALL) ? task.dedupeKey.split(':')[1] : null;

/** The open call about any complaint of this claim. */
export async function openComplaintCall(
  exec: Pick<Executor, 'select'>,
  claimId: string
): Promise<StaffTaskRow | null> {
  const [row] = await exec
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${CALL}%`)
      )
    )
    .orderBy(asc(staffTasks.dueDate))
    .limit(1);
  return row ?? null;
}

/** Which of these tasks are the call after a complaint. */
export async function complaintCallsOf(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows: { id: string }[] = await db
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(
      and(inArray(staffTasks.id, ids), like(staffTasks.dedupeKey, `${CALL}%`))
    );
  return new Set(rows.map((r) => r.id));
}

/** Newest decision first. */
export const complaintsOf = (
  exec: Pick<Executor, 'select'>,
  claimId: string
): Promise<OfficeComplaintRow[]> =>
  whenTableExists<OfficeComplaintRow[]>(
    () =>
      exec
        .select()
        .from(officeComplaints)
        .where(eq(officeComplaints.claimId, claimId))
        .orderBy(desc(officeComplaints.decidedAt), desc(officeComplaints.id)),
    []
  );

/** The decision that counts now: withdrawn ones do not. */
export const currentOf = <C extends Pick<OfficeComplaintRow, 'status'>>(
  rows: C[]
): C | null => rows.find((r) => r.status !== 'withdrawn') ?? null;

/** The office named no next step, and nobody has decided since. */
export const needsDecision = (
  current: Pick<OfficeComplaintRow, 'status' | 'returnedAt'> | null
): boolean => current?.status === 'sent' && !!current.returnedAt;

/** The office was reached and a next step agreed: the call goes on. */
export async function continueComplaintCall(
  tx: Executor & Pick<typeof db, 'delete'>,
  task: StaffTaskRow,
  next: {
    dueDate: IsoDate;
    time: string | null;
    agreed: boolean;
    reason: string | null;
  },
  requestId: string
): Promise<string | null> {
  const created = await insertTask(tx, {
    claimId: task.claimId,
    type: 'pension_office_call',
    title: COMPLAINT_CALL_TITLE,
    detail: [task.detail, next.reason && `Next step: ${next.reason}`]
      .filter(Boolean)
      .join('\n'),
    ownerId: await eligibleOwner(tx, 'pension_office_call', task.ownerId),
    dueDate: next.dueDate,
    priority: task.priority as StaffTaskPriority,
    dedupeKey: complaintCallKey(complaintOfCall(task)!, requestId),
    // Whoever decided stays the one who may change it.
    createdBy: task.createdBy,
    rule: 'complaint_next_step',
  });
  if (created) await saveCallPlan(tx, created.id, next);
  return created?.id ?? null;
}

/** No concrete next step: a manager decides what follows. */
export async function returnToManager(
  tx: Executor,
  complaintId: string,
  by: { actorId: string; contactId: string }
): Promise<void> {
  const [row]: OfficeComplaintRow[] = await tx
    .update(officeComplaints)
    .set({
      returnedAt: new Date(),
      returnedBy: by.actorId,
      returnContactId: by.contactId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(officeComplaints.id, complaintId),
        eq(officeComplaints.status, 'sent')
      )
    )
    .returning();
  if (!row || currentOf(await complaintsOf(tx, row.claimId))?.id !== row.id)
    return;
  const dedupeKey = complaintDecisionKey(row.id);
  const dueDate = todayBerlin();
  const created = await insertTask(tx, {
    claimId: row.claimId,
    type: 'complaint_decision',
    title: 'Decide what follows the complaint',
    detail:
      'The pension office named no next step. The result of the call is in the contact history.',
    ownerId: await eligibleOwner(tx, 'complaint_decision', row.decidedBy),
    dueDate,
    source: { type: 'complaint', id: row.id },
    dedupeKey,
    createdBy: by.actorId,
    rule: 'complaint_no_next_step',
  });
  if (created) return;
  const [old]: StaffTaskRow[] = await tx
    .select()
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, dedupeKey))
    .for('update');
  if (old && old.status !== 'open')
    await setReopened(tx, old, by.actorId, 'No next step was named again', {
      dueDate,
      receivedAt: new Date(),
    });
}

/** The daily check: closes the task when nothing is left to decide. */
export function syncDecisionTask(
  exec: Executor,
  complaintId: string
): Promise<void> {
  return guarded(exec, 'complaint', { complaintId }, async (tx) => {
    const [row]: OfficeComplaintRow[] = await tx
      .select()
      .from(officeComplaints)
      .where(eq(officeComplaints.id, complaintId))
      .limit(1);
    const current = row && currentOf(await complaintsOf(tx, row.claimId));
    if (current?.id === complaintId && needsDecision(current)) return;
    await closeForSource(
      tx,
      { dedupeKeys: [complaintDecisionKey(complaintId)] },
      { actorId: null, reason: 'No longer needed' }
    );
  });
}

/** Cancels the open calls and decisions about the complaints of a claim. */
export async function closeComplaintWork(
  tx: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string },
  /** Of this complaint only. */
  only = ''
): Promise<void> {
  const open: { key: string | null }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        or(
          like(staffTasks.dedupeKey, `${CALL}${only}%`),
          like(staffTasks.dedupeKey, `${DECISION}${only}%`)
        )
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: open.flatMap((t) => t.key ?? []) },
    by,
    'cancelled'
  );
}

/** A decision or the money came, or the claim ended: nothing left to ask. */
export const endComplaintWork = (
  claimId: string,
  actorId: string | null,
  reason: string
): Promise<void> =>
  guarded(db, 'complaints', { claimId }, async (tx) => {
    // The claim first, as everywhere a call changes.
    await lockClaim(tx, claimId);
    await closeComplaintWork(tx, claimId, { actorId, reason });
  });
