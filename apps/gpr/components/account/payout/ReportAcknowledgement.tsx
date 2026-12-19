import Link from 'next/link';
import type { PayoutReport } from '@/lib/payout-api';
import { ACK_COPY } from './copy';

/**
 * What became of the client's report (spec v1.5, screen 1a): shown above
 * the refund summary and, with "Add documents", after the payout.
 */
export function ReportAcknowledgement({
  report,
  link = true,
}: {
  report: PayoutReport;
  link?: boolean;
}) {
  const received = report.evidence === 'received';
  const t = ACK_COPY[report.evidence];
  return (
    <div className={received ? 'pay-callout' : 'pay-warn'} role="status">
      <div>
        <p className="pay-warn-title">{t.title}</p>
        <p className="pay-warn-text">{t.text}</p>
        {link ? (
          <Link href="/account/payout/documents" className="pay-link">
            {ACK_COPY.add}
          </Link>
        ) : null}
      </div>
    </div>
  );
}
