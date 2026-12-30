'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type StatementWarningSetting,
} from '@/lib/ops-settings-api';
import { FUNDS_KEY } from '@/lib/funds-received-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → when staff see that no bank statement has arrived. */
export function StatementWarningCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'statement_warning');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Bank statements</h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        Staff see the warning on Home and in Funds received. The law firm is not
        contacted.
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
        <DaysForm
          key={setting.updatedAt}
          value={setting.value as unknown as StatementWarningSetting}
        />
      )}
    </section>
  );
}

function DaysForm({ value }: { value: StatementWarningSetting }) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState(String(value.days));
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('statement_warning', { days: Number(days) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: [FUNDS_KEY] });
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
      <Field
        label="Calendar days without a statement until the warning"
        htmlFor="statement-warning-days"
      >
        <input
          id="statement-warning-days"
          type="number"
          required
          min={1}
          max={90}
          step={1}
          className={inputClass}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}
