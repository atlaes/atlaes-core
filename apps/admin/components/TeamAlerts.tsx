'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { getTeamAlerts } from '@/lib/staff-alerts-api';
import { taskHref } from '@/lib/staff-home-rules';
import {
  Button,
  ErrorText,
  Pill,
  Spinner,
  StatusDot,
  formatDate,
} from '@/components/ui';

const MOST = 200;

/**
 * "Team alerts": staff tasks overdue too long, for the signed-in manager.
 * Loads its own data and shows nothing to anyone else, so it can be put on
 * any page. `limit`: how many before "Show all". `hideWhenEmpty`: nothing
 * at all while there are no alerts.
 */
export function TeamAlerts({
  limit = 5,
  hideWhenEmpty = false,
}: {
  limit?: number;
  hideWhenEmpty?: boolean;
}) {
  const manager = useCan()('tasks.manage');
  const [all, setAll] = useState(false);
  const shown = all ? MOST : limit;
  const alerts = useQuery({
    // Under 'staff-tasks': reloaded with every change of a task.
    queryKey: ['staff-tasks', 'team-alerts', shown],
    queryFn: () => getTeamAlerts(shown),
    enabled: manager,
    refetchInterval: 60_000,
  });
  if (!manager) return null;
  const { tasks = [], total = 0 } = alerts.data ?? {};
  if (hideWhenEmpty && !alerts.isError && !total) return null;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Team alerts{total ? ` (${total})` : ''}
      </h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Tasks that stayed overdue. Each is reported once and leaves this list
        when it is done or gets a new date.
      </p>
      {alerts.isLoading ? (
        <Spinner />
      ) : alerts.isError ? (
        <div className="mt-3">
          <ErrorText
            error={alerts.error}
            fallback="Could not load the alerts"
          />
        </div>
      ) : !tasks.length ? (
        <p className="mt-3 text-sm text-gray-500">No alerts.</p>
      ) : (
        <ul className="mt-2 divide-y divide-gray-100">
          {tasks.map((t) => {
            // To the section of the work; then on with one's own tasks.
            const href = taskHref(t, { tab: 'my_work' }, true);
            const title = [t.title, t.clientName, t.claim?.reference]
              .filter(Boolean)
              .join(' · ');
            return (
              <li
                key={t.id}
                className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900">
                    {href ? (
                      <Link
                        href={href}
                        className="text-brand-dark hover:underline"
                      >
                        {title}
                      </Link>
                    ) : (
                      title
                    )}{' '}
                    {t.priority === 'urgent' && <Pill tone="bad">Urgent</Pill>}
                  </p>
                  <p className="text-xs text-gray-500">
                    {t.owner
                      ? `Owner: ${t.owner.name ?? t.owner.email}`
                      : 'Unassigned'}
                    {t.cover ? ' (you cover)' : ''}
                    {t.uncovered ? ' (away, nobody covers)' : ''}
                    {t.hardDeadline
                      ? ` · Formal deadline ${formatDate(t.hardDeadline)}`
                      : ''}
                  </p>
                </div>
                <StatusDot tone="bad">
                  Was due {formatDate(t.dueDate)}
                </StatusDot>
              </li>
            );
          })}
        </ul>
      )}
      {!all && total > tasks.length && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => setAll(true)}
        >
          Show all {total}
        </Button>
      )}
      {all && total > tasks.length && tasks.length > 0 && (
        <p className="mt-2 text-xs text-gray-500">
          The {tasks.length} longest overdue of {total}.
        </p>
      )}
    </section>
  );
}
