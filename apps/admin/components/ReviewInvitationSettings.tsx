'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  saveOpsSetting,
  type OpsSetting,
  type ReviewInvitationSetting,
} from '@/lib/ops-settings-api';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

/** Settings → where the GPR review invitation leads, and from when. */
export function ReviewInvitationSettings({ setting }: { setting: OpsSetting }) {
  const queryClient = useQueryClient();
  const current = setting.value as ReviewInvitationSetting;
  const [form, setForm] = useState({
    startsOn: current.startsOn ?? '',
    destination: current.destination,
    googleUrl: current.googleUrl ?? '',
    provenExpertUrl: current.provenExpertUrl ?? '',
  });
  const save = useMutation({
    mutationFn: () =>
      saveOpsSetting('review_invitation', {
        startsOn: form.startsOn || null,
        destination: form.destination,
        googleUrl: form.googleUrl.trim() || null,
        provenExpertUrl: form.provenExpertUrl.trim() || null,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-ops-settings'] }),
  });
  const url =
    form.destination === 'google' ? form.googleUrl : form.provenExpertUrl;
  return (
    <form
      className="space-y-3 py-4 last:pb-0"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <h3 className="text-sm font-medium text-gray-900">{setting.label}</h3>
        <p className="mt-0.5 text-xs text-gray-500">
          One invitation per claim, for every client: when the receipt is
          confirmed, on the expected arrival date, or when the payout completes
          without an answer. The daily check sends at most 20, the longest
          waiting first. Until the start date clients are asked with the review
          links above. A change here never sends one again. The Trustpilot BCC
          above goes on the same e-mail.{' '}
          {setting.updatedAt
            ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}.`
            : ''}
        </p>
      </div>
      <Field label="The button leads to" htmlFor="review-destination">
        <select
          id="review-destination"
          className={inputClass}
          value={form.destination}
          onChange={(e) =>
            setForm({
              ...form,
              destination: e.target.value as typeof form.destination,
            })
          }
        >
          <option value="google">Google</option>
          <option value="provenexpert">ProvenExpert</option>
        </select>
      </Field>
      <Field label="Google review page" htmlFor="review-google">
        <input
          id="review-google"
          type="url"
          className={inputClass}
          value={form.googleUrl}
          onChange={(e) => setForm({ ...form, googleUrl: e.target.value })}
        />
      </Field>
      <Field label="ProvenExpert review page" htmlFor="review-provenexpert">
        <input
          id="review-provenexpert"
          type="url"
          className={inputClass}
          value={form.provenExpertUrl}
          onChange={(e) =>
            setForm({ ...form, provenExpertUrl: e.target.value })
          }
        />
      </Field>
      <Field
        label="For payouts from"
        htmlFor="review-start"
        hint={
          form.startsOn && !url.trim()
            ? 'Enter the address of the chosen page first.'
            : 'Today or later. Clients paid before this day are never invited. Empty = off.'
        }
      >
        <input
          id="review-start"
          type="date"
          className={inputClass}
          value={form.startsOn}
          onChange={(e) => setForm({ ...form, startsOn: e.target.value })}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <Button
        type="submit"
        size="sm"
        disabled={save.isPending || (!!form.startsOn && !url.trim())}
      >
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}
