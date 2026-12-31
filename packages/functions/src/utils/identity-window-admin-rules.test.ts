/** Admin app: lib/identity-window-rules.ts and the task's link. */
import { describe, expect, it } from 'vitest';
import {
  changeList,
  checkBody,
  identityHistoryTitle,
  needsCheck,
  uninvitedText,
  windowBody,
} from '../../../../apps/admin/lib/identity-window-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';

describe('identity step on the claim page', () => {
  it('lists what changed and needs a note to settle it', () => {
    expect(
      changeList({ residence: true, citizenship: false, work: true })
    ).toEqual([
      'Moved to another address or country',
      'Started working in Germany or another country',
    ]);
    expect(checkBody('  ', true)).toBeNull();
    expect(checkBody(' ok ', false)).toEqual({ note: 'ok', notify: false });
  });

  it('an unchecked change can be settled in every phase', () => {
    const changes = { residence: true, citizenship: false, work: false };
    expect(needsCheck({ changes, checkedAt: null })).toBe(true);
    expect(needsCheck({ changes, checkedAt: '2027-02-18' })).toBe(false);
    expect(needsCheck({ changes: null, checkedAt: null })).toBe(false);
  });

  it('counts who is left without an invitation', () => {
    const text = (open: number, waiting: number, sending: boolean) =>
      uninvitedText({ open, waiting, sending });
    expect(text(0, 0, false)).toBeNull();
    expect(text(0, 3, true)).toBeNull();
    expect(text(2, 1, false)).toBe(
      'No invitations are sent now. 2 clients can confirm their identity and had no invitation; 1 client still waits for their day.'
    );
    expect(text(1, 5, true)).toMatch(/^1 client can .* The daily job sends it/);
  });

  it('names its own history entries only', () => {
    expect(identityHistoryTitle({ action: 'identity_no_change' })).toMatch(
      /nothing has changed/
    );
    expect(identityHistoryTitle({ action: 'review_approved' })).toBeNull();
    expect(identityHistoryTitle({})).toBeNull();
  });

  it('the task leads to the card', () => {
    const task = {
      type: 'identity_change_review',
      claim: { id: 'c1' },
      source: { type: 'claim_identity', id: 'c1' },
    };
    expect(taskTarget(task as never, true)).toMatchObject({
      path: '/claims/c1',
      hash: 'identity',
    });
  });

  it('days are whole numbers from 1 to 180; no date means off', () => {
    expect(windowBody('45', '')).toEqual({
      windowDays: 45,
      invitationStartsOn: null,
    });
    expect(windowBody('45', '2027-01-04')?.invitationStartsOn).toBe(
      '2027-01-04'
    );
    for (const days of ['', '0', '181', '4.5', 'x'])
      expect(windowBody(days, '')).toBeNull();
  });
});
