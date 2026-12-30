'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import {
  MANUAL_TASK_TYPES,
  changeTask,
  createTask,
  getClaimTasks,
  getTaskAssignees,
  getTaskHistory,
  type ManualTaskType,
  type StaffTask,
  type StaffTaskHistoryEntry,
  type StaffTaskPriority,
  type TaskChange,
  type TaskPerson,
} from '@/lib/staff-tasks-api';
import {
  Button,
  ErrorText,
  Field,
  Pill,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const nameOf = (p: TaskPerson | null) => (p ? (p.name ?? p.email) : null);
const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

const STATUS = {
  open: ['wait', 'Open'],
  done: ['good', 'Done'],
  cancelled: ['neutral', 'Cancelled'],
} as const;

/**
 * Claim page: the staff tasks of this claim, each with its owner, due date
 * and history. Staff add calls, client updates and other work here. Tasks
 * the platform created close when the work itself is done.
 */
export function StaffTasksCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const tasks = useQuery({
    queryKey: ['staff-tasks', 'claim', claimId],
    queryFn: () => getClaimTasks(claimId),
  });
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });

  const all = tasks.data?.tasks ?? [];
  const open = all.filter((t) => t.status === 'open');
  const closed = all.filter((t) => t.status !== 'open');

  return wrap(
    <div className="space-y-3">
      {adding && (
        <NewTaskForm
          claimId={claimId}
          onClose={() => setAdding(false)}
          onCreated={() => {
            setAdding(false);
            refresh();
          }}
        />
      )}
      {tasks.isLoading ? (
        <Spinner />
      ) : tasks.isError ? (
        <ErrorText error={tasks.error} fallback="Could not load the tasks" />
      ) : (
        <>
          {open.length ? (
            <ul className="divide-y divide-gray-100">
              {open.map((t) => (
                <TaskRow key={t.id} task={t} onChanged={refresh} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-gray-500">No open tasks.</p>
          )}
          {closed.length > 0 && (
            <div>
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={showClosed}
                onClick={() => setShowClosed((v) => !v)}
              >
                {showClosed ? 'Hide' : 'Show'} closed tasks ({closed.length})
              </Button>
              {showClosed && (
                <ul className="mt-1 divide-y divide-gray-100">
                  {closed.map((t) => (
                    <TaskRow key={t.id} task={t} onChanged={refresh} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </div>,
    !adding && (
      <Button size="sm" onClick={() => setAdding(true)}>
        <Plus className="h-3.5 w-3.5" />
        Add task
      </Button>
    )
  );
}

function OwnerSelect({
  id,
  type,
  value,
  onChange,
}: {
  id: string;
  type: string;
  value: string;
  onChange: (id: string) => void;
}) {
  const people = useQuery({
    queryKey: ['staff-task-assignees', type],
    queryFn: () => getTaskAssignees(type),
  });
  return (
    <>
      <select
        id={id}
        className={inputClass}
        value={value}
        disabled={!people.data}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Unassigned</option>
        {people.data?.map((p) => (
          <option key={p.id} value={p.id}>
            {nameOf(p)}
          </option>
        ))}
      </select>
      {people.isError && (
        <ErrorText error={people.error} fallback="Could not load the staff" />
      )}
    </>
  );
}

function NewTaskForm({
  claimId,
  onClose,
  onCreated,
}: {
  claimId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  // One id per opened form: a second click cannot create a second task.
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    type: 'pension_office_call' as ManualTaskType,
    title: '',
    detail: '',
    ownerId: '',
    dueDate: '',
    priority: 'normal' as StaffTaskPriority,
  });
  const set = (patch: Partial<typeof form>) =>
    setForm((f) => ({ ...f, ...patch }));
  const save = useMutation({
    mutationFn: () =>
      createTask({
        ...form,
        claimId,
        title: form.title.trim(),
        detail: form.detail.trim() || null,
        ownerId: form.ownerId || null,
        requestId,
      }),
    onSuccess: onCreated,
  });
  return (
    <form
      className="space-y-3 rounded-md border border-gray-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Kind of task" htmlFor="new-task-type">
          <select
            id="new-task-type"
            className={inputClass}
            value={form.type}
            // Not everyone can own every kind: choose the owner again.
            onChange={(e) =>
              set({ type: e.target.value as ManualTaskType, ownerId: '' })
            }
          >
            {Object.entries(MANUAL_TASK_TYPES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Owner" htmlFor="new-task-owner">
          <OwnerSelect
            id="new-task-owner"
            type={form.type}
            value={form.ownerId}
            onChange={(ownerId) => set({ ownerId })}
          />
        </Field>
        <Field label="Due" htmlFor="new-task-due">
          <input
            id="new-task-due"
            type="date"
            required
            min={todayBerlin()}
            className={inputClass}
            value={form.dueDate}
            onChange={(e) => set({ dueDate: e.target.value })}
          />
        </Field>
        <Field label="Priority" htmlFor="new-task-priority">
          <select
            id="new-task-priority"
            className={inputClass}
            value={form.priority}
            onChange={(e) =>
              set({ priority: e.target.value as StaffTaskPriority })
            }
          >
            <option value="normal">Normal</option>
            <option value="urgent">Urgent</option>
          </select>
        </Field>
      </div>
      <Field label="What has to be done" htmlFor="new-task-title">
        <input
          id="new-task-title"
          required
          maxLength={200}
          className={inputClass}
          value={form.title}
          onChange={(e) => set({ title: e.target.value })}
        />
      </Field>
      <Field label="Details (optional)" htmlFor="new-task-detail">
        <textarea
          id="new-task-detail"
          rows={2}
          maxLength={5000}
          className={inputClass}
          value={form.detail}
          onChange={(e) => set({ detail: e.target.value })}
        />
      </Field>
      <div className="flex gap-2">
        <Button variant="primary" type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Create task'}
        </Button>
        <Button variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not create the task" />
      )}
    </form>
  );
}

type Panel = TaskChange['action'] | 'history';

function TaskRow({
  task,
  onChanged,
}: {
  task: StaffTask;
  onChanged: () => void;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const toggle = (next: Panel) => setPanel((p) => (p === next ? null : next));
  const isOpen = task.status === 'open';
  const [tone, label] = STATUS[task.status];
  const button = (next: Panel, text: string) => (
    <Button
      size="sm"
      variant="ghost"
      aria-expanded={panel === next}
      onClick={() => toggle(next)}
    >
      {text}
    </Button>
  );
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm font-medium text-gray-900">
            {task.title}{' '}
            {task.priority === 'urgent' && isOpen && (
              <Pill tone="bad">Urgent</Pill>
            )}
          </p>
          <p className="text-xs text-gray-500">
            {task.typeLabel !== task.title ? `${task.typeLabel} · ` : ''}
            {task.owner ? `Owner: ${nameOf(task.owner)}` : 'Unassigned'}
            {task.hardDeadline
              ? ` · Formal deadline ${formatDate(task.hardDeadline)}`
              : ''}
          </p>
        </div>
        {isOpen ? (
          <StatusDot tone={task.overdue ? 'bad' : tone}>
            {task.overdue ? 'Overdue since' : 'Open, due'}{' '}
            {formatDate(task.dueDate)}
          </StatusDot>
        ) : (
          <StatusDot tone={tone}>
            {label} {formatDate(task.closedAt)}
          </StatusDot>
        )}
      </div>
      {task.detail && (
        <p className="mt-1 whitespace-pre-wrap text-sm text-gray-700">
          {task.detail}
        </p>
      )}
      {!isOpen && task.closeReason && (
        <p className="mt-1 text-sm text-gray-700">
          {task.closeReason}
          {task.closedBy ? ` (${nameOf(task.closedBy)})` : ''}
        </p>
      )}
      {isOpen && task.source && (
        <p className="mt-1 text-xs text-gray-500">
          Closes by itself when the work is done.
        </p>
      )}
      <div className="-ml-2.5 mt-1 flex flex-wrap gap-1">
        {task.allowed.assign && button('assign', 'Change owner')}
        {task.allowed.change && button('due-date', 'Change due date')}
        {task.allowed.close && button('close', 'Close')}
        {task.allowed.reopen && button('reopen', 'Reopen')}
        {button('history', 'History')}
      </div>
      {panel === 'history' ? (
        <TaskHistory taskId={task.id} />
      ) : (
        panel && (
          <ChangeForm
            key={panel}
            task={task}
            action={panel}
            onClose={() => setPanel(null)}
            onChanged={() => {
              setPanel(null);
              onChanged();
            }}
          />
        )
      )}
    </li>
  );
}

const TEXT_LABEL: Record<TaskChange['action'], string> = {
  assign: 'Reason',
  'due-date': 'Reason',
  close: 'Result',
  reopen: 'Reason',
};

function ChangeForm({
  task,
  action,
  onClose,
  onChanged,
}: {
  task: StaffTask;
  action: TaskChange['action'];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [ownerId, setOwnerId] = useState(task.owner?.id ?? '');
  const [dueDate, setDueDate] = useState(task.dueDate);
  const [outcome, setOutcome] = useState<'done' | 'cancelled'>('done');
  const [text, setText] = useState('');
  const id = (field: string) => `task-${task.id}-${field}`;
  const textRequired = action !== 'assign' || !!task.owner;

  const change = (): TaskChange => {
    const reason = text.trim();
    switch (action) {
      case 'assign':
        return {
          action,
          ownerId: ownerId || null,
          reason: reason || null,
          expectedOwnerId: task.owner?.id ?? null,
        };
      case 'due-date':
        return { action, dueDate, reason };
      case 'close':
        return { action, note: reason, outcome };
      case 'reopen':
        return { action, reason };
    }
  };
  const save = useMutation({
    mutationFn: () => changeTask(task.id, change()),
    onSuccess: onChanged,
  });
  return (
    <form
      className="mt-2 space-y-3 rounded-md border border-gray-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {action === 'assign' && (
          <Field label="Owner" htmlFor={id('owner')}>
            <OwnerSelect
              id={id('owner')}
              type={task.type}
              value={ownerId}
              onChange={setOwnerId}
            />
          </Field>
        )}
        {action === 'due-date' && (
          <Field label="New due date" htmlFor={id('due')}>
            <input
              id={id('due')}
              type="date"
              required
              min={todayBerlin()}
              className={inputClass}
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </Field>
        )}
        {action === 'close' && (
          <Field label="Close as" htmlFor={id('outcome')}>
            <select
              id={id('outcome')}
              className={inputClass}
              value={outcome}
              onChange={(e) =>
                setOutcome(e.target.value as 'done' | 'cancelled')
              }
            >
              <option value="done">Done</option>
              <option value="cancelled">Not needed any more</option>
            </select>
          </Field>
        )}
        <Field
          label={
            textRequired
              ? TEXT_LABEL[action]
              : `${TEXT_LABEL[action]} (optional)`
          }
          htmlFor={id('text')}
        >
          <input
            id={id('text')}
            required={textRequired}
            maxLength={2000}
            className={inputClass}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the change" />
      )}
    </form>
  );
}

function describe(e: StaffTaskHistoryEntry): string {
  switch (e.action) {
    case 'created':
      return `Created, due ${formatDate(e.to)}`;
    case 'assigned':
      return `Assigned to ${e.to}`;
    case 'reassigned':
      return `Moved from ${e.from} to ${e.to}`;
    case 'unassigned':
      return `Taken from ${e.from}, now unassigned`;
    case 'due_date_changed':
      return `Due date moved from ${formatDate(e.from)} to ${formatDate(e.to)}`;
    case 'priority_changed':
      return `Priority changed to ${e.to}`;
    case 'claim_changed':
      return e.from ? 'Moved to another claim' : 'Filed to this claim';
    case 'closed':
      return e.to === 'cancelled' ? 'Closed, not needed any more' : 'Closed';
    case 'reopened':
      return 'Opened again';
  }
}

function TaskHistory({ taskId }: { taskId: string }) {
  const history = useQuery({
    queryKey: ['staff-tasks', 'history', taskId],
    queryFn: () => getTaskHistory(taskId),
  });
  if (history.isLoading) return <Spinner />;
  if (!history.data)
    return (
      <ErrorText error={history.error} fallback="Could not load the history" />
    );
  return (
    <ol className="mt-2 space-y-2 border-l border-gray-200 pl-3">
      {history.data.map((e) => (
        <li key={e.id} className="text-sm text-gray-800">
          {describe(e)}
          {e.reason ? `: ${e.reason}` : ''}
          <span className="block text-xs text-gray-500">
            {formatDate(e.createdAt, true)} · {nameOf(e.actor) ?? 'Platform'}
          </span>
        </li>
      ))}
    </ol>
  );
}
