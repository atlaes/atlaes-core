import apiClient from './api';
import type { StaffRole } from './staff-api';
import type { HomeTab, QueueContext } from './staff-home-rules';
import type { StaffTask, TaskPerson } from './staff-tasks-api';

/** Home (backend routes/staff-home-admin.ts). */

export type QueueGroup = 'urgent' | 'overdue' | 'today' | 'upcoming';
export type QueueCounts = Record<QueueGroup | 'current', number>;

export type QueueTask = StaffTask & {
  receivedAt: string;
  claim: { id: string; reference: string | null } | null;
  clientName: string | null;
  group: QueueGroup;
  ageDays: number;
  isNew: boolean;
  overdueAlertedAt: string | null;
  filters: string[];
  /** Intervention list only. */
  reasons?: ('urgent' | 'deadline' | 'escalated' | 'unassigned')[];
  /** The viewer works on it for its usual owner. */
  cover?: { forUserId: string; forName: string } | null;
};

export interface HomeState {
  landingTab: HomeTab;
  newSince: string | null;
}

export interface MyWork {
  today: string;
  newSince: string | null;
  tasks: QueueTask[];
  counts: QueueCounts;
  filters: { key: string; label: string }[];
  unassigned: number;
  /** Managers: escalated overdue work of other people. */
  teamAlerts: QueueTask[];
}

export interface TeamRow {
  person: TaskPerson & { role: StaffRole };
  counts: QueueCounts;
  cover: number;
  absent: { until: string; substituteId: string | null } | null;
}

export interface TeamOverview {
  today: string;
  rows: TeamRow[];
  unassigned: QueueCounts;
  former: QueueCounts;
  total: QueueCounts;
}

export interface TaskList {
  today: string;
  tasks: QueueTask[];
}

const BASE = '/admin/staff-home';

export async function visitHome(): Promise<HomeState> {
  const { data } = await apiClient.post(`${BASE}/visit`);
  return data;
}

export async function setLandingTab(tab: HomeTab): Promise<HomeState> {
  const { data } = await apiClient.put(`${BASE}/landing`, { tab });
  return data;
}

export async function getMyWork(scope: 'mine' | 'unassigned'): Promise<MyWork> {
  const { data } = await apiClient.get(`${BASE}/my-work`, {
    params: { scope },
  });
  return data;
}

export async function getTeam(): Promise<TeamOverview> {
  const { data } = await apiClient.get(`${BASE}/team`);
  return data;
}

export async function getTeamTasks(owner: string): Promise<TaskList> {
  const { data } = await apiClient.get(`${BASE}/team/tasks`, {
    params: { owner },
  });
  return data;
}

export async function getInterventions(): Promise<TaskList> {
  const { data } = await apiClient.get(`${BASE}/interventions`);
  return data;
}

/** The list a link came from, before its filters. */
export async function getQueue(ctx: QueueContext): Promise<TaskList> {
  if (ctx.tab === 'team') return getTeamTasks(ctx.owner ?? 'all');
  if (ctx.tab === 'management') return getInterventions();
  if (ctx.scope === 'alerts') {
    const { today, teamAlerts } = await getMyWork('mine');
    return { today, tasks: teamAlerts };
  }
  return getMyWork(ctx.scope ?? 'mine');
}

export async function getStaffTask(id: string): Promise<StaffTask> {
  const { data } = await apiClient.get(`/admin/staff-tasks/${id}`);
  return data.task;
}

export interface AssignResult {
  results: {
    id: string;
    result: 'assigned' | 'unchanged' | 'refused';
    error?: string;
  }[];
  assigned: number;
  refused: number;
}

export async function assignTasks(input: {
  ownerId: string;
  reason: string | null;
  tasks: { id: string; expectedOwnerId: string | null }[];
}): Promise<AssignResult> {
  const { data } = await apiClient.post(`${BASE}/assign`, input);
  return data;
}
