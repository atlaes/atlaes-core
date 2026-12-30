'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useCan } from '@/contexts/AuthContext';
import { FOLLOW_UP_COUNTS_KEY, getFollowUpCounts } from '@/lib/follow-ups-api';
import { getMyWork, type MyWork } from '@/lib/staff-home-api';
import { filterQueue, type QueueContext } from '@/lib/staff-home-rules';
import { Button, ErrorText, Spinner, formatDate } from '@/components/ui';
import { TeamAlerts } from '@/components/TeamAlerts';
import { OverviewPanel } from './OverviewPanel';
import { TaskQueue } from './TaskQueue';

/** The signed-in person's open tasks, or the ones nobody has yet. */
export function MyWorkPanel({
  mine,
  ctx,
  setCtx,
}: {
  mine: UseQueryResult<MyWork>;
  ctx: QueueContext;
  setCtx: (next: QueueContext) => void;
}) {
  const can = useCan();
  const caseStaff = can('cases.work');
  const free = useQuery({
    queryKey: ['staff-home', 'unassigned'],
    queryFn: () => getMyWork('unassigned'),
    enabled: ctx.scope === 'unassigned',
    refetchInterval: 60_000,
  });
  const followUps = useQuery({
    queryKey: FOLLOW_UP_COUNTS_KEY,
    queryFn: getFollowUpCounts,
    refetchInterval: 60_000,
  });
  const due = followUps.data
    ? followUps.data.office + (followUps.data.client ?? 0)
    : 0;
  const shown = ctx.scope === 'unassigned' ? free : mine;
  const filter = ctx.filter ?? 'all';

  return (
    <div className="space-y-6">
      <TeamAlerts limit={5} hideWhenEmpty={false} />

      <section>
        <div className="mb-3 flex flex-wrap gap-1.5">
          {(
            [
              [undefined, 'My tasks', mine.data?.tasks.length],
              ['unassigned', 'Unassigned', mine.data?.unassigned],
            ] as const
          ).map(([scope, label, count]) => (
            <Button
              key={label}
              size="sm"
              variant={ctx.scope === scope ? 'primary' : 'secondary'}
              aria-pressed={ctx.scope === scope}
              onClick={() => setCtx({ ...ctx, scope })}
            >
              {label}
              {count === undefined ? '' : ` (${count})`}
            </Button>
          ))}
        </div>
        <div className="mb-3 flex flex-wrap gap-1.5">
          {shown.data?.filters.map((f) => (
            <Button
              key={f.key}
              size="sm"
              variant={filter === f.key ? 'primary' : 'ghost'}
              aria-pressed={filter === f.key}
              onClick={() => setCtx({ ...ctx, filter: f.key })}
            >
              {f.label} (
              {
                filterQueue(shown.data!.tasks, {
                  tab: 'my_work',
                  filter: f.key,
                }).length
              }
              )
            </Button>
          ))}
        </div>
        {filter === 'new' && shown.data && (
          <p className="mb-3 text-sm text-gray-500">
            {shown.data.newSince
              ? `Came in after ${formatDate(shown.data.newSince, true)}, the end of your last visit.`
              : 'This is your first visit, so there is nothing to compare with yet.'}
          </p>
        )}
        {shown.isLoading ? (
          <Spinner />
        ) : shown.data ? (
          <TaskQueue
            key={`${ctx.scope}:${filter}`}
            tasks={shown.data.tasks}
            ctx={ctx}
            onUpcoming={(open) => setCtx({ ...ctx, upcoming: open })}
            empty={
              filter !== 'all'
                ? 'No open tasks under this filter.'
                : ctx.scope
                  ? caseStaff
                    ? 'Every open task has an owner.'
                    : 'Every requested call has an owner.'
                  : 'You have no open tasks.'
            }
          />
        ) : (
          <ErrorText error={shown.error} fallback="Could not load the tasks" />
        )}
        <p className="mt-3 text-sm text-gray-600">
          Not in this list:{' '}
          <Link
            href={caseStaff ? '/follow-ups' : '/calls'}
            className="font-medium text-brand-dark hover:underline"
          >
            {caseStaff
              ? 'scheduled pension office calls and client updates'
              : 'the scheduled pension office calls'}{' '}
            under {caseStaff ? 'Follow-ups' : 'DRV calls'}
          </Link>
          {followUps.data ? ` (${due} due)` : ''}.
        </p>
      </section>

      {caseStaff && <AllOpenWork />}
    </div>
  );
}

/** The overview every admin had on Home before My Work. */
function AllOpenWork() {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex items-center gap-1.5 text-base font-semibold text-gray-900 hover:underline"
        >
          <ChevronRight
            className={`h-4 w-4 transition-transform ${open ? 'rotate-90' : ''}`}
            aria-hidden
          />
          All open work (all services)
        </button>
      </h2>
      <p className="mb-3 mt-0.5 text-sm text-gray-500">
        Also work without a task: bAV and VBL applications, and GPR applications
        from before tasks existed.
      </p>
      {open && <OverviewPanel />}
    </section>
  );
}
