'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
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

/** Settings → when a payout at SummitFX counts as late. */
export function SummitFxStallCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'summitfx_stall');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Late SummitFX payouts (GPR)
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
          <StallForm key={setting.updatedAt} setting={setting} />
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
      className="space-y-3"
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
