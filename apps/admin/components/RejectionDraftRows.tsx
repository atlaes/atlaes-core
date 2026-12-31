'use client';

import { useQuery } from '@tanstack/react-query';
import { getClaimRejections } from '@/lib/rejections-api';
import { waitingDrafts } from '@/lib/objection-rules';
import { formatDate } from '@/components/ui';

/** Same key as the DRV rejection card, so both change together. */
export function useRejectionDrafts(claimId: string) {
  const query = useQuery({
    queryKey: ['admin-rejections', 'claim', claimId],
    queryFn: () => getClaimRejections(claimId),
    // Other services have no rejections.
    retry: false,
  });
  return waitingDrafts(query.data?.rejections ?? []);
}

/** "Client e-mails": where a rejection or objection draft is sent. */
export function RejectionDraftRows({
  drafts,
}: {
  drafts: ReturnType<typeof waitingDrafts>;
}) {
  if (!drafts.length) return null;
  return (
    <ul className="mb-3 space-y-2">
      {drafts.map((d) => (
        <li
          key={d.id}
          className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border border-gray-200 bg-white p-3 text-sm"
        >
          <span className="text-gray-900">
            {d.label}
            {d.promisedDate && (
              <span className="text-gray-500">
                {' '}
                · promises news by {formatDate(d.promisedDate)}
              </span>
            )}
            {d.sending && <span className="text-gray-500"> · being sent</span>}
          </span>
          <a
            href="#rejection"
            className="font-medium text-brand-dark hover:underline"
          >
            Check and send under “DRV rejection”
          </a>
        </li>
      ))}
    </ul>
  );
}
