'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type StaffTaskOwnersSetting,
} from '@/lib/ops-settings-api';
import { getTaskAssignees } from '@/lib/staff-tasks-api';
import { ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];
type Row = keyof StaffTaskOwnersSetting;
const ROWS: [Row, string][] = [
  ['application_review', 'New application to check'],
  ['correction_review', 'Replacement document to check'],
  ['upload_check', 'Uploaded document to verify'],
  ['identity_change_review', 'Change reported before the certificate'],
  ['client_request', 'Client needs help or more time'],
  ['document_follow_up', 'Documents still missing after the reminders'],
  ['firm_release', 'Approved application to release to the firm'],
  ['additional_service_check', 'Check of another German pension'],
  ['eligibility_review', 'Free eligibility review'],
  ['drv_letter', 'DRV letter'],
  ['letter_original', 'DRV letter: a German reader for the original'],
  ['letter_action', 'DRV letter: actions that follow from it'],
  ['rejection_review', 'Possible DRV rejection'],
  ['objection_deadline', 'Objection deadline'],
  ['outside_payment', 'Payment handled outside: acknowledgement'],
  ['payout_alert', 'Payment check'],
  ['possible_duplicate', 'Possible duplicate payment: a manager'],
  ['internal_review', 'Internal review: preselected manager'],
  ['privacy_request', 'Privacy request'],
  ['retention_review', 'Retention trial run to check'],
  ['pension_office_call', 'Call to a pension office'],
  ['senior_review', 'Six-month review'],
  ['inactive_order', 'Order without an answer for a long time'],
];

/** Settings → who gets the tasks the platform creates. Managers only. */
export function StaffTaskOwnersCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  // All but the last two need the same right: one list of people for them.
  const people = useQuery({
    queryKey: ['staff-task-assignees', 'application_review'],
    queryFn: () => getTaskAssignees('application_review'),
  });
  const reviewers = useQuery({
    queryKey: ['staff-task-assignees', 'internal_review'],
    queryFn: () => getTaskAssignees('internal_review'),
  });
  const callers = useQuery({
    queryKey: ['staff-task-assignees', 'pension_office_call'],
    queryFn: () => getTaskAssignees('pension_office_call'),
  });
  const value = settings.data?.find((s) => s.key === 'staff_task_owners')
    ?.value as StaffTaskOwnersSetting | undefined;
  const save = useMutation({
    mutationFn: ({ key, id }: { key: Row; id: string | null }) =>
      saveOpsSetting('staff_task_owners', { ...value!, [key]: id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Who gets new tasks (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        The platform creates these tasks on its own. A change applies to new
        tasks; open ones keep their owner.
      </p>
      {settings.isLoading ||
      people.isLoading ||
      reviewers.isLoading ||
      callers.isLoading ? (
        <Spinner />
      ) : !value || !people.data || !reviewers.data || !callers.data ? (
        <div className="mt-3">
          <ErrorText
            error={
              settings.error ?? people.error ?? reviewers.error ?? callers.error
            }
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-3 max-w-md space-y-3">
          {ROWS.map(([key, label]) => {
            const current = value[key];
            // Asked by a person, answered by a manager only.
            const review = key === 'internal_review';
            const managers =
              review ||
              key === 'senior_review' ||
              key === 'inactive_order' ||
              key === 'possible_duplicate' ||
              key === 'privacy_request' ||
              key === 'retention_review' ||
              key === 'rejection_review' ||
              key === 'objection_deadline';
            const choices = managers
              ? reviewers.data
              : key === 'pension_office_call'
                ? callers.data
                : people.data;
            const known = choices.some((p) => p.id === current);
            return (
              <Field key={key} label={label} htmlFor={`task-owner-${key}`}>
                <select
                  id={`task-owner-${key}`}
                  className={inputClass}
                  value={current ?? ''}
                  disabled={save.isPending}
                  onChange={(e) =>
                    save.mutate({ key, id: e.target.value || null })
                  }
                >
                  <option value="">
                    {review
                      ? 'Nobody (the person asking chooses)'
                      : key === 'possible_duplicate' || key === 'inactive_order'
                        ? 'Every manager'
                        : 'Nobody (unassigned)'}
                  </option>
                  {current && !known && (
                    <option value={current}>
                      {review
                        ? 'No longer available (the person asking chooses)'
                        : 'No longer available (new tasks are unassigned)'}
                    </option>
                  )}
                  {choices.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name ?? p.email}
                    </option>
                  ))}
                </select>
                {save.isSuccess && save.variables.key === key && (
                  <span
                    role="status"
                    className="mt-1 block text-xs text-emerald-700"
                  >
                    Saved
                  </span>
                )}
              </Field>
            );
          })}
        </div>
      )}
      {save.isError && (
        <div className="mt-3">
          <ErrorText error={save.error} fallback="Could not save" />
        </div>
      )}
    </section>
  );
}
