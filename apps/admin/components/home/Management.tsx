'use client';

import { useQuery } from '@tanstack/react-query';
import { getInterventions } from '@/lib/staff-home-api';
import type { QueueContext } from '@/lib/staff-home-rules';
import { ErrorText, Spinner } from '@/components/ui';
import { ManagementDashboard } from '@/components/management/Dashboard';
import { ScheduledRunsCard } from '@/components/ScheduledRunsCard';
import { FirmExceptions } from './FirmExceptions';
import { OverviewPanel } from './OverviewPanel';
import { TaskQueue } from './TaskQueue';

/**
 * Managers: the GPR work that needs a decision, the same list for all of
 * them, the figures by service and month (components/management), and the
 * overview of all services. Nothing here creates a task or
 * moves one to the person looking.
 */
export function ManagementPanel({ ctx }: { ctx: QueueContext }) {
  const list = useQuery({
    queryKey: ['staff-home', 'interventions'],
    queryFn: getInterventions,
    refetchInterval: 60_000,
  });
  const firmLines = list.data?.firm?.lines.length ?? 0;
  return (
    <div className="space-y-8">
      <section>
        <h2 className="text-base font-semibold text-gray-900">
          Needs a manager
          {list.data ? ` (${list.data.tasks.length + firmLines})` : ''}
        </h2>
        <p className="mb-3 text-sm text-gray-500">
          Urgent tasks, formal deadlines that passed or end by the next working
          day, overdue work that was escalated, tasks nobody has or covers, and
          what is late at the law firm.
        </p>
        {list.isLoading ? (
          <Spinner />
        ) : list.data ? (
          <>
            {list.data.firm && <FirmExceptions data={list.data.firm} />}
            <TaskQueue
              tasks={list.data.tasks}
              ctx={ctx}
              empty={
                firmLines || list.data.firm?.failed
                  ? 'No task needs a manager now.'
                  : 'Nothing needs a manager now.'
              }
            />
          </>
        ) : (
          <ErrorText error={list.error} fallback="Could not load the list" />
        )}
      </section>
      <ManagementDashboard />
      <section>
        <h2 className="mb-3 text-base font-semibold text-gray-900">
          All services
        </h2>
        <OverviewPanel />
      </section>
      <ScheduledRunsCard />
    </div>
  );
}
