'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  LAW_FIRM_MONITOR_KEY,
  getLawFirmMonitor,
  type MonitorChoice,
  type MonitorList,
} from '@/lib/law-firm-monitor-api';
import {
  monitorHref,
  monitorLabel,
  shortFirmName,
  uploadAgeText,
} from '@/lib/law-firm-monitor-rules';
import { monthLabel } from '@/lib/management-rules';
import { ErrorText, Spinner, formatDate } from '@/components/ui';

const TONE = {
  none: 'border-gray-200 bg-white',
  amber: 'border-amber-300 bg-amber-50',
  red: 'border-red-300 bg-red-50',
};

function Figure({
  list,
  choice,
  label,
  value,
  note,
  tone = 'none',
}: {
  list: MonitorList;
  choice: MonitorChoice;
  label: string;
  value: string | number;
  note?: string;
  tone?: keyof typeof TONE;
}) {
  return (
    <Link
      href={monitorHref(list, choice)}
      className={`block rounded-lg border p-4 hover:border-gray-400 ${TONE[tone]}`}
    >
      <span className="block text-2xl font-semibold text-gray-900">
        {value}
      </span>
      <span className="block text-sm text-gray-600">{label}</span>
      {note && <span className="block text-xs text-gray-500">{note}</span>}
    </Link>
  );
}

/**
 * Home → Management: GPR applications and uploads of the law firm.
 * `month`: another month than this one, for the first two figures. Posted is
 * what the open cases beside it take for posted.
 */
export function LawFirmMonitorCard({ month }: { month?: string }) {
  const choice: MonitorChoice = { month, posted: 'any' };
  const q = useQuery({
    queryKey: [...LAW_FIRM_MONITOR_KEY, 'overview', month ?? null],
    queryFn: () => getLawFirmMonitor(choice),
    refetchInterval: 60_000,
  });
  const o = q.data;
  const firm = shortFirmName(o?.firm.name ?? null);
  const label = (list: MonitorList) =>
    monitorLabel(list, firm, o!.thresholds, month && monthLabel(month));
  return (
    <section>
      <h2 className="text-base font-semibold text-gray-900">
        {o ? firm : 'Law firm'}
      </h2>
      <p className="mb-3 text-sm text-gray-500">
        German pension refunds only. Days are calendar days; the limits are
        under Settings. Only the first two figures belong to the month. A
        posting recorded by ATLAES counts too. A case stopped for a correction
        still counts as awaiting here; above it is under ATLAES checks.
      </p>
      {q.isLoading ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorText error={q.error} fallback="Could not load the figures" />
      ) : !o ? (
        <p className="text-sm text-gray-400">No active law firm.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Figure
            choice={choice}
            list="released"
            label={label('released')}
            value={o.counts.released}
          />
          <Figure
            choice={choice}
            list="submitted"
            label={label('submitted')}
            value={o.counts.submitted}
          />
          <Figure
            choice={choice}
            list="awaiting"
            label={label('awaiting')}
            value={o.counts.awaiting}
          />
          <Figure
            choice={choice}
            list="overdue"
            label={label('overdue')}
            value={o.counts.overdue}
            tone={o.counts.overdue ? 'amber' : 'none'}
          />
          {o.counts.originals > 0 && (
            <Figure
              choice={choice}
              list="originals"
              label={label('originals')}
              value={o.counts.originals}
              note="Not counted as awaiting submission"
            />
          )}
          <Figure
            choice={choice}
            list="letters"
            label={label('letters')}
            value={uploadAgeText(o.letters)}
            note={o.letters.lastOn ? formatDate(o.letters.lastOn) : undefined}
            tone={o.letters.late ? 'amber' : 'none'}
          />
          <Figure
            choice={choice}
            list="statements"
            label={label('statements')}
            value={uploadAgeText(o.statements)}
            note={
              o.statements.coveredThrough
                ? `Bank activity covered through ${formatDate(o.statements.coveredThrough)}`
                : o.statements.lastOn
                  ? formatDate(o.statements.lastOn)
                  : undefined
            }
            tone={o.statements.late ? 'red' : 'none'}
          />
        </div>
      )}
    </section>
  );
}
