'use client';

import { Fragment, useId, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { useAuth, useCan } from '@/contexts/AuthContext';
import { assignTasks, type QueueTask } from '@/lib/staff-home-api';
import {
  GROUPS,
  GROUP_LABELS,
  ageLabel,
  assignSummary,
  commonAssignees,
  filterQueue,
  reasonNeeded,
  taskHref,
  taskTarget,
  visibleQueue,
  type QueueContext,
} from '@/lib/staff-home-rules';
import {
  changeTask,
  getTaskAssignees,
  type TaskPerson,
} from '@/lib/staff-tasks-api';
import {
  Button,
  ErrorText,
  Field,
  Pill,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

export const personName = (p: TaskPerson | null) =>
  p ? (p.name ?? p.email) : 'Unassigned';

const REASON_LABELS = {
  urgent: 'Urgent',
  deadline: 'Formal deadline',
  escalated: 'Overdue, escalated',
  unassigned: 'Unassigned',
  uncovered: 'Owner away, nobody covers',
} as const;

const COLUMNS = 8;

/**
 * The open tasks of a list in their groups, with a direct link to the work
 * of each. Selected tasks can be given to someone. The order and the
 * groups come from the server.
 */
export function TaskQueue({
  tasks,
  ctx,
  onUpcoming,
  empty,
}: {
  tasks: QueueTask[];
  ctx: QueueContext;
  /** My Work: folds and unfolds Upcoming. */
  onUpcoming?: (open: boolean) => void;
  empty: string;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const caseStaff = useCan()('cases.work');
  const all = filterQueue(tasks, ctx);
  const visible = visibleQueue(tasks, ctx);
  const selectable = visible.filter((t) => t.allowed.assign);
  // A task that left the list is no longer selected.
  const chosen = selectable.filter((t) => selected.includes(t.id));

  const result = outcome && !chosen.length && <OutcomeNote {...outcome} />;

  if (!all.length)
    return (
      <div>
        {result}
        <p className="border-t border-gray-200 px-3 py-8 text-center text-sm text-gray-500">
          {empty}
        </p>
      </div>
    );

  return (
    <div>
      {result}
      {chosen.length > 0 && (
        <AssignPanel
          chosen={chosen}
          onClear={() => setSelected([])}
          onDone={(done) => {
            setOutcome(done);
            setSelected([]);
          }}
        />
      )}
      <Table minWidth={880}>
        <TableHead>
          <Th>
            {caseStaff && (
              <input
                type="checkbox"
                aria-label="Select all shown tasks"
                disabled={!selectable.length}
                checked={
                  !!selectable.length && chosen.length === selectable.length
                }
                onChange={(e) =>
                  setSelected(
                    e.target.checked ? selectable.map((t) => t.id) : []
                  )
                }
              />
            )}
          </Th>
          <Th>Client</Th>
          <Th>Task</Th>
          <Th>Task owner</Th>
          <Th>Due</Th>
          <Th>Age</Th>
          <Th>Formal deadline</Th>
          <Th />
        </TableHead>
        <TableBody>
          {GROUPS.map((group) => {
            const total = all.filter((t) => t.group === group).length;
            if (!total) return null;
            const rows = visible.filter((t) => t.group === group);
            const foldable = group === 'upcoming' && onUpcoming;
            return (
              <Fragment key={group}>
                <tr className="bg-gray-50">
                  <td colSpan={COLUMNS} className="px-3 py-2">
                    <span className="flex items-center gap-3">
                      <h3
                        className={`text-sm font-semibold ${
                          group === 'urgent' || group === 'overdue'
                            ? 'text-red-800'
                            : 'text-gray-900'
                        }`}
                      >
                        {GROUP_LABELS[group]} ({total})
                      </h3>
                      {foldable && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={!!ctx.upcoming}
                          onClick={() => foldable(!ctx.upcoming)}
                        >
                          {ctx.upcoming ? 'Hide' : 'Show all'}
                        </Button>
                      )}
                      {foldable && !ctx.upcoming && rows.length > 0 && (
                        <span className="text-xs text-gray-500">
                          Shown: reviews you can already do ({rows.length})
                        </span>
                      )}
                    </span>
                  </td>
                </tr>
                {rows.map((t) => (
                  <Row
                    key={t.id}
                    task={t}
                    ctx={ctx}
                    caseStaff={caseStaff}
                    checked={selected.includes(t.id)}
                    onCheck={(on) =>
                      setSelected((ids) =>
                        on ? [...ids, t.id] : ids.filter((id) => id !== t.id)
                      )
                    }
                  />
                ))}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

type Outcome = ReturnType<typeof assignSummary>;

function OutcomeNote({ text, problems }: Outcome) {
  return (
    <div
      role="status"
      className="mb-3 rounded-md border border-gray-200 bg-white p-3 text-sm text-gray-800"
    >
      {text}
      {problems.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-red-700">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function useQueueRefresh() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ['staff-home'] });
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
  };
}

function Row({
  task: t,
  ctx,
  caseStaff,
  checked,
  onCheck,
}: {
  task: QueueTask;
  ctx: QueueContext;
  caseStaff: boolean;
  checked: boolean;
  onCheck: (on: boolean) => void;
}) {
  const refresh = useQueueRefresh();
  const raise = useMutation({
    mutationFn: () =>
      changeTask(t.id, {
        action: 'priority',
        priority: 'urgent',
        reason: null,
      }),
    onSuccess: refresh,
  });
  const href = taskHref(t, ctx, caseStaff);
  const client = t.clientName ?? 'No client yet';
  return (
    <tr id={`task-${t.id}`} className="scroll-mt-24 align-top">
      <Td>
        {t.allowed.assign && caseStaff && (
          <input
            type="checkbox"
            aria-label={`Select ${t.title}, ${client}`}
            checked={checked}
            onChange={(e) => onCheck(e.target.checked)}
          />
        )}
      </Td>
      <Td nowrap={false}>
        <span className="text-gray-900">{client}</span>
        <span className="block text-xs text-gray-500">
          {t.claim?.reference ?? t.claim?.id.slice(0, 8) ?? ''}
        </span>
      </Td>
      <Td nowrap={false}>
        <span className="flex flex-wrap items-center gap-1.5">
          {t.title}
          {t.isNew && <Pill tone="info">New</Pill>}
          {t.cover && <Pill tone="brand">You cover for {t.cover.forName}</Pill>}
          {t.coveredBy && <Pill tone="brand">{t.coveredBy} covers</Pill>}
          {t.uncovered && !t.reasons && (
            <Pill tone="wait">{REASON_LABELS.uncovered}</Pill>
          )}
          {t.reasons?.map((r) => (
            <Pill key={r} tone={r === 'unassigned' ? 'wait' : 'bad'}>
              {REASON_LABELS[r]}
            </Pill>
          ))}
        </span>
        {t.detail && (
          <span className="line-clamp-2 text-xs text-gray-500">{t.detail}</span>
        )}
        {raise.isError && (
          <ErrorText error={raise.error} fallback="Could not save" />
        )}
      </Td>
      <Td nowrap={false}>{personName(t.owner)}</Td>
      <Td className={t.overdue ? 'text-red-700' : ''}>
        {formatDate(t.dueDate)}
        {t.overdue && <span className="block text-xs">Overdue</span>}
      </Td>
      <Td>{ageLabel(t.ageDays)}</Td>
      <Td>{formatDate(t.hardDeadline)}</Td>
      <Td align="right">
        <span className="flex flex-col items-end gap-1">
          {href && (
            <Link
              href={href}
              className="font-medium text-brand-dark hover:underline"
            >
              {taskTarget(t, caseStaff)?.label}
            </Link>
          )}
          {t.allowed.raise && (
            <Button
              size="sm"
              variant="ghost"
              disabled={raise.isPending}
              onClick={() => raise.mutate()}
            >
              Mark as urgent
            </Button>
          )}
        </span>
      </Td>
    </tr>
  );
}

/** "Assign to me" and "Reassign selected"; dates and priority stay. */
function AssignPanel({
  chosen,
  onClear,
  onDone,
}: {
  chosen: QueueTask[];
  onClear: () => void;
  onDone: (outcome: Outcome) => void;
}) {
  const { user } = useAuth();
  const refresh = useQueueRefresh();
  // My Work can show two lists at once.
  const fieldId = useId();
  const [ownerId, setOwnerId] = useState('');
  const [reason, setReason] = useState('');
  const types = Array.from(new Set(chosen.map((t) => t.type)));
  const lists = useQueries({
    queries: types.map((type) => ({
      queryKey: ['staff-task-assignees', type],
      queryFn: () => getTaskAssignees(type),
    })),
  });
  const people = lists.every((l) => l.data)
    ? commonAssignees(lists.map((l) => l.data!))
    : [];
  // Another selection can rule out the person chosen before.
  const target = people.some((p) => p.id === ownerId) ? ownerId : '';
  const failed = lists.find((l) => l.isError);
  const save = useMutation({
    mutationFn: (input: { to: string; tasks: QueueTask[] }) =>
      assignTasks({
        ownerId: input.to,
        reason: reason.trim() || null,
        tasks: input.tasks.map((t) => ({
          id: t.id,
          expectedOwnerId: t.owner?.id ?? null,
        })),
      }),
    onSuccess: (result, { tasks }) => {
      refresh();
      onDone(
        assignSummary(result, (id) => {
          const t = tasks.find((x) => x.id === id);
          return t ? `${t.title}, ${t.clientName ?? 'no client'}` : id;
        })
      );
    },
  });
  const me = user?.id ?? '';
  const blocked = (to: string) =>
    !to || save.isPending || (reasonNeeded(chosen, to) && !reason.trim());

  return (
    <div className="mb-3 space-y-3 rounded-md border border-gray-200 bg-white p-3">
      <p className="text-sm font-medium text-gray-900">
        {chosen.length} selected
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="New owner" htmlFor={`${fieldId}-owner`}>
          <select
            id={`${fieldId}-owner`}
            className={inputClass}
            value={target}
            onChange={(e) => setOwnerId(e.target.value)}
          >
            <option value="">Choose a person</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {personName(p)}
                {p.absent ? ` (away until ${formatDate(p.absent.until)})` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Reason"
          htmlFor={`${fieldId}-reason`}
          hint="Required when a task already has another owner."
        >
          <input
            id={`${fieldId}-reason`}
            maxLength={2000}
            className={inputClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={blocked(me)}
          onClick={() => save.mutate({ to: me, tasks: chosen })}
        >
          Assign to me
        </Button>
        <Button
          disabled={blocked(target)}
          onClick={() => save.mutate({ to: target, tasks: chosen })}
        >
          {save.isPending ? 'Saving…' : 'Reassign selected'}
        </Button>
        <Button variant="ghost" onClick={onClear}>
          Clear selection
        </Button>
      </div>
      {failed && (
        <ErrorText error={failed.error} fallback="Could not load the staff" />
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the change" />
      )}
    </div>
  );
}
