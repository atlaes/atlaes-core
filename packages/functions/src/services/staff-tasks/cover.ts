/**
 * Loads who is away and turns it into the owner a task has today. The rule
 * itself is in utils/staff-cover.ts.
 */

import {
  and,
  desc,
  eq,
  gte,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  staffAbsences,
  staffSubstitutes,
} from '../../drizzle/schema/staff-cover';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import {
  NO_COVER,
  effectiveOwnerOf,
  type AbsenceScope,
  type CoverRules,
} from '../../utils/staff-cover';
import { STAFF_TASK_TYPE_KEYS, type TaskViewer } from '../../utils/staff-tasks';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffRolesService, isMissingTable } from '../staff-roles';

/**
 * Today's absences with what is needed to follow them. Call it before
 * opening a transaction: between a deploy and its migration the tables are
 * missing, which counts as nobody being away.
 */
export async function loadCover(
  today: IsoDate = todayBerlin()
): Promise<CoverRules> {
  try {
    const absences = await db
      .select({
        userId: staffAbsences.userId,
        substituteId: staffAbsences.substituteId,
        scope: staffAbsences.scope,
        endsOn: staffAbsences.endsOn,
      })
      .from(staffAbsences)
      .where(
        and(
          isNull(staffAbsences.endedAt),
          lte(staffAbsences.startsOn, today),
          or(isNull(staffAbsences.endsOn), gte(staffAbsences.endsOn, today))
        )
      )
      .orderBy(desc(staffAbsences.createdAt));
    if (!absences.length) return NO_COVER;
    const usual: { userId: string; substituteId: string | null }[] = await db
      .select({
        userId: staffSubstitutes.userId,
        substituteId: staffSubstitutes.substituteId,
      })
      .from(staffSubstitutes);
    const staff = await StaffRolesService.list();
    return {
      absences: absences.map((a: (typeof absences)[number]) => ({
        ...a,
        scope: a.scope as AbsenceScope,
      })),
      substitutes: new Map(
        usual.flatMap((u) =>
          u.substituteId ? [[u.userId, u.substituteId] as const] : []
        )
      ),
      roles: new Map(staff.map((s) => [s.id, s.role])),
    };
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    return NO_COVER;
  }
}

const UUID = /^[0-9a-f-]{36}$/i;
/** Written into the text, not as a parameter: see effectiveOwnerSql. */
const uuidSql = (id: string | null) => {
  if (id !== null && !UUID.test(id)) throw new Error('Not a user id');
  return id ? `'${id}'::uuid` : 'null::uuid';
};

/**
 * `effectiveOwnerOf` as a column over shared.staff_tasks, for open tasks:
 * owner_id, or who covers for that person today; null when the task needs a
 * manager. Without parameters, so the same expression can be selected and
 * grouped by.
 */
export async function effectiveOwnerSql(
  cover?: CoverRules
): Promise<SQL<string | null>> {
  const rules = cover ?? (await loadCover());
  const cases = [...new Set(rules.absences.map((a) => a.userId))].flatMap(
    (userId) => {
      const byPerson = new Map<string | null, string[]>();
      for (const type of STAFF_TASK_TYPE_KEYS) {
        const to = effectiveOwnerOf(rules, {
          ownerId: userId,
          type,
          createdBy: null,
        });
        if (to !== userId)
          byPerson.set(to, [...(byPerson.get(to) ?? []), type]);
      }
      const isTheirs = (types: string[]) =>
        sql`${staffTasks.ownerId} = ${sql.raw(uuidSql(userId))} and ${staffTasks.type} in (${sql.raw(types.map((t) => `'${t}'`).join(', '))})`;
      return [...byPerson].flatMap(([to, types]) => {
        // Kinds this person does not cover when they created the task.
        const notOwn = types.filter(
          (type) =>
            to !== null &&
            effectiveOwnerOf(rules, {
              ownerId: userId,
              type,
              createdBy: to,
            }) === null
        );
        return [
          ...(notOwn.length
            ? [
                sql`when ${isTheirs(notOwn)} and ${staffTasks.createdBy} = ${sql.raw(uuidSql(to))} then null::uuid`,
              ]
            : []),
          sql`when ${isTheirs(types)} then ${sql.raw(uuidSql(to))}`,
        ];
      });
    }
  );
  return cases.length
    ? sql<
        string | null
      >`case ${sql.join(cases, sql` `)} else ${staffTasks.ownerId} end`
    : sql<string | null>`${staffTasks.ownerId}`;
}

/** Tasks this person owns, and the open ones they cover today. */
export async function workOf(
  userId: string,
  cover: CoverRules
): Promise<SQL | undefined> {
  const own = eq(staffTasks.ownerId, userId);
  if (!cover.absences.length) return own;
  const covered = sql`${await effectiveOwnerSql(cover)} = ${userId}`;
  return or(own, and(eq(staffTasks.status, 'open'), covered));
}

/** Nobody owns it, or nobody who may do it covers for its owner. */
export async function needsManager(
  cover: CoverRules
): Promise<SQL | undefined> {
  const unowned = isNull(staffTasks.ownerId);
  if (!cover.absences.length) return unowned;
  const uncovered = sql`${await effectiveOwnerSql(cover)} is null`;
  return or(unowned, and(eq(staffTasks.status, 'open'), uncovered));
}

/**
 * The task as the rules on rights see it: whoever covers acts as its owner,
 * with their own role. Finished work stays as it is: cover does not reach
 * it. For checks only, never to be saved.
 */
export function asCovered(
  task: StaffTaskRow,
  viewer: TaskViewer,
  cover: CoverRules
): StaffTaskRow {
  return task.status === 'open' ? asCoveredToRead(task, viewer, cover) : task;
}

/** Whoever covers may still read a closed task, e.g. the one just closed. */
export function asCoveredToRead(
  task: StaffTaskRow,
  viewer: TaskViewer,
  cover: CoverRules
): StaffTaskRow {
  return effectiveOwnerOf(cover, task) === viewer.id
    ? { ...task, ownerId: viewer.id }
    : task;
}
