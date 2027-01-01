'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type ClientMoreTimeSetting,
  type StaffOverdueAlertSetting,
  type StaffTaskTargetsSetting,
} from '@/lib/ops-settings-api';
import { getAlertPreview } from '@/lib/staff-alerts-api';
import { getStaff, type StaffMember } from '@/lib/staff-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];
const PREVIEW_KEY = ['staff-alert-preview'];
const ROWS: [keyof StaffTaskTargetsSetting, string][] = [
  ['drv_letter', 'DRV letter: first review'],
  ['letter_original', 'DRV letter: check the German original'],
  ['letter_action', 'DRV letter: action without a date of its own'],
  ['correction_review', 'Replacement document: check'],
  ['upload_check', 'Uploaded document: verify'],
  ['identity_change_review', 'Change before the certificate: check'],
  ['client_request', 'Client needs help: answer'],
  ['document_follow_up', 'Documents still missing: follow up'],
  ['firm_release', 'Approved application: release to the firm'],
  ['application_review', 'New application: check'],
  ['eligibility_review', 'Free eligibility review: answer'],
  ['additional_service_check', 'Check of another German pension: finding'],
  ['payout_alert', 'Payment check'],
  ['possible_duplicate', 'Possible duplicate payment: decide'],
  ['internal_review', 'Internal review: answer'],
  ['senior_review', 'Six-month review'],
];

/**
 * Settings → when the tasks the platform creates are due, and when a
 * manager hears about an overdue one. Managers only.
 */
export function StaffTargetsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const staff = useQuery({ queryKey: ['admin-staff'], queryFn: getStaff });
  const find = (key: string) => settings.data?.find((s) => s.key === key);
  const targets = find('staff_task_targets');
  const alert = find('staff_overdue_alert');
  const moreTime = find('client_more_time');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Targets for staff tasks (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        In Berlin working days, counted from receipt: the next working day is
        day 1, and 0 means the same day. A change applies to new tasks; open
        ones keep their due date.
      </p>
      {settings.isLoading || staff.isLoading ? (
        <Spinner />
      ) : !targets || !alert || !staff.data ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error ?? staff.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-3 max-w-md space-y-5">
          <TargetsForm
            key={`targets-${targets.updatedAt}`}
            value={targets.value as StaffTaskTargetsSetting}
          />
          <AlertForm
            key={`alert-${alert.updatedAt}`}
            value={alert.value as StaffOverdueAlertSetting}
            managers={staff.data.filter((s) => s.role === 'manager')}
          />
          {moreTime && (
            <MoreTimeForm
              key={`more-time-${moreTime.updatedAt}`}
              value={moreTime.value as ClientMoreTimeSetting}
            />
          )}
        </div>
      )}
    </section>
  );
}

function DaysInput({
  id,
  value,
  min = 0,
  max = 30,
  onChange,
}: {
  id: string;
  value: string;
  min?: number;
  max?: number;
  onChange: (value: string) => void;
}) {
  return (
    <input
      id={id}
      type="number"
      required
      min={min}
      max={max}
      step={1}
      className={inputClass}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function SaveRow({
  save,
}: {
  save: { isPending: boolean; isError: boolean; error: unknown };
}) {
  return (
    <>
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </>
  );
}

function TargetsForm({ value }: { value: StaffTaskTargetsSetting }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(
    () =>
      Object.fromEntries(
        ROWS.map(([key]) => [key, String(value[key])])
      ) as Record<keyof StaffTaskTargetsSetting, string>
  );
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting(
        'staff_task_targets',
        Object.fromEntries(
          ROWS.map(([key]) => [key, Number(form[key])])
        ) as StaffTaskTargetsSetting
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {ROWS.map(([key, label]) => (
          <Field key={key} label={label} htmlFor={`task-target-${key}`}>
            <DaysInput
              id={`task-target-${key}`}
              value={form[key]}
              onChange={(v) => setForm((f) => ({ ...f, [key]: v }))}
            />
          </Field>
        ))}
      </div>
      <SaveRow save={save} />
    </form>
  );
}

function AlertForm({
  value,
  managers,
}: {
  value: StaffOverdueAlertSetting;
  managers: StaffMember[];
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    days: String(value.afterWorkingDays),
    managerId: value.managerId ?? '',
    otherManagerId: value.otherManagerId ?? '',
  });
  const set = (patch: Partial<typeof form>) =>
    setForm((f) => ({ ...f, ...patch }));
  const preview = useQuery({
    queryKey: PREVIEW_KEY,
    queryFn: getAlertPreview,
  });
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('staff_overdue_alert', {
        afterWorkingDays: Number(form.days),
        managerId: form.managerId || null,
        otherManagerId: (form.managerId && form.otherManagerId) || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: PREVIEW_KEY });
    },
  });
  const options = (current: string, except: string) => (
    <>
      {current && !managers.some((m) => m.id === current) && (
        <option value={current}>No longer a manager</option>
      )}
      {managers
        .filter((m) => m.id !== except)
        .map((m) => (
          <option key={m.id} value={m.id}>
            {m.name ?? m.email}
          </option>
        ))}
    </>
  );
  return (
    <form
      className="space-y-3 border-t border-gray-100 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h3 className="text-sm font-medium text-gray-900">
        Alert for overdue tasks
      </h3>
      <p className="text-xs text-gray-500">
        A task that stays overdue is shown to a manager once, under Team alerts.
        No e-mail is sent. When the manager is away, their substitute sees it.
      </p>
      <Field
        label="Full working days overdue before the alert"
        htmlFor="overdue-alert-days"
        hint="With 1: due Tuesday, overdue Wednesday, alert Thursday morning."
      >
        <DaysInput
          id="overdue-alert-days"
          value={form.days}
          onChange={(days) => set({ days })}
        />
      </Field>
      <Field label="Goes to" htmlFor="overdue-alert-manager">
        <select
          id="overdue-alert-manager"
          className={inputClass}
          value={form.managerId}
          onChange={(e) =>
            set({
              managerId: e.target.value,
              ...(e.target.value === form.otherManagerId
                ? { otherManagerId: '' }
                : {}),
            })
          }
        >
          <option value="">All managers</option>
          {options(form.managerId, '')}
        </select>
      </Field>
      {form.managerId && (
        <Field
          label="If the task is that manager’s own"
          htmlFor="overdue-alert-other"
        >
          <select
            id="overdue-alert-other"
            className={inputClass}
            value={form.otherManagerId}
            onChange={(e) => set({ otherManagerId: e.target.value })}
          >
            <option value="">The other managers</option>
            {options(form.otherManagerId, form.managerId)}
          </select>
        </Field>
      )}
      {preview.data !== undefined && (
        <p className="text-xs text-gray-500">
          If the daily check ran now, it would alert about {preview.data}{' '}
          {preview.data === 1 ? 'task' : 'tasks'} (with the saved settings).
        </p>
      )}
      <SaveRow save={save} />
    </form>
  );
}

function MoreTimeForm({ value }: { value: ClientMoreTimeSetting }) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState(String(value.maxDays));
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('client_more_time', { maxDays: Number(days) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="space-y-3 border-t border-gray-100 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label="“I need more time”: days a client can add in all"
        htmlFor="client-more-time"
        hint="Calendar days per request, from the first time the client asks. Asking again does not start a new count; it starts anew when ATLAES asks again."
      >
        <DaysInput
          id="client-more-time"
          value={days}
          min={1}
          max={365}
          onChange={setDays}
        />
      </Field>
      <SaveRow save={save} />
    </form>
  );
}
