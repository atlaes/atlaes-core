'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type WorkingCalendarSetting,
} from '@/lib/ops-settings-api';
import { holidaysToAdd } from '@/lib/public-holidays';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/**
 * Settings → Working calendar. Days the team, the law firm or the banks
 * are closed; payout day counts, the law firm's transfer plan, due dates and
 * overdue alerts of staff tasks and suggested office calls skip them.
 */
export function WorkingCalendarCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'working_calendar');
  const closures =
    (setting?.value as WorkingCalendarSetting | undefined)?.closures ?? [];
  const missing = setting
    ? holidaysToAdd(closures, new Date().getFullYear())
    : null;
  const [date, setDate] = useState('');
  const [label, setLabel] = useState('');
  const save = useMutation({
    mutationFn: (next: WorkingCalendarSetting) =>
      saveOpsSetting('working_calendar', next),
    onSuccess: () => {
      setDate('');
      setLabel('');
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Working calendar</h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Closed days besides weekends. Payouts, refund documents, the law firm’s
        transfer plan, due dates and overdue alerts of staff tasks, and
        suggested office calls skip them. Add holidays of other states and
        closures of the law firm here.
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <ul className="divide-y divide-gray-100 text-sm">
            {closures.map((c) => (
              <li
                key={c.date}
                className="flex items-center justify-between gap-3 py-1.5"
              >
                <span className="text-gray-800">
                  {formatDate(c.date)}
                  <span className="ml-2 text-gray-500">{c.label}</span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={save.isPending}
                  aria-label={`Remove ${c.label} on ${c.date}`}
                  onClick={() =>
                    save.mutate({
                      closures: closures.filter((x) => x.date !== c.date),
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          {missing && (
            <div className="space-y-1">
              <p className="text-sm text-gray-800">
                The public holidays of {missing.year} are not listed yet.
              </p>
              <Button
                size="sm"
                disabled={save.isPending}
                onClick={() =>
                  save.mutate({ closures: [...closures, ...missing.days] })
                }
              >
                Add the public holidays of {missing.year}
              </Button>
            </div>
          )}
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ closures: [...closures, { date, label }] });
            }}
          >
            <Field label="Closed on">
              <input
                type="date"
                className={inputClass}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </Field>
            <Field label="Why">
              <input
                className={inputClass}
                value={label}
                maxLength={80}
                onChange={(e) => setLabel(e.target.value)}
              />
            </Field>
            <Button
              type="submit"
              disabled={!date || !label.trim() || save.isPending}
            >
              {save.isPending ? 'Saving…' : 'Add day'}
            </Button>
          </form>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </div>
      )}
    </section>
  );
}
