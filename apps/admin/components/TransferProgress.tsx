'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  addConfirmation,
  publishConfirmation,
  recordOnwardTransfer,
  reportOnwardReturned,
  setExpectedArrival,
  setPayoutDelay,
  withdrawConfirmation,
  type EscrowConfirmation,
  type EscrowRelease,
  type EscrowTransfer,
} from '@/lib/escrow-payout-api';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const useAct = (onDone: () => void) =>
  useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: onDone,
  });

const amountText = (n: number, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(n);

/**
 * GPR payout after the signature (spec v1.5, screens 5 and 6): record that
 * the money left for the client's bank, then upload the evidence, check it
 * and publish it. The client is notified of the transfer and of the
 * published confirmation, never of the funding.
 */
export function TransferProgress({
  claimId,
  today,
  t,
  release,
  routeLabel,
  onDone,
}: {
  claimId: string;
  today: string;
  t: EscrowTransfer;
  release: EscrowRelease | undefined;
  routeLabel: string;
  onDone: () => void;
}) {
  const act = useAct(onDone);
  const managed = t.route === 'B';
  const parts = release?.transfer?.parts ?? [];
  const missing = t.receiptStatus === 'not_received';
  const sent = managed ? !!t.onwardTransferDate : !!parts.some((p) => p.paidOn);
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">{routeLabel}</span>
        <span className="text-xs text-gray-500">
          signed {formatDate(t.signedAt, true)}
        </span>
        <StatusDot
          tone={
            t.receiptStatus === 'confirmed'
              ? 'good'
              : missing
                ? 'bad'
                : 'neutral'
          }
        >
          {t.receiptStatus === 'confirmed'
            ? 'Client confirmed receipt'
            : missing
              ? 'Payment missing or returned'
              : 'Receipt not confirmed yet'}
        </StatusDot>
      </div>
      {missing && (
        <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">
          The client sees “We’re checking your transfer”. Set the date of your
          next update above, under Delay. The review request stays stopped until
          the payment has arrived.
        </p>
      )}
      {managed ? (
        <OnwardForm
          key={`${t.onwardTransferDate}-${t.expectedArrivalDate}`}
          t={t}
          today={today}
          busy={act.isPending}
          onSave={(input) =>
            act.mutate(() => recordOnwardTransfer(claimId, t.releaseId, input))
          }
          onReturned={(reason) =>
            act.mutate(() => reportOnwardReturned(claimId, t.releaseId, reason))
          }
        />
      ) : (
        sent && (
          <ArrivalForm
            key={t.expectedArrivalDate ?? ''}
            t={t}
            busy={act.isPending}
            onSave={(d) =>
              act.mutate(() => setExpectedArrival(claimId, t.releaseId, d))
            }
          />
        )
      )}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
      <div className="space-y-2">
        <h4 className="text-xs font-medium text-gray-700">
          Payment confirmation
        </h4>
        {sent || t.confirmations.length > 0 ? (
          Array.from({ length: t.partsToConfirm }, (_, i) => i + 1).map(
            (part) => (
              <Confirmation
                key={part}
                claimId={claimId}
                today={today}
                t={t}
                part={part}
                line={parts.find((p) => p.part === part) ?? null}
                c={t.confirmations.find((x) => x.part === part) ?? null}
                onDone={onDone}
              />
            )
          )
        ) : (
          <p className="text-xs text-gray-500">
            {managed
              ? 'Record the payment to the client first.'
              : 'Waiting for the law firm to send the transfer.'}
          </p>
        )}
      </div>
    </div>
  );
}

function OnwardForm({
  t,
  today,
  busy,
  onSave,
  onReturned,
}: {
  t: EscrowTransfer;
  today: string;
  busy: boolean;
  onSave: (input: Parameters<typeof recordOnwardTransfer>[2]) => void;
  onReturned: (reason: string) => void;
}) {
  const [amount, setAmount] = useState(
    t.onwardAmount !== null ? String(t.onwardAmount) : ''
  );
  const [currency, setCurrency] = useState(t.onwardCurrency ?? '');
  const [transferDate, setTransferDate] = useState(t.onwardTransferDate ?? '');
  const [expectedArrival, setArrival] = useState(t.expectedArrivalDate ?? '');
  const id = t.releaseId;
  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-600">
        Record the payment once TransferMate confirms it left for the client’s
        bank. Saving it tells the client that the transfer is on its way.
      </p>
      <div className="grid gap-2 sm:grid-cols-4">
        <Field label="Amount sent" htmlFor={`amt-${id}`}>
          <input
            id={`amt-${id}`}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Currency" htmlFor={`cur-${id}`}>
          <input
            id={`cur-${id}`}
            maxLength={3}
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            className={inputClass}
          />
        </Field>
        <Field label="Transfer date" htmlFor={`td-${id}`}>
          <input
            id={`td-${id}`}
            type="date"
            max={today}
            value={transferDate}
            onChange={(e) => setTransferDate(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field
          label="Expected arrival"
          htmlFor={`ea-${id}`}
          hint="Only if TransferMate states it"
        >
          <input
            id={`ea-${id}`}
            type="date"
            value={expectedArrival}
            onChange={(e) => setArrival(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy || !amount || !currency || !transferDate}
          onClick={() =>
            onSave({
              amount,
              currency,
              transferDate,
              expectedArrival,
              receipt: null,
            })
          }
        >
          {t.onwardTransferDate ? 'Save changes' : 'Record and notify client'}
        </Button>
        {t.onwardTransferDate && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              const reason = window.prompt(
                'The payment came back? The client will see that it is being checked, and the confirmation is withdrawn. What happened:'
              );
              if (reason?.trim()) onReturned(reason.trim());
            }}
          >
            Payment returned
          </Button>
        )}
      </div>
    </div>
  );
}

function ArrivalForm({
  t,
  busy,
  onSave,
}: {
  t: EscrowTransfer;
  busy: boolean;
  onSave: (date: string | null) => void;
}) {
  const [date, setDate] = useState(t.expectedArrivalDate ?? '');
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Field
        label="Expected arrival"
        htmlFor={`ea-${t.releaseId}`}
        hint="Shown to the client. Only if the transfer evidence states it"
      >
        <input
          id={`ea-${t.releaseId}`}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className={inputClass}
        />
      </Field>
      <Button
        size="sm"
        disabled={busy || date === (t.expectedArrivalDate ?? '')}
        onClick={() => onSave(date || null)}
      >
        Save
      </Button>
    </div>
  );
}

/** Evidence of one transfer: upload, check, publish. */
function Confirmation({
  claimId,
  today,
  t,
  part,
  line,
  c,
  onDone,
}: {
  claimId: string;
  today: string;
  t: EscrowTransfer;
  part: number;
  line: { amount: number; paidOn: string | null } | null;
  c: EscrowConfirmation | null;
  onDone: () => void;
}) {
  const [replace, setReplace] = useState(false);
  const [checked, setChecked] = useState(false);
  const act = useAct(() => {
    setReplace(false);
    setChecked(false);
    onDone();
  });
  const title =
    t.partsToConfirm > 1 ? `Transfer ${part} of ${t.partsToConfirm}` : null;
  if (!c || replace)
    return (
      <ConfirmationForm
        title={title}
        id={`${t.releaseId}-${part}`}
        managed={t.route === 'B'}
        today={today}
        currency={t.route === 'B' ? (t.onwardCurrency ?? '') : 'EUR'}
        sentOn={t.route === 'B' ? t.onwardTransferDate : (line?.paidOn ?? null)}
        busy={act.isPending}
        error={act.isError ? act.error : null}
        onCancel={c ? () => setReplace(false) : null}
        onSave={(input) =>
          act.mutate(() =>
            addConfirmation(claimId, t.releaseId, { ...input, part })
          )
        }
      />
    );
  return (
    <div className="space-y-2 rounded-md bg-gray-50 p-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {title && <span className="font-medium">{title}</span>}
        <StatusDot tone={c.publishedAt ? 'good' : 'wait'}>
          {c.publishedAt
            ? `Published ${formatDate(c.publishedAt, true)}`
            : 'Private, not published'}
        </StatusDot>
        {c.documentUrl && (
          <a
            href={c.documentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-700 underline"
          >
            Open document
          </a>
        )}
      </div>
      <p className="text-xs text-gray-600">
        {amountText(c.amount, c.currency)} on {formatDate(c.transferDate)} ·
        reference {c.reference}
        {c.rate ? ` · €1 = ${c.rate} ${c.currency}` : ''}
        {c.chargesEur !== null
          ? ` · charges ${amountText(c.chargesEur, 'EUR')}`
          : ''}
      </p>
      {c.publishedAt ? (
        <Button
          size="sm"
          disabled={act.isPending}
          onClick={() => {
            const reason = window.prompt(
              'Withdraw this confirmation? The client no longer sees it, and publishing another one notifies them again. Reason:'
            );
            if (reason?.trim())
              act.mutate(() =>
                withdrawConfirmation(claimId, t.releaseId, c.id, reason.trim())
              );
          }}
        >
          Withdraw
        </Button>
      ) : (
        <>
          {c.problems.length > 0 ? (
            <ul className="list-disc rounded-md bg-amber-50 p-3 pl-7 text-xs text-amber-900">
              {c.problems.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : (
            <label className="flex items-start gap-2 text-xs text-gray-700">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I checked the document: it comes from{' '}
                {t.route === 'B' ? 'TransferMate' : 'the sending bank'}, and the
                account holder, the account ending
                {t.accountEnding ? ` ${t.accountEnding}` : ''} and the dates are
                right.
              </span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={act.isPending || !checked || c.problems.length > 0}
              onClick={() =>
                act.mutate(() =>
                  publishConfirmation(claimId, t.releaseId, c.id)
                )
              }
            >
              Publish &amp; notify client
            </Button>
            <Button
              size="sm"
              disabled={act.isPending}
              onClick={() => setReplace(true)}
            >
              Replace
            </Button>
          </div>
        </>
      )}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
    </div>
  );
}

function ConfirmationForm({
  title,
  id,
  managed,
  today,
  currency: initialCurrency,
  sentOn,
  busy,
  error,
  onSave,
  onCancel,
}: {
  title: string | null;
  id: string;
  managed: boolean;
  today: string;
  currency: string;
  sentOn: string | null;
  busy: boolean;
  error: unknown;
  onSave: (input: {
    amount: string;
    currency: string;
    reference: string;
    transferDate: string;
    rate: string;
    chargesEur: string;
    file: File;
  }) => void;
  onCancel: (() => void) | null;
}) {
  const [f, setF] = useState({
    amount: '',
    currency: initialCurrency,
    reference: '',
    transferDate: '',
    rate: '',
    chargesEur: '',
  });
  const [file, setFile] = useState<File | null>(null);
  const field = (
    key: keyof typeof f,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement> = {},
    hint?: string
  ) => (
    <Field label={label} htmlFor={`${key}-${id}`} hint={hint}>
      <input
        id={`${key}-${id}`}
        value={f[key]}
        onChange={(e) => setF({ ...f, [key]: e.target.value })}
        className={inputClass}
        {...props}
      />
    </Field>
  );
  if (!sentOn && !onCancel)
    return (
      <p className="text-xs text-gray-500">
        {title ? `${title}: ` : ''}waiting for the transfer.
      </p>
    );
  return (
    <div className="space-y-2 rounded-md bg-gray-50 p-3">
      {title && <p className="font-medium">{title}</p>}
      <p className="text-xs text-gray-600">
        Type the values from the document. They are compared with the recorded
        transfer. The client sees nothing until you publish.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        {field('amount', 'Amount', { inputMode: 'decimal' })}
        {managed
          ? field('currency', 'Currency', { maxLength: 3 })
          : field(
              'chargesEur',
              'Charges (EUR)',
              { inputMode: 'decimal' },
              'Only if the document shows them'
            )}
        {field('transferDate', 'Transfer date', { type: 'date', max: today })}
        {field('reference', 'Reference', { maxLength: 140 })}
        {managed &&
          field('rate', 'Exchange rate', { inputMode: 'decimal' }, 'For €1')}
        <Field label="Document" htmlFor={`file-${id}`} hint="PDF or image">
          <input
            id={`file-${id}`}
            type="file"
            accept="application/pdf,image/*"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-xs"
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={
            busy ||
            !file ||
            !f.amount ||
            !f.reference ||
            !f.transferDate ||
            (managed && !f.rate)
          }
          onClick={() => file && onSave({ ...f, file })}
        >
          Save privately
        </Button>
        {onCancel && (
          <Button size="sm" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      {error ? (
        <ErrorText error={error} fallback="Could not save the confirmation" />
      ) : null}
    </div>
  );
}

/** What the client is told when the payout takes longer than usual. */
export function DelayNote({
  claimId,
  today,
  r,
  onDone,
}: {
  claimId: string;
  today: string;
  r: EscrowRelease;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [updateBy, setUpdateBy] = useState('');
  const act = useAct(() => {
    setOpen(false);
    onDone();
  });
  const d = r.delay;
  const start = () => {
    setReason(d?.reason ?? '');
    setUpdateBy('');
    setOpen(true);
  };
  return (
    <div className="space-y-2 text-xs">
      {d && !open && (
        <p
          className={`rounded-md p-3 ${d.updateBy < today ? 'bg-red-50 text-red-900' : 'bg-amber-50 text-amber-900'}`}
        >
          Delay told to the client: “{d.reason}” Next update promised by{' '}
          {formatDate(d.updateBy)}.
          {d.updateBy < today ? ' That date has passed.' : ''}
        </p>
      )}
      {open ? (
        <div className="space-y-2 rounded-md bg-gray-50 p-3">
          <Field
            label="Reason the client reads"
            htmlFor={`dr-${r.releaseId}`}
            hint="One verified sentence. If the status is unclear: We’re checking the status of your transfer."
          >
            <input
              id={`dr-${r.releaseId}`}
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field
            label="Next update by"
            htmlFor={`du-${r.releaseId}`}
            hint="A day you can keep. It is the date of your next message, not of the payment."
          >
            <input
              id={`du-${r.releaseId}`}
              type="date"
              min={today}
              value={updateBy}
              onChange={(e) => setUpdateBy(e.target.value)}
              className={inputClass}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={act.isPending || !reason.trim() || !updateBy}
              onClick={() =>
                act.mutate(() =>
                  setPayoutDelay(claimId, r.releaseId, { reason, updateBy })
                )
              }
            >
              {r.status === 'signed' ? 'Save and tell the client' : 'Save'}
            </Button>
            <Button size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={act.isPending} onClick={start}>
            {d ? 'Change delay' : 'Delay: tell the client'}
          </Button>
          {d && (
            <Button
              size="sm"
              disabled={act.isPending}
              onClick={() =>
                act.mutate(() => setPayoutDelay(claimId, r.releaseId, null))
              }
            >
              Clear
            </Button>
          )}
        </div>
      )}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the delay" />
      )}
    </div>
  );
}
