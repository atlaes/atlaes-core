'use client';

import type { PayoutTask } from '@/lib/payout-api';
import { formatLongDate } from '../format';
import { LinkButton } from '../primitives';
import { ACK_COPY } from './copy';
import { usePayoutStateQuery } from './usePayout';

/**
 * Open payout tasks on `/account` (E2 → "Review your refund decision",
 * E1 → "Release your refund"), as amber task banners linking to
 * `/account/payout/…`. Button labels are the A1/A2 e-mail buttons.
 */
const BUTTON: Record<PayoutTask['kind'], string> = {
  review_decision: 'Review my decision',
  release_refund: 'Authorise my payout',
  upload_decision: 'Upload my decision',
  confirm_receipt: 'Confirm receipt',
};

export function PayoutTaskBanners() {
  const query = usePayoutStateQuery(true);
  const tasks = query.data?.tasks ?? [];
  // A report stays open for documents until the team has checked it.
  const report = query.data?.report;
  const reportOpen = !!report && report.status !== 'done';
  if (!tasks.length && !reportOpen) return null;
  return (
    <>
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
          <LinkButton href={t.href} size="sm">
            {BUTTON[t.kind]}
          </LinkButton>
        </div>
      ))}
      {report && reportOpen ? (
        <div className="acc-banner" role="status">
          <div className="acc-banner-text">
            <p className="acc-banner-title">
              {ACK_COPY[report.evidence].title}
            </p>
            <p className="acc-banner-body">{ACK_COPY[report.evidence].text}</p>
          </div>
          <LinkButton href="/account/payout/documents" size="sm">
            {ACK_COPY.add}
          </LinkButton>
        </div>
      ) : null}
    </>
  );
}
