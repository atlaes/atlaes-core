'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getReminderFigures } from '@/lib/application-reminders-api';
import { remindersBody } from '@/lib/application-reminder-rules';
import {
  getOpsSettings,
  saveOpsSetting,
  type ApplicationRemindersSetting,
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

/** Settings → the two reminders for unfinished applications (GPR). */
export function ApplicationRemindersCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'application_reminders');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Reminders for unfinished applications (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        At most two e-mails to a client who began an application and has not
        ordered, counted from their last step. Both have a link that stops them.
        Off until you set a date.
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
          <RemindersForm key={setting.updatedAt} setting={setting} />
        )}
      </div>
      <Figures />
    </section>
  );
}

function RemindersForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as ApplicationRemindersSetting;
  const [hours, setHours] = useState(String(current.firstHours));
  const [days, setDays] = useState(String(current.secondDays));
  const [startsOn, setStartsOn] = useState(current.startsOn ?? '');
  const body = remindersBody(hours, days, startsOn);
  const save = useMutation({
    mutationFn: (value: ApplicationRemindersSetting) =>
      saveOpsSetting('application_reminders', value),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  const same =
    body?.firstHours === current.firstHours &&
    body?.secondDays === current.secondDays &&
    body?.startsOn === current.startsOn;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (body) save.mutate(body);
      }}
    >
      <Field
        label="First e-mail, hours after the last step"
        htmlFor="reminder-hours"
        hint="1 to 168."
      >
        <input
          id="reminder-hours"
          type="number"
          min={1}
          max={168}
          className={inputClass}
          value={hours}
          onChange={(e) => setHours(e.target.value)}
        />
      </Field>
      <Field
        label="Second e-mail, days after the last step"
        htmlFor="reminder-days"
        hint="2 to 60, and at least a day after the first."
      >
        <input
          id="reminder-days"
          type="number"
          min={2}
          max={60}
          className={inputClass}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
      </Field>
      <Field
        label="Send e-mails that fall due from"
        htmlFor="reminder-start"
        hint="What was due before this day is not sent. Empty = off."
      >
        <input
          id="reminder-start"
          type="date"
          className={inputClass}
          value={startsOn}
          onChange={(e) => setStartsOn(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <p className="text-xs text-gray-500">
        {setting.updatedAt
          ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}`
          : 'Off, not changed yet'}
      </p>
      <Button
        type="submit"
        size="sm"
        disabled={!body || same || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}

/** What followed the e-mails so far. */
function Figures() {
  const query = useQuery({
    queryKey: ['application-reminder-figures'],
    queryFn: getReminderFigures,
  });
  if (query.isError)
    return <ErrorText error={query.error} fallback="Could not load figures" />;
  if (!query.data) return null;
  const rows = [
    ['First e-mail', query.data.application_first],
    ['Second e-mail', query.data.application_second],
  ] as const;
  return (
    <ul className="mt-3 space-y-1 text-sm text-gray-700">
      {rows.map(([label, f]) => (
        <li key={label}>
          {label}: {f.sent} sent, {f.returned} continued afterwards, {f.ordered}{' '}
          ordered
        </li>
      ))}
    </ul>
  );
}
