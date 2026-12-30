/**
 * Who a staff task is shown to today when its owner is away (handover v1.2
 * ch. 02, "Absence and substitutes"). Pure; services/staff-tasks/cover.ts
 * loads the rules.
 *
 *  - The owner stays the owner. Cover is worked out, never stored.
 *  - A substitute who is away too is followed to their own substitute,
 *    never to the same person twice.
 *  - Cover adds no rights: a present substitute whose role does not cover
 *    the kind of task ends the search, and the task needs a manager.
 *  - Nobody covers a question they asked themselves: they may not answer it.
 */

import type { IsoDate } from '../services/client-updates/schedule';
import type { StaffRole } from './staff-roles';
import { STAFF_TASK_TYPES, mayOwn, type StaffTaskType } from './staff-tasks';

export const ABSENCE_SCOPES = ['all', 'calls'] as const;
export type AbsenceScope = (typeof ABSENCE_SCOPES)[number];

export interface ActiveAbsence {
  userId: string;
  /** For this absence; null = the usual substitute. */
  substituteId: string | null;
  scope: AbsenceScope;
  endsOn: IsoDate | null;
}

export interface CoverRules {
  /** Counting today, the newest first. */
  absences: ActiveAbsence[];
  /** The usual substitute per person. */
  substitutes: ReadonlyMap<string, string>;
  /** Everyone who can use the admin now. */
  roles: ReadonlyMap<string, StaffRole>;
}

export const NO_COVER: CoverRules = {
  absences: [],
  substitutes: new Map(),
  roles: new Map(),
};

export const isCallTask = (type: string): boolean =>
  STAFF_TASK_TYPES[type as StaffTaskType]?.capability === 'calls.work';

/** Cover set up for the calls counts before a general absence. */
function absenceFor(
  rules: CoverRules,
  userId: string,
  calls: boolean
): ActiveAbsence | undefined {
  const own = rules.absences.filter((a) => a.userId === userId);
  return (
    (calls ? own.find((a) => a.scope === 'calls') : undefined) ??
    own.find((a) => a.scope === 'all')
  );
}

function follow(
  rules: CoverRules,
  userId: string,
  calls: boolean,
  eligible: (role: StaffRole, person: string) => boolean
): string | null {
  const seen = new Set<string>();
  let person = userId;
  for (;;) {
    const absence = absenceFor(rules, person, calls);
    if (!absence) {
      if (person === userId) return person;
      const role = rules.roles.get(person);
      return role && eligible(role, person) ? person : null;
    }
    seen.add(person);
    const next = absence.substituteId ?? rules.substitutes.get(person) ?? null;
    if (!next || seen.has(next)) return null;
    person = next;
  }
}

/** What decides who does a task; a row of shared.staff_tasks has it all. */
export interface CoveredTask {
  ownerId: string | null;
  type: string;
  /** On an internal review: who asked the question. */
  createdBy: string | null;
}

/** Who asked the question behind an internal review; they may not answer it. */
export const askerOf = (
  task: Pick<CoveredTask, 'type' | 'createdBy'>
): string | null => (task.type === 'internal_review' ? task.createdBy : null);

/**
 * Who does an open task today: its owner, whoever covers for them, or null
 * when it needs a manager (nobody owns it, or nobody who may do it covers).
 */
export function effectiveOwnerOf(
  rules: CoverRules,
  task: CoveredTask
): string | null {
  const { ownerId, type } = task;
  if (!ownerId) return null;
  return follow(
    rules,
    ownerId,
    isCallTask(type),
    (role, person) => mayOwn(role, type) && person !== askerOf(task)
  );
}

/** The manager who stands in for this manager today; null: nobody. */
export function managerOnDuty(
  rules: CoverRules,
  managerId: string
): string | null {
  return follow(rules, managerId, false, (role) => role === 'manager');
}

export interface Absent {
  until: IsoDate;
  substituteId: string | null;
}

/** For lists of people: away today, and who covers. Not for call cover. */
export function absentOf(rules: CoverRules, userId: string): Absent | null {
  const a = absenceFor(rules, userId, false);
  return a?.endsOn
    ? {
        until: a.endsOn,
        substituteId: a.substituteId ?? rules.substitutes.get(userId) ?? null,
      }
    : null;
}

/**
 * For lists of people: cover set up for their calls only, away or not.
 * `byId` null: nobody who may make calls covers. Null: no call cover.
 */
export function callCoverOf(
  rules: CoverRules,
  userId: string
): { byId: string | null } | null {
  if (absenceFor(rules, userId, true)?.scope !== 'calls') return null;
  return {
    byId: effectiveOwnerOf(rules, {
      ownerId: userId,
      type: 'pension_office_call',
      createdBy: null,
    }),
  };
}
