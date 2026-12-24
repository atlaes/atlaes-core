'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
  type PayoutSignerSetting,
  type SummitFxStallSetting,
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

/** Settings → names in GPR client e-mails, and when SummitFX is late. */
export function PayoutServiceCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const signer = settings.data?.find((s) => s.key === 'payout_signer');
  const stall = settings.data?.find((s) => s.key === 'summitfx_stall');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Client e-mail names and SummitFX (GPR)
      </h2>
      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError || !signer || !stall ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-4 divide-y divide-gray-100">
          <SignerForm key={`s${signer.updatedAt}`} setting={signer} />
          <StallForm key={`f${stall.updatedAt}`} setting={stall} />
        </div>
      )}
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
      className="space-y-3 pb-4"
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

function StallForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as SummitFxStallSetting;
  const [value, setValue] = useState(String(current.workingDays));
  const days = Number(value);
  const valid = Number.isInteger(days) && days >= 1 && days <= 30;
  const save = useMutation({
    mutationFn: () => saveOpsSetting('summitfx_stall', { workingDays: days }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="space-y-3 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <Field
        label="Flag stalled SummitFX payouts after (working days)"
        htmlFor="stall-days"
        hint="Counted from the day the law firm funded the payout. Shown on Payouts under Needs attention; no e-mail is sent."
      >
        <input
          id="stall-days"
          type="number"
          min={1}
          max={30}
          className={inputClass}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <Changed setting={setting} />
      <Button
        type="submit"
        size="sm"
        disabled={!valid || days === current.workingDays || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
