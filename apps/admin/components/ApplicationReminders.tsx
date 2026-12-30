'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { pauseReminders } from '@/lib/application-reminders-api';
import {
  pauseAction,
  reminderText,
  type ReminderStatus,
} from '@/lib/application-reminder-rules';
import { ErrorText, formatDate } from '@/components/ui';

/**
 * Sign-up row: the two reminder e-mails of this application, and the pause
 * while staff are in contact with the person.
 */
export function ApplicationReminders({
  claimId,
  open,
  status,
}: {
  claimId: string;
  open: boolean;
  status: ReminderStatus;
}) {
  const queryClient = useQueryClient();
  const action = pauseAction(status, open);
  const save = useMutation({
    mutationFn: () => pauseReminders(claimId, action === 'pause'),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-eligibility-leads'] }),
  });
  return (
    <>
      <span>{reminderText(status, open, (d) => formatDate(d, true))}</span>
      {action && (
        <button
          type="button"
          className="font-medium text-brand-dark hover:underline disabled:opacity-50"
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          {action === 'pause' ? 'Pause reminders' : 'Resume reminders'}
        </button>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </>
  );
}
