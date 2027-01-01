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
  setOlderMails,
  type MoveCheck,
  type MoveLine,
} from '@/lib/move-check-api';
import {
  MAILS_DROPPED,
  MAILS_KEPT,
  byKind,
  canOpenTasks,
  confirmMails,
  confirmTasks,
  lineText,
  mailsState,
  momentMissing,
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
                onClick={() =>
                  window.confirm(confirmTasks(lines)) && open.mutate()
                }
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
          {momentMissing(q.data) && (
            <p role="alert" className="mb-4 text-sm text-red-700">
              {momentMissing(q.data)}
            </p>
          )}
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
                {k.kind === 'payouts' && <OlderMails check={q.data} />}
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Lets the daily run write to clients about older payouts, or stops it. */
function OlderMails({ check }: { check: MoveCheck }) {
  const queryClient = useQueryClient();
  const { sending, seen, nextRun } = check.mails;
  const change = useMutation({
    mutationFn: setOlderMails,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: MOVE_CHECK_KEY }),
  });
  return (
    <div className="mt-3 rounded-lg border border-gray-200 bg-white p-4">
      <p className="text-sm text-gray-800">{mailsState(check)}</p>
      {!sending && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-gray-500">
          <li>{MAILS_KEPT}</li>
          <li>{MAILS_DROPPED}</li>
        </ul>
      )}
      <Button
        className="mt-3"
        disabled={change.isPending}
        onClick={() =>
          sending
            ? change.mutate({ send: false })
            : window.confirm(confirmMails(check, formatDate(nextRun, true))) &&
              change.mutate({ send: true, seen })
        }
      >
        {sending ? 'Put them on hold again' : 'Let them go out'}
      </Button>
      {change.isError && (
        <div className="mt-2">
          <ErrorText error={change.error} fallback="Could not save it" />
        </div>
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
