'use client';

import { useQuery } from '@tanstack/react-query';
import { getTeam, getTeamTasks, type QueueCounts } from '@/lib/staff-home-api';
import { GROUP_LABELS, type QueueContext } from '@/lib/staff-home-rules';
import { STAFF_ROLE_LABELS } from '@/lib/staff-api';
import {
  Button,
  ErrorText,
  Pill,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
} from '@/components/ui';
import { TaskQueue, personName } from './TaskQueue';

const COLUMNS = [
  { key: 'urgent', label: GROUP_LABELS.urgent },
  { key: 'overdue', label: GROUP_LABELS.overdue },
  { key: 'today', label: GROUP_LABELS.today },
  { key: 'current', label: 'Current' },
  { key: 'upcoming', label: GROUP_LABELS.upcoming },
] as const;

/**
 * Managers: open work per person. A name shows all of it below the table,
 * a count exactly those tasks. Looking changes nothing.
 */
export function TeamOverviewPanel({
  ctx,
  setCtx,
}: {
  ctx: QueueContext;
  setCtx: (next: QueueContext) => void;
}) {
  const team = useQuery({
    queryKey: ['staff-home', 'team'],
    queryFn: getTeam,
    refetchInterval: 60_000,
  });
  const tasks = useQuery({
    queryKey: ['staff-home', 'team-tasks', ctx.owner],
    queryFn: () => getTeamTasks(ctx.owner!),
    enabled: !!ctx.owner,
    refetchInterval: 60_000,
  });

  if (team.isLoading) return <Spinner />;
  if (!team.data)
    return <ErrorText error={team.error} fallback="Could not load the team" />;

  const { rows, unassigned, former, total } = team.data;
  const nameOf = (id: string | null) => {
    const row = rows.find((r) => r.person.id === id);
    return row ? personName(row.person) : 'nobody';
  };
  const lines: {
    owner: string;
    name: string;
    note?: React.ReactNode;
    counts: QueueCounts;
  }[] = [
    ...rows.map((r) => ({
      owner: r.person.id,
      name: personName(r.person),
      counts: r.counts,
      note: (
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-gray-500">
          {STAFF_ROLE_LABELS[r.person.role]}
          {r.cover > 0 && (
            <Pill tone="brand">
              {r.cover} of {r.counts.current + r.counts.upcoming} as cover
            </Pill>
          )}
          {r.absent && (
            <Pill tone="wait">
              Absent until {formatDate(r.absent.until)}, covered by{' '}
              {nameOf(r.absent.substituteId)}
            </Pill>
          )}
          {r.callCover && (
            <Pill tone="wait">Calls covered by {nameOf(r.callCover.byId)}</Pill>
          )}
        </span>
      ),
    })),
    { owner: 'unassigned', name: 'Unassigned', counts: unassigned },
    ...(former.current + former.upcoming > 0
      ? [{ owner: 'former', name: 'No longer on the staff', counts: former }]
      : []),
    { owner: 'all', name: 'Total', counts: total },
  ];
  const chosen = lines.find((l) => l.owner === ctx.owner);
  const select = (owner: string, group?: QueueContext['group']) =>
    setCtx({ tab: 'team', owner, group });
  const isChosen = (owner: string, group?: string) =>
    ctx.owner === owner && ctx.group === group;
  const cell = (on: boolean) =>
    `rounded px-1.5 py-0.5 hover:underline ${on ? 'bg-brand-light font-semibold text-brand-dark' : 'text-brand-dark'}`;

  return (
    <div className="space-y-6">
      <Table minWidth={640}>
        <TableHead>
          <Th>Staff member</Th>
          {COLUMNS.map((c) => (
            <Th key={c.key} align="right">
              {c.label}
            </Th>
          ))}
        </TableHead>
        <TableBody>
          {lines.map((l) => (
            <tr
              key={l.owner}
              className={l.owner === 'all' ? 'bg-gray-50 font-semibold' : ''}
            >
              <Td nowrap={false}>
                <button
                  type="button"
                  aria-pressed={isChosen(l.owner)}
                  className={cell(isChosen(l.owner))}
                  onClick={() => select(l.owner)}
                >
                  {l.name}
                </button>
                {l.note}
              </Td>
              {COLUMNS.map((c) => (
                <Td key={c.key} align="right">
                  {l.counts[c.key] === 0 ? (
                    <span className="px-1.5 text-gray-400">0</span>
                  ) : (
                    <button
                      type="button"
                      aria-label={`${l.name}, ${c.label}: ${l.counts[c.key]}`}
                      aria-pressed={isChosen(l.owner, c.key)}
                      className={cell(isChosen(l.owner, c.key))}
                      onClick={() => select(l.owner, c.key)}
                    >
                      {l.counts[c.key]}
                    </button>
                  )}
                </Td>
              ))}
            </tr>
          ))}
        </TableBody>
      </Table>
      <p className="text-xs text-gray-500">
        Current = urgent, overdue and due today together. GPR tasks only.
      </p>

      {ctx.owner && (
        <section>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold text-gray-900">
              {chosen?.name ?? 'Selected tasks'}:{' '}
              {ctx.group
                ? COLUMNS.find((c) => c.key === ctx.group)?.label
                : 'all open tasks'}
            </h2>
            <Button size="sm" onClick={() => setCtx({ tab: 'team' })}>
              Clear filter
            </Button>
          </div>
          {tasks.isLoading ? (
            <Spinner />
          ) : tasks.data ? (
            <TaskQueue
              key={`${ctx.owner}:${ctx.group}`}
              tasks={tasks.data.tasks}
              ctx={ctx}
              empty="No open tasks here."
            />
          ) : (
            <ErrorText
              error={tasks.error}
              fallback="Could not load the tasks"
            />
          )}
        </section>
      )}
    </div>
  );
}
