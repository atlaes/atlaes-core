'use client';

import { useQuery } from '@tanstack/react-query';
import { getInterventions } from '@/lib/staff-home-api';
import type { QueueContext } from '@/lib/staff-home-rules';
import { ErrorText, Spinner } from '@/components/ui';
import { ScheduledRunsCard } from '@/components/ScheduledRunsCard';
import { LawFirmMonitorCard } from './LawFirmMonitorCard';
import { OverviewPanel } from './OverviewPanel';
import { TaskQueue } from './TaskQueue';

/**
 * Managers: the GPR work that needs a decision, the same list for all of
 * them, and the overview of all services. Nothing here creates a task or
 * moves one to the person looking.
 */
export function ManagementPanel({ ctx }: { ctx: QueueContext }) {
  const list = useQuery({
    queryKey: ['staff-home', 'interventions'],
    queryFn: getInterventions,
    refetchInterval: 60_000,
  });
  return (
    <div className="space-y-8">
      <section>
        <h2 className="text-base font-semibold text-gray-900">
          Needs a manager{list.data ? ` (${list.data.tasks.length})` : ''}
        </h2>
        <p className="mb-3 text-sm text-gray-500">
          Urgent tasks, formal deadlines that passed or end by the next working
          day, overdue work that was escalated, and tasks nobody has or covers.
        </p>
        {list.isLoading ? (
          <Spinner />
        ) : list.data ? (
          <TaskQueue
            tasks={list.data.tasks}
            ctx={ctx}
            empty="Nothing needs a manager now."
          />
        ) : (
          <ErrorText error={list.error} fallback="Could not load the list" />
        )}
      </section>
      <LawFirmMonitorCard />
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
