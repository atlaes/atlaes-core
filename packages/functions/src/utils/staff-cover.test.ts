import { describe, expect, it } from 'vitest';
import {
  absentOf,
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

describe('who a task is shown to', () => {
  it('the owner, unless away', () => {
    expect(effectiveOwnerOf(rules([]), 'case', 'general')).toBe('case');
    const r = rules([away('case')]);
    expect(effectiveOwnerOf(r, 'case', 'general')).toBe('boss');
    expect(effectiveOwnerOf(r, null, 'general')).toBeNull();
  });

  it('the substitute of the absence counts before the usual one', () => {
    const r = rules([away('case', 'chief')]);
    expect(effectiveOwnerOf(r, 'case', 'general')).toBe('chief');
  });

  it('follows a chain, and stops at a loop', () => {
    const chain = rules([away('case'), away('boss')]);
    expect(effectiveOwnerOf(chain, 'case', 'general')).toBe('chief');
    const all = rules([away('case'), away('boss'), away('chief')]);
    expect(effectiveOwnerOf(all, 'case', 'general')).toBeNull();
    expect(effectiveOwnerOf(all, 'boss', 'general')).toBeNull();
  });

  it('nobody chosen, or someone who left: needs a manager', () => {
    const nobody = rules([away('case')], {});
    expect(effectiveOwnerOf(nobody, 'case', 'general')).toBeNull();
    const gone = rules([away('case', 'gone')]);
    expect(effectiveOwnerOf(gone, 'case', 'general')).toBeNull();
  });

  it('adds no rights: a caller covers the calls only', () => {
    const r = rules([away('case', 'caller')]);
    expect(effectiveOwnerOf(r, 'case', 'pension_office_call')).toBe('caller');
    expect(effectiveOwnerOf(r, 'case', 'drv_letter')).toBeNull();
    expect(effectiveOwnerOf(r, 'case', 'customer_update')).toBeNull();
  });

  it('call cover is for calls and counts before an absence', () => {
    const r = rules([away('case', 'boss', 'calls')], {});
    expect(effectiveOwnerOf(r, 'case', 'pension_office_call')).toBe('boss');
    expect(effectiveOwnerOf(r, 'case', 'general')).toBe('case');
    const both = rules([away('case', 'chief'), away('case', 'boss', 'calls')]);
    expect(effectiveOwnerOf(both, 'case', 'pension_office_call')).toBe('boss');
    expect(effectiveOwnerOf(both, 'case', 'general')).toBe('chief');
    expect(absentOf(r, 'case')).toBeNull();
    expect(absentOf(both, 'case')).toEqual({
      until: '2027-01-31',
      substituteId: 'chief',
    });
  });

  it('a manager is stood in for by a manager only', () => {
    expect(managerOnDuty(rules([]), 'boss')).toBe('boss');
    expect(managerOnDuty(rules([away('boss')]), 'boss')).toBe('chief');
    expect(managerOnDuty(rules([away('boss', 'case')]), 'boss')).toBeNull();
  });
});
