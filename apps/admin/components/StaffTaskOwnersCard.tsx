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
  ['eligibility_review', 'Free eligibility review'],
  ['drv_letter', 'DRV letter from the law firm'],
  ['payout_alert', 'Payment check'],
  ['possible_duplicate', 'Possible duplicate payment: a manager'],
  ['internal_review', 'Internal review: preselected manager'],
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
  const deciders = useQuery({
    queryKey: ['staff-task-assignees', 'possible_duplicate'],
    queryFn: () => getTaskAssignees('possible_duplicate'),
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
      deciders.isLoading ? (
        <Spinner />
      ) : !value || !people.data || !reviewers.data || !deciders.data ? (
        <div className="mt-3">
          <ErrorText
            error={
              settings.error ??
              people.error ??
              reviewers.error ??
              deciders.error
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
            const choices = review
              ? reviewers.data
              : key === 'possible_duplicate'
                ? deciders.data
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
                      : key === 'possible_duplicate'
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
