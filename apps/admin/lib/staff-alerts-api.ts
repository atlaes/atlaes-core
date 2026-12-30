import apiClient from './api';
import type { StaffTask } from './staff-tasks-api';

/** Overdue tasks shown to a manager (backend routes/staff-alerts-admin.ts). */
export type TeamAlert = StaffTask & {
  clientName: string | null;
  claim: { id: string; reference: string | null } | null;
};

export async function getTeamAlerts(
  limit: number
): Promise<{ tasks: TeamAlert[]; total: number }> {
  const { data } = await apiClient.get('/admin/staff-alerts', {
    params: { limit },
  });
  return data;
}

/** Tasks the next daily check would alert about if it ran now. */
export async function getAlertPreview(): Promise<number> {
  const { data } = await apiClient.get('/admin/staff-alerts/preview');
  return data.wouldAlert;
}

/** Where the work of a task is done. */
export function taskHref(
  task: Pick<TeamAlert, 'claim' | 'source'>
): string | null {
  if (task.claim) return `/claims/${task.claim.id}`;
  if (task.source?.type === 'drv_letter') return '/letters';
  if (task.source?.type === 'lead') return '/eligibility-leads';
  return null;
}
