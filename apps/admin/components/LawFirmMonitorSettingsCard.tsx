'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type LawFirmMonitorSetting,
} from '@/lib/ops-settings-api';
import { LAW_FIRM_MONITOR_KEY } from '@/lib/law-firm-monitor-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];
const ROWS: [keyof LawFirmMonitorSetting, string][] = [
  ['postingDays', 'Released, but not submitted to DRV (amber)'],
  ['lettersDays', 'No DRV correspondence uploaded (amber)'],
  ['statementsDays', 'No account statement uploaded (red)'],
];

/** Settings → when the law firm figures under Home → Management warn. */
export function LawFirmMonitorSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'law_firm_monitor');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Law firm: when the overview warns (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        Calendar days, from that day on: with 7 days, a release on Monday is
        marked on the following Monday. No e-mail is sent.
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : !setting ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <Form
          key={setting.updatedAt}
          value={setting.value as LawFirmMonitorSetting}
        />
      )}
    </section>
  );
}

function Form({ value }: { value: LawFirmMonitorSetting }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    postingDays: String(value.postingDays),
    lettersDays: String(value.lettersDays),
    statementsDays: String(value.statementsDays),
  });
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('law_firm_monitor', {
        postingDays: Number(form.postingDays),
        lettersDays: Number(form.lettersDays),
        statementsDays: Number(form.statementsDays),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: LAW_FIRM_MONITOR_KEY });
    },
  });
  return (
    <form
      className="mt-3 max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {ROWS.map(([key, label]) => (
        <Field key={key} label={label} htmlFor={`monitor-${key}`}>
          <input
            id={`monitor-${key}`}
            type="number"
            required
            min={1}
            max={90}
            step={1}
            className={inputClass}
            value={form[key]}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })}
          />
        </Field>
      ))}
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
