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
        completes, without an e-mail and without a signature. It needs both: the
        record that the firm approved the wording and its automatic use, and a
        start date.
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
  const stored = setting.value as RefundConfirmationSetting;
  // An approval counts for the wording it was given for.
  const approval =
    stored.approval && stored.approval.textVersion === setting.textVersion
      ? stored.approval
      : null;
  const [value, setValue] = useState(stored.startsOn ?? '');
  const [approvedOn, setApprovedOn] = useState(approval?.approvedOn ?? '');
  const [note, setNote] = useState(approval?.note ?? '');
  const changed =
    value !== (stored.startsOn ?? '') ||
    approvedOn !== (approval?.approvedOn ?? '') ||
    note.trim() !== (approval?.note ?? '');
  const half = !!approvedOn !== !!note.trim();
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('refund_confirmation', {
        startsOn: value || null,
        approval:
          approvedOn && note.trim()
            ? {
                textVersion: setting.textVersion ?? '',
                approvedOn,
                note: note.trim(),
              }
            : null,
      }),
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
        label="Wording approved by the firm on"
        htmlFor="confirmation-approved"
        hint={
          stored.approval && !approval
            ? 'The wording changed since the last approval. Record the new one.'
            : `For the text ${setting.textVersion ?? ''}. Without it no document is created.`
        }
      >
        <input
          id="confirmation-approved"
          type="date"
          className={inputClass}
          value={approvedOn}
          onChange={(e) => setApprovedOn(e.target.value)}
        />
      </Field>
      <Field
        label="How the firm gave its approval"
        htmlFor="confirmation-approval-note"
        hint="For example the date and subject of its e-mail. At least 10 characters."
      >
        <textarea
          id="confirmation-approval-note"
          rows={2}
          maxLength={1000}
          className={inputClass}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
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
        disabled={!changed || half || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
