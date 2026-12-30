'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  caseDatesKey,
  getCaseDates,
  type CaseDate,
  type CaseDates,
} from '@/lib/office-calls-api';
import { elapsedText } from '@/lib/office-calls-rules';
import {
  ErrorText,
  Pill,
  Spinner,
  formatDate,
  type Tone,
} from '@/components/ui';

const TONE: Record<CaseDate['level'], Tone> = {
  normal: 'neutral',
  amber: 'wait',
  red: 'bad',
};

/** The share of the six months, and every date with who it belongs to. */
export function CaseDatesList({ data }: { data: CaseDates }) {
  const { elapsed, warnings, dates, latestResult } = data;
  return (
    <div className="space-y-3 text-sm">
      {warnings.map((w) => (
        <div key={w.kind} role="alert">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Pill tone="bad">Rejection</Pill>
            <span className="font-medium text-gray-900">
              {w.label} ({formatDate(w.date)})
            </span>
          </p>
          {w.note && <p className="text-gray-700">{w.note}</p>}
          <p className="text-xs text-gray-500">Ends when: {w.endsWhen}</p>
        </div>
      ))}
      {elapsed ? (
        <div>
          <p className="text-gray-900">
            Posted to the pension office on {formatDate(elapsed.postedOn)}.{' '}
            <span className="font-medium">{elapsedText(elapsed)}</span>
          </p>
          <div
            role="img"
            aria-label={`${elapsed.percent} % of the six months`}
            className="mt-1.5 h-1.5 max-w-md rounded-full bg-gray-200"
          >
            <div
              className="h-1.5 rounded-full bg-brand-dark"
              style={{ width: `${Math.min(100, elapsed.percent)}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-gray-500">
            Six months end on {formatDate(elapsed.sixMonthsOn)}. This is time
            passed, not a forecast of the decision.
          </p>
        </div>
      ) : (
        <p className="text-gray-500">No posting date yet.</p>
      )}
      {latestResult && (
        <p className="text-gray-700">
          Latest from the office ({formatDate(latestResult.date)}):{' '}
          {latestResult.outcome}
        </p>
      )}
      {dates.length === 0 ? (
        <p className="text-gray-500">No dates are open.</p>
      ) : (
        <ul className="divide-y divide-gray-100 border-y border-gray-100">
          {dates.map((d, i) => (
            <li key={`${d.kind}-${i}`} className="py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="tabular-nums font-medium text-gray-900">
                  {formatDate(d.dueDate)}
                  {d.time ? `, ${d.time}` : ''}
                </span>
                <span className="text-gray-900">{d.label}</span>
                {d.level !== 'normal' && (
                  <Pill tone={TONE[d.level]}>
                    {d.level === 'red' ? 'Formal deadline' : 'After the office'}
                  </Pill>
                )}
                {d.overdue &&
                  (d.level === 'red' ? (
                    <Pill tone="bad">Missed</Pill>
                  ) : (
                    <Pill tone="wait">Overdue</Pill>
                  ))}
              </div>
              <p className="text-xs text-gray-500">
                {d.owner ?? 'Nobody assigned'} · {d.evidence} · Ends when:{' '}
                {d.endsWhen}
              </p>
              {d.note && <p className="text-xs text-gray-700">{d.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Claim page: all dates of the case together. */
export function CaseDatesCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: ReactNode, action?: ReactNode) => ReactNode;
}) {
  const dates = useQuery({
    queryKey: caseDatesKey(claimId),
    queryFn: () => getCaseDates(claimId),
  });
  return wrap(
    dates.isLoading ? (
      <Spinner />
    ) : dates.data ? (
      <CaseDatesList data={dates.data} />
    ) : (
      <ErrorText error={dates.error} fallback="Could not load the dates" />
    ),
    <Link
      href={`/calls?claim=${claimId}`}
      className="text-xs font-medium text-brand-dark hover:underline"
    >
      Calls to the office
    </Link>
  );
}
