'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, CalendarClock } from 'lucide-react';
import { useCan } from '@/contexts/AuthContext';
import { CallsLink } from '@/components/calls/CallsLink';
import { CASE_TYPE_LABELS } from '@/lib/admin-api';
import { keepTask } from '@/lib/staff-home-rules';
import {
  FOLLOW_UP_COUNTS_KEY,
  getFollowUpCounts,
  getFollowUps,
  type FollowUpItem,
  type FollowUpList,
  type FollowUpRange,
} from '@/lib/follow-ups-api';
import {
  EmptyState,
  ErrorText,
  PageHeader,
  Pill,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Follow-ups: the dated actions inside the cases, in two separate queues
 * so the person calling pension offices and the person sending client
 * updates each see only their own work. Default: what is due today or
 * overdue.
 */

const LISTS: { key: FollowUpList; label: string; hint: string }[] = [
  {
    key: 'office',
    label: 'Pension office',
    hint: 'Calls and letters to the pension office: the next office action set on each case. GPR payments without a Bescheid are under Outstanding documents.',
  },
  {
    key: 'client',
    label: 'Client updates',
    hint: 'Scheduled client updates (with the draft once it is ready) and client tasks that are due.',
  },
];

const RANGES: { key: FollowUpRange; label: string }[] = [
  { key: 'due', label: 'Due today & overdue' },
  { key: 'week', label: 'Next 7 days' },
  { key: 'all', label: 'All scheduled' },
];

const KIND_LABEL: Record<FollowUpItem['kind'], string> = {
  office_action: 'Office action',
  decision_missing: 'No Bescheid',
  office_change: 'New office reported',
  client_update: 'Client update',
  client_promise: 'Promise to client',
  customer_task: 'Client task',
};

function Urgency({ days }: { days: number }) {
  if (days > 0)
    return (
      <Pill tone="bad">
        {days} day{days === 1 ? '' : 's'} overdue
      </Pill>
    );
  if (days === 0) return <Pill tone="wait">Today</Pill>;
  return (
    <span className="text-xs text-gray-500">
      in {-days} day{days === -1 ? '' : 's'}
    </span>
  );
}

export default function FollowUpsPage() {
  const casework = useCan()('cases.work');
  const router = useRouter();
  const params = useSearchParams();
  const pick = <T extends string>(v: string | null, all: readonly T[], d: T) =>
    all.includes(v as T) ? (v as T) : d;
  // Callers work on the office list only.
  const [list, setList] = useState<FollowUpList>(() =>
    casework
      ? pick(params.get('list'), ['office', 'client'] as const, 'office')
      : 'office'
  );
  const [range, setRange] = useState<FollowUpRange>(() =>
    pick(params.get('range'), ['due', 'week', 'all'] as const, 'due')
  );
  const [owner, setOwner] = useState('');

  useEffect(() => {
    // The address may name a task from Home (components/home/QueueBar.tsx).
    router.replace(`/follow-ups?${keepTask(params, { list, range })}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, range, router]);

  const counts = useQuery({
    queryKey: FOLLOW_UP_COUNTS_KEY,
    queryFn: getFollowUpCounts,
    refetchInterval: 60_000,
  });
  const q = useQuery({
    queryKey: ['admin-follow-ups', list, range],
    queryFn: () => getFollowUps(list, range),
  });

  const owners = useMemo(
    () =>
      Array.from(
        new Set((q.data?.items ?? []).map((i) => i.owner).filter(Boolean))
      ).sort() as string[],
    [q.data]
  );
  const items = (q.data?.items ?? []).filter(
    (i) => !owner || i.owner === owner
  );
  const current = LISTS.find((l) => l.key === list)!;

  return (
    <div>
      <PageHeader title="Follow-ups" subtitle={current.hint} />

      <div className="mb-3 flex flex-wrap gap-1 border-b border-gray-200">
        {LISTS.filter((l) => casework || l.key === 'office').map((l) => {
          const n = counts.data?.[l.key];
          const active = l.key === list;
          return (
            <button
              key={l.key}
              onClick={() => {
                setList(l.key);
                setOwner('');
              }}
              className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm ${
                active
                  ? 'border-brand-dark font-medium text-brand-dark'
                  : 'border-transparent text-gray-600 hover:text-gray-900'
              }`}
            >
              {l.label}
              {typeof n === 'number' && n > 0 && (
                <span
                  title="Due today or overdue"
                  className="rounded-full bg-red-100 px-1.5 text-xs tabular-nums text-red-800"
                >
                  {n}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {list === 'office' && <CallsLink />}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border border-gray-300 bg-white p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.key}
              onClick={() => setRange(r.key)}
              aria-pressed={range === r.key}
              className={`rounded px-2.5 py-1 text-sm ${
                range === r.key
                  ? 'bg-brand-light font-medium text-brand-dark'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        {owners.length > 0 && (
          <select
            aria-label="Owner"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className={`${inputClass} w-auto`}
          >
            <option value="">Everyone</option>
            {owners.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        )}
      </div>

      {q.isLoading ? (
        <Spinner full />
      ) : q.isError ? (
        <ErrorText error={q.error} fallback="Could not load the follow-ups" />
      ) : items.length === 0 ? (
        <div className="border-t border-gray-200">
          <EmptyState
            icon={<CalendarClock className="h-8 w-8" />}
            title={
              range === 'due' ? 'Nothing due today' : 'Nothing scheduled here'
            }
            hint={
              list === 'office'
                ? 'A follow-up appears here once a next office action is set on a case.'
                : 'Client updates are scheduled automatically from the submission date.'
            }
          />
        </div>
      ) : (
        <Table minWidth={640}>
          <TableHead>
            <Th>Due</Th>
            <Th>Claimant</Th>
            <Th>What to do</Th>
            {list === 'office' && <Th>Pension office</Th>}
            <Th>Owner</Th>
            {casework && <Th align="right"></Th>}
          </TableHead>
          <TableBody>
            {items.map((i) => (
              <tr key={`${i.claimId}-${i.kind}`} className="hover:bg-gray-50">
                <Td className="whitespace-nowrap">
                  <div className="tabular-nums text-gray-900">
                    {formatDate(i.dueDate)}
                  </div>
                  <div className="mt-0.5">
                    <Urgency days={i.overdueDays} />
                  </div>
                </Td>
                <Td nowrap={false}>
                  <div className="font-medium text-gray-900">{i.claimant}</div>
                  <div className="text-xs text-gray-500">
                    {CASE_TYPE_LABELS[i.caseType]}
                    {i.lawFirmRef ? ` · AZ ${i.lawFirmRef}` : ''}
                  </div>
                </Td>
                <Td nowrap={false} className="break-words">
                  <div className="text-xs font-medium uppercase tracking-wide text-gray-500">
                    {KIND_LABEL[i.kind]}
                  </div>
                  <div className="text-gray-900">{i.label}</div>
                </Td>
                {list === 'office' && (
                  <Td nowrap={false} className="text-gray-700">
                    {i.pensionOffice ?? '—'}
                  </Td>
                )}
                <Td nowrap={false} className="text-gray-700">
                  {i.owner ?? '—'}
                </Td>
                {casework && (
                  <Td align="right">
                    <Link
                      href={`/claims/${i.claimId}`}
                      className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-brand-dark"
                    >
                      Open <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  </Td>
                )}
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
