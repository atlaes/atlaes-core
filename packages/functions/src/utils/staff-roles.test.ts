import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  ROLE_CAPABILITIES,
  can,
  defaultStaffRole,
  forbiddenMessage,
  type Capability,
} from './staff-roles';

const all = Object.keys(CAPABILITIES) as Capability[];

describe('staff role capabilities', () => {
  it('a manager can do everything', () => {
    expect(all.filter((c) => !can('manager', c))).toEqual([]);
  });

  it('a case manager works on cases and nothing the handover reserves', () => {
    expect([...ROLE_CAPABILITIES.case_manager].sort()).toEqual([
      'calls.work',
      'cases.work',
      'customer.contact',
    ]);
  });

  it('a caller only works on calls', () => {
    expect(ROLE_CAPABILITIES.caller).toEqual(['calls.work']);
  });

  it('defaults to manager, except for the named case manager', () => {
    expect(defaultStaffRole('anna@atlaes.de')).toBe('manager');
    expect(defaultStaffRole('johannes@atlaes.de')).toBe('manager');
    expect(defaultStaffRole('someone@example.com')).toBe('manager');
    expect(defaultStaffRole(null)).toBe('manager');
    expect(defaultStaffRole(' Trixie@GermanyPensionRefund.com ')).toBe(
      'case_manager'
    );
  });

  it('says who can do it', () => {
    expect(forbiddenMessage('payout_hold.release')).toBe(
      'Only a manager can lift a payout hold. Please ask a manager.'
    );
    expect(forbiddenMessage('customer.contact')).toMatch(
      /^Only a manager or case manager can write to clients/
    );
  });
});
