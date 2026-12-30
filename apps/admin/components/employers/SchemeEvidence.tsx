'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';
import {
  addEvidence,
  withdrawEvidence,
  type EmployerEvidence,
  type EvidenceFields,
} from '@/lib/employers-api';
import {
  SCHEME_LABELS,
  STATUS_LABELS,
  evidenceCheckedText,
  evidenceReady,
  evidenceWithdrawnText,
} from '@/lib/employer-rules';
import { todayBerlin } from '@/lib/portal/format';

/** What is known about the employer's pension scheme, with its source. */
export function SchemeEvidence({
  employerId,
  evidence,
  onSaved,
}: {
  employerId: string;
  evidence: EmployerEvidence[];
  onSaved: () => Promise<unknown>;
}) {
  const today = todayBerlin();
  const empty: EvidenceFields = {
    scheme: 'vbl',
    schemeName: '',
    status: 'observed',
    source: '',
    verifiedOn: today,
    note: '',
  };
  const [form, setForm] = useState(empty);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const set = (over: Partial<EvidenceFields>) => setForm({ ...form, ...over });
  const add = useMutation({
    mutationFn: () => addEvidence(employerId, form),
    onSuccess: async () => {
      setForm(empty);
      await onSaved();
    },
  });
  const withdraw = useMutation({
    mutationFn: (id: string) => withdrawEvidence(id, reason),
    onSuccess: async () => {
      setWithdrawing(null);
      setReason('');
      await onSaved();
    },
  });
  return (
    <section className="mb-8 max-w-3xl">
      <h2 className="text-base font-semibold text-gray-900">
        Pension scheme evidence
      </h2>
      <p className="mb-3 mt-1 text-sm text-gray-500">
        What we know about this employer, never about a client: do not enter
        client names or claim numbers. Evidence does not prove that a client
        took part or is entitled, and it is no permission to write to anyone.
      </p>
      {evidence.length === 0 ? (
        <p className="mb-4 text-sm text-gray-500">No evidence recorded.</p>
      ) : (
        <ul className="mb-4 divide-y divide-gray-100 border-y border-gray-200">
          {evidence.map((e) => (
            <li key={e.id} className="py-2 text-sm text-gray-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusDot
                  tone={
                    e.withdrawnAt
                      ? 'neutral'
                      : e.status === 'confirmed'
                        ? 'good'
                        : 'info'
                  }
                >
                  {SCHEME_LABELS[e.scheme]}
                  {e.schemeName ? `, ${e.schemeName}` : ''} ·{' '}
                  {e.withdrawnAt ? 'Withdrawn' : STATUS_LABELS[e.status]}
                </StatusDot>
                {!e.withdrawnAt && withdrawing !== e.id && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setWithdrawing(e.id);
                      setReason('');
                      withdraw.reset();
                    }}
                  >
                    Withdraw
                  </Button>
                )}
              </div>
              <p className="text-gray-600">
                {evidenceCheckedText(e, formatDate)}
              </p>
              {e.note && <p className="text-gray-500">{e.note}</p>}
              {e.withdrawnAt && (
                <p className="text-gray-500">
                  {evidenceWithdrawnText(e, formatDate)}
                </p>
              )}
              {withdrawing === e.id && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    aria-label="Why it no longer counts"
                    placeholder="Why it no longer counts"
                    value={reason}
                    maxLength={1000}
                    onChange={(ev) => setReason(ev.target.value)}
                    className={`${inputClass} max-w-md`}
                  />
                  <Button
                    size="sm"
                    disabled={!reason.trim() || withdraw.isPending}
                    onClick={() => withdraw.mutate(e.id)}
                  >
                    Withdraw
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setWithdrawing(null)}
                  >
                    Cancel
                  </Button>
                  {withdraw.isError && (
                    <ErrorText
                      error={withdraw.error}
                      fallback="Could not withdraw it"
                    />
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Scheme" htmlFor="ev-scheme">
          <select
            id="ev-scheme"
            value={form.scheme}
            onChange={(e) =>
              set({ scheme: e.target.value as EvidenceFields['scheme'] })
            }
            className={inputClass}
          >
            {Object.entries(SCHEME_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Fund or provider" htmlFor="ev-name" hint="Optional">
          <input
            id="ev-name"
            value={form.schemeName}
            maxLength={255}
            onChange={(e) => set({ schemeName: e.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="How sure" htmlFor="ev-status">
          <select
            id="ev-status"
            value={form.status}
            onChange={(e) =>
              set({ status: e.target.value as EvidenceFields['status'] })
            }
            className={inputClass}
          >
            <option value="observed">Observed, e.g. on a payslip</option>
            <option value="confirmed">
              Confirmed by the employer or provider
            </option>
          </select>
        </Field>
        <Field label="Checked on" htmlFor="ev-date">
          <input
            id="ev-date"
            type="date"
            max={today}
            value={form.verifiedOn}
            onChange={(e) => set({ verifiedOn: e.target.value })}
            className={inputClass}
          />
        </Field>
        <Field
          label="Source"
          htmlFor="ev-source"
          hint="For example: employer's website, letter from the fund"
        >
          <input
            id="ev-source"
            value={form.source}
            maxLength={500}
            onChange={(e) => set({ source: e.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="Note" htmlFor="ev-note" hint="Optional">
          <input
            id="ev-note"
            value={form.note}
            maxLength={2000}
            onChange={(e) => set({ note: e.target.value })}
            className={inputClass}
          />
        </Field>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button
          disabled={!evidenceReady(form, today) || add.isPending}
          onClick={() => add.mutate()}
        >
          Add evidence
        </Button>
        {add.isError && (
          <ErrorText error={add.error} fallback="Could not add it" />
        )}
      </div>
    </section>
  );
}
