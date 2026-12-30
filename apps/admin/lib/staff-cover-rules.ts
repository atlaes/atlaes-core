/**
 * Words and choices of the "Absence and cover" card. Tested in
 * packages/functions/src/utils/staff-cover-rules.test.ts (this app has no
 * test runner), so import types only.
 */
import type { Absence, CoverPerson } from './staff-cover-api';

/**
 * Who can be offered as substitute: someone whose role may do all the work
 * of the person. Each role may do what the ones before it may; only a
 * manager answers internal reviews. The server checks it again.
 */
const ROLES = ['caller', 'case_manager', 'manager'];

export function substitutesFor(
  person: Pick<CoverPerson, 'id' | 'role'> | undefined,
  staff: CoverPerson[]
): CoverPerson[] {
  if (!person) return [];
  return staff.filter(
    (s) =>
      s.id !== person.id && ROLES.indexOf(s.role) >= ROLES.indexOf(person.role)
  );
}

const nameIn = (staff: CoverPerson[], id: string | null) => {
  const p = staff.find((s) => s.id === id);
  return p ? (p.name ?? p.email) : null;
};

/** One line per absence; `date` formats a stored date. */
export function describeAbsence(
  absence: Absence,
  staff: CoverPerson[],
  date: (value: string | null) => string
): { title: string; cover: string } {
  const who = nameIn(staff, absence.userId) ?? 'Former staff member';
  const usual =
    staff.find((s) => s.id === absence.userId)?.usualSubstituteId ?? null;
  const substitute = nameIn(staff, absence.substituteId ?? usual);
  const cover = substitute
    ? `${substitute} covers${absence.substituteId ? '' : ' (usual substitute)'}`
    : 'Nobody covers: the managers see the work';
  if (absence.scope === 'calls')
    return {
      title: `${who}: calls covered since ${date(absence.startsOn)}`,
      cover,
    };
  const days =
    absence.startsOn === absence.endsOn
      ? date(absence.startsOn)
      : `${date(absence.startsOn)} to ${date(absence.endsOn)}`;
  return {
    title: `${who}: ${absence.active ? 'away' : 'planned'}, ${days}`,
    cover,
  };
}
