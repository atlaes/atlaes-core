import { describe, expect, it } from 'vitest';
import { STEP_LABELS } from './account-api';
import { claimNotice, claimStatusLabel, endedAs } from './claim-status';

describe('claim list label', () => {
  it('an open claim reads as its stage in the account', () => {
    for (const status of ['ready', 'submitted', 'processing'] as const)
      for (const stage of [
        'preparing',
        'submitted',
        'decision',
        'payout',
      ] as const)
        expect(claimStatusLabel({ status, accountStatus: stage })).toBe(
          STEP_LABELS[stage]
        );
    // A backend without the field: never claim it is with the office.
    expect(claimStatusLabel({ status: 'submitted' })).toBe('Preparing');
  });

  it('a rejected claim asks for nothing', () => {
    expect(
      claimStatusLabel({ status: 'rejected', accountStatus: 'closed' })
    ).toBe('Not continued');
    expect(claimStatusLabel({ status: 'rejected' })).toBe('Not continued');
    expect(
      claimStatusLabel({ status: 'rejected', accountStatus: 'stopped' })
    ).toBe('Stopped');
  });

  it('drafts and completed claims as before', () => {
    expect(claimStatusLabel({ status: 'draft' })).toBe('In Progress');
    expect(
      claimStatusLabel({ status: 'completed', accountStatus: 'payout' })
    ).toBe('Completed');
  });
});

describe('claim page notice', () => {
  it('a rejected claim points to us, not to an e-mail nobody sent', () => {
    for (const accountStatus of ['closed', 'stopped'] as const) {
      const notice = claimNotice({ status: 'rejected', accountStatus });
      expect(notice.contact).toBe(true);
      expect(notice.title + notice.body).not.toMatch(/e-?mail|attention/i);
      expect(notice.body).toMatch(/contact us/);
    }
  });

  it('open claims keep their notice', () => {
    expect(
      claimNotice({ status: 'submitted', accountStatus: 'preparing' }).title
    ).toBe('Claim submitted');
    expect(endedAs({ status: 'submitted' })).toBeNull();
  });
});
