'use client';

import { withClaim } from '@/lib/payout-claim';
import { formatLongDate } from '../format';
import { payoutButton } from '../home-state';
import { LinkButton } from '../primitives';
import { CaseChoice } from './CaseChoice';
import { ACK_COPY } from './copy';
import { accountStatus } from './status';
import { OtherPayoutNotice } from './OtherPayoutNotice';
import { usePayoutStateQuery } from './usePayout';

/**
 * Open payout tasks on `/account` (E2 → "Review your refund decision",
 * E1 → "Release your refund"), as amber task banners linking to
 * `/account/payout/…`. Button labels are the A1/A2 e-mail buttons.
 * `claim`: only of this case, in an account with several.
 */
export function PayoutTaskBanners({ claim = null }: { claim?: string | null }) {
  const query = usePayoutStateQuery(true, claim);
  // More than one refund: the client chooses, also to change over.
  const cases = claim ? [] : (query.data?.cases ?? []);
  if (query.data?.choose) return <CaseChoice cases={cases} />;
  // GPR: the payout has its own status line, which also asks for receipt.
  const transfer = query.data?.gated ? query.data.transfer : null;
  const tasks = (query.data?.tasks ?? []).filter(
    (t) => !transfer || t.kind !== 'confirm_receipt'
  );
  // A report stays open for documents until the team has checked it.
  const report = query.data?.report;
  const reportOpen = !!report && report.status !== 'done';
  const others = cases.filter((c) => c.claimId !== query.data!.claimId);
  if (!tasks.length && !reportOpen && !transfer && !others.length) return null;
  return (
    <>
      <CaseChoice cases={others} />
      {/* Named by the choice or, for a company pension, by its own line. */}
      {claim || others.length ? null : <OtherPayoutNotice />}
      {tasks.map((t) => (
        <div className="acc-banner" role="status" key={t.kind + t.id}>
          <div className="acc-banner-text">
            {t.dueDate ? (
              <p className="acc-banner-title">
                {t.kind === 'confirm_receipt'
                  ? `Expected by ${formatLongDate(t.dueDate)}`
                  : `Review by ${formatLongDate(t.dueDate)}`}
              </p>
            ) : null}
            <p className="acc-banner-body">{t.title}</p>
          </div>
          <LinkButton href={withClaim(t.href, claim)} size="sm">
            {payoutButton(t, query.data!)}
          </LinkButton>
        </div>
      ))}
      {transfer ? (
        <div className="acc-banner" role="status">
          <div className="acc-banner-text">
            <p className="acc-banner-body">{accountStatus(transfer)}</p>
          </div>
          <LinkButton
            href={withClaim('/account/payout/receipt', claim)}
            size="sm"
          >
            {transfer.confirmations.length && !transfer.receiptStatus
              ? 'View payment confirmation'
              : 'View my payout'}
          </LinkButton>
        </div>
      ) : null}
      {report && reportOpen ? (
        <div className="acc-banner" role="status">
          <div className="acc-banner-text">
            <p className="acc-banner-title">
              {ACK_COPY[report.evidence].title}
            </p>
            <p className="acc-banner-body">{ACK_COPY[report.evidence].text}</p>
          </div>
          <LinkButton
            href={withClaim('/account/payout/documents', claim)}
            size="sm"
          >
            {ACK_COPY.add}
          </LinkButton>
        </div>
      ) : null}
    </>
  );
}
