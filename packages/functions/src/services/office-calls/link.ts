/**
 * How the pension office list and the staff tasks meet (handover v1.2
 * ch. 04). The office action on the claim (claims.next_office_action) stays
 * what the schedule, the client's account and the warnings read. Every open
 * call in it, on a GPR claim, has one staff task: that gives the call its
 * owner, the cover while the owner is away, and its place on Home.
 *
 *  - The task follows the action: same date, closed when the call is
 *    logged or replaced, never closed by hand.
 *  - Moving the task moves the action (`moveLinkedCall`), so that the
 *    schedule keeps the date a person chose.
 *  - Actions from before this feature get their task when they change;
 *    until then the call list shows them without an owner.
 */

import { and, eq, sql } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  clientContactLog,
  type NextOfficeAction,
  type OfficeActionType,
} from '../../drizzle/schema/client-updates';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { endedState, type EndedState } from '../claim-ended';
import {
  claimCase,
  shownOfficeAction,
  type ClaimCaseRow,
} from '../client-updates/case-columns';
import type { IsoDate } from '../payout-flow/deadlines';
import { OpsSettingsService } from '../ops-settings';
import { guarded } from '../staff-tasks/sources';
import {
  addEvents,
  eligibleOwner,
  insertTask,
  setClosed,
  setReopened,
  updateFacts,
  type Executor,
} from '../staff-tasks/store';

/** Office actions that are a phone call. */
export const CALL_ACTION_TYPES: readonly OfficeActionType[] = [
  'status_enquiry',
  'follow_up',
  'confirm_receipt_new_office',
];

const isCall = (a: Pick<NextOfficeAction, 'type'>) =>
  CALL_ACTION_TYPES.includes(a.type);

/** The open calls of an office action: itself and one planned beside it. */
export function openCallsOf(
  action: NextOfficeAction | null
): Omit<NextOfficeAction, 'plannedCall'>[] {
  return [action, action?.plannedCall].filter(
    (a): a is NextOfficeAction => !!a && a.status !== 'done' && isCall(a)
  );
}

export const callKey = (actionId: string) => `office_call:${actionId}`;

/** The claim, locked: the first lock of every change to a call. */
export async function lockClaim(
  tx: Executor,
  claimId: string
): Promise<ClaimCaseRow | null> {
  const [row] = await tx
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .for('update');
  return row ?? null;
}

async function wantedCalls(tx: Executor, row: ClaimCaseRow) {
  if (resolveCaseType(row) !== 'drv_refund') return [];
  const [claim] = await tx
    .select({ ended: sql<EndedState | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.id, row.id))
    .limit(1);
  if (claim?.ended || row.status === 'withdrawn') return [];
  // Without the routine enquiries that ended (a rejection is worked on).
  return openCallsOf(shownOfficeAction(row, row.nextOfficeAction));
}

async function closeGone(
  tx: Executor,
  task: StaffTaskRow,
  action: NextOfficeAction | null,
  actorId: string | null
) {
  const gone = [action, action?.plannedCall].find(
    (a) => a?.id === task.sourceId
  );
  if (gone?.status !== 'done')
    return setClosed(tx, task, 'cancelled', actorId, 'No longer needed');
  const [contact] = gone.contactLogId
    ? await tx
        .select({ by: clientContactLog.loggedBy })
        .from(clientContactLog)
        .where(eq(clientContactLog.id, gone.contactLogId))
        .limit(1)
    : [];
  return setClosed(
    tx,
    task,
    'done',
    contact?.by ?? actorId,
    contact ? 'The call was logged' : (gone.reason ?? 'Marked as done')
  );
}

/**
 * Brings the call tasks of a claim in line with its office action. Safe to
 * repeat. A problem is logged and never stops the change that caused it.
 */
export function syncCallTasks(
  exec: Executor,
  claimId: string,
  opts: {
    actorId?: string | null;
    /** For a new task; default: whoever had the call it replaces, else the
     *  person in Settings. */
    ownerId?: string | null;
    createdBy?: string | null;
  } = {}
): Promise<void> {
  return guarded(exec, 'office calls', { claimId }, async (tx) => {
    const actorId = opts.actorId ?? null;
    const row = await lockClaim(tx, claimId);
    if (!row) return;
    const wanted = await wantedCalls(tx, row);
    const linked: StaffTaskRow[] = await tx
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, claimId),
          eq(staffTasks.sourceType, 'office_action')
        )
      )
      .orderBy(staffTasks.id)
      .for('update');
    const gone = linked
      .filter(
        (t) => t.status === 'open' && !wanted.some((a) => a.id === t.sourceId)
      )
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    for (const task of gone)
      await closeGone(tx, task, row.nextOfficeAction, actorId);
    // Planned anew as another kind of call: the same work, the same owner.
    const ended = [row.nextOfficeAction, row.nextOfficeAction?.plannedCall];
    const replaced = gone.filter(
      (t) => !ended.some((a) => a?.id === t.sourceId && a.status === 'done')
    );

    for (const call of wanted) {
      const task = linked.find((t) => t.sourceId === call.id);
      if (!task) {
        const { owners } = await OpsSettingsService.forStaffTasks(tx);
        await insertTask(tx, {
          claimId,
          type: 'pension_office_call',
          title: call.label,
          ownerId: await eligibleOwner(
            tx,
            'pension_office_call',
            opts.ownerId ??
              replaced.find((t) => t.ownerId)?.ownerId ??
              owners.pension_office_call
          ),
          dueDate: call.dueDate,
          priority: replaced.some((t) => t.priority === 'urgent')
            ? 'urgent'
            : undefined,
          hardDeadline:
            replaced.flatMap((t) => t.hardDeadline ?? []).sort()[0] ?? null,
          source: { type: 'office_action', id: call.id },
          dedupeKey: callKey(call.id),
          createdBy: opts.createdBy ?? actorId,
          rule: actorId ? null : 'office_action',
        });
        continue;
      }
      if (task.status !== 'open')
        await setReopened(tx, task, actorId, 'The call is open again', {
          dueDate: call.dueDate,
          receivedAt: new Date(),
        });
      else if (task.dueDate !== call.dueDate) {
        await tx
          .update(staffTasks)
          // A later date is a new clock for the overdue alert.
          .set({
            dueDate: call.dueDate,
            overdueAlertedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(staffTasks.id, task.id));
        await addEvents(tx, task.id, actorId, [
          {
            action: 'due_date_changed',
            from: task.dueDate,
            to: call.dueDate,
            reason: call.reason ?? null,
          },
        ]);
      }
      await updateFacts(tx, task, actorId, { title: call.label.slice(0, 200) });
    }
  });
}

/** The same action with this call changed, in its place. */
export function withCall(
  action: NextOfficeAction,
  callId: string,
  change: Partial<NextOfficeAction>
): NextOfficeAction {
  if (action.id === callId) return { ...action, ...change };
  return action.plannedCall?.id === callId
    ? { ...action, plannedCall: { ...action.plannedCall, ...change } }
    : action;
}

/**
 * The date of a linked call task was moved: the action moves with it. The
 * claim must be locked already.
 */
export async function moveLinkedCall(
  tx: Executor,
  row: ClaimCaseRow,
  callId: string,
  dueDate: IsoDate,
  reason: string
): Promise<void> {
  if (!row.nextOfficeAction) return;
  await tx
    .update(claimCase)
    .set({
      nextOfficeAction: withCall(row.nextOfficeAction, callId, {
        dueDate,
        reason,
        status: 'rescheduled',
        // The agreed time belonged to the old date.
        time: null,
        agreed: false,
      }),
      updatedAt: new Date(),
    })
    .where(eq(claimCase.id, row.id));
}
