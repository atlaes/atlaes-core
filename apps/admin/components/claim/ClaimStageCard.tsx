'use client';

import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getClientUpdateCase } from '@/lib/client-emails-api';
import { getClientRequests } from '@/lib/client-requests-api';
import type { ClaimTab } from '@/lib/claim-tabs';
import { stageNotice } from '@/lib/claim-stage-rules';
import { updateHold } from '@/lib/promise-rules';
import { ErrorText, Spinner, StatusDot, formatDate } from '@/components/ui';

const STAGE_LABELS: Record<string, string> = {
  preparing: 'Being prepared',
  submitted: 'With the pension office',
  decision: 'Decision received',
  payout: 'Refund received, payout',
};

const REVIEW_LABELS: Record<string, string> = {
  pending: 'Waiting for the ATLAES check',
  changes_requested: 'Correction asked from the client',
};

/** Overview of a claim: where it stands, what comes next, and when. */
export function ClaimStageCard({
  claimId,
  isDrv,
  submittedAt,
  reviewStatus,
  releasedAt,
  postedAt,
  onOpen,
  wrap,
}: {
  claimId: string;
  /** Only a DRV refund has a stage, a decision and a refund to follow. */
  isDrv: boolean;
  submittedAt: string | null;
  reviewStatus: string | null;
  releasedAt: string | null;
  postedAt: string | null;
  onOpen: (tab: ClaimTab) => void;
  wrap: (body: ReactNode) => ReactNode;
}) {
  // The same key as the client e-mails: one request for both.
  const { data, error, isError } = useQuery({
    queryKey: ['admin-client-update-case', claimId],
    queryFn: () => getClientUpdateCase(claimId),
  });
  // The same key as “Requests to the client”.
  const requests = useQuery({
    queryKey: ['client-requests', claimId],
    queryFn: () => getClientRequests(claimId),
    enabled: isDrv,
  });
  const c = data?.case;
  const action = c?.nextOfficeAction;
  const dates: [string, string | null | undefined][] = [
    ['Application received', submittedAt],
    ['Released to the law firm', releasedAt],
    [
      isDrv ? 'Posted to the pension office' : 'Posted',
      c?.submissionDate ?? postedAt,
    ],
    // Unknown until the answer is there, not empty.
    ...(isDrv && c
      ? ([
          ['Decision received', c.decisionReceivedAt],
          ['Refund received', c.fundsReceivedAt],
          ['Last client update', c.lastClientUpdateSent],
        ] as [string, string | null | undefined][])
      : []),
  ];
  const next: {
    key?: string;
    text: string;
    due: string | null;
    tab: ClaimTab;
  }[] = [];
  if (reviewStatus && REVIEW_LABELS[reviewStatus])
    next.push({
      text: REVIEW_LABELS[reviewStatus],
      due: null,
      tab: 'documents',
    });
  if (action && action.status !== 'done')
    next.push({
      text: `${action.label}${action.owner ? ` (${action.owner})` : ''}`,
      due: action.dueDate,
      tab: 'communication',
    });
  const hold = c && updateHold(c);
  if (hold)
    next.push({ text: hold, due: null, tab: 'communication' });
  if (c?.newsWaiting?.length)
    next.push({
      text: `News from the pension office is waiting because of the withdrawal (${c.newsWaiting.length}): the client has not been told`,
      due: null,
      tab: 'communication',
    });
  if (c?.nextClientUpdateDue)
    next.push({
      text: `Client update (${c.communicationOwner})`,
      due: c.nextClientUpdateDue,
      tab: 'communication',
    });
  for (const r of requests.data?.requests ?? []) {
    if (r.state !== 'open' && r.state !== 'received') continue;
    const back = r.state === 'received';
    next.push({
      key: r.id,
      text: `${back ? 'The client answered' : 'Waiting for the client'}: ${r.text}`,
      due: back ? null : (r.expectedDate ?? r.dueDate),
      tab: 'documents',
    });
  }

  const notice = stageNotice({
    loaded: !!c && (!isDrv || !!requests.data),
    failed: isError || requests.isError,
    items: next.length,
  });

  return wrap(
    <div className="space-y-3 text-sm">
      {isDrv && c?.stage && (
        <StatusDot tone="info">{STAGE_LABELS[c.stage] ?? c.stage}</StatusDot>
      )}
      <dl className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
        {dates.map(([label, date]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-gray-500">{label}</dt>
            <dd className="text-gray-900">{date ? formatDate(date) : '—'}</dd>
          </div>
        ))}
      </dl>
      <div>
        <h3 className="mb-1 font-semibold text-gray-900">What comes next</h3>
        {next.length > 0 && (
          <ul className="space-y-1">
            {next.map((n) => (
              <li key={n.key ?? n.text} className="flex flex-wrap gap-x-3">
                <span className="text-gray-900">{n.text}</span>
                {n.due && (
                  <span className="text-gray-500">by {formatDate(n.due)}</span>
                )}
                <button
                  type="button"
                  className="text-blue-600 underline"
                  onClick={() => onOpen(n.tab)}
                >
                  Open
                </button>
              </li>
            ))}
          </ul>
        )}
        {notice === 'loading' && <Spinner />}
        {notice === 'error' && (
          <ErrorText
            error={error ?? requests.error}
            fallback="Could not load what comes next"
          />
        )}
        {notice === 'empty' && (
          <p className="text-gray-400">Nothing is scheduled.</p>
        )}
      </div>
    </div>
  );
}
