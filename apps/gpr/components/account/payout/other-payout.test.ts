import { describe, expect, it } from 'vitest';
import { claimToKeep, openOtherPayout } from './other-payout';

const own = '11111111-1111-4111-8111-111111111111';
const other = {
  claimId: '22222222-2222-4222-8222-222222222222',
  service: 'company_pension' as const,
  open: true,
};

describe('a second payout in the account', () => {
  it('is announced while it is open', () => {
    expect(openOtherPayout({ claimId: own, otherPayout: other })).toBe(other);
    expect(
      openOtherPayout({ claimId: own, otherPayout: { ...other, open: false } })
    ).toBeNull();
    expect(openOtherPayout({ claimId: own, otherPayout: null })).toBeNull();
    expect(openOtherPayout({ claimId: own })).toBeNull();
    expect(openOtherPayout(undefined)).toBeNull();
    // The choice lists them already.
    expect(
      openOtherPayout({ claimId: own, otherPayout: other, choose: true })
    ).toBeNull();
  });

  it('keeps the tab on the claim that opened without a link', () => {
    const state = { claimId: own, otherPayout: { ...other, open: false } };
    expect(claimToKeep(state, null)).toBe(own);
    expect(claimToKeep(state, other.claimId)).toBeNull();
    expect(claimToKeep({ ...state, choose: true }, null)).toBeNull();
    // The only payout of the account: its links stay as they are.
    expect(claimToKeep({ claimId: own, otherPayout: null }, null)).toBeNull();
    expect(claimToKeep(undefined, null)).toBeNull();
  });
});
