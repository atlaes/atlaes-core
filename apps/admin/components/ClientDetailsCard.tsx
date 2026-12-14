'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getClientDetails,
  setClientDetails,
  type ClientDetailsState,
  type ClientDetailsValues,
} from '@/lib/admin-api';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';

type Form = Record<keyof ClientDetailsValues, string>;

const KEYS: (keyof ClientDetailsValues)[] = [
  'email',
  'phone',
  'currentAddressLine1',
  'currentAddressLine2',
  'currentPostalCode',
  'currentCity',
  'currentCountry',
];

function toForm(v: ClientDetailsValues): Form {
  return Object.fromEntries(KEYS.map((k) => [k, v[k] ?? ''])) as Form;
}

/**
 * Only the fields ops changed, so an old value stored in another format
 * (e.g. a country name instead of its code) never blocks the save.
 * Cleared optional fields are sent as null.
 */
function changedValues(f: Form, initial: Form): Partial<ClientDetailsValues> {
  const out: Partial<ClientDetailsValues> = {};
  for (const k of KEYS) {
    const next = f[k].trim();
    if (next === initial[k].trim()) continue;
    out[k] = next === '' ? null : next;
  }
  return out;
}

/**
 * The client's contact details: account e-mail, phone and current address.
 * Ops change them when the client reports a move or a new e-mail/phone;
 * clients cannot change them after submitting. Every save is on the
 * timeline and in the audit log.
 */
export function ClientDetailsCard({
  claimId,
  wrap,
  onChanged,
}: {
  claimId: string;
  wrap: (body: ReactNode) => ReactNode;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-claim-client-details', claimId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => getClientDetails(claimId),
  });
  const [form, setForm] = useState<Form | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (q.data && form === null) setForm(toForm(q.data.values));
  }, [q.data, form]);

  const save = useMutation({
    mutationFn: (values: Partial<ClientDetailsValues>) =>
      setClientDetails(claimId, values),
    onSuccess: (s: ClientDetailsState) => {
      queryClient.setQueryData(key, s);
      setForm(toForm(s.values));
      setSaved(true);
      queryClient.invalidateQueries({ queryKey: ['admin-claim', claimId] });
      onChanged?.();
    },
  });

  if (q.isLoading) return null;
  if (q.isError)
    return wrap(
      <ErrorText error={q.error} fallback="Could not load the client details" />
    );
  const s = q.data;
  if (!s || !form) return null;
  const initial = toForm(s.values);
  const changes = changedValues(form, initial);
  const dirty = Object.keys(changes).length > 0;
  const emailChanged = 'email' in changes;
  const set = (patch: Partial<Form>) => {
    setSaved(false);
    setForm({ ...form, ...patch });
  };
  const input = (k: keyof ClientDetailsValues, extra?: object) => (
    <input
      className={inputClass}
      value={form[k]}
      onChange={(e) => set({ [k]: e.target.value } as Partial<Form>)}
      {...extra}
    />
  );

  return wrap(
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate(changes);
      }}
    >
      <p className="mb-3 text-xs text-gray-500">
        Change these when the client tells you about a move or a new e-mail
        address or phone number. Clients cannot change them after submitting.
        Every change is recorded on the timeline.
      </p>
      {s.packNote && (
        <p className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {s.packNote}
        </p>
      )}
      <fieldset disabled={save.isPending} className="grid gap-3 sm:grid-cols-2">
        <Field
          label="E-mail (sign-in)"
          hint={
            s.otherClaimsOnAccount > 0
              ? `The client signs in with this address. It also changes for their ${s.otherClaimsOnAccount} other claim${s.otherClaimsOnAccount === 1 ? '' : 's'}.`
              : 'The client signs in with this address, and all e-mails go to it.'
          }
        >
          {input('email', { type: 'email', autoComplete: 'off' })}
        </Field>
        <Field label="Phone" hint="With country code, e.g. +61 400 000 000">
          {input('phone', { type: 'tel' })}
        </Field>
        <Field label="Address line 1">{input('currentAddressLine1')}</Field>
        <Field label="Address line 2" hint="Apartment, unit, building (optional)">
          {input('currentAddressLine2')}
        </Field>
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <Field label="Postal code">{input('currentPostalCode')}</Field>
          <Field label="City">{input('currentCity')}</Field>
        </div>
        <Field label="Country" hint="Two-letter code, e.g. AU, PH, ZA">
          {input('currentCountry', {
            maxLength: 2,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
              set({ currentCountry: e.target.value.toUpperCase() }),
          })}
        </Field>
      </fieldset>
      {emailChanged && (
        <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The client will have to sign in with the new address from now on.
          Make sure the client asked for this change.
        </p>
      )}
      <div className="mt-3 flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          disabled={!dirty || save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save client details'}
        </Button>
        {dirty && !save.isPending && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setForm(initial);
              save.reset();
            }}
          >
            Undo changes
          </Button>
        )}
        {saved && !dirty && !save.isPending && (
          <span className="text-xs text-emerald-700">Saved</span>
        )}
      </div>
      {save.isError && (
        <div className="mt-2">
          <ErrorText
            error={save.error}
            fallback="Could not save the client details"
          />
        </div>
      )}
    </form>
  );
}
