'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { settingBody } from '@/lib/inactive-order-rules';
import { INACTIVE_ORDERS_KEY } from '@/lib/inactive-orders-api';
import {
  getOpsSettings,
  saveOpsSetting,
  type InactiveOrdersSetting,
  type OpsSetting,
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

/** Settings → review of orders the client left unanswered (GPR). */
export function InactiveOrdersSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'inactive_orders');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Review of inactive orders (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        One task for a manager per order when the client owes something and has
        not answered for this long although we reminded them. No order is ended
        and no e-mail is sent. See{' '}
        <Link href="/inactive-orders" className="underline">
          Inactive orders
        </Link>{' '}
        first: it already lists the orders concerned.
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
          <SettingForm key={setting.updatedAt} setting={setting} />
        )}
      </div>
    </section>
  );
}

function SettingForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as InactiveOrdersSetting;
  const [months, setMonths] = useState(String(current.months));
  const [startsOn, setStartsOn] = useState(current.startsOn ?? '');
  const body = settingBody(months, startsOn);
  const save = useMutation({
    mutationFn: (value: InactiveOrdersSetting) =>
      saveOpsSetting('inactive_orders', value),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: INACTIVE_ORDERS_KEY });
    },
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (body) save.mutate(body);
      }}
    >
      <Field
        label="Months without an answer"
        htmlFor="inactive-orders-months"
        hint="6 to 120. Counts again from a decision that the order goes on. Open reviews keep their number."
      >
        <input
          id="inactive-orders-months"
          type="number"
          min={6}
          max={120}
          className={inputClass}
          value={months}
          onChange={(e) => setMonths(e.target.value)}
        />
      </Field>
      <Field
        label="Open reviews from"
        htmlFor="inactive-orders-start"
        hint="From this day also for older orders whose time is already over. Empty = off."
      >
        <input
          id="inactive-orders-start"
          type="date"
          className={inputClass}
          value={startsOn}
          onChange={(e) => setStartsOn(e.target.value)}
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
      <Button type="submit" size="sm" disabled={!body || save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
