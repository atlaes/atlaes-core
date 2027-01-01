'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RetryButton } from '@/components/portal/reload-button';
import { DOCUMENT_UNAVAILABLE, portalError } from '@/lib/portal/errors';
import { previewKind } from '@/lib/portal/transfers';
import { getPayoutDocument, type PayoutDocumentKind } from './api';
import { Modal, linkClass, outlineClass, primaryClass } from './bits';

export interface OpenDocument {
  claimId: string;
  releaseId: string;
  kind: PayoutDocumentKind;
  /** Customer and Aktenzeichen, so that it is clear whose it is. */
  subline: string;
}

export const DOCUMENT_NAMES: Record<PayoutDocumentKind, string> = {
  ze: 'Zahlungsanweisung',
  bescheid: 'Bescheid',
};

/** Reads the signed instruction or the decision in the page. */
export function PayoutDocument({
  doc,
  onClose,
}: {
  doc: OpenDocument;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['payout-document', doc.releaseId, doc.kind],
    queryFn: () =>
      getPayoutDocument(doc.claimId, doc.releaseId, doc.kind, 'view'),
    // The link is short-lived: each opening gets a new one.
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const title = DOCUMENT_NAMES[doc.kind];
  const shown = q.data ? previewKind(q.data.fileName) : null;
  return (
    <Modal title={title} subline={doc.subline} wide onClose={onClose}>
      <div className="mt-4 flex h-[68vh] items-center justify-center overflow-auto rounded-xl bg-[#f5f6f8]">
        {q.isLoading && (
          <p className="text-[13px] text-[#6b6b6b]">Wird geladen …</p>
        )}
        {q.isError && (
          <div className="flex flex-col items-start gap-2 p-6">
            <p role="alert" className="text-[13px] text-[#b42318]">
              {portalError(q.error, DOCUMENT_UNAVAILABLE)}
            </p>
            <RetryButton onRetry={() => q.refetch()} />
          </div>
        )}
        {q.data && shown === 'pdf' && (
          <iframe title={title} src={q.data.url} className="h-full w-full" />
        )}
        {q.data && shown === 'image' && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={q.data.url}
            alt={title}
            className="max-h-full max-w-full object-contain"
          />
        )}
        {q.data && !shown && (
          <p className="p-6 text-[13px] text-[#4b4f58]">{q.data.fileName}</p>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-[#b42318]">
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-3">
        <button type="button" className={outlineClass} onClick={onClose}>
          Schließen
        </button>
        <button
          type="button"
          className={primaryClass}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const { url } = await getPayoutDocument(
                doc.claimId,
                doc.releaseId,
                doc.kind,
                'download'
              );
              // Served as an attachment: the page stays where it is.
              window.location.assign(url);
            } catch (e) {
              setError(portalError(e, DOCUMENT_UNAVAILABLE));
            } finally {
              setBusy(false);
            }
          }}
        >
          Herunterladen
        </button>
      </div>
    </Modal>
  );
}

export function DocumentButton({
  kind,
  available,
  onOpen,
}: {
  kind: PayoutDocumentKind;
  available: boolean;
  onOpen: () => void;
}) {
  const name = DOCUMENT_NAMES[kind];
  if (!available)
    return (
      <span className="text-[13px] text-[#6b6b6b]">
        {kind === 'ze'
          ? 'Zahlungsanweisung nicht hinterlegt'
          : 'Bescheid liegt noch nicht vor'}
      </span>
    );
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${name} ansehen`}
      title="Ansehen"
      className={`${linkClass} inline-flex items-center gap-1.5`}
    >
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      >
        <path d="M4 1.5h5L12.5 5v9.5h-8.5z" strokeLinejoin="round" />
        <path d="M9 1.5V5h3.5M6 8h4.5M6 10.5h4.5" strokeLinecap="round" />
      </svg>
      {name}
    </button>
  );
}
