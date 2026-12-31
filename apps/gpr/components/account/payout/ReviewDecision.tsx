'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiErrorMessage } from '@/lib/account-api';
import type { PayoutDecision, PayoutState } from '@/lib/payout-api';
import { formatLongDate, formatPeriod } from '../format';
import {
  DEADLINE_COPY,
  ENTGELT_EXPLAINER,
  eur,
  REVIEW_COPY as T,
} from './copy';
import { Disclosure } from './Disclosure';
import { deadlineText } from './FormalDeadline';
import { downloadDecision, openDecision } from './open-decision';
import {
  NothingOpen,
  PayoutFrame,
  Question,
  reviewChrome,
} from './PayoutFrame';
import { useConfirmDecision } from './usePayout';

/** The official PDF: full size in a new tab, and as a download. */
function OfficialDecision({ decision }: { decision: PayoutDecision }) {
  const [error, setError] = useState<string | null>(null);
  if (!decision.hasDocument) return null;
  const run = (fn: (id: string) => Promise<void>) => () => {
    setError(null);
    fn(decision.id).catch((e) =>
      setError(apiErrorMessage(e, DEADLINE_COPY.openFailed))
    );
  };
  return (
    <div className="pay-stack-10">
      <button type="button" className="pay-doccard" onClick={run(openDecision)}>
        <span className="pay-doccard-badge" aria-hidden="true">
          PDF
        </span>
        <span className="pay-doccard-box">
          <span className="pay-doccard-title">{T.openDocument}</span>
          <span className="pay-doccard-meta">
            {T.documentMeta(decision.pageCount)}
          </span>
        </span>
        <span className="pay-doccard-go" aria-hidden="true">
          →
        </span>
      </button>
      <button
        type="button"
        className="pay-link"
        onClick={run(downloadDecision)}
      >
        {T.download}
      </button>
      {error ? (
        <p className="pay-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function PeriodsTable({ decision }: { decision: PayoutDecision }) {
  // The server sends rows only when they add up to the approved amount.
  if (!decision.periods.length || decision.refundAmountEur === null)
    return null;
  // The rows add up to what the decision states: with an additional award
  // that is either the new total or the additional amount alone.
  const totalLabel = !decision.award
    ? T.total
    : decision.refundAmountEur === decision.award.totalEur
      ? T.award.total
      : T.award.additional;
  return (
    <section className="pay-stack-16" aria-labelledby="pay-periods">
      <h2 id="pay-periods" className="pay-h2-lg">
        {T.tableTitle}
      </h2>
      <div className="pay-table-wrap">
        <table className="pay-periods">
          <thead>
            <tr>
              <th scope="col">{T.colPeriod}</th>
              <th scope="col">{T.colEntgelt}</th>
              <th scope="col">{T.colContributions}</th>
            </tr>
          </thead>
          <tbody>
            {decision.periods.map((p, i) => (
              <tr key={p.from + p.to + i}>
                <td>{formatPeriod(p.from, p.to)}</td>
                <td>{p.entgeltEur === null ? '—' : eur(p.entgeltEur)}</td>
                <td>
                  {p.contributionsEur === null ? '—' : eur(p.contributionsEur)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={2}>
                {totalLabel}
              </th>
              <td>{eur(decision.refundAmountEur)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="pay-muted">{T.tableNote}</p>
    </section>
  );
}

/** Figma G02 · 1 Review your refund decision (spec v1.5). */
export function ReviewDecision({ data }: { data: PayoutState }) {
  const router = useRouter();
  const confirm = useConfirmDecision();
  // Nothing is preselected; a started report is the client's own choice.
  const [choice, setChoice] = useState<'confirm' | 'report' | null>(
    data.reportDraft ? 'report' : null
  );
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const decision = data.decision;
  const releaseOpen = data.release?.status === 'open';
  const chrome = reviewChrome(data);
  const reviewed = !!decision?.reviewOutcome;
  const award = decision?.award ?? null;
  // Also when only the earlier fees are known, not the earlier award.
  const additional = !!award || !!data.release?.additional;
  const title = additional ? T.award.title : T.title;

  // Reviewed already (also right after confirming): on to the payout.
  const onwards = reviewed && releaseOpen;
  useEffect(() => {
    if (onwards) router.replace('/account/payout/release');
  }, [onwards, router]);
  if (onwards) return null;

  if (done) {
    return (
      <PayoutFrame {...chrome}>
        <Question title={title} />
        <div className="pay-ok" role="status">
          <span className="pay-ok-tick" aria-hidden="true">
            ✓
          </span>
          <p>{T.nextStepByEmail}</p>
        </div>
        <Link href="/account" className="pay-cta pay-cta-wide">
          Back to your account
        </Link>
      </PayoutFrame>
    );
  }

  if (!decision || reviewed) {
    return (
      <PayoutFrame {...chrome}>
        <NothingOpen />
      </PayoutFrame>
    );
  }

  const next = async () => {
    setError(null);
    if (!choice) {
      setError(T.chooseOne);
      return;
    }
    if (choice === 'report') {
      router.push('/account/payout/review/missing');
      return;
    }
    try {
      await confirm.mutateAsync(decision.id);
      if (!releaseOpen) setDone(true);
    } catch (e) {
      setError(apiErrorMessage(e, 'Your confirmation did not go through.'));
    }
  };

  const deadline = deadlineText(decision);
  const options = [
    { key: 'confirm' as const, title: T.optionConfirm },
    { key: 'report' as const, title: T.optionReport },
  ];
  const cta =
    choice === 'report'
      ? T.ctaReport
      : choice === 'confirm'
        ? releaseOpen
          ? T.ctaConfirm
          : T.ctaConfirmOnly
        : T.ctaNone;

  return (
    <PayoutFrame {...chrome}>
      <Question title={title} />

      {decision.refundAmountEur !== null ? (
        <div className="pay-stack-16">
          {/* bAV decisions come from the pension provider, not the DRV. */}
          <p className="pay-approved">
            {additional
              ? T.award.approved
              : decision.formalDeadline
                ? T.approved
                : T.approvedProvider}
          </p>
          <p className="pay-gross">
            <strong>
              {eur(award?.additionalEur ?? decision.refundAmountEur)}
            </strong>{' '}
            <span>{T.beforeFees}</span>
          </p>
          {award ? (
            <>
              <section className="pay-card pay-details">
                <dl>
                  <div>
                    <dt>{T.award.prior}</dt>
                    <dd>{eur(award.priorEur)}</dd>
                  </div>
                  <div>
                    <dt>{T.award.total}</dt>
                    <dd>{eur(award.totalEur)}</dd>
                  </div>
                  <div data-kind="strong">
                    <dt>{T.award.additional}</dt>
                    <dd>{eur(award.additionalEur)}</dd>
                  </div>
                </dl>
              </section>
              <p className="pay-muted">{T.award.paidBefore}</p>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="pay-warn" role="note">
        <div>
          <p className="pay-warn-title">
            {T.reviewBy(formatLongDate(decision.clientReviewBy))}
          </p>
          {deadline ? (
            <p className="pay-warn-text">{deadline.heading}</p>
          ) : null}
          {deadline?.passed ? (
            <p className="pay-warn-text">{deadline.passed}</p>
          ) : null}
        </div>
      </div>

      <p className="pay-body-text">{T.lead}</p>

      <OfficialDecision decision={decision} />
      <PeriodsTable decision={decision} />

      <Disclosure id="pay-entgelt" title={ENTGELT_EXPLAINER.title}>
        <p>{ENTGELT_EXPLAINER.text}</p>
      </Disclosure>

      {/* Direct route: the DRV pays the client, we arrange no payout. */}
      {data.payoutRoute !== 'direct_to_client' ? (
        <div className="pay-callout" role="note">
          <div>
            <p className="pay-warn-title">{T.eitherWayTitle}</p>
            <p className="pay-warn-text">{T.eitherWay}</p>
          </div>
        </div>
      ) : null}

      <fieldset className="pay-options">
        <legend className="pay-h2-lg">{T.question}</legend>
        {options.map((o) => (
          <label
            key={o.key}
            className="pay-option pay-option-line"
            data-checked={choice === o.key ? 'true' : 'false'}
          >
            <input
              type="radio"
              name="review"
              value={o.key}
              checked={choice === o.key}
              onChange={() => {
                setChoice(o.key);
                setError(null);
              }}
            />
            <span className="pay-radio" aria-hidden="true" />
            <span className="pay-option-title">{o.title}</span>
          </label>
        ))}
      </fieldset>

      {error ? (
        <p className="pay-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="pay-actions">
        <button
          type="button"
          className="pay-cta pay-cta-wide"
          onClick={() => void next()}
          disabled={confirm.isPending}
        >
          {confirm.isPending ? 'Saving…' : cta}
        </button>
        <Link href="/account" className="pay-link pay-link-center">
          Back to your account
        </Link>
      </div>
    </PayoutFrame>
  );
}
