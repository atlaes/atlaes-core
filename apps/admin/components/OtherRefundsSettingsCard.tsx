'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type OtherRefundsSetting,
} from '@/lib/ops-settings-api';
import { Button, ErrorText, Field, Spinner, inputClass } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → "Other refunds from Germany" in the client's account. */
export function OtherRefundsSettingsCard() {
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const found = settings.data?.find((s) => s.key === 'other_refunds');
  const value = found?.value as OtherRefundsSetting | undefined;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Other refunds from Germany (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        The invitation in the client’s account to have another German pension
        checked. While it is off, clients see nothing of this. Checks staff open
        and findings they save meanwhile stay hidden after you turn it on, until
        staff press “Show to the client” on the finding; the list “Additional
        services” shows which ones wait for that. What clients saw before, they
        see again. No e-mail is sent by either setting.
      </p>
      <div className="mt-3">
        {settings.isLoading ? (
          <Spinner />
        ) : value && found?.textVersion && found.emailText ? (
          <Form
            key={JSON.stringify(value)}
            value={value}
            textVersion={found.textVersion}
            text={found.emailText}
          />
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

function Form({
  value,
  textVersion,
  text,
}: {
  value: OtherRefundsSetting;
  textVersion: string;
  text: { subject: string; body: string };
}) {
  const queryClient = useQueryClient();
  const current = value.emailApproval?.textVersion === textVersion;
  const [showCard, setShowCard] = useState(value.showCard);
  const [approved, setApproved] = useState(current);
  const [note, setNote] = useState(
    current ? (value.emailApproval?.note ?? '') : ''
  );
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('other_refunds', {
        showCard,
        emailApproval: approved ? { textVersion, note } : null,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <form
      className="max-w-md space-y-3 text-sm text-gray-700"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={showCard}
          onChange={(e) => setShowCard(e.target.checked)}
        />
        Show the invitation to clients
      </label>
      <div className="space-y-2 rounded border border-gray-200 p-3">
        <p className="text-xs text-gray-500">
          German e-mail to an employer. The platform never sends it; the name
          and the employer are filled in for the client.
        </p>
        <p lang="de" className="font-medium text-gray-900">
          {text.subject}
        </p>
        <p lang="de" className="whitespace-pre-line">
          {text.body}
        </p>
      </div>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={approved}
          onChange={(e) => setApproved(e.target.checked)}
        />
        The German e-mail above is approved: clients can copy it
      </label>
      {value.emailApproval && !current && (
        <p className="text-amber-800">
          The text was changed after the last approval, so clients do not see
          it.
        </p>
      )}
      {approved && (
        <Field label="Who approved it, and when" htmlFor="other-refunds-note">
          <input
            id="other-refunds-note"
            required
            minLength={10}
            maxLength={1000}
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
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
