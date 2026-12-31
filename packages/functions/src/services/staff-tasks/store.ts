/**
 * Writes behind the staff tasks that both people (./index.ts) and events
 * (./sources.ts) use. Every change of a task leaves a history row in the
 * same transaction.
 */

import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  staffTaskEvents,
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import {
  STAFF_TASK_TYPES,
  mayOwn,
  taskDayOnOrBefore,
  taskDueDate,
  type StaffTaskAction,
  type StaffTaskPriority,
  type StaffTaskSource,
  type StaffTaskStatus,
  type StaffTaskType,
} from '../../utils/staff-tasks';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffRolesService } from '../staff-roles';

/** `db` or a transaction. */
export type Executor = Pick<
  typeof db,
  'select' | 'selectDistinct' | 'insert' | 'update' | 'delete' | 'transaction'
>;

export interface TaskEvent {
  action: StaffTaskAction;
  from?: string | null;
  to?: string | null;
  reason?: string | null;
}

export async function addEvents(
  tx: Executor,
  taskId: string,
  actorId: string | null,
  events: TaskEvent[],
  /** Set when the task itself was created: both share one time. */
  at: Date = new Date()
): Promise<void> {
  if (!events.length) return;
  await tx.insert(staffTaskEvents).values(
    events.map((e, i) => ({
      taskId,
      actorId,
      action: e.action,
      fromValue: e.from ?? null,
      toValue: e.to ?? null,
      reason: e.reason ?? null,
      // Rows of one change keep their order.
      createdAt: new Date(at.getTime() + i),
    }))
  );
}

/** Locked for the rest of the transaction. */
export async function lockTask(
  tx: Executor,
  taskId: string
): Promise<StaffTaskRow | null> {
  const [row] = await tx
    .select()
    .from(staffTasks)
    .where(eq(staffTasks.id, taskId))
    .for('update')
    .limit(1);
  return row ?? null;
}

export interface NewTask {
  claimId: string | null;
  type: StaffTaskType;
  title: string;
  detail?: string | null;
  priority?: StaffTaskPriority;
  sourceUrgent?: boolean;
  escalatedAt?: Date | null;
  ownerId: string | null;
  dueDate: IsoDate;
  hardDeadline?: IsoDate | null;
  receivedAt?: Date;
  source?: { type: StaffTaskSource; id: string } | null;
  dedupeKey?: string | null;
  createdBy: string | null;
  rule?: string | null;
}

/** Null when a task with this dedupe key exists already. */
export async function insertTask(
  tx: Executor,
  t: NewTask
): Promise<StaffTaskRow | null> {
  const now = new Date();
  const [row] = await tx
    .insert(staffTasks)
    .values({
      claimId: t.claimId,
      type: t.type,
      title: t.title.slice(0, 200),
      detail: t.detail ?? null,
      priority: t.priority ?? 'normal',
      sourceUrgent: t.sourceUrgent ?? false,
      escalatedAt: t.escalatedAt ?? null,
      ownerId: t.ownerId,
      dueDate: t.dueDate,
      hardDeadline: t.hardDeadline ?? null,
      receivedAt: t.receivedAt ?? now,
      sourceType: t.source?.type ?? null,
      sourceId: t.source?.id ?? null,
      dedupeKey: t.dedupeKey ?? null,
      createdBy: t.createdBy,
      createdByRule: t.rule ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: staffTasks.dedupeKey })
    .returning();
  if (!row) return null;
  await addEvents(
    tx,
    row.id,
    t.createdBy,
    [
      { action: 'created', to: t.dueDate },
      ...(t.ownerId ? [{ action: 'assigned' as const, to: t.ownerId }] : []),
    ],
    now
  );
  return row;
}

export async function setClosed(
  tx: Executor,
  task: StaffTaskRow,
  status: Exclude<StaffTaskStatus, 'open'>,
  actorId: string | null,
  reason: string
): Promise<void> {
  const now = new Date();
  await tx
    .update(staffTasks)
    .set({
      status,
      closedAt: now,
      closedBy: actorId,
      closeReason: reason,
      updatedAt: now,
    })
    .where(eq(staffTasks.id, task.id));
  await addEvents(tx, task.id, actorId, [
    { action: 'closed', from: task.status, to: status, reason },
  ]);
}

/** Assignment never adds rights: an owner who lost them lets go. */
async function releaseOwner(
  tx: Executor,
  task: StaffTaskRow,
  actorId: string | null
): Promise<boolean> {
  if (!task.ownerId || (await eligibleOwner(tx, task.type, task.ownerId)))
    return false;
  await tx
    .update(staffTasks)
    .set({ ownerId: null, updatedAt: new Date() })
    .where(eq(staffTasks.id, task.id));
  await addEvents(tx, task.id, actorId, [
    {
      action: 'unassigned',
      from: task.ownerId,
      reason: 'The role of the owner no longer covers this kind of task',
    },
  ]);
  return true;
}

/** Open tasks of this person (default: of everyone) they may not own. */
export async function releaseOwners(
  tx: Executor,
  actorId: string | null,
  userId?: string
): Promise<number> {
  const rows: StaffTaskRow[] = await tx
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        userId ? eq(staffTasks.ownerId, userId) : isNotNull(staffTasks.ownerId)
      )
    )
    .orderBy(staffTasks.id)
    .for('update');
  let released = 0;
  for (const row of rows)
    if (await releaseOwner(tx, row, actorId)) released += 1;
  return released;
}

export async function setReopened(
  tx: Executor,
  task: StaffTaskRow,
  actorId: string | null,
  reason: string | null,
  /** New work on the same record gets a new clock. */
  fresh?: { dueDate: IsoDate; receivedAt: Date }
): Promise<void> {
  await tx
    .update(staffTasks)
    .set({
      status: 'open',
      closedAt: null,
      closedBy: null,
      closeReason: null,
      overdueAlertedAt: null,
      updatedAt: new Date(),
      ...(fresh ?? {}),
    })
    .where(eq(staffTasks.id, task.id));
  await addEvents(tx, task.id, actorId, [
    { action: 'reopened', from: task.status, to: 'open', reason },
    ...(fresh && fresh.dueDate !== task.dueDate
      ? [
          {
            action: 'due_date_changed' as const,
            from: task.dueDate,
            to: fresh.dueDate,
          },
        ]
      : []),
  ]);
  await releaseOwner(tx, task, actorId);
}

/** The configured person when they can (still) do this work, else nobody. */
export async function eligibleOwner(
  tx: Executor,
  type: string,
  userId: string | null | undefined
): Promise<string | null> {
  if (!userId) return null;
  const role = await StaffRolesService.staffRole(userId, tx);
  return role && mayOwn(role, type) ? userId : null;
}

export interface SourceTask {
  type: StaffTaskType;
  dedupeKey: string;
  source: { type: StaffTaskSource; id: string };
  claimId: string | null;
  /** Without personal data; the lists add the client's name. */
  title?: string;
  detail?: string | null;
  priority?: StaffTaskPriority;
  sourceUrgent?: boolean;
  escalatedAt?: Date | null;
  receivedAt: Date;
  rule: string;
  /** Staff member behind the event; null for a client, the firm, the system. */
  actorId?: string | null;
  /** The task was closed before: open it again (default), with this clock. */
  onClosed?: 'new_clock' | 'old_clock' | 'leave';
  reopenReason?: string;
  /** Instead of the target: this day, or the next Berlin working day. */
  dueDate?: IsoDate;
  /** Exactly `dueDate`, whatever day it is: agreed with somebody. */
  exactDueDate?: boolean;
  /** Also moves a task that is open already to `dueDate`. */
  moveDueDate?: boolean;
  hardDeadline?: IsoDate | null;
  /** Due on the last working day up to `hardDeadline` at the latest. */
  notAfterDeadline?: boolean;
}

/**
 * The automatic task of one cause: created the first time, afterwards the
 * same record again. Safe to repeat and to run twice at the same time (the
 * dedupe key is unique; the second writer waits for the first).
 */
export async function openForSource(
  tx: Executor,
  t: SourceTask
): Promise<void> {
  const { owners, targets, closures } =
    await OpsSettingsService.forStaffTasks(tx);
  const title = t.title ?? STAFF_TASK_TYPES[t.type].label;
  const wanted = t.dueDate
    ? t.exactDueDate
      ? t.dueDate
      : taskDueDate(t.type, t.dueDate, closures, 0)
    : taskDueDate(
        t.type,
        todayBerlin(t.receivedAt),
        closures,
        (targets as Partial<Record<StaffTaskType, number>>)[t.type]
      );
  const dueDate =
    t.notAfterDeadline && t.hardDeadline && wanted > t.hardDeadline
      ? taskDayOnOrBefore(t.hardDeadline, closures)
      : wanted;
  const ownerId = await eligibleOwner(
    tx,
    t.type,
    (owners as Partial<Record<StaffTaskType, string | null>>)[t.type]
  );
  const created = await insertTask(tx, {
    claimId: t.claimId,
    type: t.type,
    title,
    detail: t.detail,
    priority: t.priority,
    sourceUrgent: t.sourceUrgent,
    escalatedAt: t.escalatedAt,
    ownerId,
    dueDate,
    hardDeadline: t.hardDeadline,
    receivedAt: t.receivedAt,
    source: t.source,
    dedupeKey: t.dedupeKey,
    createdBy: t.actorId ?? null,
    rule: t.rule,
  });
  if (created) return;
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, t.dedupeKey))
    .limit(1);
  const task = found ? await lockTask(tx, found.id) : null;
  if (!task) return;
  if (task.status !== 'open') {
    if (t.onClosed === 'leave') return;
    await setReopened(
      tx,
      task,
      t.actorId ?? null,
      t.reopenReason ?? null,
      t.onClosed === 'old_clock'
        ? undefined
        : { dueDate, receivedAt: t.receivedAt }
    );
  } else if (t.moveDueDate && task.dueDate !== dueDate) {
    await tx
      .update(staffTasks)
      .set({ dueDate, overdueAlertedAt: null, updatedAt: new Date() })
      .where(eq(staffTasks.id, task.id));
    await addEvents(tx, task.id, t.actorId ?? null, [
      { action: 'due_date_changed', from: task.dueDate, to: dueDate },
    ]);
  }
  await updateFacts(tx, task, t.actorId ?? null, {
    claimId: t.claimId,
    title,
    ...(t.detail !== undefined ? { detail: t.detail } : {}),
    // Never takes away a deadline staff set on the task.
    ...(t.hardDeadline ? { hardDeadline: t.hardDeadline } : {}),
  });
}

/** What the task is about changed; owner, dates and status stay. */
export async function updateFacts(
  tx: Executor,
  task: StaffTaskRow,
  actorId: string | null,
  facts: {
    claimId?: string | null;
    title?: string;
    detail?: string | null;
    priority?: StaffTaskPriority;
    escalatedAt?: Date | null;
    sourceUrgent?: boolean;
    hardDeadline?: IsoDate | null;
  },
  reason: string | null = null
): Promise<void> {
  const events: TaskEvent[] = [];
  if (facts.claimId !== undefined && facts.claimId !== task.claimId)
    events.push({
      action: 'claim_changed',
      from: task.claimId,
      to: facts.claimId,
      reason,
    });
  if (facts.priority && facts.priority !== task.priority)
    events.push({
      action: 'priority_changed',
      from: task.priority,
      to: facts.priority,
      reason,
    });
  if (
    facts.hardDeadline !== undefined &&
    facts.hardDeadline !== task.hardDeadline
  )
    events.push({
      action: 'hard_deadline_changed',
      from: task.hardDeadline,
      to: facts.hardDeadline,
      reason,
    });
  const textChanged =
    (facts.title !== undefined && facts.title !== task.title) ||
    (facts.detail !== undefined && facts.detail !== task.detail) ||
    (facts.escalatedAt !== undefined &&
      facts.escalatedAt?.getTime() !== task.escalatedAt?.getTime()) ||
    (facts.sourceUrgent !== undefined &&
      facts.sourceUrgent !== task.sourceUrgent);
  if (!events.length && !textChanged) return;
  await tx
    .update(staffTasks)
    .set({ ...facts, updatedAt: new Date() })
    .where(eq(staffTasks.id, task.id));
  await addEvents(tx, task.id, actorId, events);
}

/** Closes the open tasks among these; the rest stays as it is. */
export async function closeForSource(
  tx: Executor,
  where: { dedupeKeys: string[] } | { claimId: string; types: StaffTaskType[] },
  by: { actorId: string | null; reason: string },
  status: 'done' | 'cancelled' = 'done'
): Promise<number> {
  if ('dedupeKeys' in where && !where.dedupeKeys.length) return 0;
  const rows: StaffTaskRow[] = await tx
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        ...('dedupeKeys' in where
          ? [inArray(staffTasks.dedupeKey, where.dedupeKeys)]
          : [
              eq(staffTasks.claimId, where.claimId),
              inArray(staffTasks.type, where.types),
            ])
      )
    )
    .orderBy(staffTasks.id)
    .for('update');
  for (const row of rows)
    await setClosed(tx, row, status, by.actorId, by.reason);
  return rows.length;
}
