import { describe, expect, it } from 'vitest';
import {
  absentOf,
  callCoverOf,
  effectiveOwnerOf,
  managerOnDuty,
  type ActiveAbsence,
  type CoverRules,
} from './staff-cover';
import type { StaffRole } from './staff-roles';

const ROLES: Record<string, StaffRole> = {
  boss: 'manager',
  chief: 'manager',
  case: 'case_manager',
  caller: 'caller',
};
const away = (
  userId: string,
  substituteId: string | null = null,
  scope: 'all' | 'calls' = 'all'
): ActiveAbsence => ({
  userId,
  substituteId,
  scope,
  endsOn: scope === 'all' ? '2027-01-31' : null,
});
const USUAL = { case: 'boss', caller: 'boss', boss: 'chief', chief: 'boss' };
const rules = (
  absences: ActiveAbsence[],
  substitutes: Record<string, string> = USUAL
): CoverRules => ({
  absences,
  substitutes: new Map(Object.entries(substitutes)),
  roles: new Map(Object.entries(ROLES)),
});

const doerOf = (
  r: CoverRules,
  ownerId: string | null,
  type: string,
  createdBy: string | null = null
) => effectiveOwnerOf(r, { ownerId, type, createdBy });

describe('who a task is shown to', () => {
  it('the owner, unless away', () => {
    expect(doerOf(rules([]), 'case', 'general')).toBe('case');
    const r = rules([away('case')]);
    expect(doerOf(r, 'case', 'general')).toBe('boss');
    expect(doerOf(r, null, 'general')).toBeNull();
  });

  it('the substitute of the absence counts before the usual one', () => {
    const r = rules([away('case', 'chief')]);
    expect(doerOf(r, 'case', 'general')).toBe('chief');
  });

  it('follows a chain, and stops at a loop', () => {
    const chain = rules([away('case'), away('boss')]);
    expect(doerOf(chain, 'case', 'general')).toBe('chief');
    const all = rules([away('case'), away('boss'), away('chief')]);
    expect(doerOf(all, 'case', 'general')).toBeNull();
    expect(doerOf(all, 'boss', 'general')).toBeNull();
  });

  it('nobody chosen, or someone who left: needs a manager', () => {
    const nobody = rules([away('case')], {});
    expect(doerOf(nobody, 'case', 'general')).toBeNull();
    const gone = rules([away('case', 'gone')]);
    expect(doerOf(gone, 'case', 'general')).toBeNull();
  });

  it('adds no rights: a caller covers the calls only', () => {
    const r = rules([away('case', 'caller')]);
    expect(doerOf(r, 'case', 'pension_office_call')).toBe('caller');
    expect(doerOf(r, 'case', 'drv_letter')).toBeNull();
    expect(doerOf(r, 'case', 'customer_update')).toBeNull();
  });

  it('nobody covers a question they asked themselves', () => {
    const r = rules([away('boss')]);
    expect(doerOf(r, 'boss', 'internal_review', 'case')).toBe('chief');
    expect(doerOf(r, 'boss', 'internal_review', 'chief')).toBeNull();
    // Only the question: other work they created is covered as usual.
    expect(doerOf(r, 'boss', 'general', 'chief')).toBe('chief');
  });

  it('call cover is for calls and counts before an absence', () => {
    const r = rules([away('case', 'boss', 'calls')], {});
    expect(doerOf(r, 'case', 'pension_office_call')).toBe('boss');
    expect(doerOf(r, 'case', 'general')).toBe('case');
    const both = rules([away('case', 'chief'), away('case', 'boss', 'calls')]);
    expect(doerOf(both, 'case', 'pension_office_call')).toBe('boss');
    expect(doerOf(both, 'case', 'general')).toBe('chief');
    expect(absentOf(r, 'case')).toBeNull();
    expect(absentOf(both, 'case')).toEqual({
      until: '2027-01-31',
      substituteId: 'chief',
    });
  });

  it('call cover says who makes the calls, without an absence', () => {
    const r = rules([away('caller', 'case', 'calls')]);
    expect(callCoverOf(r, 'caller')).toEqual({ byId: 'case' });
    expect(absentOf(r, 'caller')).toBeNull();
    expect(callCoverOf(r, 'case')).toBeNull();
    expect(callCoverOf(rules([away('caller')]), 'caller')).toBeNull();
    // The substitute is away too: whoever really makes them.
    const on = rules([away('caller', 'case', 'calls'), away('case')]);
    expect(callCoverOf(on, 'caller')).toEqual({ byId: 'boss' });
    const nobody = rules([away('caller', null, 'calls')], {});
    expect(callCoverOf(nobody, 'caller')).toEqual({ byId: null });
  });

  it('a manager is stood in for by a manager only', () => {
    expect(managerOnDuty(rules([]), 'boss')).toBe('boss');
    expect(managerOnDuty(rules([away('boss')]), 'boss')).toBe('chief');
    expect(managerOnDuty(rules([away('boss', 'case')]), 'boss')).toBeNull();
  });
});
