/**
 * Absences, usual substitutes and "cover the calls now" (handover v1.2
 * ch. 02 and 04), kept by a manager under Settings. Only these records are
 * written; who a task is shown to follows from them on every read
 * (services/staff-tasks/cover.ts). Ending cover therefore returns the
 * unfinished work by itself, with its latest dates, and leaves what was
 * finished or reassigned as it is.
 *
 * No reason for an absence is stored: it can be health data.
 */

import { and, asc, eq, gte, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { auditLogs } from '../drizzle/schema/shared';
import {
  staffAbsences,
  staffSubstitutes,
  type StaffAbsenceRow,
} from '../drizzle/schema/staff-cover';
import {
  absentOf,
  isCallTask,
  type AbsenceScope,
  type Absent,
} from '../utils/staff-cover';
import type { StaffRole } from '../utils/staff-roles';
import { STAFF_TASK_TYPE_KEYS, mayOwn } from '../utils/staff-tasks';
import { isIsoDate, todayBerlin, type IsoDate } from './payout-flow/deadlines';
import { StaffRolesService, type StaffMember } from './staff-roles';
import { loadCover } from './staff-tasks/cover';

export class StaffCoverError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
    this.name = 'StaffCoverError';
  }
}

export interface CoverPerson {
  id: string;
  name: string | null;
  email: string;
  role: StaffRole;
  /** Who usually covers; null: nobody chosen. */
  usualSubstituteId: string | null;
  absent: Absent | null;
}

export interface AbsenceView {
  id: string;
  userId: string;
  substituteId: string | null;
  scope: AbsenceScope;
  startsOn: IsoDate;
  /** Null: call cover, until a manager ends it. */
  endsOn: IsoDate | null;
  /** Counts today; false: planned. */
  active: boolean;
}

export interface AbsenceInput {
  startsOn: IsoDate;
  endsOn: IsoDate;
  /** Null: the usual substitute. */
  substituteId?: string | null;
}

const invalid = (message: string) => new StaffCoverError(message, 400);
const nameOf = (s: StaffMember) => s.name ?? s.email;

const view = (r: StaffAbsenceRow, today: IsoDate): AbsenceView => ({
  id: r.id,
  userId: r.userId,
  substituteId: r.substituteId,
  scope: r.scope as AbsenceScope,
  startsOn: r.startsOn,
  endsOn: r.endsOn,
  active: r.startsOn <= today,
});

function member(staff: StaffMember[], id: string): StaffMember {
  const found = staff.find((s) => s.id === id);
  if (!found) throw invalid('Choose someone from the staff list');
  return found;
}

/** "Authorised substitute": may do every kind of task the person may. */
function checkSubstitute(
  staff: StaffMember[],
  person: StaffMember,
  substituteId: string | null,
  scope: AbsenceScope
): void {
  if (!substituteId) return;
  if (substituteId === person.id)
    throw invalid('Nobody can cover for themselves');
  const substitute = member(staff, substituteId);
  const missing = STAFF_TASK_TYPE_KEYS.some(
    (t) =>
      (scope === 'all' || isCallTask(t)) &&
      mayOwn(person.role, t) &&
      !mayOwn(substitute.role, t)
  );
  if (missing)
    throw invalid(
      `The role of ${nameOf(substitute)} does not cover all the work of ${nameOf(person)}. Choose someone else.`
    );
}

function checkDates({ startsOn, endsOn }: AbsenceInput): void {
  if (!isIsoDate(startsOn) || !isIsoDate(endsOn))
    throw invalid('Use dates like 2027-01-31');
  if (endsOn < startsOn)
    throw invalid('The last day must not be before the first day');
  if (endsOn < todayBerlin()) throw invalid('This absence is already over');
}

const notOver = () =>
  and(
    isNull(staffAbsences.endedAt),
    or(isNull(staffAbsences.endsOn), gte(staffAbsences.endsOn, todayBerlin()))
  );

/** One change at a time, so that two absences cannot overlap. */
async function locked<T>(run: (tx: any) => Promise<T>): Promise<T> {
  return db.transaction(async (tx: any) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('shared.staff_absences'))`
    );
    return run(tx);
  });
}

async function checkOverlap(
  tx: any,
  person: StaffMember,
  { startsOn, endsOn }: AbsenceInput,
  exceptId?: string
): Promise<void> {
  const [other] = await tx
    .select({ id: staffAbsences.id })
    .from(staffAbsences)
    .where(
      and(
        eq(staffAbsences.userId, person.id),
        eq(staffAbsences.scope, 'all'),
        isNull(staffAbsences.endedAt),
        sql`${staffAbsences.startsOn} <= ${endsOn}`,
        gte(staffAbsences.endsOn, startsOn),
        exceptId ? ne(staffAbsences.id, exceptId) : undefined
      )
    )
    .limit(1);
  if (other)
    throw new StaffCoverError(
      `${nameOf(person)} already has an absence in this time. Change that one.`,
      409
    );
}

const audit = (
  tx: any,
  actorId: string,
  action: string,
  userId: string,
  details: Record<string, unknown>
) =>
  tx.insert(auditLogs).values({
    userId: actorId,
    action,
    resource: 'user',
    resourceId: userId,
    details,
  });

async function openAbsence(tx: any, id: string): Promise<StaffAbsenceRow> {
  const [row] = await tx
    .select()
    .from(staffAbsences)
    .where(and(eq(staffAbsences.id, id), notOver()))
    .limit(1);
  if (!row)
    throw new StaffCoverError('This absence is over or does not exist', 404);
  return row;
}

export class StaffCoverService {
  /** Everyone, and the absences that count today or later. */
  static async overview(): Promise<{
    staff: CoverPerson[];
    absences: AbsenceView[];
  }> {
    const today = todayBerlin();
    const [staff, cover, usual, rows] = await Promise.all([
      StaffRolesService.list(),
      loadCover(today),
      db.select().from(staffSubstitutes),
      db
        .select()
        .from(staffAbsences)
        .where(notOver())
        .orderBy(asc(staffAbsences.startsOn), asc(staffAbsences.createdAt)),
    ]);
    const known = new Set(staff.map((s) => s.id));
    return {
      staff: staff.map(({ id, name, email, role }) => ({
        id,
        name,
        email,
        role,
        usualSubstituteId:
          usual.find((u: { userId: string }) => u.userId === id)
            ?.substituteId ?? null,
        absent: absentOf(cover, id),
      })),
      absences: rows
        .filter((r: StaffAbsenceRow) => known.has(r.userId))
        .map((r: StaffAbsenceRow) => view(r, today)),
    };
  }

  static async setUsualSubstitute(
    userId: string,
    substituteId: string | null,
    actorId: string
  ): Promise<void> {
    const staff = await StaffRolesService.list();
    checkSubstitute(staff, member(staff, userId), substituteId, 'all');
    await locked(async (tx) => {
      const [before] = await tx
        .select()
        .from(staffSubstitutes)
        .where(eq(staffSubstitutes.userId, userId));
      const set = { substituteId, updatedBy: actorId, updatedAt: new Date() };
      await tx
        .insert(staffSubstitutes)
        .values({ userId, ...set })
        .onConflictDoUpdate({ target: staffSubstitutes.userId, set });
      await audit(tx, actorId, 'staff_substitute_changed', userId, {
        from: before?.substituteId ?? null,
        to: substituteId,
      });
    });
  }

  static async addAbsence(
    userId: string,
    input: AbsenceInput,
    actorId: string
  ): Promise<AbsenceView> {
    checkDates(input);
    const staff = await StaffRolesService.list();
    const person = member(staff, userId);
    const { startsOn, endsOn, substituteId = null } = input;
    checkSubstitute(staff, person, substituteId, 'all');
    return locked(async (tx) => {
      await checkOverlap(tx, person, input);
      const [row] = await tx
        .insert(staffAbsences)
        .values({ userId, startsOn, endsOn, substituteId, createdBy: actorId })
        .returning();
      await audit(tx, actorId, 'staff_absence_added', userId, {
        absenceId: row.id,
        startsOn,
        endsOn,
        substituteId,
      });
      return view(row, todayBerlin());
    });
  }

  static async changeAbsence(
    id: string,
    input: AbsenceInput,
    actorId: string
  ): Promise<AbsenceView> {
    checkDates(input);
    const staff = await StaffRolesService.list();
    const { startsOn, endsOn, substituteId = null } = input;
    return locked(async (tx) => {
      const before = await openAbsence(tx, id);
      if (before.scope !== 'all')
        throw invalid('Call cover has no dates. End it and start it again.');
      const person = member(staff, before.userId);
      checkSubstitute(staff, person, substituteId, 'all');
      await checkOverlap(tx, person, input, id);
      const [row] = await tx
        .update(staffAbsences)
        .set({ startsOn, endsOn, substituteId })
        .where(eq(staffAbsences.id, id))
        .returning();
      await audit(tx, actorId, 'staff_absence_changed', before.userId, {
        absenceId: id,
        from: {
          startsOn: before.startsOn,
          endsOn: before.endsOn,
          substituteId: before.substituteId,
        },
        to: { startsOn, endsOn, substituteId },
      });
      return view(row, todayBerlin());
    });
  }

  /**
   * "Cover all of this person's open and incoming calls now": counts at
   * once and until it is ended. Only call tasks; without a named person,
   * the manager who starts it covers.
   */
  static async coverCalls(
    userId: string,
    substituteId: string | null,
    actorId: string
  ): Promise<AbsenceView> {
    const staff = await StaffRolesService.list();
    const person = member(staff, userId);
    const by = substituteId ?? actorId;
    checkSubstitute(staff, person, by, 'calls');
    const today = todayBerlin();
    return locked(async (tx) => {
      const [running] = await tx
        .select({ id: staffAbsences.id })
        .from(staffAbsences)
        .where(
          and(
            eq(staffAbsences.userId, userId),
            eq(staffAbsences.scope, 'calls'),
            isNull(staffAbsences.endedAt)
          )
        )
        .limit(1);
      if (running)
        throw new StaffCoverError(
          `The calls of ${nameOf(person)} are already covered. End that cover first.`,
          409
        );
      const [row] = await tx
        .insert(staffAbsences)
        .values({
          userId,
          scope: 'calls',
          startsOn: today,
          endsOn: null,
          substituteId: by,
          createdBy: actorId,
        })
        .returning();
      await audit(tx, actorId, 'staff_call_cover_started', userId, {
        absenceId: row.id,
        substituteId: by,
      });
      return view(row, today);
    });
  }

  /** Back early, planned absence cancelled, or call cover over: at once. */
  static async end(id: string, actorId: string): Promise<void> {
    await locked(async (tx) => {
      const row = await openAbsence(tx, id);
      await tx
        .update(staffAbsences)
        .set({ endedAt: new Date(), endedBy: actorId })
        .where(eq(staffAbsences.id, id));
      await audit(
        tx,
        actorId,
        row.scope === 'calls'
          ? 'staff_call_cover_ended'
          : 'staff_absence_ended',
        row.userId,
        { absenceId: id, startsOn: row.startsOn, endsOn: row.endsOn }
      );
    });
  }
}
