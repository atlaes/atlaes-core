'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OpsSetting,
  type RefundConfirmationSetting,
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

/** Settings → from when the confirmation document is written (GPR). */
export function RefundConfirmationCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'refund_confirmation');
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Vividius confirmation for clients (GPR)
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        A PDF in the law firm’s name that says what was received and
        transferred. It is added to the client’s refund documents when a payout
        completes, without an e-mail and without a signature. Set a date only
        after Vividius has approved the text and its automatic use. Off until
        then.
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
          <ConfirmationForm key={setting.updatedAt} setting={setting} />
        )}
      </div>
    </section>
  );
}

function ConfirmationForm({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = (setting.value as RefundConfirmationSetting).startsOn ?? '';
  const [value, setValue] = useState(current);
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('refund_confirmation', { startsOn: value || null }),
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
        label="For payouts completed on or after"
        htmlFor="confirmation-start"
        hint="Earlier payouts get none. Empty = off; documents already written stay."
      >
        <input
          id="confirmation-start"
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
