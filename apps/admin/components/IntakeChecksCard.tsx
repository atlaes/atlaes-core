'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type IntakeChecksSetting,
} from '@/lib/ops-settings-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

const CHECKS: { key: keyof IntakeChecksSetting; label: string }[] = [
  { key: 'national_id', label: 'National ID card instead of a passport' },
  { key: 'expired_passport', label: 'Expired passport' },
  { key: 'po_box', label: 'PO box as the current address' },
  {
    key: 'paying_abroad',
    label:
      'Pays into the state pension system of Türkiye, Bosnia and Herzegovina, Kosovo, Montenegro, Serbia or North Macedonia now',
  },
];

/** Settings → what the application does with a doubtful paper or answer. */
export function IntakeChecksCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'intake_checks');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Checks in the application: warn or refuse (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        Warn: the client sees a warning and can continue; the ATLAES check gets
        one more point to decide. Refuse: the client cannot continue. Only for
        applications started after these checks went live. If only the printed
        text of the scan shows an expired passport and the client enters a later
        date, they can continue and the ATLAES check shows both dates.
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
          value={setting.value as IntakeChecksSetting}
        />
      )}
    </section>
  );
}

function Form({ value }: { value: IntakeChecksSetting }) {
  const queryClient = useQueryClient();
  const [modes, setModes] = useState(value);
  const save = useMutation({
    mutationFn: () => saveOpsSetting('intake_checks', modes),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="mt-3 max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {CHECKS.map(({ key, label }) => (
        <Field key={key} label={label} htmlFor={`intake-${key}`}>
          <select
            id={`intake-${key}`}
            className={inputClass}
            value={modes[key]}
            onChange={(e) =>
              setModes((m) => ({
                ...m,
                [key]: e.target.value as 'warn' | 'refuse',
              }))
            }
          >
            <option value="warn">Warn, and staff decide</option>
            <option value="refuse">Refuse</option>
          </select>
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
