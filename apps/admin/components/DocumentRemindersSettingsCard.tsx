'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sequenceBody, type SequenceForm } from '@/lib/document-reminder-rules';
import {
  getOpsSettings,
  saveOpsSetting,
  type DocumentReminderSequence,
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

const formOf = (s: DocumentReminderSequence): SequenceForm => ({
  days: [String(s.days[0]), String(s.days[1]), String(s.days[2])],
  followUpDay: String(s.followUpDay),
  startsOn: s.startsOn ?? '',
});

/** Settings → reminders for documents the client still owes (GPR). */
export function DocumentRemindersSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'document_reminders');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Reminders for missing documents (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        At most three e-mails per request, then one staff task, in calendar days
        after the request. Each part is off until you set its date.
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
  const [a1002, setA1002] = useState(formOf(current.a1002));
  const [evidence, setEvidence] = useState(formOf(current.evidence));
  const first = sequenceBody(a1002);
  const second = sequenceBody(evidence);
  const body =
    first && second ? { ...current, a1002: first, evidence: second } : null;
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
        if (body) save.mutate(body);
      }}
    >
      <Sequence
        id="document-reminders-a1002"
        label="Identity certificate (A1002)"
        hint="Counted from the order, or from the invitation when the order had to wait. An order that was never invited gets no reminder, only the staff task, counted from the day its step opened."
        value={a1002}
        onChange={setA1002}
      />
      <Sequence
        id="document-reminders-evidence"
        label="Other documents before filing"
        hint="Counted from the day we asked, for each document on its own."
        value={evidence}
        onChange={setEvidence}
      />
      {!body && (
        <p className="text-xs text-gray-500">
          Days are 1 to 365, each later than the one before.
        </p>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <p className="text-xs text-gray-500">
        {setting.updatedAt
          ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}`
          : 'Off, not changed yet'}
      </p>
      <Button type="submit" size="sm" disabled={!body || save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}

function Sequence({
  id,
  label,
  hint,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: SequenceForm;
  onChange: (value: SequenceForm) => void;
}) {
  const setDay = (index: number, text: string) => {
    const days: SequenceForm['days'] = [...value.days];
    days[index] = text;
    onChange({ ...value, days });
  };
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-gray-900">{label}</legend>
      <p className="text-xs text-gray-500">{hint}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {value.days.map((text, i) => (
          <DayField
            key={i}
            id={`${id}-${i}`}
            label={`E-mail ${i + 1}, day`}
            value={text}
            onChange={(v) => setDay(i, v)}
          />
        ))}
        <DayField
          id={`${id}-task`}
          label="Staff task, day"
          value={value.followUpDay}
          onChange={(followUpDay) => onChange({ ...value, followUpDay })}
        />
      </div>
      <Field
        label="Start with what falls due from"
        htmlFor={`${id}-start`}
        hint="Today or later. Nothing is sent and no task is opened for days before this one. Empty = off."
      >
        <input
          id={`${id}-start`}
          type="date"
          className={inputClass}
          value={value.startsOn}
          onChange={(e) => onChange({ ...value, startsOn: e.target.value })}
        />
      </Field>
    </fieldset>
  );
}

function DayField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <input
        id={id}
        type="number"
        min={1}
        max={365}
        className={inputClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}
