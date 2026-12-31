'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  DECISION_LABELS,
  decisionBody,
  decisionTitle,
  mayDecide,
  mayOpen,
  orderStatus,
  type DecisionBody,
  type DecisionForm,
  type InactiveDecision,
  type InactiveOrder,
} from '@/lib/inactive-order-rules';
import {
  decideInactiveOrder,
  openInactiveReview,
} from '@/lib/inactive-orders-api';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

function useRefresh() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      predicate: ({ queryKey: [key] }) =>
        typeof key === 'string' && /^(admin-inactive|staff-)/.test(key),
    });
}

/** One order of the page "Inactive orders". */
export function InactiveOrderItem({
  order: o,
  startsOn,
  deciding,
}: {
  order: InactiveOrder;
  startsOn: string | null;
  /** The form is open from the start. */
  deciding: boolean;
}) {
  const [form, setForm] = useState<'decide' | 'open' | null>(
    deciding ? 'decide' : null
  );
  const status = orderStatus(o, startsOn, todayBerlin(), formatDate);
  const r = o.review;
  const current = o.state === 'open' || o.state === 'decided';
  return (
    <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            href={`/claims/${o.claimId}`}
            className="font-medium text-brand-dark hover:underline"
          >
            {o.name ?? 'Claim without a name'}
          </Link>
          <p className="text-xs text-gray-500">
            {o.orderedOn ? `Ordered ${formatDate(o.orderedOn)} · ` : ''}
            owes something since {formatDate(o.owedSince)} · no answer recorded
            in the platform since {formatDate(o.countedFrom)}
          </p>
        </div>
        <StatusDot tone={status.tone} wrap>
          {status.text}
        </StatusDot>
      </div>
      <ul className="list-disc pl-5">
        {o.owed.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
      <p className="text-xs text-gray-500">
        {o.state !== 'decided' &&
          `${
            o.reminders.length
              ? `Reminders since then: ${o.reminders.map((d) => formatDate(d)).join(', ')}`
              : 'No reminder since then on record'
          }${
            o.stoppedDays > 0
              ? ` · ${o.stoppedDays} days of holds and pauses not counted`
              : ''
          }`}
        {o.state === 'open' && r && ' · '}
        {current && r && `review opened ${formatDate(r.openedOn)}`}
      </p>
      {current && r?.openedNote && <p>Opened by a manager: {r.openedNote}</p>}
      {r?.decision && (
        <div className="rounded-md bg-gray-50 p-3">
          <p className="text-xs text-gray-500">{decisionTitle(o)}</p>
          <p className="font-medium text-gray-900">
            {DECISION_LABELS[r.decision]}
            {r.effectiveOn && ` from ${formatDate(r.effectiveOn)}`}
          </p>
          <p className="whitespace-pre-wrap">{r.reason}</p>
          {r.termsBasis && <p>Terms: {r.termsBasis}</p>}
          <p className="text-xs text-gray-500">
            {formatDate(r.decidedAt, true)}
            {r.decidedBy && ` by ${r.decidedBy}`}
          </p>
        </div>
      )}
      {form === 'decide' && mayDecide(o) ? (
        <DecideForm order={o} onClose={() => setForm(null)} />
      ) : form === 'open' ? (
        <OpenForm order={o} onClose={() => setForm(null)} />
      ) : mayDecide(o) ? (
        <Button size="sm" onClick={() => setForm('decide')}>
          Decide
        </Button>
      ) : (
        mayOpen(o) && (
          <Button size="sm" variant="secondary" onClick={() => setForm('open')}>
            Open the review now
          </Button>
        )
      )}
    </section>
  );
}

function OpenForm({
  order,
  onClose,
}: {
  order: InactiveOrder;
  onClose: () => void;
}) {
  const refresh = useRefresh();
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => openInactiveReview(order.claimId, note.trim()),
    onSuccess: refresh,
  });
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label="How was the client reminded?"
        htmlFor={`inactive-note-${order.claimId}`}
        hint="Dates and channel, for example e-mails before this platform. Internal."
      >
        <textarea
          id={`inactive-note-${order.claimId}`}
          className={inputClass}
          rows={2}
          maxLength={5000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not open the review" />
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={note.trim().length < 3 || save.isPending}
        >
          Open the review
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DecideForm({
  order,
  onClose,
}: {
  order: InactiveOrder;
  onClose: () => void;
}) {
  const refresh = useRefresh();
  const [form, setForm] = useState<DecisionForm>({
    decision: '',
    reason: '',
    effectiveOn: '',
    termsBasis: '',
  });
  const set = (part: Partial<DecisionForm>) => setForm({ ...form, ...part });
  const today = todayBerlin();
  const blocked = order.review!.blocksEnding;
  const body = decisionBody(form, order.review!.version, today);
  const save = useMutation({
    mutationFn: (value: DecisionBody) =>
      decideInactiveOrder(order.claimId, value),
    onSuccess: refresh,
  });
  const id = `inactive-${order.claimId}`;
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (body) save.mutate(body);
      }}
    >
      <fieldset className="flex flex-wrap gap-4">
        <legend className="sr-only">Decision</legend>
        {(Object.keys(DECISION_LABELS) as InactiveDecision[]).map((d) => (
          <label key={d} className="flex items-center gap-1.5">
            <input
              type="radio"
              name={`${id}-decision`}
              checked={form.decision === d}
              disabled={d === 'end' && !!blocked}
              onChange={() => set({ decision: d })}
            />
            {DECISION_LABELS[d]}
          </label>
        ))}
      </fieldset>
      <p className="text-xs text-gray-500">
        {blocked
          ? `“${DECISION_LABELS.end}” cannot be recorded now: ${blocked}.`
          : 'Check the mailbox and calls first: only answers in the platform are known here.'}{' '}
        A decision cannot be changed. If the order goes on, the period starts
        again.
      </p>
      <Field label="Reason" htmlFor={`${id}-reason`} hint="Internal.">
        <textarea
          id={`${id}-reason`}
          className={inputClass}
          rows={3}
          maxLength={5000}
          value={form.reason}
          onChange={(e) => set({ reason: e.target.value })}
        />
      </Field>
      {form.decision === 'end' && (
        <Field
          label="Clause of the terms that allows it"
          htmlFor={`${id}-terms`}
          hint="The terms the client accepted with this order. Elapsed time alone never ends an order."
        >
          <input
            id={`${id}-terms`}
            className={inputClass}
            maxLength={2000}
            value={form.termsBasis}
            onChange={(e) => set({ termsBasis: e.target.value })}
          />
        </Field>
      )}
      <Field
        label="Effective from"
        htmlFor={`${id}-date`}
        hint={
          form.decision === 'end'
            ? 'Today or later. On that day nothing happens by itself.'
            : 'Today or later. Empty = today.'
        }
      >
        <input
          id={`${id}-date`}
          type="date"
          min={today}
          className={inputClass}
          value={form.effectiveOn}
          onChange={(e) => set({ effectiveOn: e.target.value })}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the decision" />
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!body || save.isPending}>
          Record the decision
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
