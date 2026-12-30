'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type IdentityWindowSetting,
  type OpsSetting,
} from '@/lib/ops-settings-api';
import { windowBody } from '@/lib/identity-window-rules';
import { UninvitedOrdersNote } from '@/components/UninvitedOrdersNote';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → identity step and invitation of orders that wait (GPR). */
export function IdentityWindowSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'identity_window');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Identity step before the filing date (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        A client who orders long before the filing date first sees a waiting
        screen. The certificate opens this many days before the date, and one
        e-mail invites the client. While no e-mail is sent, the screen asks the
        client to come back on that day.
      </p>
      <UninvitedOrdersNote />
      <div className="mt-3">
        {settings.isLoading ? (
          <Spinner />
        ) : settings.isError || !setting ? (
          <ErrorText
            error={settings.error}
            fallback="Could not load the setting"
          />
        ) : (
          <WindowForm key={setting.updatedAt} setting={setting} />
        )}
      </div>
    </section>
  );
}

function WindowForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as IdentityWindowSetting;
  const [days, setDays] = useState(String(current.windowDays));
  const [startsOn, setStartsOn] = useState(current.invitationStartsOn ?? '');
  const body = windowBody(days, startsOn);
  const save = useMutation({
    mutationFn: (value: IdentityWindowSetting) =>
      saveOpsSetting('identity_window', value),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['uninvited-orders'] });
      return queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const same =
    body?.windowDays === current.windowDays &&
    body?.invitationStartsOn === current.invitationStartsOn;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (body) save.mutate(body);
      }}
    >
      <Field
        label="Days before the earliest filing date"
        htmlFor="identity-days"
        hint="1 to 180."
      >
        <input
          id="identity-days"
          type="number"
          min={1}
          max={180}
          className={inputClass}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
      </Field>
      <Field
        label="Send the invitation from"
        htmlFor="identity-start"
        hint="From this day on. Clients whose day has already come get it once, too. Empty = no e-mail is sent."
      >
        <input
          id="identity-start"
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
          : 'E-mail off, not changed yet'}
      </p>
      <Button
        type="submit"
        size="sm"
        disabled={!body || same || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
