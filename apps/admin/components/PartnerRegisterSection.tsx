'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addPartnerLink,
  addPartnerTerms,
  changePartner,
  createPartner,
  getManagedPartners,
  removePartnerLink,
  withdrawPartnerTerms,
  type CountedEvent,
  type ManagedPartner,
  type PartnerKind,
  type PartnerLinkKind,
} from '@/lib/partner-register-api';
import {
  EVENTS,
  KINDS,
  LINK_KINDS,
  rateText,
  shortName,
  termsState,
} from '@/lib/partner-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const KEY = ['admin-partners-managed'];

/** Saves, shows the new register, and refreshes what depends on it. */
function useSave() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (run: () => Promise<ManagedPartner[]>) => run(),
    onSuccess: (partners) => {
      queryClient.setQueryData(KEY, partners);
      queryClient.invalidateQueries({ queryKey: ['admin-partner-register'] });
      queryClient.invalidateQueries({ queryKey: ['admin-partner-report'] });
    },
  });
}

/** Partners page: names, links and agreed terms. Managers only. */
export function PartnerRegisterSection() {
  const list = useQuery({ queryKey: KEY, queryFn: getManagedPartners });
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <section className="mb-10">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-base font-semibold text-gray-900">Partners</h2>
        <Button size="sm" onClick={() => setAdding(!adding)}>
          {adding ? 'Cancel' : 'Add partner'}
        </Button>
      </div>
      {adding && <NewPartner onDone={() => setAdding(false)} />}
      {list.isLoading ? (
        <Spinner />
      ) : list.isError || !list.data ? (
        <ErrorText error={list.error} fallback="Could not load the partners" />
      ) : (
        <ul className="divide-y divide-gray-100 border-t border-gray-200">
          {list.data.map((p) => (
            <li key={p.id} className="py-2">
              <button
                type="button"
                aria-expanded={open === p.id}
                onClick={() => setOpen(open === p.id ? null : p.id)}
                className="flex w-full flex-wrap items-baseline gap-x-3 text-left text-sm"
              >
                <span className="font-medium text-gray-900">{p.label}</span>
                <span className="text-gray-500">{KINDS[p.kind]}</span>
                {p.inactiveSince && (
                  <span className="text-amber-700">
                    inactive since {formatDate(p.inactiveSince)}
                  </span>
                )}
              </button>
              {open === p.id && <Details key={p.id} partner={p} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function KindSelect(props: {
  id: string;
  value: PartnerKind;
  onChange: (k: PartnerKind) => void;
}) {
  return (
    <select
      id={props.id}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value as PartnerKind)}
      className={inputClass}
    >
      {Object.entries(KINDS).map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </select>
  );
}

function NewPartner({ onDone }: { onDone: () => void }) {
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<PartnerKind>('paid');
  const save = useSave();
  const id = shortName(label);
  return (
    <div className="mb-4 max-w-3xl space-y-3 rounded-md border border-gray-200 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Name"
          htmlFor="partner-new-name"
          hint={id ? `Short name in the data: ${id}. It never changes.` : ''}
        >
          <input
            id="partner-new-name"
            value={label}
            maxLength={100}
            onChange={(e) => setLabel(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Kind" htmlFor="partner-new-kind">
          <KindSelect id="partner-new-kind" value={kind} onChange={setKind} />
        </Field>
      </div>
      <Button
        variant="primary"
        size="sm"
        disabled={id.length < 2 || save.isPending}
        onClick={() =>
          save.mutate(() => createPartner({ id, label: label.trim(), kind }), {
            onSuccess: onDone,
          })
        }
      >
        Add
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not add the partner" />
      )}
    </div>
  );
}

function Details({ partner: p }: { partner: ManagedPartner }) {
  const [label, setLabel] = useState(p.label);
  const [kind, setKind] = useState(p.kind);
  const [note, setNote] = useState(p.note ?? '');
  const save = useSave();
  return (
    <div className="mt-3 max-w-4xl space-y-5 pb-4 text-sm">
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor={`${p.id}-name`}>
            <input
              id={`${p.id}-name`}
              value={label}
              maxLength={100}
              onChange={(e) => setLabel(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label="Kind" htmlFor={`${p.id}-kind`}>
            <KindSelect id={`${p.id}-kind`} value={kind} onChange={setKind} />
          </Field>
        </div>
        <Field label="Note" htmlFor={`${p.id}-note`}>
          <textarea
            id={`${p.id}-note`}
            value={note}
            rows={2}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
            className={inputClass}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={label.trim().length < 2 || save.isPending}
            onClick={() =>
              save.mutate(() =>
                changePartner(p.id, {
                  label: label.trim(),
                  kind,
                  note: note.trim() || null,
                })
              )
            }
          >
            Save
          </Button>
          <Button
            size="sm"
            disabled={save.isPending}
            onClick={() =>
              save.mutate(() =>
                changePartner(p.id, { active: !!p.inactiveSince })
              )
            }
          >
            {p.inactiveSince ? 'Make active again' : 'Make inactive'}
          </Button>
        </div>
        <p className="text-xs text-gray-500">
          Making a partner inactive only affects new visits. Clients already
          introduced stay with the partner.
        </p>
        {save.isError && (
          <ErrorText error={save.error} fallback="Could not save" />
        )}
      </div>
      <Links partner={p} />
      <Terms partner={p} />
    </div>
  );
}

function Links({ partner: p }: { partner: ManagedPartner }) {
  const empty = { value: '', medium: '', placement: '' };
  const [kind, setKind] = useState<PartnerLinkKind>('utm_source');
  const [form, setForm] = useState(empty);
  const save = useSave();
  const needsMedium = kind === 'utm_source_medium';
  return (
    <div>
      <h3 className="mb-1 font-semibold text-gray-900">
        Links, placements and websites
      </h3>
      <ul className="space-y-1">
        {p.links.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-x-3">
            <span className="text-gray-500">{LINK_KINDS[l.kind]}</span>
            <span className="break-all text-gray-900">
              {l.value}
              {l.medium ? ` / ${l.medium}` : ''}
            </span>
            {l.kind !== 'placement' && (
              <span className="text-gray-500">placement {l.placement}</span>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={save.isPending}
              onClick={() => save.mutate(() => removePartnerLink(p.id, l.id))}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-2 grid gap-3 sm:grid-cols-4">
        <Field label="Kind" htmlFor={`${p.id}-link-kind`}>
          <select
            id={`${p.id}-link-kind`}
            value={kind}
            onChange={(e) => setKind(e.target.value as PartnerLinkKind)}
            className={inputClass}
          >
            {Object.entries(LINK_KINDS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Value" htmlFor={`${p.id}-link-value`}>
          <input
            id={`${p.id}-link-value`}
            value={form.value}
            maxLength={255}
            onChange={(e) => setForm({ ...form, value: e.target.value })}
            className={inputClass}
          />
        </Field>
        {needsMedium && (
          <Field label="Medium" htmlFor={`${p.id}-link-medium`}>
            <input
              id={`${p.id}-link-medium`}
              value={form.medium}
              maxLength={255}
              onChange={(e) => setForm({ ...form, medium: e.target.value })}
              className={inputClass}
            />
          </Field>
        )}
        <Field label="Placement" htmlFor={`${p.id}-link-placement`}>
          <input
            id={`${p.id}-link-placement`}
            value={form.placement}
            maxLength={100}
            onChange={(e) => setForm({ ...form, placement: e.target.value })}
            className={inputClass}
          />
        </Field>
      </div>
      <Button
        size="sm"
        className="mt-2"
        disabled={
          !form.value.trim() ||
          !form.placement.trim() ||
          (needsMedium && !form.medium.trim()) ||
          save.isPending
        }
        onClick={() =>
          save.mutate(
            () =>
              addPartnerLink(p.id, {
                kind,
                value: form.value.trim(),
                medium: needsMedium ? form.medium.trim() : null,
                placement: form.placement.trim(),
              }),
            { onSuccess: () => setForm(empty) }
          )
        }
      >
        Add
      </Button>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}

function Terms({ partner: p }: { partner: ManagedPartner }) {
  const empty = {
    placement: '',
    ratePercent: '',
    rateEur: '',
    countedEvent: '' as CountedEvent | '',
    startsOn: '',
    note: '',
    reason: '',
  };
  const [form, setForm] = useState(empty);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const save = useSave();
  const today = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Europe/Berlin',
  });
  const backdated = !!form.startsOn && form.startsOn < today;
  const field = (key: keyof typeof empty) => ({
    id: `${p.id}-terms-${key}`,
    value: form[key],
    onChange: (e: { target: { value: string } }) =>
      setForm({ ...form, [key]: e.target.value }),
    className: inputClass,
  });
  return (
    <div>
      <h3 className="mb-1 font-semibold text-gray-900">Agreed terms</h3>
      {!p.terms.length && (
        <p className="text-amber-700">
          Terms missing. Enter them from the agreement with the partner.
        </p>
      )}
      <ul className="space-y-1">
        {p.terms.map((t) => (
          <li key={t.id} className="text-gray-900">
            {t.placement ?? 'All placements'}: {rateText(t) ?? 'no rate'} ·{' '}
            {t.countedEvent
              ? EVENTS[t.countedEvent]
              : 'nothing said what counts'}{' '}
            · {t.startsOn ? `from ${formatDate(t.startsOn)}` : 'no start date'}{' '}
            <span className="text-gray-500">
              ({termsState(t, p.terms, today)})
            </span>
            {t.note && <span className="text-gray-500"> {t.note}</span>}
            {t.backdatedReason && (
              <span className="text-gray-500">
                {' '}
                Entered later: {t.backdatedReason}
              </span>
            )}
            {t.withdrawnReason && (
              <span className="text-gray-500"> {t.withdrawnReason}</span>
            )}
            {!t.withdrawnAt && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setWithdrawing(t.id);
                  setReason('');
                }}
              >
                Withdraw
              </Button>
            )}
            {withdrawing === t.id && (
              <span className="mt-1 flex max-w-lg gap-2">
                <input
                  aria-label="Reason for withdrawing these terms"
                  placeholder="Reason"
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  className={inputClass}
                />
                <Button
                  size="sm"
                  disabled={reason.trim().length < 3 || save.isPending}
                  onClick={() =>
                    save.mutate(
                      () => withdrawPartnerTerms(p.id, t.id, reason.trim()),
                      { onSuccess: () => setWithdrawing(null) }
                    )
                  }
                >
                  Confirm
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <Field
          label="Placement"
          htmlFor={`${p.id}-terms-placement`}
          hint="Empty: all placements"
        >
          <input {...field('placement')} maxLength={100} />
        </Field>
        <Field
          label="Percent of our fee"
          htmlFor={`${p.id}-terms-ratePercent`}
          hint="Without VAT"
        >
          <input {...field('ratePercent')} inputMode="decimal" />
        </Field>
        <Field label="Or amount in euros" htmlFor={`${p.id}-terms-rateEur`}>
          <input {...field('rateEur')} inputMode="decimal" />
        </Field>
        <Field label="What counts" htmlFor={`${p.id}-terms-countedEvent`}>
          <select {...field('countedEvent')}>
            <option value="">Not known</option>
            {Object.entries(EVENTS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Starts on" htmlFor={`${p.id}-terms-startsOn`}>
          <input {...field('startsOn')} type="date" />
        </Field>
        <Field label="Note" htmlFor={`${p.id}-terms-note`}>
          <input {...field('note')} maxLength={2000} />
        </Field>
        {backdated && (
          <Field
            label="Why a start in the past"
            htmlFor={`${p.id}-terms-reason`}
            hint="Changes earlier reports, which will say so"
          >
            <input {...field('reason')} maxLength={500} />
          </Field>
        )}
      </div>
      <Button
        size="sm"
        className="mt-2"
        disabled={
          save.isPending ||
          !Object.values(form).some((v) => v.trim()) ||
          (backdated && form.reason.trim().length < 3)
        }
        onClick={() =>
          save.mutate(
            () =>
              addPartnerTerms(p.id, {
                placement: form.placement.trim() || null,
                ratePercent: form.ratePercent.trim() || null,
                rateEur: form.rateEur.trim() || null,
                countedEvent: form.countedEvent || null,
                startsOn: form.startsOn || null,
                note: form.note.trim() || null,
                reason: backdated ? form.reason.trim() : null,
              }),
            { onSuccess: () => setForm(empty) }
          )
        }
      >
        Add terms
      </Button>
      <p className="mt-1 text-xs text-gray-500">
        New terms never replace old ones: each version counts from its start
        date.
      </p>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}
