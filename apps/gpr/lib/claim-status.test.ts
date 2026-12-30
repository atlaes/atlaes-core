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
  });

  it('a claim of another service keeps its own labels', () => {
    expect(claimStatusLabel({ status: 'submitted' })).toBe('Submitted');
    expect(claimStatusLabel({ status: 'processing' })).toBe('Under Review');
  });

  it('a rejected claim asks for nothing', () => {
    expect(
      claimStatusLabel({ status: 'rejected', accountStatus: 'closed' })
    ).toBe('Not continued');
    expect(
      claimStatusLabel({ status: 'rejected', accountStatus: 'ended' })
    ).toBe('Closed');
    expect(claimStatusLabel({ status: 'rejected' })).toBe('Closed');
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
    for (const accountStatus of ['closed', 'stopped', 'ended'] as const) {
      const notice = claimNotice({ status: 'rejected', accountStatus });
      expect(notice.contact).toBe(true);
      expect(notice.title + notice.body).not.toMatch(/e-?mail|attention/i);
      expect(notice.body).toMatch(/contact us/);
      // It may never have been submitted.
      expect(notice.body).not.toMatch(/as submitted/);
    }
  });

  it('not known who ended it: nobody is named', () => {
    for (const claim of [
      { status: 'rejected', accountStatus: 'ended' },
      { status: 'rejected' },
    ] as const) {
      const { title, body } = claimNotice(claim);
      expect(title + '. ' + body).toBe(
        'This application is closed. If you have questions, contact us.'
      );
    }
  });

  it('a decision comes before the closed text', () => {
    const claim = { status: 'rejected', accountStatus: 'decision' } as const;
    expect(claimStatusLabel(claim)).toBe('Decision');
    expect(claimNotice(claim).title).toBe(
      'The pension office has decided on your refund'
    );
  });

  it('names the pension authorities only after the filing', () => {
    for (const status of ['submitted', 'processing'] as const) {
      expect(claimNotice({ status, accountStatus: 'preparing' })).toMatchObject(
        { title: 'We are preparing your application' }
      );
      expect(claimNotice({ status, accountStatus: 'submitted' }).body).toMatch(
        /being processed with the German pension authorities/
      );
    }
  });

  it('without an account state the notice follows the status', () => {
    expect(claimNotice({ status: 'submitted' }).title).toBe('Claim submitted');
    expect(claimNotice({ status: 'processing' }).title).toBe(
      'Claim in progress'
    );
    expect(endedAs({ status: 'submitted' })).toBeNull();
  });
});
