'use client';

import Link from 'next/link';
import payoutApi, { type RefundHistoryEntry } from '@/lib/payout-api';
import { formatLongDate } from '../format';
import { RefundDocuments } from './RefundDocuments';
import { HISTORY_COPY as T, eur } from './copy';
import { RECEIVED_COPY, historyStatus } from './status';

/**
 * Every payout of the case (Figma G14): an additional refund is a payout
 * of its own, and the earlier one keeps its instruction and confirmation.
 */
export function RefundHistory({
  entries,
  shown,
  onOpen,
}: {
  entries: RefundHistoryEntry[];
  /** The payout this page already shows, with its documents. */
  shown: string;
  onOpen: (load: () => Promise<string | null>) => void;
}) {
  if (!entries.length) return null;
  return (
    <section className="pay-history" aria-labelledby="pay-history">
      <h2 id="pay-history" className="pay-card-title">
        {T.title}
      </h2>
      <ul className="pay-card">
        {entries.map((h) => {
          const status = historyStatus(h);
          return (
            <li key={h.releaseId}>
              <span className="pay-history-label">
                {h.additional ? T.additional : T.initial}
                {h.decisionDate
                  ? ` · ${T.decision(formatLongDate(h.decisionDate))}`
                  : ''}
              </span>
              <span className="pay-history-state">
                {h.amountEur === null ? null : eur(h.amountEur)}
                {h.open ? (
                  <Link
                    href={
                      h.open === 'review'
                        ? '/account/payout/review'
                        : '/account/payout/release'
                    }
                    className="pay-chip"
                    data-key={status.key}
                  >
                    {status.label}
                  </Link>
                ) : (
                  <span className="pay-chip" data-key={status.key}>
                    {status.label}
                  </span>
                )}
              </span>
              {h.transfer && h.releaseId !== shown ? (
                <Documents entry={h} onOpen={onOpen} />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Documents({
  entry: h,
  onOpen,
}: {
  entry: RefundHistoryEntry;
  onOpen: (load: () => Promise<string | null>) => void;
}) {
  const t = h.transfer;
  if (!t) return null;
  // From before the payment summary: the published confirmations.
  const parts = t.summary
    ? []
    : t.confirmations.length
      ? t.confirmations.map((c) => c.part)
      : t.hasReceipt
        ? [1]
        : [];
  return (
    <>
      <RefundDocuments
        releaseId={h.releaseId}
        summary={t.summary}
        heading={false}
        onOpen={onOpen}
      />
      {parts.length ? (
        <span className="pay-doc-links">
          {parts.map((part) => (
            <button
              key={part}
              type="button"
              className="pay-link"
              onClick={() =>
                onOpen(() => payoutApi.transferReceiptUrl(h.releaseId, part))
              }
            >
              {RECEIVED_COPY.confirmation}
              {t.parts.length > 1 ? ` (${part} of ${t.parts.length})` : ''}
            </button>
          ))}
        </span>
      ) : null}
    </>
  );
}
