'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  dueDateBody,
  type DueDateForm,
  type DueDateNumber,
} from '@/lib/document-reminder-rules';
import {
  getOpsSettings,
  saveOpsSetting,
  type DocumentRemindersSetting,
  type OpsSetting,
} from '@/lib/ops-settings-api';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

const FIELDS: { key: DueDateNumber; label: string; hint: string }[] = [
  {
    key: 'windowDays',
    label: 'Time for the client',
    hint: 'Calendar days after the request. The usual date offered to staff.',
  },
  {
    key: 'officeWorkingDays',
    label: 'Time we need before the office deadline',
    hint: 'Working days in Berlin. The client’s date is never later than this.',
  },
  {
    key: 'firstAfterDays',
    label: 'First e-mail',
    hint: 'Days after the request.',
  },
  {
    key: 'lastBeforeDays',
    label: 'Second e-mail',
    hint: 'Days before the client’s date.',
  },
  {
    key: 'minSpacingDays',
    label: 'Days between the two',
    hint: 'With fewer, only the second is sent.',
  },
  {
    key: 'shortWindowDays',
    label: 'Shortest time for e-mails',
    hint: 'A client with fewer days gets no reminder; staff have a task at once.',
  },
  {
    key: 'followUpAfterDays',
    label: 'Staff task',
    hint: 'Days after the client’s date.',
  },
];

/** Settings → reminders for requests with a date (GPR). */
export function DueDateRemindersSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'document_reminders');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Reminders for requests with a date (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        For what the pension office asks for and for requests after filing: at
        most two e-mails, then one staff task per request. Off until you set a
        date.
      </p>
      <div className="mt-3">
        {settings.isLoading ? (
          <Spinner />
        ) : settings.isError || !setting ? (
          <ErrorText
            error={settings.error}
            fallback="Could not load the setting"
          />
        ) : (
          <SettingsForm key={setting.updatedAt} setting={setting} />
        )}
      </div>
    </section>
  );
}

function SettingsForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as DocumentRemindersSetting;
  const [form, setForm] = useState(
    () =>
      ({
        ...Object.fromEntries(
          FIELDS.map(({ key }) => [key, String(current.officeRequests[key])])
        ),
        startsOn: current.officeRequests.startsOn ?? '',
      }) as DueDateForm
  );
  const body = dueDateBody(form);
  const save = useMutation({
    mutationFn: (value: DocumentRemindersSetting) =>
      saveOpsSetting('document_reminders', value),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (body) save.mutate({ ...current, officeRequests: body });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {FIELDS.map(({ key, label, hint }) => (
          <Field
            key={key}
            label={label}
            htmlFor={`due-date-${key}`}
            hint={hint}
          >
            <input
              id={`due-date-${key}`}
              type="number"
              min={1}
              max={90}
              className={inputClass}
              value={form[key]}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          </Field>
        ))}
      </div>
      <Field
        label="Start with what falls due from"
        htmlFor="due-date-start"
        hint="Today or later. Nothing is sent and no task is opened for days before this one. Empty = off: no new e-mails and no new tasks. A follow-up task that is open already stays until the request is answered or closed; one that is paused comes back only when this is on again."
      >
        <input
          id="due-date-start"
          type="date"
          className={inputClass}
          value={form.startsOn}
          onChange={(e) => setForm({ ...form, startsOn: e.target.value })}
        />
      </Field>
      {!body && (
        <p className="text-xs text-gray-500">
          Whole numbers from 1. The second e-mail has to fall inside the
          shortest time, and the shortest time cannot be longer than the usual
          one.
        </p>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <Button type="submit" size="sm" disabled={!body || save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      <p className="text-xs text-gray-500">
        {setting.updatedAt
          ? `Reminder settings changed ${formatDate(setting.updatedAt, true)}`
          : 'Off, not changed yet'}
      </p>
    </form>
  );
}
