'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
  type PayoutCompletionSetting,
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

/** Settings → from when a payout completes without an answer (GPR). */
export function PayoutCompletionCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'payout_completion');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Payouts without an answer (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        Ten working days after the last transfer, a payout nobody complained
        about is completed as “No issue reported”. Off until you set a date. The
        case itself stays open.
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
          <CompletionForm key={setting.updatedAt} setting={setting} />
        )}
      </div>
    </section>
  );
}

function CompletionForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = (setting.value as PayoutCompletionSetting).startsOn ?? '';
  const [value, setValue] = useState(current);
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('payout_completion', { startsOn: value || null }),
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
      <Field
        label="For transfers sent on or after"
        htmlFor="completion-start"
        hint="Earlier transfers are left alone. Empty = off."
      >
        <input
          id="completion-start"
          type="date"
          className={inputClass}
          value={value}
          onChange={(e) => setValue(e.target.value)}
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
        disabled={value === current || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
