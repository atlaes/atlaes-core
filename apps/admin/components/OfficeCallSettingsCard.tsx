'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OfficeCallRulesSetting,
} from '@/lib/ops-settings-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → pension office calls: suggested dates. */
export function OfficeCallSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const value = settings.data?.find((s) => s.key === 'office_call_rules')
    ?.value as OfficeCallRulesSetting | undefined;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Pension office calls
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        The dates are suggestions: whoever logs the call can choose another one.
        Planned calls keep their date.
      </p>
      <div className="mt-3">
        {settings.isLoading ? (
          <Spinner />
        ) : value ? (
          <Rules key={JSON.stringify(value)} value={value} />
        ) : (
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        )}
      </div>
    </section>
  );
}

function Rules({ value }: { value: OfficeCallRulesSetting }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(value);
  const save = useMutation({
    mutationFn: () => saveOpsSetting('office_call_rules', form),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  const days = (key: keyof OfficeCallRulesSetting, label: string, max = 20) => (
    <Field label={label}>
      <input
        type="number"
        min={1}
        max={max}
        required
        className={`${inputClass} max-w-[8rem]`}
        value={form[key] || ''}
        onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })}
      />
    </Field>
  );
  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {days(
        'retryWorkingDays',
        'Nobody reached: try again after (working days)'
      )}
      {days(
        'daysBeforeClientUpdate',
        'Call before a promised client update (working days)'
      )}
      {days(
        'failedCallsBeforeLetter',
        'Suggest a letter after so many failed calls in a row'
      )}
      {days(
        'complaintCallDays',
        'Call the office after a complaint was sent (calendar days)',
        60
      )}
      <Button type="submit" size="sm" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
