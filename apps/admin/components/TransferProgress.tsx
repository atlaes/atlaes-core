'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  addConfirmation,
  createPaymentSummary,
  logPayoutFollowUp,
  recordStaffReceipt,
  publishConfirmation,
  recordOnwardTransfer,
  reportOnwardReturned,
  setExpectedArrival,
  setPayoutDelay,
  withdrawConfirmation,
  withdrawPaymentSummary,
  type EscrowConfirmation,
  type EscrowRelease,
  type EscrowTransfer,
} from '@/lib/escrow-payout-api';
import { ClosedCaseLock } from '@/components/ClosedCaseLock';
import { SummitFxProgress } from '@/components/SummitFxProgress';
import { correctionBlocked } from '@/lib/summitfx-portal-rules';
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
 * GPR payout after the signature (payout handover v1.6): once the transfer
 * to the client is recorded, the platform saves the payment summary in the
 * client's account and sends one e-mail. Staff only step in when that
 * fails, when a summary is wrong, or — during an investigation — to
 * publish extra proof of payment. The funding never notifies the client.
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
              : t.completionReason === 'no_issue_reported'
                ? 'Completed: no issue reported'
                : 'Receipt not confirmed yet'}
        </StatusDot>
      </div>
      {sent && (
        <ReceiptControls
          claimId={claimId}
          today={today}
          t={t}
          onDone={onDone}
        />
      )}
      <ClosedCaseLock control="payoutTransfer">
        {managed ? (
          <SummitFxProgress
            claimId={claimId}
            releaseId={t.releaseId}
            dispatched={!!t.onwardTransferDate}
          >
            {(confirmed) =>
              t.withdrawalOpen ? (
                <WithdrawalStop />
              ) : t.waitsForFunding ? (
                <p className="text-xs text-gray-600">
                  The payment to the client can be recorded once the law
                  firm&rsquo;s transfer to SummitFX is recorded as paid.
                </p>
              ) : (
                <OnwardForm
                  key={`${t.onwardAmount}-${t.onwardTransferDate}-${t.expectedArrivalDate}`}
                  t={t}
                  today={today}
                  busy={act.isPending}
                  confirmed={confirmed}
                  onSave={(input) =>
                    act.mutate(() =>
                      recordOnwardTransfer(claimId, t.releaseId, input)
                    )
                  }
                  onReturned={(reason) =>
                    act.mutate(() =>
                      reportOnwardReturned(claimId, t.releaseId, reason)
                    )
                  }
                />
              )
            }
          </SummitFxProgress>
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
      </ClosedCaseLock>
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
      <ClosedCaseLock control="payoutTransfer">
        <SummaryBlock
          claimId={claimId}
          t={t}
          sent={managed ? sent : !!release?.transfer?.completedOn}
          onDone={onDone}
        />
      </ClosedCaseLock>
      {/* v1.6 §7: proof of payment only during an investigation (and the
          evidence published under v1.5 stays visible). */}
      {missing || t.confirmations.length > 0 ? (
        <ClosedCaseLock control="payoutTransfer">
          <div className="space-y-2">
            <h4 className="text-xs font-medium text-gray-700">
              Proof of payment{missing ? ' (investigation)' : ''}
            </h4>
            {Array.from({ length: t.partsToConfirm }, (_, i) => i + 1).map(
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
            )}
          </div>
        </ClosedCaseLock>
      ) : null}
    </div>
  );
}

/** In place of the dispatch form, for every role. */
export function WithdrawalStop() {
  return (
    <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">
      <strong>Held: the client has withdrawn from the contract.</strong> Nothing
      may be sent, and the payout is not on the TransferMate list. It comes back
      once the withdrawal is settled or a manager lets the payout go on.
    </p>
  );
}

/**
 * v1.6 §7 and H02/H03: what customer service does when the client writes
 * that the money is (or is not) there. Only an explicit confirmation
 * completes the payout; a passed estimate alone never changes the status.
 */
function ReceiptControls({
  claimId,
  today,
  t,
  onDone,
}: {
  claimId: string;
  today: string;
  t: EscrowTransfer;
  onDone: () => void;
}) {
  const act = useAct(onDone);
  const [mode, setMode] = useState<null | 'receipt' | 'missing' | 'update'>(
    null
  );
  const [source, setSource] = useState<'email' | 'phone' | 'other'>('email');
  const [problem, setProblem] = useState<'not_received' | 'returned' | 'other'>(
    'not_received'
  );
  const [note, setNote] = useState('');
  const [trace, setTrace] = useState(false);
  const [next, setNext] = useState('');
  const [owner, setOwner] = useState('');
  const inv = t.investigation ?? null;
  const missing = t.receiptStatus === 'not_received';
  const reset = () => {
    setMode(null);
    setNote('');
    setTrace(false);
    setNext('');
    setOwner('');
  };
  const run = (fn: () => Promise<unknown>) =>
    act.mutate(async () => {
      await fn();
      reset();
    });
  return (
    <div className="space-y-2 rounded-md bg-gray-50 p-3 text-xs">
      {missing ? (
        <p className="text-amber-900">
          <strong>Not received</strong> — investigation open. The client sees
          “We’re checking your transfer”; completion and the review request
          wait.
          {inv?.owner ? ` Owner: ${inv.owner}.` : ''}
          {inv?.nextFollowUpOn
            ? ` Next follow-up: ${formatDate(inv.nextFollowUpOn)}${inv.nextFollowUpOn <= today ? ' (due)' : ''}.`
            : ''}{' '}
          Contact SummitFX on WhatsApp for FX payouts, the law firm for SEPA or
          SWIFT.
        </p>
      ) : null}
      {mode === null ? (
        <div className="flex flex-wrap gap-3">
          {t.receiptStatus !== 'confirmed' && (
            <button
              type="button"
              className="text-blue-600 underline"
              onClick={() => setMode('receipt')}
            >
              Record receipt
            </button>
          )}
          {!missing && (
            <button
              type="button"
              className="text-red-700 underline"
              onClick={() => setMode('missing')}
            >
              Mark as not received
            </button>
          )}
          {missing && (
            <button
              type="button"
              className="text-blue-600 underline"
              onClick={() => setMode('update')}
            >
              Log update / Trace requested
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {mode === 'receipt' && (
            <Field label="How did the client confirm full receipt?">
              <select
                className={inputClass}
                value={source}
                onChange={(e) => setSource(e.target.value as typeof source)}
              >
                <option value="email">By e-mail</option>
                <option value="phone">By phone</option>
                <option value="other">Another way</option>
              </select>
            </Field>
          )}
          {mode === 'missing' && (
            <Field label="What did the client report?">
              <select
                className={inputClass}
                value={problem}
                onChange={(e) => setProblem(e.target.value as typeof problem)}
              >
                <option value="not_received">Payment not received</option>
                <option value="returned">Payment returned</option>
                <option value="other">Other payment issue</option>
              </select>
            </Field>
          )}
          {mode === 'update' && (
            <>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={trace}
                  onChange={(e) => setTrace(e.target.checked)}
                />
                Trace requested
              </label>
              <Field label="Next follow-up (default: next working day)">
                <input
                  type="date"
                  className={inputClass}
                  min={today}
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                />
              </Field>
              <Field label="Owner (leave empty to keep)">
                <input
                  className={inputClass}
                  maxLength={100}
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                />
              </Field>
            </>
          )}
          <Field label="Note (internal)">
            <input
              className={inputClass}
              maxLength={mode === 'update' ? 900 : 500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button
              variant="primary"
              disabled={
                act.isPending || (mode === 'update' && !trace && !note.trim())
              }
              onClick={() =>
                run(() =>
                  mode === 'update'
                    ? logPayoutFollowUp(claimId, t.releaseId, {
                        note: note.trim() || undefined,
                        traceRequested: trace,
                        nextFollowUpOn: next || undefined,
                        owner: owner.trim() || undefined,
                      })
                    : recordStaffReceipt(claimId, t.releaseId, {
                        status:
                          mode === 'receipt' ? 'confirmed' : 'not_received',
                        source: mode === 'receipt' ? source : undefined,
                        problem: mode === 'missing' ? problem : undefined,
                        note: note.trim() || undefined,
                      })
                )
              }
            >
              {mode === 'receipt'
                ? 'Record receipt'
                : mode === 'missing'
                  ? 'Mark as not received'
                  : 'Save update'}
            </Button>
            <Button variant="secondary" onClick={reset}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {inv?.entries.length ? (
        <ul className="space-y-1 border-t border-gray-200 pt-2 text-gray-600">
          {inv.entries.map((e) => (
            <li key={e.id}>
              {formatDate(e.at, true)} · {e.by ?? 'Client'} · {e.action}
              {e.nextFollowUpOn
                ? ` · next ${formatDate(e.nextFollowUpOn)}`
                : ''}
              {e.owner ? ` · owner ${e.owner}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
    </div>
  );
}

/** v1.6 §3 and H03 "Summary saved automatically": status, preview, retry. */
function SummaryBlock({
  claimId,
  t,
  sent,
  onDone,
}: {
  claimId: string;
  t: EscrowTransfer;
  sent: boolean;
  onDone: () => void;
}) {
  const act = useAct(onDone);
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<null | 'replace' | 'withdraw'>(null);
  const all = t.summaries ?? [];
  const live = all.find((x) => x.status !== 'withdrawn') ?? null;
  const old = all.filter((x) => x.status === 'withdrawn');
  const label = (k: string) =>
    k === 'exchange_payment' ? 'Exchange & Payment Summary' : 'Payment Summary';
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-medium text-gray-700">Payment summary</h4>
      {!sent && !live ? (
        <p className="text-xs text-gray-500">
          {t.route === 'B'
            ? 'Saved automatically once the payment to the client is recorded.'
            : 'Saved automatically once the law firm marks the final transfer as paid.'}
        </p>
      ) : live?.status === 'ready' ? (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <StatusDot tone="good">
            {label(live.kind)} saved automatically · v{live.version}
          </StatusDot>
          {live.url ? (
            <a
              className="text-blue-600 underline"
              href={live.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              View summary
            </a>
          ) : null}
          <span className="text-gray-600">
            {t.summaryEmail
              ? `E-mail ${t.summaryEmail.status === 'sent' ? 'sent' : t.summaryEmail.status} ${formatDate(t.summaryEmail.at, true)}`
              : 'E-mail not sent yet'}
          </span>
        </div>
      ) : (
        <div className="space-y-1 text-xs">
          <StatusDot tone={live?.status === 'pending' ? 'neutral' : 'bad'}>
            {live?.status === 'pending'
              ? 'The summary is being created. If it is not here in ten minutes, create it again.'
              : live?.status === 'failed'
                ? 'The summary could not be created. The client has not been e-mailed.'
                : 'No summary in the client’s account yet. The client has not been e-mailed.'}
          </StatusDot>
          {live?.error ? <p className="text-gray-500">{live.error}</p> : null}
          <Button
            disabled={act.isPending}
            onClick={() =>
              act.mutate(() => createPaymentSummary(claimId, t.releaseId, null))
            }
          >
            Create summary again
          </Button>
        </div>
      )}
      {live?.status === 'ready' ? (
        mode ? (
          <div className="space-y-2">
            <Field label="Reason (kept in the audit log)">
              <input
                className={inputClass}
                value={reason}
                maxLength={300}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            <div className="flex gap-2">
              <Button
                disabled={!reason.trim() || act.isPending}
                onClick={() =>
                  act.mutate(() =>
                    mode === 'replace'
                      ? createPaymentSummary(claimId, t.releaseId, reason)
                      : withdrawPaymentSummary(claimId, t.releaseId, reason)
                  )
                }
              >
                {mode === 'replace'
                  ? 'Withdraw and create a new version'
                  : 'Withdraw access now'}
              </Button>
              <Button variant="secondary" onClick={() => setMode(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-3 text-xs">
            <button
              type="button"
              className="text-blue-600 underline"
              onClick={() => setMode('replace')}
            >
              Replace summary
            </button>
            <button
              type="button"
              className="text-red-700 underline"
              onClick={() => setMode('withdraw')}
            >
              Withdraw summary
            </button>
          </div>
        )
      ) : null}
      {old.length ? (
        <ul className="text-xs text-gray-500">
          {old.map((x) => (
            <li key={x.id}>
              v{x.version} withdrawn {formatDate(x.withdrawnAt, true)}
              {x.withdrawnReason ? ` · ${x.withdrawnReason}` : ''}
              {x.url ? (
                <>
                  {' · '}
                  <a
                    className="underline"
                    href={x.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    view
                  </a>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
    </div>
  );
}

function OnwardForm({
  t,
  today,
  busy,
  confirmed,
  onSave,
  onReturned,
}: {
  t: EscrowTransfer;
  today: string;
  busy: boolean;
  /** By SummitFX in its portal: a manager corrects it, with a reason. */
  confirmed: boolean;
  onSave: (input: Parameters<typeof recordOnwardTransfer>[2]) => void;
  onReturned: (reason: string) => void;
}) {
  const [amount, setAmount] = useState(
    t.onwardAmount !== null ? String(t.onwardAmount) : ''
  );
  const [currency, setCurrency] = useState(t.onwardCurrency ?? '');
  const [transferDate, setTransferDate] = useState(t.onwardTransferDate ?? '');
  const [expectedArrival, setArrival] = useState(t.expectedArrivalDate ?? '');
  const manager = useCan()('payout_hold.release');
  const [why, setWhy] = useState('');
  const locked = confirmed && !manager;
  const blocked = correctionBlocked(confirmed, manager, why);
  const id = t.releaseId;
  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-600">
        {locked
          ? blocked
          : confirmed
            ? 'SummitFX confirmed this payment. A correction needs a reason; what SummitFX entered stays on record.'
            : 'Record the payment once SummitFX confirms it left for the client’s bank. Saving it tells the client that the transfer is on its way.'}
      </p>
      <div className="grid gap-2 sm:grid-cols-4">
        <Field label="Amount sent" htmlFor={`amt-${id}`}>
          <input
            id={`amt-${id}`}
            disabled={locked}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Currency" htmlFor={`cur-${id}`}>
          <input
            id={`cur-${id}`}
            disabled={locked}
            maxLength={3}
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            className={inputClass}
          />
        </Field>
        <Field label="Transfer date" htmlFor={`td-${id}`}>
          <input
            id={`td-${id}`}
            disabled={locked}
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
          hint="Only if SummitFX states it"
        >
          <input
            id={`ea-${id}`}
            disabled={locked}
            type="date"
            value={expectedArrival}
            onChange={(e) => setArrival(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      {confirmed && !locked && (
        <Field label="Reason for the correction" htmlFor={`why-${id}`}>
          <input
            id={`why-${id}`}
            maxLength={1000}
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy || !amount || !currency || !transferDate || !!blocked}
          onClick={() =>
            onSave({
              amount,
              currency,
              transferDate,
              expectedArrival,
              receipt: null,
              ...(confirmed ? { reason: why.trim() } : {}),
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
                'The payment came back? The payout is stopped until a manager allows a new payment. The client sees that it is being checked. What happened:'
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
                {t.route === 'B' ? 'SummitFX' : 'the sending bank'}, and the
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
