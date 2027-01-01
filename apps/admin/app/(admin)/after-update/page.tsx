'use client';

import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ManagerOnlyPage } from '@/components/ManagerOnly';
import {
  Button,
  ErrorText,
  PageHeader,
  Spinner,
  StatusDot,
  formatDate,
} from '@/components/ui';
import {
  MOVE_CHECK_KEY,
  getMoveCheck,
  openOlderTasks,
  type MoveLine,
} from '@/lib/move-check-api';
import {
  CONFIRM_TASKS,
  byKind,
  canOpenTasks,
  lineText,
  moveSummary,
  needsPerson,
  tasksResult,
} from '@/lib/move-check-rules';

/** What was under way when the platform was updated. Changes nothing. */
export default function AfterUpdatePage() {
  return (
    <ManagerOnlyPage
      capability="settings.edit"
      title="After the update"
      message="Only managers can open this check"
    >
      <AfterUpdate />
    </ManagerOnlyPage>
  );
}

function AfterUpdate() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: MOVE_CHECK_KEY, queryFn: getMoveCheck });
  const open = useMutation({
    mutationFn: openOlderTasks,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: MOVE_CHECK_KEY }),
  });
  const lines = q.data?.lines ?? [];
  return (
    <div>
      <PageHeader
        title="After the update"
        subtitle="Everything that was under way, and what a person has to look at. Opening this page changes nothing."
        back={{ href: '/settings', label: 'Settings' }}
        actions={
          <>
            <Button onClick={() => q.refetch()} disabled={q.isFetching}>
              Check again
            </Button>
            {canOpenTasks(lines) && (
              <Button
                variant="primary"
                disabled={open.isPending}
                onClick={() => window.confirm(CONFIRM_TASKS) && open.mutate()}
              >
                Open staff tasks for older work
              </Button>
            )}
          </>
        }
      />
      {open.data && (
        <p role="status" className="mb-4 text-sm text-gray-800">
          {tasksResult(open.data)}
        </p>
      )}
      {open.isError && (
        <div className="mb-4">
          <ErrorText
            error={open.error}
            fallback="Not all tasks could be opened"
          />
        </div>
      )}
      {q.isLoading ? (
        <Spinner full />
      ) : !q.data ? (
        <ErrorText error={q.error} fallback="Could not load the check" />
      ) : (
        <>
          <p className="mb-4 text-sm text-gray-800">
            {q.data.updatedAt &&
              `Updated on ${formatDate(q.data.updatedAt, true)}. `}
            {moveSummary(lines)}
          </p>
          <div className="max-w-3xl space-y-6">
            {byKind(lines).map((k) => (
              <section key={k.kind}>
                <h2 className="text-sm font-semibold text-gray-900">
                  {k.label}
                </h2>
                <ul className="mt-2 divide-y divide-gray-100 border-t border-gray-200">
                  {k.lines.map((line) => (
                    <Line key={line.key} line={line} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Line({ line }: { line: MoveLine }) {
  const { label, hint } = lineText(line);
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="text-sm text-gray-900">{label}</p>
        <StatusDot tone={needsPerson(line) ? 'wait' : 'neutral'}>
          {line.count}
        </StatusDot>
      </div>
      {line.count > 0 && <p className="text-xs text-gray-500">{hint}</p>}
      {line.items.length > 0 && (
        <details className="mt-1" open={needsPerson(line) && line.count <= 10}>
          <summary className="cursor-pointer text-xs text-blue-600">
            Show
          </summary>
          <ul className="mt-1 space-y-1 text-sm">
            {line.items.map((item, i) => (
              <li key={i} className="text-gray-800">
                {item.claimId ? (
                  <Link
                    href={`/claims/${item.claimId}`}
                    className="text-blue-600 underline"
                  >
                    {item.name}
                  </Link>
                ) : (
                  item.name
                )}
                {item.detail && (
                  <span className="text-gray-500"> · {item.detail}</span>
                )}
              </li>
            ))}
          </ul>
          {line.count > line.items.length && (
            <p className="mt-1 text-xs text-gray-500">
              The first {line.items.length} are shown.
            </p>
          )}
        </details>
      )}
    </li>
  );
}
