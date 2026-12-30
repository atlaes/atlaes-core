/**
 * What the Tasks card (components/StaffTasksCard.tsx) shows and sends, apart
 * from React. Tested in packages/functions/src/utils/staff-task-rules.test.ts
 * (this app has no test runner), so import types only.
 */
import type {
  ManualTaskType,
  NewTaskInput,
  StaffTask,
  StaffTaskHistoryEntry,
  StaffTaskPriority,
  TaskChange,
} from './staff-tasks-api';

export type TaskAction = TaskChange['action'];

/**
 * A call is done when its result is logged on the call screen. By hand it
 * can only be given up, with the reason.
 */
export const isCall = (task: Pick<StaffTask, 'type'>) =>
  task.type === 'pension_office_call';

/** The buttons under a task, in order. */
export function taskButtons(
  task: Pick<StaffTask, 'type' | 'allowed' | 'hardDeadline'>
): { action: TaskAction; label: string }[] {
  const a = task.allowed;
  const buttons: [boolean, TaskAction, string][] = [
    [a.assign, 'assign', 'Change owner'],
    [a.change, 'due-date', 'Change due date'],
    [
      a.change,
      'hard-deadline',
      task.hardDeadline ? 'Change formal deadline' : 'Add formal deadline',
    ],
    [a.raise, 'priority', 'Mark as urgent'],
    [a.lower, 'priority', 'Set to normal priority'],
    [a.edit, 'edit', 'Edit text'],
    [a.close, 'close', isCall(task) ? 'Not needed' : 'Close'],
    [a.reopen, 'reopen', 'Reopen'],
  ];
  return buttons
    .filter(([show]) => show)
    .map(([, action, label]) => ({ action, label }));
}

/** The reason or result a change asks for; null: it asks for none. */
export function reasonField(
  task: Pick<StaffTask, 'type' | 'owner'>,
  action: TaskAction
): { label: string; required: boolean } | null {
  if (action === 'edit') return null;
  const required = action === 'assign' ? !!task.owner : action !== 'priority';
  const label = action === 'close' && !isCall(task) ? 'Result' : 'Reason';
  return { label: required ? label : `${label} (optional)`, required };
}

export interface ChangeFormState {
  ownerId: string;
  dueDate: string;
  hardDeadline: string;
  title: string;
  detail: string;
  outcome: 'done' | 'cancelled';
  text: string;
}

export function changeFormState(task: StaffTask): ChangeFormState {
  return {
    ownerId: task.owner?.id ?? '',
    dueDate: task.dueDate,
    hardDeadline: task.hardDeadline ?? '',
    title: task.title,
    detail: task.detail ?? '',
    outcome: isCall(task) ? 'cancelled' : 'done',
    text: '',
  };
}

export function changeFrom(
  task: Pick<StaffTask, 'owner' | 'priority'>,
  action: TaskAction,
  form: ChangeFormState
): TaskChange {
  const reason = form.text.trim();
  switch (action) {
    case 'assign':
      return {
        action,
        ownerId: form.ownerId || null,
        reason: reason || null,
        expectedOwnerId: task.owner?.id ?? null,
      };
    case 'due-date':
      return { action, dueDate: form.dueDate, reason };
    case 'hard-deadline':
      return { action, hardDeadline: form.hardDeadline || null, reason };
    case 'priority':
      return {
        action,
        priority: task.priority === 'urgent' ? 'normal' : 'urgent',
        reason: reason || null,
      };
    case 'edit':
      return {
        action,
        title: form.title.trim(),
        detail: form.detail.trim() || null,
      };
    case 'close':
      return { action, note: reason, outcome: form.outcome };
    case 'reopen':
      return { action, reason };
  }
}

export interface NewTaskForm {
  type: ManualTaskType;
  title: string;
  detail: string;
  ownerId: string;
  dueDate: string;
  hardDeadline: string;
  priority: StaffTaskPriority;
}

export function newTaskInput(
  form: NewTaskForm,
  claimId: string,
  requestId: string
): NewTaskInput {
  return {
    ...form,
    claimId,
    title: form.title.trim(),
    detail: form.detail.trim() || null,
    ownerId: form.ownerId || null,
    hardDeadline: form.hardDeadline || null,
    requestId,
  };
}

/** One line of the history; `date` formats a stored date. */
export function describeEvent(
  e: Pick<StaffTaskHistoryEntry, 'action' | 'from' | 'to'>,
  date: (value: string | null) => string
): string {
  switch (e.action) {
    case 'created':
      return `Created, due ${date(e.to)}`;
    case 'assigned':
      return `Assigned to ${e.to}`;
    case 'reassigned':
      return `Moved from ${e.from} to ${e.to}`;
    case 'unassigned':
      return `Taken from ${e.from}, now unassigned`;
    case 'due_date_changed':
      return `Due date moved from ${date(e.from)} to ${date(e.to)}`;
    case 'hard_deadline_changed':
      if (!e.to) return `Formal deadline ${date(e.from)} removed`;
      return e.from
        ? `Formal deadline moved from ${date(e.from)} to ${date(e.to)}`
        : `Formal deadline set to ${date(e.to)}`;
    case 'priority_changed':
      return `Priority changed to ${e.to}`;
    case 'title_changed':
      return `Title changed from "${e.from}" to "${e.to}"`;
    case 'detail_changed':
      if (!e.to) return `Details removed, before: "${e.from}"`;
      return e.from
        ? `Details changed from "${e.from}" to "${e.to}"`
        : `Details added: "${e.to}"`;
    case 'claim_changed':
      return e.from ? 'Moved to another claim' : 'Filed to this claim';
    case 'overdue_alerted':
      return `Overdue, shown to ${e.to ?? 'the managers'}`;
    case 'answer_corrected':
      return 'The answer was corrected';
    case 'closed':
      return e.to === 'cancelled' ? 'Closed, not needed any more' : 'Closed';
    case 'reopened':
      return 'Opened again';
  }
}
