/**
 * Saving the result of a call (handover v1.2 ch. 04): one entry in the
 * contact history, the chosen call done or moved, the next follow-up and,
 * if asked for, a task for client service. All of it together or nothing,
 * and once per form however often it is sent.
 *
 *  - Only the chosen call changes. Another planned call on the case, the
 *    three-month enquiry included, stays as it is.
 *  - Nobody reached: the call stays open and moves to the next attempt. No
 *    e-mail, and the promise to the client stays due.
 *  - After the third failed try in a row the case manager is asked to
 *    decide on a letter (./failed-calls.ts).
 *  - The caller proposes what the client is told (./client-proposal.ts).
 *  - Nothing here writes to the client or changes who does.
 */

import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import {
  isClientUpdateCase,
  type ClaimCaseRow,
} from '../client-updates/case-columns';
import {
  clientContactLog,
  type ContactChannel,
  type NextOfficeAction,
} from '../../drizzle/schema/client-updates';
import { claimCase } from '../client-updates/case-columns';
import {
  officeCallLog,
  officeCaseContacts,
} from '../../drizzle/schema/office-calls';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { can } from '../../utils/staff-roles';
import type { StaffTaskPriority, TaskViewer } from '../../utils/staff-tasks';
import { ClientUpdatesService } from '../client-updates';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError } from '../staff-tasks';
import {
  addEvents,
  eligibleOwner,
  insertTask,
  lockTask,
  setClosed,
  type Executor,
} from '../staff-tasks/store';
import { OpsSettingsService } from '../ops-settings';
import {
  complaintOfCall,
  continueComplaintCall,
  returnToManager,
} from '../complaints/calls';
import { callMoveProblem } from '../../utils/complaints';
import { tellCaseManager, type ClientUpdateChoice } from './client-proposal';
import { contactValues, type CaseContactInput } from './contacts';
import { failedInRow, letterNotNeeded, suggestLetter } from './failed-calls';
import { callKey, lockClaim, syncCallTasks, withCall } from './link';
import { saveCallPlan } from './plans';
import { callItems } from './queue';

export const FOLLOW_UP_LABEL = 'Follow up with the pension office';
const NO_ANSWER = 'Nobody was reached';

export interface LogCallInput {
  /** Made by the screen once per form. */
  requestId: string;
  /** The call this was (`CallItem.key`); null: one nobody had planned. */
  itemKey: string | null;
  contactDate: IsoDate;
  channel: ContactChannel;
  reached: boolean;
  personReached?: string | null;
  /** What was said, in English. */
  outcome: string;
  /**
   * A sentence the case manager can use in the client update. Internal: it
   * never goes into the contact's `summaryEn`, which staff may offer to a
   * draft; the client's account shows neither.
   */
  clientNote?: string | null;
  /** An estimate or a doubt, not a confirmed answer. */
  uncertain?: boolean;
  /** "The case is at another office now": a case manager confirms it. */
  newOffice?: string | null;
  /** The earlier entry this one corrects. */
  correctsContactId?: string | null;
  /** Person, direct line and extension of this case. */
  caseContact?: CaseContactInput | null;
  next?: {
    dueDate: IsoDate;
    time?: string | null;
    /** A date agreed with the office. */
    agreed?: boolean;
    reason?: string | null;
  } | null;
  /** The call after a complaint: the office named no concrete next step. */
  noNextStep?: boolean;
  /** Update the client now, with the next update, or not at all. */
  clientUpdate?: ClientUpdateChoice | null;
  /** False: no task for a letter, although the calls keep failing. */
  askForLetter?: boolean;
  /** Work for client service that follows from the call. */
  clientTask?: {
    reason: string;
    dueDate: IsoDate;
    priority?: StaffTaskPriority;
  } | null;
}

export interface LoggedCall {
  contactId: string;
  /** The form had been saved before; nothing was added. */
  repeated: boolean;
  nextDue: IsoDate | null;
  clientTaskId: string | null;
  /** The task to decide on a letter, if one is open for this enquiry. */
  letterTaskId: string | null;
  /** The task to update the client now. */
  updateTaskId: string | null;
}

const invalid = (message: string) => new StaffTaskError(message, 400);
const gone = () =>
  new StaffTaskError(
    'This call is not open any more: someone logged or changed it in the meantime. Reload the list.',
    409,
    'call_changed'
  );
const clean = (v: string | null | undefined) => v?.trim() || null;

async function earlier(
  tx: Pick<Executor, 'select'>,
  claimId: string,
  requestId: string
): Promise<LoggedCall | null> {
  const [row] = await tx
    .select()
    .from(officeCallLog)
    .where(eq(officeCallLog.requestId, requestId))
    .limit(1);
  if (!row) return null;
  if (row.claimId !== claimId)
    throw invalid('This form belongs to another case');
  return {
    contactId: row.contactId,
    repeated: true,
    nextDue: row.nextDue,
    clientTaskId: row.customerTaskId,
    letterTaskId: row.letterTaskId,
    updateTaskId: row.updateTaskId,
  };
}

function check(input: LogCallInput): void {
  const today = todayBerlin();
  if (!isIsoDate(input.contactDate) || input.contactDate > today)
    throw invalid('Date of the call: choose today or earlier');
  if (!clean(input.outcome)) throw invalid('Write down what happened');
  const { next, clientTask } = input;
  if (next && (!isIsoDate(next.dueDate) || next.dueDate < today))
    throw invalid('Next follow-up: choose today or later');
  if (next?.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time))
    throw invalid('Time: use HH:MM');
  if (clientTask && !clean(clientTask.reason))
    throw invalid('Say what client service has to do');
  if (
    clientTask &&
    (!isIsoDate(clientTask.dueDate) || clientTask.dueDate < today)
  )
    throw invalid('Client service: choose today or later');
  if (!next && !input.reached && input.itemKey)
    throw invalid('Set the date of the next attempt');
  if (input.noNextStep && (next || !input.reached))
    throw invalid(
      'No next step: only when the office was reached and no follow-up is planned'
    );
  if (!next && input.itemKey?.startsWith('decision:'))
    throw invalid(
      'Set the next follow-up: the decision letter is still missing'
    );
}

const isOpen = (a: { status: string } | null | undefined) =>
  !!a && a.status !== 'done';

/** Everything the steps of one save share. */
interface Save {
  tx: Executor & Pick<typeof db, 'delete'>;
  row: ClaimCaseRow;
  input: LogCallInput;
  viewer: TaskViewer;
  contactId: string;
  /** Owner of the call that was made: the next one stays theirs. */
  ownerId: string | null;
  /** The follow-up that was planned as a call of its own. */
  plannedKey: string | null;
}

/** The follow-up as a call of its own: in the slot when free, else a task. */
async function planNext(
  s: Save,
  action: NextOfficeAction | null,
  beside: boolean
): Promise<NextOfficeAction | null> {
  const next = s.input.next!;
  // The client's account shows it: never free text.
  const label = FOLLOW_UP_LABEL;
  const time = next.time ?? null;
  const agreed = !!next.agreed;
  const call: NextOfficeAction = {
    id: randomUUID(),
    type: 'follow_up',
    label,
    dueDate: next.dueDate,
    owner: action?.owner || s.row.communicationOwner || 'Pension office calls',
    status: 'open',
    reason: clean(next.reason),
    time,
    agreed,
  };
  s.plannedKey = `action:${call.id}`;
  if (!isOpen(action))
    return {
      ...call,
      plannedCall: isOpen(action?.plannedCall) ? action!.plannedCall : null,
    };
  if (
    !isOpen(action!.plannedCall) &&
    (beside || action!.type === 'written_reminder_review')
  )
    return { ...action!, plannedCall: call };
  if (!isClientUpdateCase(s.row))
    throw new StaffTaskError(
      'Another office action is open on this case. Finish or move that one first.',
      409,
      'action_open'
    );
  const { owners } = await OpsSettingsService.forStaffTasks(s.tx);
  const task = await insertTask(s.tx, {
    claimId: s.row.id,
    type: 'pension_office_call',
    title: label,
    detail: clean(next.reason),
    ownerId: await eligibleOwner(
      s.tx,
      'pension_office_call',
      s.ownerId ?? owners.pension_office_call
    ),
    dueDate: next.dueDate,
    dedupeKey: `office_call_next:${s.input.requestId}`,
    createdBy: s.viewer.id,
  });
  s.plannedKey = task ? `task:${task.id}` : null;
  if (task) await saveCallPlan(s.tx, task.id, { time, agreed });
  return action;
}

/** The office action this call was, in its place: done, or moved. */
async function settleAction(
  s: Save,
  callId: string
): Promise<NextOfficeAction | null> {
  const action = s.row.nextOfficeAction;
  const call = [action, action?.plannedCall].find((a) => a?.id === callId);
  if (!action || !isOpen(call)) throw gone();
  const { input } = s;
  if (!input.reached)
    return withCall(action, callId, {
      status: 'rescheduled',
      dueDate: input.next!.dueDate,
      time: input.next!.time ?? null,
      agreed: !!input.next!.agreed,
      reason: clean(input.next!.reason) ?? NO_ANSWER,
    });
  const done = withCall(action, callId, {
    status: 'done',
    completedAt: new Date().toISOString(),
    contactLogId: s.contactId,
  });
  return input.next ? planNext(s, done, action.id !== callId) : done;
}

/** A call that is a staff task alone: closed, or moved. */
async function settleTask(s: Save, task: StaffTaskRow): Promise<void> {
  const { tx, input, viewer } = s;
  if (input.reached)
    return setClosed(tx, task, 'done', viewer.id, clean(input.outcome)!);
  const next = input.next!;
  await tx
    .update(staffTasks)
    .set({
      dueDate: next.dueDate,
      overdueAlertedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(staffTasks.id, task.id));
  if (next.dueDate !== task.dueDate)
    await addEvents(tx, task.id, viewer.id, [
      {
        action: 'due_date_changed',
        from: task.dueDate,
        to: next.dueDate,
        reason: clean(next.reason) ?? NO_ANSWER,
      },
    ]);
  await saveCallPlan(tx, task.id, {
    time: next.time ?? null,
    agreed: !!next.agreed,
  });
}

async function addClientTask(
  s: Save,
  requestedBy: string | null
): Promise<string | null> {
  const wanted = s.input.clientTask;
  if (!wanted) return null;
  if (!isClientUpdateCase(s.row))
    throw new StaffTaskError('Tasks are for GPR claims only', 400, 'not_gpr');
  const task = await insertTask(s.tx, {
    claimId: s.row.id,
    type: 'customer_update',
    title: clean(wanted.reason)!,
    detail: `From the call to the pension office: ${clean(s.input.outcome)}`,
    priority: wanted.priority,
    // Whoever asked for the call; else a manager gives it to someone.
    ownerId: await eligibleOwner(s.tx, 'customer_update', requestedBy),
    dueDate: wanted.dueDate,
    source: null,
    dedupeKey: `office_call_client:${s.input.requestId}`,
    createdBy: s.viewer.id,
  });
  return task?.id ?? null;
}

/** Nobody reached: there is no answer, whatever the form still held. */
const answered = (input: LogCallInput): LogCallInput =>
  input.reached
    ? input
    : {
        ...input,
        personReached: null,
        clientNote: null,
        uncertain: false,
        newOffice: null,
        correctsContactId: null,
        caseContact: null,
        clientUpdate: input.clientUpdate ? 'none' : null,
      };

/** The call is saved, and the case manager's task with it, whatever happens. */
const draft = (claimId: string, contactId: string) =>
  ClientUpdatesService.draftAfterCall(claimId, contactId).catch((error) =>
    logger.error('Draft after a call failed', {
      claimId,
      contactId,
      ...toErrorMeta(error),
    })
  );

export async function logCall(
  claimId: string,
  sent: LogCallInput,
  viewer: TaskViewer & { email: string }
): Promise<LoggedCall> {
  const input = answered(sent);
  check(input);
  // Before looking for the call: the first save has closed it.
  const known = await earlier(db, claimId, input.requestId);
  if (known) {
    await draft(claimId, known.contactId);
    return known;
  }
  const caller = !can(viewer.role, 'cases.work');
  const items = await callItems(viewer, claimId);
  const item = items.find((i) => i.key === input.itemKey);
  if (input.itemKey && !item) {
    const again = await earlier(db, claimId, input.requestId);
    if (again) return again;
    throw gone();
  }
  if (!item && caller)
    throw new StaffTaskError(
      'Choose the call on your list this result belongs to.',
      403,
      'role_forbidden'
    );

  const result = await db.transaction(async (tx: any): Promise<LoggedCall> => {
    const row = await lockClaim(tx, claimId);
    if (!row) throw new StaffTaskError('Claim not found', 404);
    const repeated = await earlier(tx, claimId, input.requestId);
    if (repeated) return repeated;
    if (input.correctsContactId) {
      const [old] = await tx
        .select({ id: clientContactLog.id })
        .from(clientContactLog)
        .where(
          and(
            eq(clientContactLog.id, input.correctsContactId),
            eq(clientContactLog.claimId, claimId)
          )
        )
        .limit(1);
      if (!old) throw invalid('The entry to correct is not on this case');
    }
    const [kind, itemId] = item ? item.key.split(':') : [null, null];
    const [linked]: { id: string }[] =
      kind === 'action'
        ? await tx
            .select({ id: staffTasks.id })
            .from(staffTasks)
            .where(eq(staffTasks.dedupeKey, callKey(itemId!)))
            .limit(1)
        : [];
    const taskId = kind === 'task' ? itemId : (linked?.id ?? null);
    const task = taskId ? await lockTask(tx, taskId) : null;
    if (kind === 'task' && task?.status !== 'open') throw gone();
    const complaintId = kind === 'task' ? complaintOfCall(task) : null;
    if (input.noNextStep && !complaintId)
      throw invalid('Only the call after a complaint can end without a step');
    if (complaintId && input.reached && !input.next && !input.noNextStep)
      throw invalid(
        'Set the date of the next follow-up, or say that the office named no next step'
      );
    const far =
      complaintId &&
      input.next &&
      callMoveProblem({
        manager: can(viewer.role, 'complaints.decide'),
        today: todayBerlin(),
        // After an answer the next step is a new one, and the client hears of
        // it with the next update.
        from: input.reached ? null : task!.dueDate,
        to: input.next.dueDate,
        promised: input.reached ? null : row.nextClientUpdateDue,
        reason: input.next.reason,
      });
    if (far) throw new StaffTaskError(far.message, far.status, far.code);

    const [contact] = await tx
      .insert(clientContactLog)
      .values({
        claimId,
        contactDate: input.contactDate,
        loggedBy: viewer.id,
        loggedByName: viewer.email,
        channel: input.channel,
        type: input.reached ? 'status_enquiry' : 'unsuccessful_attempt',
        outcome: clean(input.outcome)!,
        uncertain: !!input.uncertain,
        newOffice: clean(input.newOffice),
      })
      .returning();
    const save: Save = {
      tx,
      row,
      input,
      viewer,
      contactId: contact.id,
      ownerId: task?.ownerId ?? null,
      plannedKey: null,
    };

    let action = row.nextOfficeAction;
    if (kind === 'action') {
      action = await settleAction(save, itemId!);
      // Here, not in the sync: the follow-up may have taken its place.
      if (input.reached && task?.status === 'open')
        await setClosed(tx, task, 'done', viewer.id, clean(input.outcome)!);
    } else {
      if (kind === 'task') await settleTask(save, task!);
      if (complaintId && input.reached) {
        // Its own follow-up, never in the place of a routine call.
        const { next } = input;
        if (next) {
          const nextId = await continueComplaintCall(
            tx,
            task!,
            {
              dueDate: next.dueDate,
              time: next.time ?? null,
              agreed: !!next.agreed,
              reason: clean(next.reason),
            },
            input.requestId
          );
          save.plannedKey = nextId && `task:${nextId}`;
        } else
          await returnToManager(tx, complaintId, {
            actorId: viewer.id,
            contactId: contact.id,
          });
      } else if (input.next && (kind !== 'task' || input.reached))
        action = await planNext(save, action, false);
    }
    if (action !== row.nextOfficeAction) {
      await tx
        .update(claimCase)
        .set({ nextOfficeAction: action, updatedAt: new Date() })
        .where(eq(claimCase.id, claimId));
      await syncCallTasks(tx, claimId, {
        actorId: viewer.id,
        ownerId: save.ownerId,
      });
    }

    // A try nobody had planned counts for the call it led to.
    const enquiryKey =
      kind === 'action' || kind === 'task' ? item!.key : save.plannedKey;
    const failed =
      input.reached || !enquiryKey
        ? null
        : (await failedInRow(tx, enquiryKey)) + 1;
    const requestedBy = task?.createdBy ?? null;
    const gpr = isClientUpdateCase(row);
    let letterTaskId: string | null = null;
    if (input.reached && enquiryKey === input.itemKey && enquiryKey)
      await letterNotNeeded(
        tx,
        { claimId, enquiryKey },
        { actorId: viewer.id, reason: 'The pension office was reached' },
        'cancelled'
      );
    else if (
      gpr &&
      enquiryKey &&
      failed !== null &&
      input.askForLetter !== false &&
      failed >=
        (await OpsSettingsService.officeCallRules()).failedCallsBeforeLetter
    )
      letterTaskId = await suggestLetter(tx, {
        claimId,
        enquiryKey,
        failed,
        office: row.pensionOffice || row.drvOffice || null,
        requestedBy,
        viewer,
      });
    const clientUpdate = gpr ? (input.clientUpdate ?? null) : null;
    const updateTaskId =
      clientUpdate === 'now'
        ? await tellCaseManager(tx, {
            row,
            requestId: input.requestId,
            sentence: clean(input.clientNote),
            uncertain: !!input.uncertain,
            requestedBy,
            viewer,
          })
        : null;

    const clientTaskId = await addClientTask(save, requestedBy);
    const values = contactValues(input.caseContact ?? {});
    if (values)
      await tx.insert(officeCaseContacts).values({
        claimId,
        ...values,
        office:
          clean(input.newOffice) || row.pensionOffice || row.drvOffice || null,
        source: 'call',
        contactId: contact.id,
        eventDate: input.contactDate,
        confirmedBy: viewer.id,
      });
    await tx.insert(officeCallLog).values({
      contactId: contact.id,
      claimId,
      requestId: input.requestId,
      taskId,
      actionId: kind === 'action' ? itemId : null,
      reached: input.reached,
      personReached: clean(input.personReached),
      clientNote: clean(input.clientNote),
      correctsContactId: input.correctsContactId ?? null,
      nextDue: input.next?.dueDate ?? null,
      customerTaskId: clientTaskId,
      enquiryKey,
      failedInRow: failed,
      letterTaskId,
      clientUpdate,
      updateTaskId,
      loggedBy: viewer.id,
    });
    await tx.insert(auditLogs).values({
      userId: viewer.id,
      action: 'office_call_logged',
      resource: 'claim',
      resourceId: claimId,
      details: {
        contactId: contact.id,
        call: item?.key ?? null,
        taskId,
        reached: input.reached,
        next: input.next ?? null,
        noNextStep: !!input.noNextStep,
        clientTaskId,
        failedInRow: failed,
        letterTaskId,
        clientUpdate,
        updateTaskId,
        corrects: input.correctsContactId ?? null,
      },
    });
    return {
      contactId: contact.id,
      repeated: false,
      nextDue: input.next?.dueDate ?? null,
      clientTaskId,
      letterTaskId,
      updateTaskId,
    };
  });
  // Nothing planned: the schedule's own next step, as after every contact.
  if (!result.repeated && input.reached && !input.next)
    await ClientUpdatesService.ensureOfficeAction(claimId);
  // Safe to repeat: a second save finishes a draft the first one missed.
  await draft(claimId, result.contactId);
  await ClientUpdatesService.refreshComplaintDraft(claimId).catch((error) =>
    logger.error('Complaint draft not refreshed', toErrorMeta(error))
  );
  return result;
}
