'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import payoutApi, {
  type PayoutTransfer,
  type RefundDocument,
} from '@/lib/payout-api';

const T = {
  title: 'Your refund documents',
  all: 'Download all documents',
  preparing: 'Preparing your download…',
  failed: 'Your documents could not be loaded. Please try again.',
  zipFailed:
    'The download did not work. Please try again, or open the documents one by one.',
};

/** What each document is called in the account. */
export function refundDocumentLabel(
  d: Pick<RefundDocument, 'kind'>,
  summary: PayoutTransfer['summary']
): string {
  switch (d.kind) {
    case 'decision':
      return 'Official decision';
    case 'instruction':
      return 'Signed payment instruction';
    case 'summary':
      return summary === 'exchange_payment'
        ? 'Exchange & Payment Summary'
        : 'Payment Summary';
    case 'confirmation':
      return 'Confirmation of Pension Refund and Transfer of Funds';
  }
}

/** The documents of one payout, one by one or all together. */
export function RefundDocuments({
  releaseId,
  summary,
  heading = true,
  onOpen,
}: {
  releaseId: string;
  summary: PayoutTransfer['summary'];
  /** False inside the refund history, which names the payout itself. */
  heading?: boolean;
  onOpen: (load: () => Promise<string | null>) => void;
}) {
  const docs = useQuery({
    // The summary is there once the money went out.
    queryKey: ['account-payout', 'documents', releaseId, summary ?? null],
    queryFn: () => payoutApi.refundDocuments(releaseId),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const downloadAll = async () => {
    setBusy(true);
    setError(null);
    try {
      const url = URL.createObjectURL(
        await payoutApi.refundDocumentsZip(releaseId)
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Refund-documents.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setError(T.zipFailed);
    } finally {
      setBusy(false);
    }
  };

  const problem = error ?? (docs.isError ? T.failed : null);
  if (!docs.data?.length && !problem) return null;
  return (
    <>
      {heading ? <h2 className="pay-card-title">{T.title}</h2> : null}
      <span className="pay-doc-links">
        {docs.data?.map((d) => (
          <button
            key={d.kind}
            type="button"
            className="pay-link"
            onClick={() =>
              onOpen(() => payoutApi.refundDocumentUrl(releaseId, d.kind))
            }
          >
            {refundDocumentLabel(d, summary)}
          </button>
        ))}
        {(docs.data?.length ?? 0) > 1 ? (
          <button
            type="button"
            className="pay-link"
            disabled={busy}
            onClick={() => void downloadAll()}
          >
            {busy ? T.preparing : T.all}
          </button>
        ) : null}
      </span>
      {problem ? (
        <p className="pay-error" role="alert">
          {problem}
        </p>
      ) : null}
    </>
  );
}
