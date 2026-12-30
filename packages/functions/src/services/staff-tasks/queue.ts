/**
 * The task lists of Home (handover v1.2 ch. 02): My Work, Team Overview and
 * the intervention list on Management. Reads only: looking at a queue, your
 * own or somebody else's, never changes a task.
 */

import { and, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { staffTaskEvents, staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  absentOf,
  callCoverOf,
  effectiveOwnerOf,
  type Absent,
  type CoverRules,
} from '../../utils/staff-cover';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import {
  ageDays,
  compareQueue,
  countQueue,
  filtersOf,
  interventionDays,
  interventionReasons,
  isNewTo,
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
import { loadCover } from './cover';
import { StaffHomeStateService } from './home-state';
import { StaffTasksService, type StaffTaskView } from './index';

export type QueueTask = StaffTaskView & {
  group: QueueGroup;
  /** Days since the work arrived. */
  ageDays: number;
  /** Since the viewer's last visit. */
  isNew: boolean;
  /** Filters it is found under (utils/staff-queue.ts). */
  filters: string[];
  /** Intervention list only. */
  reasons?: InterventionReason[];
  /** Team lists: who does it today for its owner, who is away. */
  coveredBy?: string | null;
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
  const [events, rejections] = await Promise.all([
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
  const arrivals = new Map<string, ArrivalEvent[]>();
  for (const e of events as (ArrivalEvent & { taskId: string })[])
    arrivals.set(e.taskId, [...(arrivals.get(e.taskId) ?? []), e]);
  const rejected = new Set(rejections.map((r: { id: string }) => r.id));
  return tasks
    .map((t): QueueTask => {
      const isNew = isNewTo(
        viewer.id,
        t.owner?.id ?? null,
        arrivals.get(t.id) ?? [],
        newSince
      );
      return {
        ...t,
        group: queueGroup(t, today),
        ageDays: ageDays(t.receivedAt, today),
        isNew,
        filters: filtersOf({
          type: t.type,
          isNew,
          covered: !!t.cover,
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
  type: string;
  ownerId: string | null;
  createdBy: string | null;
  priority: string;
  dueDate: IsoDate;
  hardDeadline: IsoDate | null;
  overdueAlertedAt: Date | null;
}

interface Assignment {
  /** Who does it today; null: nobody owns it, or nobody covers. */
  workerId: string | null;
  /** It is there because this person covers for the usual owner. */
  cover: boolean;
}

/** All open tasks with who does each today; `owner_id` is never changed. */
async function openTasks(
  rules: CoverRules
): Promise<(OpenTask & Assignment)[]> {
  const rows: OpenTask[] = await db
    .select({
      id: staffTasks.id,
      type: staffTasks.type,
      ownerId: staffTasks.ownerId,
      createdBy: staffTasks.createdBy,
      priority: staffTasks.priority,
      dueDate: staffTasks.dueDate,
      hardDeadline: staffTasks.hardDeadline,
      overdueAlertedAt: staffTasks.overdueAlertedAt,
    })
    .from(staffTasks)
    .where(eq(staffTasks.status, 'open'));
  return rows.map((r) => {
    const workerId = effectiveOwnerOf(rules, r);
    return { ...r, workerId, cover: !!workerId && workerId !== r.ownerId };
  });
}

export interface TeamRow {
  person: Pick<StaffMember, 'id' | 'name' | 'email' | 'role'>;
  counts: QueueCounts;
  /** Of all their open tasks, those they cover for someone else. */
  cover: number;
  absent: Absent | null;
  /** Cover for their calls only: who makes them today. */
  callCover: { byId: string | null } | null;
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

/** Tasks of the team, with who covers each. */
async function teamList(
  shown: (OpenTask & Assignment)[],
  staff: StaffMember[],
  viewer: TaskViewer,
  today: IsoDate
): Promise<QueueTask[]> {
  const names = new Map(staff.map((s) => [s.id, s.name ?? s.email]));
  const coveredBy = new Map(
    shown.map((t) => [t.id, t.cover ? (names.get(t.workerId!) ?? null) : null])
  );
  const tasks = await loadIds([...coveredBy.keys()], viewer);
  return (await queued(tasks, viewer, null, today)).map((t) => ({
    ...t,
    coveredBy: coveredBy.get(t.id) ?? null,
  }));
}

export class StaffQueueService {
  /** The viewer's own open tasks (and what they cover), or the unassigned. */
  static async myWork(viewer: TaskViewer, scope: 'mine' | 'unassigned') {
    const today = todayBerlin();
    const { newSince } = await StaffHomeStateService.get(viewer);
    const caseStaff = can(viewer.role, 'cases.work');
    // The caller has no unassigned work: always their own.
    const unassigned = scope === 'unassigned' && caseStaff;
    const [tasks, free] = await Promise.all([
      loadAll({ owner: unassigned ? 'unassigned' : 'me' }, viewer),
      caseStaff
        ? StaffTasksService.list({ owner: 'unassigned', limit: 1 }, viewer)
        : null,
    ]);
    return {
      today,
      newSince,
      tasks: await queued(tasks, viewer, newSince, today),
      counts: countQueue(tasks, today),
      filters: queueFilters(viewer.role),
      unassigned: free?.total ?? 0,
    };
  }

  static async team(): Promise<TeamOverview> {
    const today = todayBerlin();
    const rules = await loadCover(today);
    const [tasks, staff] = await Promise.all([
      openTasks(rules),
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
        absent: absentOf(rules, s.id),
        callCover: callCoverOf(rules, s.id),
      })),
      unassigned: countsOf('unassigned'),
      former: countsOf('former'),
      total: countsOf('all'),
    };
  }

  /** The tasks behind a row of the overview, future ones included. */
  static async teamTasks(who: TeamSelection, viewer: TaskViewer) {
    const today = todayBerlin();
    const rules = await loadCover(today);
    const [open, staff] = await Promise.all([
      openTasks(rules),
      StaffRolesService.list(),
    ]);
    const shown = selected(open, who, staff);
    return { today, tasks: await teamList(shown, staff, viewer, today) };
  }

  /** One list for all managers; a task is on it once, with its reasons. */
  static async interventions(viewer: TaskViewer) {
    const today = todayBerlin();
    const rules = await loadCover(today);
    const [open, staff, settings] = await Promise.all([
      openTasks(rules),
      StaffRolesService.list(),
      OpsSettingsService.forStaffTasks(db),
    ]);
    const days = interventionDays(
      today,
      settings.closures,
      settings.overdueAlert.afterWorkingDays
    );
    const reasons = new Map(
      open.map((t) => [t.id, interventionReasons(t, days)] as const)
    );
    const shown = open.filter((t) => reasons.get(t.id)!.length);
    const tasks = await teamList(shown, staff, viewer, today);
    return {
      today,
      tasks: tasks.map((t) => ({ ...t, reasons: reasons.get(t.id) })),
    };
  }
}
