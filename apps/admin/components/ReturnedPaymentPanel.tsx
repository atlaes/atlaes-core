'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { PayoutDetail } from '@/lib/payout-detail-api';
import {
  authoriseReturn,
  checkReturn,
  closeReturn,
  recordReturn,
  type PaymentReturn,
} from '@/lib/returned-payments-api';
import {
  RETURN_OUTCOME_TEXT,
  checkInput,
  needsCover,
  retryText,
  returnStep,
  type CheckForm,
} from '@/lib/returned-payment-rules';
import { ManagerOnly } from '@/components/ManagerOnly';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const money = (n: number, currency = 'EUR') =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(n);

/**
 * A payment to the client that came back (launch handover ch. 09): stop it,
 * record where the money is, and let a manager decide on a new transfer.
 */
export function ReturnedPaymentPanel({
  detail,
  today,
  onDone,
}: {
  detail: PayoutDetail;
  today: string;
  onDone: () => void;
}) {
  const v = detail.returned;
  const [recheck, setRecheck] = useState(false);
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => {
      setRecheck(false);
      onDone();
    },
  });
  if (!v) return null;
  const step = returnStep(v);
  if (step === 'none' && !v.history.length) return null;
  const run = (fn: () => Promise<unknown>) => act.mutate(fn);
  const { claimId, releaseId } = detail;
  const open = v.open;
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <h4 className="text-sm font-medium text-gray-900">Returned payment</h4>
      {open && <Facts r={open} />}
      {step === 'record' && (
        <RecordForm
          options={v.returnable}
          busy={act.isPending}
          onSave={(input) => run(() => recordReturn(claimId, releaseId, input))}
        />
      )}
      {open && (step === 'check' || recheck) && (
        <Check
          key={open.checkedAt ?? open.id}
          r={open}
          today={today}
          busy={act.isPending}
          onSave={(input) => run(() => checkReturn(claimId, releaseId, input))}
        />
      )}
      {open && step === 'decide' && !recheck && (
        <Button size="sm" variant="ghost" onClick={() => setRecheck(true)}>
          Correct what was recorded
        </Button>
      )}
      {open && step === 'decide' && (
        <ManagerOnly
          capability="payout_hold.release"
          text="A manager checks the bank details and decides whether the payment is sent again."
        >
          {v.blocked.authorise ? (
            <Blocked text={v.blocked.authorise} />
          ) : (
            <Authorise
              key={`${v.proposedEur}-${v.instructionVersion}`}
              text={retryText(v)}
              cover={needsCover(open)}
              today={today}
              busy={act.isPending}
              onSave={(note, coverOn) =>
                run(() =>
                  authoriseReturn(claimId, releaseId, {
                    note,
                    bankDetailsChecked: true,
                    coverOn,
                    seen: {
                      returnId: open.id,
                      instructionVersion: v.instructionVersion,
                      retryEur: v.proposedEur ?? 0,
                    },
                  })
                )
              }
            />
          )}
        </ManagerOnly>
      )}
      {open && (
        <ManagerOnly capability="payout_hold.release" text="">
          <End
            blocked={v.blocked}
            busy={act.isPending}
            onSave={(outcome, note) =>
              run(() =>
                closeReturn(claimId, releaseId, {
                  outcome,
                  note,
                  seen: { returnId: open.id },
                })
              )
            }
          />
        </ManagerOnly>
      )}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
      {v.history.map((r) => (
        <p key={r.id} className="text-xs text-gray-500">
          {formatDate(r.recordedAt)}: {sentText(r)} came back ({r.reason}).
          Ended {formatDate(r.closedAt)}
          {r.closedBy ? ` by ${r.closedBy}` : ''}:{' '}
          {r.outcome ? RETURN_OUTCOME_TEXT[r.outcome] : ''}
          {r.outcome === 'retry' && r.location === 'law_firm' && r.retryEur
            ? `, ${money(r.retryEur)}`
            : ''}
          {r.note ? `. ${r.note}` : ''}
        </p>
      ))}
    </div>
  );
}

const sentText = (r: PaymentReturn) =>
  r.onward?.amount
    ? `${money(r.onward.amount, r.onward.currency ?? 'EUR')} sent by SummitFX on ${formatDate(r.onward.on)}`
    : r.transfers
        .map((t) => `${money(t.amountEur)} sent on ${formatDate(t.on)}`)
        .join(' and ');

function Blocked({ text }: { text: string }) {
  return (
    <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">{text}</p>
  );
}

function Facts({ r }: { r: PaymentReturn }) {
  const where = {
    law_firm: 'with the law firm',
    summitfx: 'with SummitFX',
    unknown: 'not known yet',
  };
  return (
    <div className="space-y-1">
      <StatusDot tone="bad" wrap>
        {sentText(r)} came back. Nothing is sent again until a manager says so.
      </StatusDot>
      <p className="text-xs text-gray-500">
        Recorded {formatDate(r.recordedAt, true)}
        {r.source === 'firm' ? ' by the law firm' : ''}
        {r.source === 'staff' && r.recordedBy
          ? ` by ${r.recordedBy}`
          : ''}: {r.reason}
      </p>
      {r.checkedAt && r.location && (
        <p className="text-xs text-gray-500">
          Checked {formatDate(r.checkedAt, true)}
          {r.checkedBy ? ` by ${r.checkedBy}` : ''}: the money is{' '}
          {where[r.location]}
          {r.returned
            ? `, ${money(r.returned.amount, r.returned.currency)} came back`
            : ''}
          {r.chargesEur ? `, ${money(r.chargesEur)} is missing` : ''}
          {r.atlaesError ? ', caused by ATLAES' : ''}
          {r.evidence ? `. ${r.evidence}` : ''}
        </p>
      )}
    </div>
  );
}

function RecordForm({
  options,
  busy,
  onSave,
}: {
  options: { lineId: string | null; label: string }[];
  busy: boolean;
  onSave: (input: { reason: string; lineId: string | null }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [index, setIndex] = useState(options.length - 1);
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        The payment came back
      </Button>
    );
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          reason: reason.trim(),
          lineId: options[index]?.lineId ?? null,
        });
      }}
    >
      <p className="text-xs text-gray-600">
        This stops the payout at once. The first transfer stays on record. The
        client sees that the payment is being checked and gets no e-mail.
      </p>
      <Field label="Which payment" htmlFor="ret-line">
        <select
          id="ret-line"
          className={inputClass}
          value={index}
          onChange={(e) => setIndex(Number(e.target.value))}
        >
          {options.map((o, i) => (
            <option key={o.lineId ?? 'onward'} value={i}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="What happened (internal)"
        htmlFor="ret-reason"
        hint="No bank details here."
      >
        <input
          id="ret-reason"
          className={inputClass}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="danger"
          size="sm"
          disabled={busy || reason.trim().length < 5}
        >
          Record the return
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Check({
  r,
  today,
  busy,
  onSave,
}: {
  r: PaymentReturn;
  today: string;
  busy: boolean;
  onSave: (input: NonNullable<ReturnType<typeof checkInput>>) => void;
}) {
  const [f, setF] = useState<CheckForm>({
    location: r.location ?? '',
    amount: r.returned ? String(r.returned.amount) : '',
    currency: r.returned?.currency ?? r.onward?.currency ?? 'EUR',
    returnedOn: r.returned?.on ?? '',
    evidence: r.evidence ?? '',
    atlaesError: r.atlaesError,
  });
  const set = (x: Partial<CheckForm>) => setF({ ...f, ...x });
  const input = checkInput(f);
  const known = f.location === 'law_firm' || f.location === 'summitfx';
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (input) onSave(input);
      }}
    >
      <Field label="Where is the money now?" htmlFor="ret-where">
        <select
          id="ret-where"
          className={inputClass}
          value={f.location}
          onChange={(e) =>
            set({ location: e.target.value as CheckForm['location'] })
          }
        >
          <option value="">Please choose</option>
          <option value="law_firm">Back on the law firm’s account</option>
          {r.leg === 'onward' && (
            <option value="summitfx">With SummitFX</option>
          )}
          <option value="unknown">Not known yet</option>
        </select>
      </Field>
      {known && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Amount that came back" htmlFor="ret-amount">
            <input
              id="ret-amount"
              type="number"
              step="0.01"
              min="0"
              className={inputClass}
              value={f.amount}
              onChange={(e) => set({ amount: e.target.value })}
            />
          </Field>
          {f.location === 'summitfx' && (
            <Field label="Currency" htmlFor="ret-currency">
              <input
                id="ret-currency"
                className={inputClass}
                maxLength={3}
                value={f.currency}
                onChange={(e) => set({ currency: e.target.value })}
              />
            </Field>
          )}
          <Field label="Came back on (optional)" htmlFor="ret-date">
            <input
              id="ret-date"
              type="date"
              max={today}
              className={inputClass}
              value={f.returnedOn}
              onChange={(e) => set({ returnedOn: e.target.value })}
            />
          </Field>
        </div>
      )}
      <Field
        label="Why it came back, and where you saw it"
        htmlFor="ret-evidence"
        hint="For example the day of the statement or the trace reference. No bank details."
      >
        <input
          id="ret-evidence"
          className={inputClass}
          maxLength={1000}
          value={f.evidence}
          onChange={(e) => set({ evidence: e.target.value })}
        />
      </Field>
      <label className="flex items-start gap-2 text-sm text-gray-700">
        <input
          type="checkbox"
          className="mt-1"
          checked={f.atlaesError}
          onChange={(e) => set({ atlaesError: e.target.checked })}
        />
        ATLAES caused the return and covers what is missing
      </label>
      <Button type="submit" size="sm" disabled={busy || !input}>
        Save the check
      </Button>
    </form>
  );
}

function Authorise({
  text,
  cover,
  today,
  busy,
  onSave,
}: {
  text: string;
  cover: boolean;
  today: string;
  busy: boolean;
  onSave: (note: string, coverOn: string | null) => void;
}) {
  const [note, setNote] = useState('');
  const [coverOn, setCoverOn] = useState('');
  const [checked, setChecked] = useState(false);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(note.trim(), coverOn || null);
      }}
    >
      <p className="text-xs text-gray-600">{text}</p>
      {cover && (
        <Field
          label="The law firm received ATLAES’s money on"
          htmlFor="ret-cover"
        >
          <input
            id="ret-cover"
            type="date"
            max={today}
            className={inputClass}
            value={coverOn}
            onChange={(e) => setCoverOn(e.target.value)}
          />
        </Field>
      )}
      <Field label="What did you check?" htmlFor="ret-note">
        <input
          id="ret-note"
          className={inputClass}
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <label className="flex items-start gap-2 text-sm text-gray-700">
        <input
          type="checkbox"
          className="mt-1"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
        />
        I checked the bank details in force under “Show bank details”
      </label>
      <Button
        type="submit"
        size="sm"
        disabled={
          busy || !checked || note.trim().length < 5 || (cover && !coverOn)
        }
      >
        Allow a new payment
      </Button>
    </form>
  );
}

function End({
  blocked,
  busy,
  onSave,
}: {
  blocked: {
    notSent: string | null;
    mistake: string | null;
    sentAgain: string | null;
  };
  busy: boolean;
  onSave: (
    outcome: 'not_sent' | 'mistake' | 'sent_again',
    note: string
  ) => void;
}) {
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  const ways = [
    ['not_sent', 'It had never left', blocked.notSent],
    ['mistake', 'It had not come back', blocked.mistake],
    ['sent_again', 'It was already sent again', blocked.sentAgain],
  ] as const;
  const possible = ways.filter(([, , why]) => !why);
  if (!possible.length) return null;
  if (!open)
    return (
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        End without a new payment
      </Button>
    );
  return (
    <div className="space-y-2">
      <Field label="What the check showed" htmlFor="ret-end">
        <input
          id="ret-end"
          className={inputClass}
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        {possible.map(([outcome, label]) => (
          <Button
            key={outcome}
            size="sm"
            disabled={busy || note.trim().length < 5}
            onClick={() => onSave(outcome, note.trim())}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}
