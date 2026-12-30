'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  answerTransferReport,
  liftBankChange,
  reconcileBankChange,
  reopenBankChange,
  requestBankChange,
  type BankChangeRequest,
  type BankChangeResult,
  type BankChangeView,
  type PayoutDetail,
  type ReleaseHold,
  type TransferReport,
} from '@/lib/payout-detail-api';
import { bankChangeStep, listWarnings } from '@/lib/payout-detail-rules';
import { ManagerOnly } from '@/components/ManagerOnly';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const euro = (n: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }).format(
    n
  );

/**
 * Bank change after the signature (launch handover ch. 08): stop the
 * transfer, let the client sign a new instruction, release it. Shows only
 * the step that is next; the server checks every one again.
 */
export function BankChangePanel({
  detail,
  today,
  onDone,
}: {
  detail: PayoutDetail;
  today: string;
  onDone: () => void;
}) {
  const v = detail.bankChange;
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: onDone,
  });
  if (!v) return null;
  const step = bankChangeStep(v);
  const warnings = listWarnings(v, (d) => formatDate(d, true));
  if (
    step === 'none' &&
    !v.history.length &&
    !v.reports.length &&
    !warnings.length
  )
    return null;
  const run = (fn: () => Promise<unknown>) => act.mutate(fn);
  const { claimId, releaseId } = detail;
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <h4 className="text-sm font-medium text-gray-900">Bank change</h4>
      {warnings.map((w) => (
        <Blocked key={w} text={w} />
      ))}
      {v.hold && <HoldFacts h={v.hold} />}
      {v.reports.map((r) =>
        r.resolvedAt ? (
          <p key={r.id} className="text-xs text-gray-500">
            Law firm reported {euro(r.amountEur)} as sent on{' '}
            {formatDate(r.paidOn)} · checked {formatDate(r.resolvedAt, true)}
            {r.resolvedBy ? ` by ${r.resolvedBy}` : ''}:{' '}
            {r.outcome === 'sent' ? 'it went out' : 'nothing went out'}
            {r.note ? `. ${r.note}` : ''}
          </p>
        ) : (
          <ReportForm
            key={r.id}
            r={r}
            today={today}
            busy={act.isPending}
            onSave={(input) =>
              run(() => answerTransferReport(claimId, releaseId, r.id, input))
            }
          />
        )
      )}
      {v.hold && v.replaced.length > 0 && (
        <ManagerOnly
          capability="payout_hold.release"
          text="Only a manager records a transfer of the replaced instruction."
        >
          {v.replaced.map((t) => (
            <ReplacedTransfer
              key={`${t.lineId}-${t.sentOn ?? ''}`}
              t={t}
              today={today}
              busy={act.isPending}
              onSave={(note, paidOn) =>
                run(() =>
                  reconcileBankChange(claimId, releaseId, {
                    note,
                    sent: [{ lineId: t.lineId, paidOn }],
                    onward: null,
                  })
                )
              }
            />
          ))}
        </ManagerOnly>
      )}
      {step === 'request' && (
        <RequestForm
          busy={act.isPending}
          onSave={(input) =>
            run(() => requestBankChange(claimId, releaseId, input))
          }
        />
      )}
      {step === 'reconcile' && (
        <ManagerOnly
          capability="payout_hold.release"
          text="It is not clear whether a transfer went out. A manager checks with the law firm and records the result."
        >
          <ReconcileForm
            detail={detail}
            today={today}
            busy={act.isPending}
            onSave={(input) =>
              run(() => reconcileBankChange(claimId, releaseId, input))
            }
          />
        </ManagerOnly>
      )}
      {step === 'reopen' &&
        (v.blocked.reopen ? (
          <Blocked text={v.blocked.reopen} />
        ) : (
          <NoteForm
            id={`reopen-${releaseId}`}
            label="How was the request checked?"
            text="Nothing was sent. The client enters the new account and signs again. The earlier instruction stays on file and is never used. The client gets one e-mail."
            action="Ask for a new instruction"
            busy={act.isPending}
            onSave={(note) =>
              run(() => reopenBankChange(claimId, releaseId, note))
            }
          />
        ))}
      {step === 'wait_client' && (
        <Blocked text="Waiting for the client to enter the new account and sign." />
      )}
      {step === 'settle' && (
        <Blocked
          text={`${euro(v.sentEur)} already went out, ${euro(v.outstandingEur)} is stopped. A new instruction for the whole amount is not possible.`}
        />
      )}
      {(step === 'settle' || step === 'lift') && (
        <Lift detail={detail} busy={act.isPending} run={run} />
      )}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
      {v.history.map((h) => (
        <p key={h.id} className="text-xs text-gray-500">
          Earlier hold {formatDate(h.placedAt, true)}: {h.reason} · released{' '}
          {formatDate(h.liftedAt, true)}
          {h.liftedBy ? ` by ${h.liftedBy}` : ''}
          {h.liftNote ? `: ${h.liftNote}` : ''}
        </p>
      ))}
    </div>
  );
}

function Blocked({ text }: { text: string }) {
  return (
    <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">{text}</p>
  );
}

function HoldFacts({ h }: { h: ReleaseHold }) {
  const line = (
    label: string,
    at: string | null,
    by: string | null,
    note: string | null
  ) =>
    at ? (
      <p className="text-xs text-gray-500">
        {label} {formatDate(at, true)}
        {by ? ` by ${by}` : ''}
        {note ? `: ${note}` : ''}
      </p>
    ) : null;
  return (
    <div className="space-y-1">
      <StatusDot tone="bad" wrap>
        No transfer goes out: {h.reason}
      </StatusDot>
      {line('Stopped', h.placedAt, h.placedBy, null)}
      {h.firmReason && (
        <p className="text-xs text-gray-500">
          Shown to the law firm: {h.firmReason}
        </p>
      )}
      {line('Checked', h.reconciledAt, h.reconciledBy, h.reconcileNote)}
      {line('Client asked', h.reopenedAt, h.reopenedBy, h.reopenNote)}
    </div>
  );
}

/** The firm clicked "paid" on a stopped transfer: did the money leave? */
function ReportForm({
  r,
  today,
  busy,
  onSave,
}: {
  r: TransferReport;
  today: string;
  busy: boolean;
  onSave: (input: {
    outcome: 'sent' | 'not_sent';
    note: string;
    paidOn?: string;
  }) => void;
}) {
  const [note, setNote] = useState('');
  const [paidOn, setPaidOn] = useState(r.paidOn);
  const ready = !busy && note.trim().length >= 5;
  return (
    <div className="space-y-3 rounded-md border border-red-200 p-3">
      <StatusDot tone="bad" wrap>
        The law firm reported {euro(r.amountEur)}
        {r.parts > 1 ? ` (part ${r.part} of ${r.parts})` : ''}{' '}
        {r.kind === 'atlaes' ? 'to ATLAES ' : ''}as sent on{' '}
        {formatDate(r.paidOn)}
        {r.replaced ? ', under the replaced instruction' : ''}. The platform
        refused it.
      </StatusDot>
      <ManagerOnly
        capability="payout_hold.release"
        text="A manager asks the law firm whether the money left. Until then nothing more is paid."
      >
        <div className="space-y-3">
          <Field
            label="What the law firm confirmed"
            htmlFor={`rep-note-${r.id}`}
          >
            <input
              id={`rep-note-${r.id}`}
              className={inputClass}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Field label="Sent on" htmlFor={`rep-date-${r.id}`}>
            <input
              id={`rep-date-${r.id}`}
              type="date"
              max={today}
              className={inputClass}
              value={paidOn}
              onChange={(e) => setPaidOn(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={!ready || !paidOn}
              onClick={() =>
                onSave({ outcome: 'sent', note: note.trim(), paidOn })
              }
            >
              The money went out
            </Button>
            <Button
              size="sm"
              disabled={!ready}
              onClick={() => onSave({ outcome: 'not_sent', note: note.trim() })}
            >
              Nothing went out
            </Button>
          </div>
        </div>
      </ManagerOnly>
    </div>
  );
}

function ReplacedTransfer({
  t,
  today,
  busy,
  onSave,
}: {
  t: BankChangeView['replaced'][number];
  today: string;
  busy: boolean;
  onSave: (note: string, paidOn: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [paidOn, setPaidOn] = useState('');
  const what = `${euro(t.amountEur)}${t.parts > 1 ? ` (part ${t.part} of ${t.parts})` : ''}`;
  if (!open)
    return (
      <p className="text-xs text-gray-600">
        Replaced instruction, {what}:{' '}
        {t.sentOn ? `went out on ${formatDate(t.sentOn)}` : 'not sent'}{' '}
        <button
          type="button"
          className="text-brand-dark underline"
          onClick={() => setOpen(true)}
        >
          {t.sentOn ? 'Take this record back' : 'It did go out'}
        </button>
      </p>
    );
  return (
    <div className="space-y-2">
      {!t.sentOn && (
        <Field label={`${what} went out on`} htmlFor={`old-${t.lineId}`}>
          <input
            id={`old-${t.lineId}`}
            type="date"
            max={today}
            className={inputClass}
            value={paidOn}
            onChange={(e) => setPaidOn(e.target.value)}
          />
        </Field>
      )}
      <NoteForm
        id={`old-note-${t.lineId}`}
        label="What the check showed"
        text={
          t.sentOn
            ? 'Only if the money came back or the record was a mistake. The payout can then be released again.'
            : 'The amount then counts as sent and is not paid a second time.'
        }
        action={t.sentOn ? 'Take the record back' : 'Record the transfer'}
        busy={busy || (!t.sentOn && !paidOn)}
        onSave={(note) => onSave(note, t.sentOn ? null : paidOn)}
      />
    </div>
  );
}

function RequestForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (input: BankChangeRequest) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [firmReason, setFirmReason] = useState('');
  const [execution, setExecution] = useState<
    '' | BankChangeRequest['execution']
  >('');
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        Client wants another account
      </Button>
    );
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (execution)
          onSave({
            reason: reason.trim(),
            firmReason: firmReason.trim() || null,
            execution,
          });
      }}
    >
      <Field label="Why (internal)" htmlFor="bc-reason">
        <input
          id="bc-reason"
          className={inputClass}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Field
        label="Reason for the law firm, in German (optional)"
        htmlFor="bc-firm"
        hint="Shown in the portal after „Bitte nicht überweisen.“ Do not write bank details here."
      >
        <input
          id="bc-firm"
          className={inputClass}
          maxLength={200}
          value={firmReason}
          onChange={(e) => setFirmReason(e.target.value)}
        />
      </Field>
      <Field label="Is a transfer under way?" htmlFor="bc-execution">
        <select
          id="bc-execution"
          className={inputClass}
          value={execution}
          onChange={(e) => setExecution(e.target.value as typeof execution)}
        >
          <option value="">Please choose</option>
          <option value="not_started">No, beyond what is recorded here</option>
          <option value="uncertain">
            Not certain: a manager checks with the law firm first
          </option>
        </select>
      </Field>
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="danger"
          size="sm"
          disabled={busy || reason.trim().length < 5 || !execution}
        >
          Stop the transfer now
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

function ReconcileForm({
  detail,
  today,
  busy,
  onSave,
}: {
  detail: PayoutDetail;
  today: string;
  busy: boolean;
  onSave: (input: BankChangeResult) => void;
}) {
  const openParts = detail.transfers.filter(
    (t) => t.kind === 'client' && !t.paidOn
  );
  const [note, setNote] = useState('');
  const [sent, setSent] = useState<Record<string, string>>({});
  const [paid, setPaid] = useState({ amount: '', transferDate: '' });
  const managed = detail.state?.method === 'FX' && !detail.dispatch;
  const currency = detail.instruction.beneficiary?.currency ?? '';
  const started = !!(paid.amount || paid.transferDate);
  const complete = Number(paid.amount) > 0 && !!paid.transferDate;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          note: note.trim(),
          sent: Object.entries(sent)
            .filter(([, d]) => d)
            .map(([lineId, paidOn]) => ({ lineId, paidOn })),
          onward: complete
            ? {
                amount: Number(paid.amount),
                currency,
                transferDate: paid.transferDate,
              }
            : null,
        });
      }}
    >
      <p className="text-xs text-gray-600">
        Ask the law firm what the bank really executed. Enter a date only for a
        transfer that went out; leave the others empty. The payout stays stopped
        either way.
      </p>
      {openParts.map((p) => (
        <Field
          key={p.id}
          label={`${euro(p.amountEur)}${p.parts > 1 ? ` (part ${p.part} of ${p.parts})` : ''}: sent on`}
          htmlFor={`rc-${p.id}`}
        >
          <input
            id={`rc-${p.id}`}
            type="date"
            max={today}
            className={inputClass}
            value={sent[p.id] ?? ''}
            onChange={(e) => setSent({ ...sent, [p.id]: e.target.value })}
          />
        </Field>
      ))}
      {managed && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label={`SummitFX paid the client (${currency})`}
            htmlFor="rc-amount"
            hint="Only if SummitFX confirmed it"
          >
            <input
              id="rc-amount"
              type="number"
              step="0.01"
              min="0"
              className={inputClass}
              value={paid.amount}
              onChange={(e) => setPaid({ ...paid, amount: e.target.value })}
            />
          </Field>
          <Field label="Paid on" htmlFor="rc-date">
            <input
              id="rc-date"
              type="date"
              max={today}
              className={inputClass}
              value={paid.transferDate}
              onChange={(e) =>
                setPaid({ ...paid, transferDate: e.target.value })
              }
            />
          </Field>
        </div>
      )}
      <Field label="What the check showed" htmlFor="rc-note">
        <input
          id="rc-note"
          className={inputClass}
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <Button
        type="submit"
        size="sm"
        disabled={busy || note.trim().length < 5 || (started && !complete)}
      >
        Record the result
      </Button>
    </form>
  );
}

function Lift({
  detail,
  busy,
  run,
}: {
  detail: PayoutDetail;
  busy: boolean;
  run: (fn: () => Promise<unknown>) => void;
}) {
  const v = detail.bankChange;
  if (!v?.hold) return null;
  if (v.blocked.lift) return <Blocked text={v.blocked.lift} />;
  const seen = {
    holdId: v.hold.id,
    instructionVersion: v.instructionVersion,
  };
  return (
    <ManagerOnly
      capability="payout_hold.release"
      text="Only a manager can release the payout."
    >
      <NoteForm
        id={`lift-${detail.releaseId}`}
        label="What did you check?"
        text={`Releases the payout with instruction ${v.instructionVersion}. Check its account under “Show bank details” first. ${euro(v.outstandingEur)} can then be transferred.`}
        action="Release the payout"
        busy={busy}
        onSave={(note) =>
          run(() =>
            liftBankChange(detail.claimId, detail.releaseId, { note, seen })
          )
        }
      />
    </ManagerOnly>
  );
}

function NoteForm({
  id,
  label,
  text,
  action,
  busy,
  onSave,
}: {
  id: string;
  label: string;
  text: string;
  action: string;
  busy: boolean;
  onSave: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(note.trim());
      }}
    >
      <p className="text-xs text-gray-600">{text}</p>
      <Field label={label} htmlFor={id}>
        <input
          id={id}
          className={inputClass}
          maxLength={1000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <Button type="submit" size="sm" disabled={busy || note.trim().length < 5}>
        {action}
      </Button>
    </form>
  );
}
