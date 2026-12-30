/** The "Absence and cover" card's rules; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  describeAbsence,
  substitutesFor,
} from '../../../../apps/admin/lib/staff-cover-rules';
import { STAFF_ROLES } from './staff-roles';
import { STAFF_TASK_TYPE_KEYS, mayOwn } from './staff-tasks';

const staff = STAFF_ROLES.flatMap((role) =>
  [1, 2].map((n) => ({
    id: `${role}${n}`,
    name: n === 1 ? `First ${role}` : null,
    email: `${role}${n}@example.com`,
    role,
    usualSubstituteId: role === 'caller' && n === 1 ? 'manager1' : null,
    absent: null,
  }))
);

describe('absence and cover card', () => {
  it('offers whom the server accepts', () => {
    for (const person of staff) {
      const accepted = staff.filter(
        (s) =>
          s.id !== person.id &&
          STAFF_TASK_TYPE_KEYS.every(
            (t) => !mayOwn(person.role, t) || mayOwn(s.role, t)
          )
      );
      expect(substitutesFor(person, staff), person.id).toEqual(accepted);
    }
    expect(substitutesFor(undefined, staff)).toEqual([]);
  });

  it('says who is away and who covers', () => {
    const line = (over: object) =>
      describeAbsence(
        {
          id: 'a',
          userId: 'caller1',
          substituteId: null,
          scope: 'all',
          startsOn: '2027-01-11',
          endsOn: '2027-01-15',
          active: true,
          ...over,
        },
        staff,
        (d) => d ?? '—'
      );
    expect(line({})).toEqual({
      title: 'First caller: away, 2027-01-11 to 2027-01-15',
      cover: 'First manager covers (usual substitute)',
    });
    expect(
      line({ userId: 'caller2', active: false, endsOn: '2027-01-11' })
    ).toEqual({
      title: 'caller2@example.com: planned, 2027-01-11',
      cover: 'Nobody covers: the managers see the work',
    });
    expect(
      line({ scope: 'calls', endsOn: null, substituteId: 'manager2' })
    ).toEqual({
      title: 'First caller: calls covered since 2027-01-11',
      cover: 'manager2@example.com covers',
    });
  });
});
