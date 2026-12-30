'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type A1002ValiditySetting,
} from '@/lib/ops-settings-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → how long a certified A1002 can be filed. */
export function A1002ValidityCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'a1002_validity');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Certified A1002: how long it can be filed (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        A case with an older form cannot be released to the law firm. Releasing
        it asks the client for a new form instead. Cases already released stay
        with the firm; you get a task.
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
          value={setting.value as A1002ValiditySetting}
        />
      )}
    </section>
  );
}

function Form({ value }: { value: A1002ValiditySetting }) {
  const queryClient = useQueryClient();
  const [months, setMonths] = useState(String(value.months));
  const [withoutDate, setWithoutDate] = useState(value.withoutDate);
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('a1002_validity', { months: Number(months), withoutDate }),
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
      <Field label="Months after the certification" htmlFor="a1002-months">
        <input
          id="a1002-months"
          type="number"
          required
          min={1}
          max={12}
          step={1}
          className={inputClass}
          value={months}
          onChange={(e) => setMonths(e.target.value)}
        />
      </Field>
      <Field label="No certification date entered" htmlFor="a1002-without">
        <select
          id="a1002-without"
          className={inputClass}
          value={withoutDate}
          onChange={(e) =>
            setWithoutDate(
              e.target.value as A1002ValiditySetting['withoutDate']
            )
          }
        >
          <option value="staff">
            Do not release until staff entered the date
          </option>
          <option value="upload">
            Count from the day of the upload (differs from the handover)
          </option>
        </select>
      </Field>
      {withoutDate === 'upload' && (
        <p className="text-xs text-amber-700">
          This differs from the handover, which says that the upload date has no
          bearing on validity. A form certified long before its upload would
          pass.
        </p>
      )}
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
