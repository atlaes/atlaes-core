import apiClient from './api';
import type {
  ReminderKind,
  ReminderStatus,
} from './application-reminder-rules';

/** Backend routes/application-reminders.ts. */
export type ReminderFigures = Record<
  ReminderKind,
  { sent: number; returned: number; ordered: number }
>;

export async function getReminderFigures(): Promise<ReminderFigures> {
  const { data } = await apiClient.get('/admin/application-reminders/figures');
  return data.figures;
}

export async function pauseReminders(
  claimId: string,
  paused: boolean
): Promise<ReminderStatus> {
  const { data } = await apiClient.post(
    `/admin/application-reminders/claims/${claimId}/pause`,
    { paused }
  );
  return data.reminders;
}
