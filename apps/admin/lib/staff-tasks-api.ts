import apiClient from './api';

/** Staff tasks (backend routes/staff-tasks-admin.ts). */
export type StaffTaskStatus = 'open' | 'done' | 'cancelled';
export type StaffTaskPriority = 'normal' | 'urgent';

/** The kinds a person can create; the others come from the platform. */
export const MANUAL_TASK_TYPES = {
  pension_office_call: 'Call the pension office',
  customer_update: 'Client update',
  general: 'Other task',
} as const;
export type ManualTaskType = keyof typeof MANUAL_TASK_TYPES;

export interface TaskPerson {
  id: string;
  name: string | null;
  email: string;
  /** On lists of people: away today, and who covers. */
  absent?: { until: string; substituteId: string | null } | null;
}

export interface StaffTask {
  id: string;
  type: string;
  typeLabel: string;
  title: string;
  detail: string | null;
  status: StaffTaskStatus;
  priority: StaffTaskPriority;
  owner: TaskPerson | null;
  /** Set: the viewer covers for its owner today. */
  cover?: { forUserId: string; forName: string } | null;
  /** The owner is away and nobody who may do it covers. */
  uncovered?: boolean;
  /** YYYY-MM-DD */
  dueDate: string;
  hardDeadline: string | null;
  overdue: boolean;
  escalatedAt: string | null;
  /** When it was shown to a manager as overdue. */
  overdueAlertedAt?: string | null;
  createdAt: string;
  createdBy: TaskPerson | null;
  /** Set: created by the platform, closes with the work itself. */
  source: { type: string; id: string } | null;
  /** The rule that created it; null when a person did. */
  createdByRule: string | null;
  closedAt: string | null;
  closedBy: TaskPerson | null;
  closeReason: string | null;
  allowed: {
    change: boolean;
    assign: boolean;
    close: boolean;
    reopen: boolean;
    /** Priority to urgent / back to normal. */
    raise: boolean;
    lower: boolean;
    /** Title and details. */
    edit: boolean;
  };
}

export interface StaffTaskHistoryEntry {
  id: string;
  action:
    | 'created'
    | 'assigned'
    | 'reassigned'
    | 'unassigned'
    | 'due_date_changed'
    | 'priority_changed'
    | 'hard_deadline_changed'
    | 'title_changed'
    | 'detail_changed'
    | 'claim_changed'
    | 'overdue_alerted'
    | 'answer_corrected'
    | 'closed'
    | 'reopened';
  actor: TaskPerson | null;
  from: string | null;
  to: string | null;
  reason: string | null;
  createdAt: string;
}

const BASE = '/admin/staff-tasks';

export async function getClaimTasks(
  claimId: string
): Promise<{ tasks: StaffTask[]; total: number }> {
  const { data } = await apiClient.get(BASE, {
    params: { claimId, status: 'all', limit: 200 },
  });
  return data;
}

export async function getTaskHistory(
  id: string
): Promise<StaffTaskHistoryEntry[]> {
  const { data } = await apiClient.get(`${BASE}/${id}`);
  return data.history;
}

export async function getTaskAssignees(type: string): Promise<TaskPerson[]> {
  const { data } = await apiClient.get(`${BASE}/assignees`, {
    params: { type },
  });
  return data.assignees;
}

export interface NewTaskInput {
  claimId: string;
  type: ManualTaskType;
  title: string;
  detail: string | null;
  ownerId: string | null;
  dueDate: string;
  hardDeadline: string | null;
  priority: StaffTaskPriority;
  requestId: string;
}

export async function createTask(input: NewTaskInput): Promise<StaffTask> {
  const { data } = await apiClient.post(BASE, input);
  return data.task;
}

export type TaskChange =
  | {
      action: 'assign';
      ownerId: string | null;
      reason: string | null;
      expectedOwnerId: string | null;
    }
  | { action: 'due-date'; dueDate: string; reason: string }
  | { action: 'hard-deadline'; hardDeadline: string | null; reason: string }
  | { action: 'priority'; priority: StaffTaskPriority; reason: string | null }
  | { action: 'edit'; title: string; detail: string | null }
  | { action: 'close'; note: string; outcome: 'done' | 'cancelled' }
  | { action: 'reopen'; reason: string };

export async function changeTask(
  id: string,
  { action, ...body }: TaskChange
): Promise<StaffTask> {
  const { data } = await apiClient.post(`${BASE}/${id}/${action}`, body);
  return data.task;
}
