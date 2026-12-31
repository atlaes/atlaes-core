'use client';

import { useState } from 'react';
import Link from 'next/link';
import { apiErrorMessage } from '@/lib/account-api';
import payoutApi, {
  type PayoutProblem,
  type PayoutState,
  type PayoutTransfer,
} from '@/lib/payout-api';
import { formatLongDate } from '../format';
import { PayoutFrame } from './PayoutFrame';
import { RefundDocuments } from './RefundDocuments';
import { RefundHistory } from './RefundHistory';
import { ReportAcknowledgement } from './ReportAcknowledgement';
import { SIGN_COPY, eur, money, notReturnedText, rateText } from './copy';
import {
  RECEIVED_COPY,
  payoutStatus,
  payoutTimeline,
  type StatusKey,
} from './status';
import { useConfirmReceipt } from './usePayout';

const T = {
  done: (additional: boolean) =>
    `Release your ${additional ? 'additional ' : ''}refund · Done`,
  payout: 'Your account · Refund payout',
  received: 'I’ve received my refund',
  problem: 'Report a problem',
  /** Chrome. */
  saving: 'Saving…',
  notArrivedTitle: 'What’s the problem?',
  notArrived:
    'Tell us and we’ll investigate with the bank. We don’t send the payment again while we check.',
  /** Figma H02 (handover v1.6). */
  problems: [
    ['not_received', 'Payment not received'],
    ['returned', 'Payment returned'],
    ['other', 'Other payment issue'],
  ] as [PayoutProblem, string][],
  noteLabel: 'Anything we should know? (optional)',
  send: 'Send to our team',
  contact: 'Contact us',
  proof: 'View proof of payment',
};

const CHIP: Partial<Record<StatusKey, string>> = {
  part_sent: 'First transfer sent',
  processing: 'Being processed',
  on_its_way: 'Transfer sent',
  confirmed: 'On its way',
  checking: 'Being checked',
};

type Row = [label: string, value: string, strong?: boolean];

const signedText = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));

function methodText(t: PayoutTransfer): string {
  if (t.route === 'B')
    return SIGN_COPY.managedMethod(t.payoutCurrency ?? t.currency);
  return t.route === 'C' ? SIGN_COPY.swiftMethod : SIGN_COPY.sepaMethod;
}

const accountText = (t: PayoutTransfer): string | null =>
  t.accountEnding
    ? `${t.bank ? `${t.bank} ` : ''}•••• ${t.accountEnding}`
    : t.bank;

/** One card per transfer; a single one before anything is sent. */
function cards(t: PayoutTransfer): { title: string | null; rows: Row[] }[] {
  const account = accountText(t);
  const to: Row[] = account ? [['Recipient account', account]] : [];
  const signed: Row[] = t.signedAt ? [['Signed', signedText(t.signedAt)]] : [];
  if (t.stage === 'queued' || t.stage === 'funding')
    return [
      {
        title: null,
        rows: [
          ['Amount for payout', eur(t.amountEur), true],
          ['Payout method', methodText(t)],
          ...to,
          ...signed,
        ],
      },
    ];
  const arrival: Row[] = t.expectedArrival
    ? [['Expected arrival', formatLongDate(t.expectedArrival)]]
    : [];
  if (t.route === 'B') {
    const c = t.confirmations[0];
    return [
      {
        title: null,
        rows: [
          ['Euros converted', eur(t.amountEur)],
          ...(c?.rate
            ? ([['Rate used', rateText(c.rate, c.currency)]] as Row[])
            : []),
          ...(t.amountSent !== null
            ? ([
                ['Amount sent', money(t.amountSent, t.currency), true],
              ] as Row[])
            : []),
          ['Sent on', formatLongDate(t.sentOn)],
          ...arrival,
          ...to,
        ],
      },
    ];
  }
  const split = t.parts.length > 1;
  const last = [...t.parts].reverse().find((p) => p.sentOn)?.part;
  return t.parts.map((p) => {
    const c = t.confirmations.find((x) => x.part === p.part);
    return {
      title: split
        ? p.part === 1
          ? 'First transfer'
          : p.part === 2
            ? 'Second transfer'
            : `Transfer ${p.part}`
        : null,
      rows: p.sentOn
        ? [
            ['Amount sent', eur(p.amount), true],
            ...(c?.chargesEur
              ? ([['Known charges', eur(c.chargesEur)]] as Row[])
              : []),
            ['Sent on', formatLongDate(p.sentOn)],
            // One date is on file; it belongs to the latest transfer.
            ...(p.part === last ? arrival : []),
            ...to,
          ]
        : [['Still to be sent', eur(p.amount), true]],
    };
  });
}

/**
 * From the signature to the arrival (screens 5 and 6): what happened, the
 * signed instruction, the published confirmations and the client's answer.
 */
export function PayoutProgress({
  data,
  t,
}: {
  data: PayoutState;
  t: PayoutTransfer;
}) {
  const confirm = useConfirmReceipt();
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState(false);
  const [kind, setKind] = useState<PayoutProblem>('not_received');
  const [note, setNote] = useState('');
  const status = payoutStatus(t);
  const preparing = status.key === 'preparing';
  const chip = CHIP[status.key];
  const lessThanSigned = notReturnedText(t);
  // One rule for every text: the server's, for this payout.
  const additional = !!(
    data.release?.id === t.releaseId
      ? data.release
      : data.history.find((h) => h.releaseId === t.releaseId)
  )?.additional;

  const open = async (load: () => Promise<string | null>) => {
    setError(null);
    try {
      const url = await load();
      if (url) window.open(url, '_blank', 'noopener');
      else setError('The document is not available right now.');
    } catch (e) {
      setError(apiErrorMessage(e, 'The document could not be opened.'));
    }
  };

  const answer = async (value: 'confirmed' | 'not_received') => {
    setError(null);
    try {
      await confirm.mutateAsync({
        releaseId: t.releaseId,
        status: value,
        ...(value === 'not_received'
          ? { problem: kind, note: note.trim() || undefined }
          : {}),
      });
      setProblem(false);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(
        apiErrorMessage(e, 'That did not go through. Please try again.')
      );
    }
  };

  return (
    <PayoutFrame title={preparing ? T.done(additional) : T.payout}>
      <div className="pay-question">
        {preparing || status.key === 'received' ? (
          <span className="pay-done" aria-hidden="true">
            ✓
          </span>
        ) : chip ? (
          <span className="pay-chip" data-key={status.key}>
            {chip}
          </span>
        ) : null}
        <h1 className="pay-h1">{status.title}</h1>
        {status.lines.map((l) => (
          <p className="pay-lead" key={l}>
            {l}
          </p>
        ))}
      </div>

      {data.report ? <ReportAcknowledgement report={data.report} /> : null}

      {cards(t).map((c, i) => (
        <section className="pay-card pay-details" key={c.title ?? i}>
          {c.title ? <h2 className="pay-card-title">{c.title}</h2> : null}
          <dl>
            {c.rows.map(([label, value, strong]) => (
              <div key={label} data-kind={strong ? 'strong' : undefined}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}

      {lessThanSigned ? (
        <p className="pay-body-text">{lessThanSigned}</p>
      ) : null}

      <RefundDocuments
        releaseId={t.releaseId}
        summary={t.summary}
        onOpen={(load) => void open(load)}
      />

      <div className="pay-doc-links">
        {t.summary ? null : t.confirmations.length ? (
          t.confirmations.map((c) => (
            <button
              key={c.part}
              type="button"
              className="pay-link"
              onClick={() =>
                void open(() =>
                  payoutApi.transferReceiptUrl(t.releaseId, c.part)
                )
              }
            >
              {RECEIVED_COPY.confirmation}
              {t.parts.length > 1 ? ` (${c.part} of ${t.parts.length})` : ''}
            </button>
          ))
        ) : t.hasReceipt ? (
          <button
            type="button"
            className="pay-link"
            onClick={() =>
              void open(() => payoutApi.transferReceiptUrl(t.releaseId))
            }
          >
            {RECEIVED_COPY.confirmation}
          </button>
        ) : null}
        {t.summary
          ? t.confirmations
              .filter((c) => c.proof)
              .map((c) => (
                <button
                  key={`proof-${c.part}`}
                  type="button"
                  className="pay-link"
                  onClick={() =>
                    void open(() =>
                      payoutApi.transferReceiptUrl(t.releaseId, c.part, 'proof')
                    )
                  }
                >
                  {T.proof}
                </button>
              ))
          : null}
        <Link href="/account" className="pay-link">
          {RECEIVED_COPY.back}
        </Link>
      </div>

      {preparing ? null : (
        <ol className="pay-card pay-timeline" aria-label="Your payout so far">
          {payoutTimeline(t).map((s) => (
            <li key={s.label} data-done={s.done ? 'true' : 'false'}>
              <span className="pay-timeline-mark" aria-hidden="true">
                {s.done ? '✓' : ''}
              </span>
              <span className="pay-timeline-label">
                {s.label}
                {s.done ? <span className="acc-sr-only"> (done)</span> : null}
              </span>
              {s.note ? (
                <span className="pay-timeline-note">{s.note}</span>
              ) : null}
            </li>
          ))}
        </ol>
      )}

      {error ? (
        <p className="pay-error" role="alert">
          {error}
        </p>
      ) : null}

      {t.stage === 'sent' && t.receiptStatus !== 'confirmed' ? (
        <>
          <button
            type="button"
            className="pay-cta pay-cta-wide"
            onClick={() => void answer('confirmed')}
            disabled={confirm.isPending}
          >
            {confirm.isPending ? T.saving : T.received}
          </button>
          {t.receiptStatus === 'not_received' ? null : problem ? (
            <div className="pay-callout">
              <p className="pay-warn-title">{T.notArrivedTitle}</p>
              <p className="pay-warn-text">{T.notArrived}</p>
              <fieldset className="pay-problem-options">
                <legend className="acc-sr-only">{T.notArrivedTitle}</legend>
                {T.problems.map(([value, label]) => (
                  <label key={value} className="pay-problem-option">
                    <input
                      type="radio"
                      name="payout-problem"
                      value={value}
                      checked={kind === value}
                      onChange={() => setKind(value)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              <label className="pay-label" htmlFor="payout-problem-note">
                {T.noteLabel}
              </label>
              <textarea
                id="payout-problem-note"
                className="pay-textarea pay-textarea-short"
                rows={3}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <div className="pay-doc-links pay-problem">
                <button
                  type="button"
                  className="pay-cta"
                  onClick={() => void answer('not_received')}
                  disabled={confirm.isPending}
                >
                  {confirm.isPending ? T.saving : T.send}
                </button>
                <Link href="/contact-us" className="pay-link">
                  {T.contact}
                </Link>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="pay-link pay-link-center"
              onClick={() => setProblem(true)}
            >
              {T.problem}
            </button>
          )}
        </>
      ) : null}

      <RefundHistory
        entries={data.history}
        shown={t.releaseId}
        onOpen={(load) => void open(load)}
      />
    </PayoutFrame>
  );
}
