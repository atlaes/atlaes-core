/**
 * Staff tasks (handover v1.2 ch. 02 and 04): one record per piece of work,
 * with an owner, a due date and a history. Any number can be open on a
 * claim. This file is what people do with them; automatic tasks come from
 * ./sources.ts.
 *
 *  - Assigning never adds rights: the owner must hold the capability of
 *    the task type, checked when it is saved.
 *  - Taking a task from its owner and moving a due date need a reason.
 *  - An automatic task closes and reopens with the record behind it only.
 *  - The claim's communication owner, deadlines and promises are not
 *    touched by anything here.
 */

import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimsTable,
  resolveCaseType,
  type ClaimCaseType,
} from '../../drizzle/schema/claims';
import { leads } from '../../drizzle/schema/leads';
import { profiles, users } from '../../drizzle/schema/shared';
import {
  staffTaskEvents,
  staffTasks,
  type StaffTaskEventRow,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { can } from '../../utils/staff-roles';
import {
  STAFF_TASK_TYPE_KEYS,
  isManualTaskType,
  mayAssign,
  mayChange,
  mayOwn,
  maySee,
  type StaffTaskAction,
  type StaffTaskPriority,
  type StaffTaskStatus,
  type StaffTaskType,
  type TaskViewer,
} from '../../utils/staff-tasks';
import { claimCase } from '../client-updates/case-columns';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffRolesService } from '../staff-roles';
import { SOURCE_HINTS, StaffTaskSources, taskTypeLabel } from './sources';
import {
  addEvents,
  insertTask,
  lockTask,
  setClosed,
  setReopened,
  updateFacts,
  type Executor,
} from './store';

export { StaffTaskSources } from './sources';

export class StaffTaskError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409,
    readonly code?: string
  ) {
    super(message);
    this.name = 'StaffTaskError';
  }
}

export interface TaskPerson {
  id: string;
  name: string | null;
  email: string;
}

export interface StaffTaskView {
  id: string;
  type: string;
  typeLabel: string;
  title: string;
  detail: string | null;
  status: StaffTaskStatus;
  priority: StaffTaskPriority;
  owner: TaskPerson | null;
  dueDate: IsoDate;
  hardDeadline: IsoDate | null;
  overdue: boolean;
  receivedAt: string;
  escalatedAt: string | null;
  createdAt: string;
  createdBy: TaskPerson | null;
  /** The rule that created it; null when a person did. */
  createdByRule: string | null;
  source: { type: string; id: string } | null;
  closedAt: string | null;
  closedBy: TaskPerson | null;
  closeReason: string | null;
  claim: {
    id: string;
    reference: string | null;
    caseType: ClaimCaseType;
    /** Who writes to the client; not the owner of the task. */
    communicationOwner: string | null;
  } | null;
  clientName: string | null;
  /** What the viewer may do; the server checks again. */
  allowed: {
    change: boolean;
    assign: boolean;
    close: boolean;
    reopen: boolean;
  };
}

export interface StaffTaskHistoryEntry {
  id: string;
  action: StaffTaskAction;
  actor: TaskPerson | null;
  /** Owner changes: names. Otherwise the stored value. */
  from: string | null;
  to: string | null;
  reason: string | null;
  createdAt: string;
}

export interface StaffTaskFilters {
  claimId?: string;
  /** A staff user id, or 'unassigned'. */
  owner?: string;
  types?: StaffTaskType[];
  status?: StaffTaskStatus | 'closed' | 'all';
  /** Against today in Berlin. */
  due?: 'overdue' | 'today' | 'upcoming';
  dueFrom?: IsoDate;
  dueTo?: IsoDate;
  priority?: StaffTaskPriority;
  limit?: number;
  offset?: number;
}

const invalid = (message: string) => new StaffTaskError(message, 400);
const text = (v: string | null | undefined) => v?.trim() || null;

function futureDate(value: string, label: string): IsoDate {
  if (!isIsoDate(value)) throw invalid(`${label}: use YYYY-MM-DD`);
  if (value < todayBerlin()) throw invalid(`${label}: choose today or later`);
  return value;
}

async function people(
  ids: (string | null)[]
): Promise<Map<string, TaskPerson>> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (!wanted.length) return new Map();
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(inArray(users.id, wanted));
  return new Map(
    rows.map((r: (typeof rows)[number]) => [
      r.id,
      {
        id: r.id,
        email: r.email,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
      },
    ])
  );
}

const hidden = () => new StaffTaskError('Task not found', 404);

const notYours = () =>
  new StaffTaskError(
    'This task belongs to someone else. Only its owner, the person who created it or a manager can change it.',
    403,
    'role_forbidden'
  );

async function visible(
  tx: Executor,
  taskId: string,
  actor: TaskViewer
): Promise<StaffTaskRow> {
  const task = await lockTask(tx, taskId);
  if (!task || !maySee(actor, task)) throw hidden();
  return task;
}

/** The task, locked, when this person may change it. */
async function changeable(
  tx: Executor,
  taskId: string,
  actor: TaskViewer
): Promise<StaffTaskRow> {
  const task = await visible(tx, taskId, actor);
  if (!mayChange(actor, task)) throw notYours();
  return task;
}

const mustBeOpen = (task: StaffTaskRow) => {
  if (task.status !== 'open')
    throw new StaffTaskError('This task is already closed', 409, 'closed');
};

async function checkOwner(
  tx: Executor,
  type: string,
  ownerId: string
): Promise<void> {
  const role = await StaffRolesService.staffRole(ownerId, tx);
  if (!role) throw invalid('Choose someone from the staff list');
  if (!mayOwn(role, type))
    throw invalid('This person’s role does not cover this kind of task');
}

export class StaffTasksService {
  // -------------------------------------------------------------- reads

  /** Nearest due date first, then the oldest; closed ones newest first. */
  static async list(
    filters: StaffTaskFilters,
    viewer: TaskViewer
  ): Promise<{ tasks: StaffTaskView[]; total: number }> {
    const today = todayBerlin();
    const status = filters.status ?? 'open';
    const own = !can(viewer.role, 'cases.work');
    const where = and(
      // The caller: the calls assigned to them, nothing else.
      own ? eq(staffTasks.ownerId, viewer.id) : undefined,
      own
        ? inArray(
            staffTasks.type,
            STAFF_TASK_TYPE_KEYS.filter((t) => mayOwn(viewer.role, t))
          )
        : undefined,
      filters.claimId ? eq(staffTasks.claimId, filters.claimId) : undefined,
      filters.owner === 'unassigned'
        ? isNull(staffTasks.ownerId)
        : filters.owner
          ? eq(staffTasks.ownerId, filters.owner)
          : undefined,
      filters.types?.length
        ? inArray(staffTasks.type, filters.types)
        : undefined,
      status === 'all'
        ? undefined
        : status === 'closed'
          ? inArray(staffTasks.status, ['done', 'cancelled'])
          : eq(staffTasks.status, status),
      filters.priority ? eq(staffTasks.priority, filters.priority) : undefined,
      filters.due === 'overdue'
        ? lt(staffTasks.dueDate, today)
        : filters.due === 'today'
          ? eq(staffTasks.dueDate, today)
          : filters.due === 'upcoming'
            ? gt(staffTasks.dueDate, today)
            : undefined,
      filters.dueFrom ? gte(staffTasks.dueDate, filters.dueFrom) : undefined,
      filters.dueTo ? lte(staffTasks.dueDate, filters.dueTo) : undefined
    );
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const [count] = await db
      .select({ n: sql<number>`count(*)` })
      .from(staffTasks)
      .where(where);
    const order =
      status === 'open'
        ? [asc(staffTasks.dueDate), asc(staffTasks.createdAt)]
        : status === 'all'
          ? [
              sql`${staffTasks.status} <> 'open'`,
              sql`case when ${staffTasks.status} = 'open' then ${staffTasks.dueDate} end`,
              sql`${staffTasks.closedAt} desc nulls last`,
              asc(staffTasks.createdAt),
            ]
          : [desc(staffTasks.closedAt)];
    const rows = await db
      .select()
      .from(staffTasks)
      .where(where)
      .orderBy(...order, asc(staffTasks.id))
      .limit(limit)
      .offset(Math.max(filters.offset ?? 0, 0));
    return {
      tasks: await this.views(rows, viewer, today),
      total: Number(count?.n ?? 0),
    };
  }

  static async get(
    taskId: string,
    viewer: TaskViewer
  ): Promise<{ task: StaffTaskView; history: StaffTaskHistoryEntry[] }> {
    const [row] = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.id, taskId))
      .limit(1);
    if (!row || !maySee(viewer, row)) throw hidden();
    const [task] = await this.views([row], viewer, todayBerlin());
    const events: StaffTaskEventRow[] = await db
      .select()
      .from(staffTaskEvents)
      .where(eq(staffTaskEvents.taskId, taskId))
      .orderBy(asc(staffTaskEvents.createdAt));
    const isOwnerChange = (e: StaffTaskEventRow) =>
      ['assigned', 'reassigned', 'unassigned'].includes(e.action);
    const who = await people(
      events.flatMap((e) => [
        e.actorId,
        ...(isOwnerChange(e) ? [e.fromValue, e.toValue] : []),
      ])
    );
    const shown = (e: StaffTaskEventRow, v: string | null) => {
      if (!v || !isOwnerChange(e)) return v;
      const p = who.get(v);
      return p ? (p.name ?? p.email) : 'Former staff member';
    };
    return {
      task,
      history: events.map((e) => ({
        id: e.id,
        action: e.action as StaffTaskAction,
        actor: (e.actorId && who.get(e.actorId)) || null,
        from: shown(e, e.fromValue),
        to: shown(e, e.toValue),
        reason: e.reason,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  /** Who can own a task of this type. */
  static async assignees(type: StaffTaskType): Promise<TaskPerson[]> {
    const staff = await StaffRolesService.list();
    return staff
      .filter((s) => mayOwn(s.role, type))
      .map(({ id, name, email }) => ({ id, name, email }));
  }

  // ------------------------------------------------------------- writes

  /** A task a person creates. Several of one type on a claim are fine. */
  static async create(
    input: {
      claimId: string;
      type: StaffTaskType;
      title: string;
      detail?: string | null;
      ownerId?: string | null;
      dueDate: IsoDate;
      hardDeadline?: IsoDate | null;
      priority?: StaffTaskPriority;
      /** Sent again after a lost answer: the same task, not a second one. */
      requestId?: string | null;
    },
    actor: TaskViewer
  ): Promise<StaffTaskView> {
    if (!can(actor.role, 'cases.work'))
      throw new StaffTaskError(
        'Your role cannot create tasks. Please ask a case manager.',
        403,
        'role_forbidden'
      );
    if (!isManualTaskType(input.type))
      throw invalid('This kind of task is created by the platform only');
    const title = text(input.title);
    if (!title) throw invalid('Say what has to be done');
    const dueDate = futureDate(input.dueDate, 'Due date');
    if (input.hardDeadline && !isIsoDate(input.hardDeadline))
      throw invalid('Formal deadline: use YYYY-MM-DD');
    const dedupeKey = input.requestId
      ? `manual:${actor.id}:${input.requestId}`
      : null;
    const id = await db.transaction(async (tx: any) => {
      const [claim] = await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, input.claimId))
        .limit(1);
      if (!claim) throw new StaffTaskError('Claim not found', 404);
      if (input.ownerId) await checkOwner(tx, input.type, input.ownerId);
      const row = await insertTask(tx, {
        claimId: input.claimId,
        type: input.type,
        title,
        detail: text(input.detail),
        priority: input.priority,
        ownerId: input.ownerId ?? null,
        dueDate,
        hardDeadline: input.hardDeadline ?? null,
        dedupeKey,
        createdBy: actor.id,
      });
      if (row) return row.id;
      const [existing] = await tx
        .select({ id: staffTasks.id })
        .from(staffTasks)
        .where(eq(staffTasks.dedupeKey, dedupeKey!))
        .limit(1);
      return existing.id;
    });
    return (await this.get(id, actor)).task;
  }

  /**
   * Gives an open task to someone, takes it, or (null) makes it unassigned.
   * A reason is needed once somebody owns it. `expectedOwnerId`: whose task
   * it was on the screen; a change in between answers 409.
   */
  static async assign(
    taskId: string,
    input: {
      ownerId: string | null;
      reason?: string | null;
      expectedOwnerId?: string | null;
    },
    actor: TaskViewer
  ): Promise<StaffTaskView> {
    await db.transaction(async (tx: any) => {
      const task = await visible(tx, taskId, actor);
      mustBeOpen(task);
      if (
        input.expectedOwnerId !== undefined &&
        input.expectedOwnerId !== task.ownerId
      )
        throw new StaffTaskError(
          'Someone changed the owner in the meantime. Reload and check again.',
          409,
          'owner_changed'
        );
      if (!mayAssign(actor, task)) throw notYours();
      if (input.ownerId === task.ownerId) return;
      const reason = text(input.reason);
      if (task.ownerId && !reason)
        throw invalid('Give the reason for the change');
      if (input.ownerId) await checkOwner(tx, task.type, input.ownerId);
      await tx
        .update(staffTasks)
        .set({ ownerId: input.ownerId, updatedAt: new Date() })
        .where(eq(staffTasks.id, task.id));
      await addEvents(tx, task.id, actor.id, [
        {
          action: !input.ownerId
            ? 'unassigned'
            : task.ownerId
              ? 'reassigned'
              : 'assigned',
          from: task.ownerId,
          to: input.ownerId,
          reason,
        },
      ]);
    });
    return this.after(taskId, actor);
  }

  /** Moves the internal date. The formal deadline stays. */
  static async setDueDate(
    taskId: string,
    input: { dueDate: IsoDate; reason: string },
    actor: TaskViewer
  ): Promise<StaffTaskView> {
    const dueDate = futureDate(input.dueDate, 'Due date');
    const reason = text(input.reason);
    if (!reason) throw invalid('Give the reason for the new date');
    await db.transaction(async (tx: any) => {
      const task = await changeable(tx, taskId, actor);
      mustBeOpen(task);
      if (task.dueDate === dueDate) return;
      await tx
        .update(staffTasks)
        .set({ dueDate, updatedAt: new Date() })
        .where(eq(staffTasks.id, task.id));
      await addEvents(tx, task.id, actor.id, [
        { action: 'due_date_changed', from: task.dueDate, to: dueDate, reason },
      ]);
    });
    return this.after(taskId, actor);
  }

  static async setPriority(
    taskId: string,
    input: { priority: StaffTaskPriority; reason?: string | null },
    actor: TaskViewer
  ): Promise<StaffTaskView> {
    await db.transaction(async (tx: any) => {
      const task = await changeable(tx, taskId, actor);
      mustBeOpen(task);
      await updateFacts(
        tx,
        task,
        actor.id,
        { priority: input.priority },
        text(input.reason)
      );
    });
    return this.after(taskId, actor);
  }

  /** Only for tasks a person created; the others close with their record. */
  static async close(
    taskId: string,
    input: { note: string; outcome?: 'done' | 'cancelled' },
    actor: TaskViewer
  ): Promise<StaffTaskView> {
    const note = text(input.note);
    if (!note) throw invalid('Add a note on the result');
    // An automatic task may be settled already without anyone noticing.
    const [row] = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.id, taskId))
      .limit(1);
    if (row?.sourceType && maySee(actor, row))
      await StaffTaskSources.refresh(db, row);
    await db.transaction(async (tx: any) => {
      const task = await changeable(tx, taskId, actor);
      // Settled at its record by the check above: what was wanted.
      if (task.sourceType && task.status !== 'open' && row?.status === 'open')
        return;
      mustBeOpen(task);
      if (task.sourceType)
        throw new StaffTaskError(
          `This task follows the work itself. ${SOURCE_HINTS[task.sourceType] ?? ''}`.trim(),
          409,
          'closes_with_source'
        );
      await setClosed(tx, task, input.outcome ?? 'done', actor.id, note);
    });
    return this.after(taskId, actor);
  }

  static async reopen(
    taskId: string,
    input: { reason: string },
    actor: TaskViewer
  ): Promise<StaffTaskView> {
    const reason = text(input.reason);
    if (!reason) throw invalid('Give the reason for reopening');
    await db.transaction(async (tx: any) => {
      const task = await changeable(tx, taskId, actor);
      if (task.status === 'open')
        throw new StaffTaskError('This task is already open', 409, 'open');
      if (task.sourceType)
        throw new StaffTaskError(
          'This task opens again by itself when there is new work.',
          409,
          'closes_with_source'
        );
      await setReopened(tx, task, actor.id, reason);
    });
    return this.after(taskId, actor);
  }

  // ------------------------------------------------------------ helpers

  /** The changed task, also when the change took it out of one's sight. */
  private static async after(
    taskId: string,
    actor: TaskViewer
  ): Promise<StaffTaskView> {
    return (await this.get(taskId, actor)).task;
  }

  private static async views(
    rows: StaffTaskRow[],
    viewer: TaskViewer,
    today: IsoDate
  ): Promise<StaffTaskView[]> {
    const claimIds = [
      ...new Set(rows.flatMap((r) => (r.claimId ? [r.claimId] : []))),
    ];
    const leadIds = rows.flatMap((r) =>
      r.sourceType === 'lead' && r.sourceId ? [r.sourceId] : []
    );
    const [who, claimRows, leadRows] = await Promise.all([
      people(rows.flatMap((r) => [r.ownerId, r.createdBy, r.closedBy])),
      claimIds.length
        ? db
            .select({
              id: claimCase.id,
              firstName: claimCase.firstName,
              lastName: claimCase.lastName,
              caseType: claimCase.caseType,
              pensionType: claimCase.pensionType,
              applicationId: claimCase.applicationId,
              lawFirmRef: claimCase.lawFirmRef,
              communicationOwner: claimCase.communicationOwner,
            })
            .from(claimCase)
            .where(inArray(claimCase.id, claimIds))
        : [],
      leadIds.length
        ? db
            .select({
              id: leads.id,
              firstName: leads.firstName,
              lastName: leads.lastName,
            })
            .from(leads)
            .where(inArray(leads.id, leadIds))
        : [],
    ]);
    type Named = { firstName: string | null; lastName: string | null };
    const nameOf = (x: Named | undefined) =>
      [x?.firstName, x?.lastName].filter(Boolean).join(' ') || null;
    const claims = new Map(
      claimRows.map((c: (typeof claimRows)[number]) => [c.id, c])
    );
    const enquiries = new Map(
      leadRows.map((l: (typeof leadRows)[number]) => [l.id, l])
    );
    const person = (id: string | null) => (id && who.get(id)) || null;
    return rows.map((r) => {
      const c = r.claimId
        ? (claims.get(r.claimId) as (typeof claimRows)[number] | undefined)
        : undefined;
      const open = r.status === 'open';
      const change = mayChange(viewer, r);
      return {
        id: r.id,
        type: r.type,
        typeLabel: taskTypeLabel(r.type),
        title: r.title,
        detail: r.detail,
        status: r.status as StaffTaskStatus,
        priority: r.priority as StaffTaskPriority,
        owner: person(r.ownerId),
        dueDate: r.dueDate,
        hardDeadline: r.hardDeadline,
        overdue: open && r.dueDate < today,
        receivedAt: r.receivedAt.toISOString(),
        escalatedAt: r.escalatedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        createdBy: person(r.createdBy),
        createdByRule: r.createdByRule,
        source:
          r.sourceType && r.sourceId
            ? { type: r.sourceType, id: r.sourceId }
            : null,
        closedAt: r.closedAt?.toISOString() ?? null,
        closedBy: person(r.closedBy),
        closeReason: r.closeReason,
        claim: c
          ? {
              id: c.id,
              reference: c.lawFirmRef,
              caseType: resolveCaseType(c),
              communicationOwner: c.communicationOwner,
            }
          : null,
        clientName: c
          ? nameOf(c)
          : nameOf(
              r.sourceType === 'lead'
                ? (enquiries.get(r.sourceId ?? '') as Named | undefined)
                : undefined
            ),
        allowed: {
          change: open && change,
          assign: open && mayAssign(viewer, r),
          close: open && change && !r.sourceType,
          reopen:
            !open && change && !r.sourceType && can(viewer.role, 'cases.work'),
        },
      };
    });
  }
}
