'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Phone } from 'lucide-react';
import { CASE_TYPE_LABELS } from '@/lib/admin-api';
import {
  CALL_QUEUE_KEY,
  callCaseKey,
  getCallCase,
  getCallQueue,
  type CallItem,
} from '@/lib/office-calls-api';
import {
  groupByOffice,
  inRange,
  nextAtOffice,
  type CallRange,
} from '@/lib/office-calls-rules';
import { CallCaseView } from '@/components/calls/CallCaseView';
import { CallForm } from '@/components/calls/CallForm';
import {
  EmptyState,
  ErrorText,
  PageHeader,
  Pill,
  Spinner,
  formatDate,
} from '@/components/ui';

/**
 * DRV calls: the calls to the pension offices, office by office, and the
 * screen for one call (?claim=…&call=…).
 */
export default function CallsPage() {
  const params = useSearchParams();
  const claimId = params.get('claim');
  const queue = useQuery({
    queryKey: CALL_QUEUE_KEY,
    queryFn: getCallQueue,
    refetchInterval: 60_000,
  });
  return claimId ? (
    <OneCase
      key={claimId}
      claimId={claimId}
      itemKey={
        params.get('call') ?? taskKey(params.get('task'), queue.data?.items)
      }
      queue={queue.data}
    />
  ) : (
    <Queue queue={queue} />
  );
}

/** Opened from Home: the call of that task. */
const taskKey = (taskId: string | null, items?: CallItem[]) =>
  items?.find((i) => !!taskId && i.taskId === taskId)?.key ?? null;

const caseHref = (i: CallItem) =>
  `/calls?${new URLSearchParams({ claim: i.claimId, call: i.key })}`;

function Queue({
  queue,
}: {
  queue: ReturnType<typeof useQuery<Awaited<ReturnType<typeof getCallQueue>>>>;
}) {
  const [range, setRange] = useState<CallRange>('due');
  const today = queue.data?.today ?? '';
  const groups = useMemo(
    () =>
      groupByOffice(
        (queue.data?.items ?? []).filter((i) => inRange(i, range, today)),
        today
      ),
    [queue.data, range, today]
  );
  return (
    <div>
      <PageHeader
        title="DRV calls"
        subtitle="Calls to the pension offices. Urgent, overdue and timed calls come first."
      />
      <div className="mb-4 inline-flex rounded-md border border-gray-300 bg-white p-0.5">
        {(
          [
            ['due', 'Due today & overdue'],
            ['all', 'All planned'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setRange(key)}
            aria-pressed={range === key}
            className={`rounded px-2.5 py-1 text-sm ${
              range === key
                ? 'bg-brand-light font-medium text-brand-dark'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {queue.isLoading ? (
        <Spinner full />
      ) : !queue.data ? (
        <ErrorText error={queue.error} fallback="Could not load the calls" />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<Phone className="h-8 w-8" />}
          title={
            range === 'due' ? 'No calls are due today' : 'No calls are planned'
          }
          hint="Calls appear here when they are assigned to you or to nobody."
        />
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.key}>
              <h2 className="mb-1 text-sm font-semibold text-gray-900">
                {g.office ?? 'No pension office on the case yet'}{' '}
                <span className="font-normal text-gray-500">
                  ({g.items.length})
                </span>
              </h2>
              <ul className="divide-y divide-gray-100 border-y border-gray-200">
                {g.items.map((i) => (
                  <QueueRow key={i.key} item={i} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function QueueRow({ item: i }: { item: CallItem }) {
  return (
    <li>
      <Link
        href={caseHref(i)}
        className="grid gap-x-4 gap-y-1 px-2 py-2.5 text-sm hover:bg-gray-50 sm:grid-cols-[9rem_minmax(0,1fr)_minmax(0,1fr)]"
      >
        <span>
          <span className="block tabular-nums text-gray-900">
            {formatDate(i.dueDate)}
            {i.time ? `, ${i.time}` : ''}
          </span>
          <span className="mt-0.5 flex flex-wrap gap-1">
            {i.urgent && <Pill tone="bad">Urgent</Pill>}
            {i.overdue && <Pill tone="wait">Overdue</Pill>}
            {i.agreed && <Pill tone="info">Agreed</Pill>}
          </span>
          {i.hardDeadline && (
            <span className="block text-xs text-red-700">
              Deadline {formatDate(i.hardDeadline)}
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span className="block font-medium text-gray-900">
            {i.clientName}
          </span>
          <span className="block break-words text-gray-700">{i.label}</span>
          <span className="block text-xs text-gray-500">
            {CASE_TYPE_LABELS[i.caseType]}
            {i.reference ? ` · AZ ${i.reference}` : ''} ·{' '}
            {i.owner?.name ?? 'Nobody assigned'}
            {i.coverFor ? ` (you cover for ${i.coverFor})` : ''}
          </span>
        </span>
        <span className="min-w-0 text-xs text-gray-600">
          {i.postedOn && (
            <span className="block">
              Posted {formatDate(i.postedOn)} · {i.elapsedPercent} % of six
              months
            </span>
          )}
          {i.promisedUpdate && (
            <span className="block">
              Client expects news by {formatDate(i.promisedUpdate)}
            </span>
          )}
          <span className="block break-words">
            {i.lastResult
              ? `Last: ${formatDate(i.lastResult.date)}, ${i.lastResult.outcome.slice(0, 140)}${i.lastResult.uncertain ? ' (not certain)' : ''}`
              : 'No contact yet'}
          </span>
        </span>
      </Link>
    </li>
  );
}

function OneCase({
  claimId,
  itemKey,
  queue,
}: {
  claimId: string;
  itemKey: string | null;
  queue: { today: string; items: CallItem[] } | undefined;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState(0);
  const detail = useQuery({
    queryKey: callCaseKey(claimId),
    queryFn: () => getCallCase(claimId),
  });
  const data = detail.data;
  // The case itself may have left the list already.
  const here = queue?.items.find((i) => i.claimId === claimId) ?? {
    claimId,
    office: data?.office ?? null,
    officeId: data?.directory?.id ?? null,
  };
  const next =
    queue && data
      ? nextAtOffice(
          queue.items.filter((i) => inRange(i, 'due', queue.today)),
          here,
          queue.today
        )
      : null;

  return (
    <div>
      <PageHeader
        title={data?.clientName ?? 'Call'}
        subtitle={data?.office ?? undefined}
        back={{ href: '/calls', label: 'All calls' }}
      />
      {saved > 0 && (
        <p role="status" className="mb-4 text-sm text-emerald-700">
          The call is saved.
        </p>
      )}
      {data && queue ? (
        <CallCaseView data={data}>
          <CallForm
            // Empty again after a save only: a refresh keeps typed text.
            key={saved}
            data={data}
            itemKey={itemKey}
            today={queue.today}
            next={next}
            onSaved={(goOn) => {
              if (goOn && next) router.push(caseHref(next));
              else setSaved((n) => n + 1);
              queryClient.invalidateQueries({ queryKey: CALL_QUEUE_KEY });
            }}
          />
        </CallCaseView>
      ) : detail.isError ? (
        <ErrorText error={detail.error} fallback="Could not open the case" />
      ) : (
        <Spinner full />
      )}
    </div>
  );
}
