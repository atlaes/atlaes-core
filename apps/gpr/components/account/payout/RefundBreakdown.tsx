'use client';

import Link from 'next/link';
import type { PayoutState } from '@/lib/payout-api';
import { REFUND_COPY as T } from './copy';
import { Disclosure } from './Disclosure';
import { PayoutFrame, Question, releaseTitle } from './PayoutFrame';
import { ReleaseClosed } from './ReleaseClosed';
import { whenText } from './status';
import { ReportAcknowledgement } from './ReportAcknowledgement';

/** Screen 2 · Your refund (spec v1.5; Figma G04 / G04b). */
export function RefundBreakdown({ data }: { data: PayoutState }) {
  const release = data.release;
  if (!release || release.status !== 'open')
    return <ReleaseClosed data={data} />;
  const b = release.breakdown;
  const report =
    data.report && data.report.decisionId === data.decision?.id
      ? data.report
      : null;

  return (
    <PayoutFrame title={releaseTitle(2, data.release?.additional)} step={2}>
      {report ? <ReportAcknowledgement report={report} /> : null}
      {b ? (
        <>
          <Question title={T.title} lead={T.lead} />

          <dl className="pay-breakdown">
            {b.rows.map((r) => (
              <div key={r.kind} data-kind={r.kind}>
                <dt>{r.label}</dt>
                <dd>{r.amount}</dd>
              </div>
            ))}
          </dl>

          {/* Small refund: the whole fee goes to ATLAES, no split. */}
          {b.allocation ? (
            <Disclosure id="pay-fee-cover" title={T.coverTitle}>
              <div className="pay-stack-10">
                <p>{T.cover}</p>
                <p>{T.allocation(b.allocation)}</p>
              </div>
            </Disclosure>
          ) : null}
          <p className="pay-body-text">{T.costs}</p>

          <div className="pay-callout" role="note">
            <div>
              <p className="pay-warn-title">{T.whenTitle}</p>
              <p className="pay-warn-text">{whenText(data)}</p>
            </div>
          </div>
        </>
      ) : (
        <Question title={T.heldTitle} lead={T.held} />
      )}

      <div className="pay-actions">
        {b ? (
          <Link
            href={
              release.sepaReady
                ? '/account/payout/release/bank?method=sepa'
                : '/account/payout/release/route'
            }
            className="pay-cta pay-cta-wide"
          >
            {release.sepaReady ? T.ctaSepa : T.cta}
          </Link>
        ) : null}
        <Link href="/account" className="pay-link pay-link-center">
          {T.back}
        </Link>
      </div>
    </PayoutFrame>
  );
}
