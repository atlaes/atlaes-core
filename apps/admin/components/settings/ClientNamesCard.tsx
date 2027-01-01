'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
  type PayoutSignerSetting,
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

/** Settings → names in GPR client e-mails. */
export function ClientNamesCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'payout_signer');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Names in client e-mails (GPR)
      </h2>
      <div className="mt-4">
        {settings.isLoading ? (
          <Spinner />
        ) : settings.isError || !setting ? (
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        ) : (
          <SignerForm key={setting.updatedAt} setting={setting} />
        )}
      </div>
    </section>
  );
}

function Changed({ setting }: { setting: OpsSetting }) {
  return (
    <p className="text-xs text-gray-500">
      {setting.updatedAt
        ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}`
        : 'Default, not changed yet'}
    </p>
  );
}

const NAME_FIELDS: {
  key: keyof PayoutSignerSetting;
  label: string;
  hint: string;
}[] = [
  {
    key: 'senderName',
    label: 'Sender name',
    hint: 'Shown as the sender of every e-mail to a client.',
  },
  {
    key: 'teamName',
    label: 'Signature of automated e-mails',
    hint: 'Signs payout, sign-in and reminder e-mails, whoever the case is assigned to.',
  },
  {
    key: 'caseTeamName',
    label: 'Signature of personal updates',
    hint: 'Signs client updates and starts the sign-off when you write to a client.',
  },
];

function SignerForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as PayoutSignerSetting;
  const [form, setForm] = useState(current);
  const value: PayoutSignerSetting = {
    senderName: form.senderName.trim(),
    teamName: form.teamName.trim(),
    caseTeamName: form.caseTeamName.trim(),
  };
  const save = useMutation({
    mutationFn: () => saveOpsSetting('payout_signer', value),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  const complete = NAME_FIELDS.every((f) => value[f.key]);
  const changed = NAME_FIELDS.some((f) => value[f.key] !== current[f.key]);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (complete) save.mutate();
      }}
    >
      {NAME_FIELDS.map((f) => (
        <Field
          key={f.key}
          label={f.label}
          htmlFor={`names-${f.key}`}
          hint={f.hint}
        >
          <input
            id={`names-${f.key}`}
            className={inputClass}
            maxLength={80}
            value={form[f.key]}
            onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
          />
        </Field>
      ))}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <Changed setting={setting} />
      <Button
        type="submit"
        size="sm"
        disabled={!changed || !complete || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
