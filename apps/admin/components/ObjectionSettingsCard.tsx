'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type ObjectionsSetting,
} from '@/lib/ops-settings-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → objections: how often the client hears, and the review. */
export function ObjectionSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const value = settings.data?.find((s) => s.key === 'objections')?.value as
    | ObjectionsSetting
    | undefined;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Objections</h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        While an objection is pending. A date already promised to a client
        stays, and the review comes once.
      </p>
      <div className="mt-3">
        {settings.isLoading ? (
          <Spinner />
        ) : value ? (
          <Form key={JSON.stringify(value)} value={value} />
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

function Form({ value }: { value: ObjectionsSetting }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(value);
  const save = useMutation({
    mutationFn: () => saveOpsSetting('objections', form),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  const number = (
    key: keyof ObjectionsSetting,
    label: string,
    min: number,
    max: number
  ) => (
    <Field label={label} htmlFor={`objections-${key}`}>
      <input
        id={`objections-${key}`}
        type="number"
        min={min}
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
      {number('updateDays', 'Update to the client every (days)', 7, 90)}
      {number('reviewMonths', 'Review after (months from the filing)', 1, 24)}
      <Button type="submit" size="sm" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
