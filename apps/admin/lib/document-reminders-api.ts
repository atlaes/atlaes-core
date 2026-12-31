import apiClient from './api';
import type { RemindersView } from './document-reminder-rules';

/** Backend routes/document-reminders.ts. */
export type ReminderChange =
  | { action: 'pause'; until: string | null }
  | { action: 'help_done' }
  | { action: 'followed_up'; note: string; againOn: string };

const url = (claimId: string) => `/admin/document-reminders/claims/${claimId}`;

export async function getDocumentReminders(
  claimId: string
): Promise<RemindersView> {
  const { data } = await apiClient.get(url(claimId));
  return data.reminders;
}

export async function changeDocumentReminder(
  claimId: string,
  item: { kind: string; subjectKey: string },
  change: ReminderChange
): Promise<RemindersView> {
  const { data } = await apiClient.post(url(claimId), {
    kind: item.kind,
    subjectKey: item.subjectKey,
    ...change,
  });
  return data.reminders;
}
