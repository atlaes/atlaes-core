/**
 * The task lists of Home (handover v1.2 ch. 02): My Work, Team Overview and
 * the intervention list on Management. Reads only: looking at a queue, your
 * own or somebody else's, never changes a task.
 */

import { and, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { staffTaskEvents, staffTasks } from '../../drizzle/schema/staff-tasks';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import {
  ageDays,
  compareQueue,
  countQueue,
  filtersOf,
  interventionReasons,
  isNewTo,
  nextWorkingDay,
  queueFilters,
  queueGroup,
  type ArrivalEvent,
  type InterventionReason,
  type QueueCounts,
  type QueueGroup,
} from '../../utils/staff-queue';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffRolesService, type StaffMember } from '../staff-roles';
import { StaffHomeStateService } from './home-state';
import { StaffTasksService, type StaffTaskView } from './index';

/** Whom the viewer covers for; set by the absence cover, when present. */
export interface TaskCover {
  forUserId: string;
  forName: string;
}

export type QueueTask = StaffTaskView & {
  group: QueueGroup;
  /** Days since the work arrived. */
  ageDays: number;
  /** Since the viewer's last visit. */
  isNew: boolean;
  overdueAlertedAt: string | null;
  /** Filters it is found under (utils/staff-queue.ts). */
  filters: string[];
  /** Intervention list only. */
  reasons?: InterventionReason[];
  cover?: TaskCover | null;
};

const PAGE = 200;

/** Every page of a list, not only the first 200. */
async function loadAll(
  filters: { owner?: string; ids?: string[] },
  viewer: TaskViewer
): Promise<StaffTaskView[]> {
  const found = new Map<string, StaffTaskView>();
  for (let offset = 0; ; offset += PAGE) {
    const { tasks, total } = await StaffTasksService.list(
      { ...filters, status: 'open', limit: PAGE, offset },
      viewer
    );
    for (const t of tasks) found.set(t.id, t);
    if (offset + PAGE >= total) return [...found.values()];
  }
}

async function loadIds(
  ids: string[],
  viewer: TaskViewer
): Promise<StaffTaskView[]> {
  const out: StaffTaskView[] = [];
  for (let i = 0; i < ids.length; i += PAGE)
    out.push(...(await loadAll({ ids: ids.slice(i, i + PAGE) }, viewer)));
  return out;
}

/** Adds what the queue shows and sorts. `since` null: nothing is new. */
async function queued(
  tasks: StaffTaskView[],
  viewer: TaskViewer,
  since: string | null,
  today: IsoDate
): Promise<QueueTask[]> {
  if (!tasks.length) return [];
  const ids = tasks.map((t) => t.id);
  const letterIds = tasks.flatMap((t) =>
    t.source?.type === 'drv_letter' ? [t.source.id] : []
  );
  const newSince = since ? new Date(since) : null;
  const [alerted, events, rejections] = await Promise.all([
    db
      .select({ id: staffTasks.id, at: staffTasks.overdueAlertedAt })
      .from(staffTasks)
      .where(inArray(staffTasks.id, ids)),
    newSince
      ? db
          .select()
          .from(staffTaskEvents)
          .where(
            and(
              inArray(staffTaskEvents.taskId, ids),
              gt(staffTaskEvents.createdAt, newSince)
            )
          )
      : [],
    letterIds.length
      ? db
          .select({ id: lawFirmLetters.id })
          .from(lawFirmLetters)
          .where(
            and(
              inArray(lawFirmLetters.id, letterIds),
              eq(lawFirmLetters.letterType, 'rejection')
            )
          )
      : [],
  ]);
  const alertedAt = new Map<string, Date | null>(
    alerted.map((r: { id: string; at: Date | null }) => [r.id, r.at])
  );
  const arrivals = new Map<string, ArrivalEvent[]>();
  for (const e of events as (ArrivalEvent & { taskId: string })[])
    arrivals.set(e.taskId, [...(arrivals.get(e.taskId) ?? []), e]);
  const rejected = new Set(rejections.map((r: { id: string }) => r.id));
  return tasks
    .map((t): QueueTask => {
      const cover = (t as { cover?: TaskCover | null }).cover ?? null;
      const isNew = isNewTo(
        viewer.id,
        t.owner?.id ?? null,
        arrivals.get(t.id) ?? [],
        newSince
      );
      return {
        ...t,
        cover,
        group: queueGroup(t, today),
        ageDays: ageDays(t.receivedAt, today),
        isNew,
        overdueAlertedAt: alertedAt.get(t.id)?.toISOString() ?? null,
        filters: filtersOf({
          type: t.type,
          isNew,
          covered: !!cover,
          rejection:
            t.source?.type === 'drv_letter' && rejected.has(t.source.id),
        }),
      };
    })
    .sort(compareQueue(today));
}

// -------------------------------------------------------------------- team

interface OpenTask {
  id: string;
  ownerId: string | null;
  priority: string;
  dueDate: IsoDate;
  hardDeadline: IsoDate | null;
  overdueAlertedAt: Date | null;
}

interface Assignment {
  /** Whose queue the task is in now; null: nobody's. */
  workerId: string | null;
  /** It is there because this person covers for the usual owner. */
  cover: boolean;
}

/**
 * Who works on each task now. Without absence cover that is the owner. The
 * one place where Team Overview learns about cover: when it exists, return
 * the substitute as `workerId` with `cover: true`. `owner_id` stays.
 */
async function assignmentsOf(
  tasks: OpenTask[]
): Promise<Map<string, Assignment>> {
  return new Map(
    tasks.map((t) => [t.id, { workerId: t.ownerId, cover: false }])
  );
}

async function openTasks(): Promise<(OpenTask & Assignment)[]> {
  const rows: OpenTask[] = await db
    .select({
      id: staffTasks.id,
      ownerId: staffTasks.ownerId,
      priority: staffTasks.priority,
      dueDate: staffTasks.dueDate,
      hardDeadline: staffTasks.hardDeadline,
      overdueAlertedAt: staffTasks.overdueAlertedAt,
    })
    .from(staffTasks)
    .where(eq(staffTasks.status, 'open'));
  const assigned = await assignmentsOf(rows);
  return rows.map((r) => ({ ...r, ...assigned.get(r.id)! }));
}

export interface TeamRow {
  person: Pick<StaffMember, 'id' | 'name' | 'email' | 'role'>;
  counts: QueueCounts;
  /** Of all their open tasks, those they cover for someone else. */
  cover: number;
  absent: { until: string; substituteId: string | null } | null;
}

export interface TeamOverview {
  today: IsoDate;
  rows: TeamRow[];
  unassigned: QueueCounts;
  /** Open tasks of accounts that are no longer staff; normally none. */
  former: QueueCounts;
  total: QueueCounts;
}

/** A staff user id, or one of the rows that are not a person. */
export type TeamSelection = string | 'unassigned' | 'former' | 'all';

function selected(
  tasks: (OpenTask & Assignment)[],
  who: TeamSelection,
  staff: StaffMember[]
): (OpenTask & Assignment)[] {
  if (who === 'all') return tasks;
  if (who === 'unassigned') return tasks.filter((t) => !t.workerId);
  if (who === 'former')
    return tasks.filter(
      (t) => t.workerId && !staff.some((s) => s.id === t.workerId)
    );
  return tasks.filter((t) => t.workerId === who);
}

export class StaffQueueService {
  /** The viewer's own open tasks (and what they cover), or the unassigned. */
  static async myWork(viewer: TaskViewer, scope: 'mine' | 'unassigned') {
    const today = todayBerlin();
    const { newSince } = await StaffHomeStateService.get(viewer);
    const caseStaff = can(viewer.role, 'cases.work');
    const manager = can(viewer.role, 'team.view');
    // The caller has no unassigned work: always their own.
    const unassigned = scope === 'unassigned' && caseStaff;
    const [tasks, free, alerts] = await Promise.all([
      loadAll({ owner: unassigned ? 'unassigned' : viewer.id }, viewer),
      caseStaff
        ? StaffTasksService.list({ owner: 'unassigned', limit: 1 }, viewer)
        : null,
      manager ? this.teamAlerts(viewer, today) : [],
    ]);
    return {
      today,
      newSince,
      tasks: await queued(tasks, viewer, newSince, today),
      counts: countQueue(tasks, today),
      filters: queueFilters(viewer.role),
      unassigned: free?.total ?? 0,
      teamAlerts: alerts,
    };
  }

  /** Escalated overdue work of other people, above a manager's queue. */
  private static async teamAlerts(
    viewer: TaskViewer,
    today: IsoDate
  ): Promise<QueueTask[]> {
    const ids = (await openTasks())
      .filter(
        (t) =>
          t.workerId !== viewer.id &&
          interventionReasons(t, today, today).includes('escalated')
      )
      .map((t) => t.id);
    return queued(await loadIds(ids, viewer), viewer, null, today);
  }

  static async team(): Promise<TeamOverview> {
    const today = todayBerlin();
    const [tasks, staff] = await Promise.all([
      openTasks(),
      StaffRolesService.list(),
    ]);
    const countsOf = (who: TeamSelection) =>
      countQueue(selected(tasks, who, staff), today);
    return {
      today,
      rows: staff.map((s) => ({
        person: { id: s.id, name: s.name, email: s.email, role: s.role },
        counts: countsOf(s.id),
        cover: selected(tasks, s.id, staff).filter((t) => t.cover).length,
        absent: (s as { absent?: TeamRow['absent'] }).absent ?? null,
      })),
      unassigned: countsOf('unassigned'),
      former: countsOf('former'),
      total: countsOf('all'),
    };
  }

  /** The tasks behind a row of the overview, future ones included. */
  static async teamTasks(who: TeamSelection, viewer: TaskViewer) {
    const today = todayBerlin();
    const [open, staff] = await Promise.all([
      openTasks(),
      StaffRolesService.list(),
    ]);
    const ids = selected(open, who, staff).map((t) => t.id);
    return {
      today,
      tasks: await queued(await loadIds(ids, viewer), viewer, null, today),
    };
  }

  /** One list for all managers; a task is on it once, with its reasons. */
  static async interventions(viewer: TaskViewer) {
    const today = todayBerlin();
    const nextDay = nextWorkingDay(today, await OpsSettingsService.closures());
    const reasons = new Map(
      (await openTasks())
        .map((t) => [t.id, interventionReasons(t, today, nextDay)] as const)
        .filter(([, r]) => r.length)
    );
    const tasks = await queued(
      await loadIds([...reasons.keys()], viewer),
      viewer,
      null,
      today
    );
    return {
      today,
      tasks: tasks.map((t) => ({ ...t, reasons: reasons.get(t.id) })),
    };
  }
}
