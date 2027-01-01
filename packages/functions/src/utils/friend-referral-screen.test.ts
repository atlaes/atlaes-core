/** The friend referral screens of the admin (apps/admin/lib). */
import { describe, expect, it } from 'vitest';
import {
  ENTRY_TEXT,
  HOLD_TEXT,
  actionLabel,
  cutText,
  eur,
  missingFor,
  needsConfirmation,
  rewardActions,
  rewardState,
} from '../../../../apps/admin/lib/friend-referral-rules';
import { taskTarget } from '../../../../apps/admin/lib/staff-home-rules';
import { FRIEND_ENTRIES, HOLD_REASONS } from './friend-referral-rules';

describe('friend referral screens', () => {
  it('have a text for everything the server knows', () => {
    expect(Object.keys(HOLD_TEXT).sort()).toEqual(
      Object.keys(HOLD_REASONS).sort()
    );
    expect(Object.keys(ENTRY_TEXT).sort()).toEqual([...FRIEND_ENTRIES].sort());
    expect(eur(5000)).toBe('€50');
    expect(eur(812345)).toBe('€8,123.45');
  });

  it('open from the task, not on the claim of the friend', () => {
    const task = {
      type: 'friend_reward',
      source: { type: 'friend_reward', id: 'r1' },
      claim: { id: 'c1' },
    } as unknown as Parameters<typeof taskTarget>[0];
    expect(taskTarget(task, true)?.path).toBe('/friend-referrals');
  });

  it('offer what the state allows', () => {
    const at = (status: 'review' | 'held' | 'approved' | 'declined') => ({
      status,
      settled: null,
    });
    expect(rewardActions(at('held'))).toEqual(['approve', 'decline']);
    expect(rewardActions(at('declined'))).toEqual(['reopen']);
    expect(rewardActions(at('approved'))).toEqual(['settle', 'decline']);
    expect(actionLabel('decline', 'approved')).toBe('Take the approval back');
    expect(actionLabel('decline', 'held')).toBe('Decline');
    expect(cutText(200, 200)).toBeNull();
    expect(cutText(200, 260)).toMatch(/200 of 260/);
    const paid = { status: 'approved' as const, settled: {} };
    expect(rewardActions(paid)).toEqual([]);
    expect(rewardState(paid).tone).toBe('good');
  });

  it('record a transfer from before the cancellation, then decide', () => {
    const late = { goneOn: '2027-01-10' };
    const held = { status: 'held' as const, settled: null, late };
    expect(rewardActions(held)).toEqual(['approve', 'decline', 'late']);
    expect(rewardActions({ ...held, status: 'declined' })).toEqual([
      'reopen',
      'late',
    ]);
    const paid = {
      status: 'approved' as const,
      settled: {},
      recovery: { state: 'open' as const },
    };
    expect(rewardActions(paid)).toEqual(['get_back', 'keep']);
    expect(rewardState(paid).tone).toBe('bad');
    expect(rewardActions({ ...paid, recovery: { state: 'keep' } })).toEqual([]);

    expect(needsConfirmation(late, '2027-01-09')).toBe(false);
    expect(needsConfirmation(late, '2027-01-10')).toBe(true);
    const r = { holdReasons: ['refund_gone' as const], late };
    const form = { note: 'By hand', partnerNotPaid: false, day: '' };
    expect(missingFor('late', r, form)).toMatch(/day/);
    expect(missingFor('late', r, { ...form, day: '2027-01-09' })).toBeNull();
    expect(
      missingFor(
        'late',
        { ...r, late: { ...late, approvedOn: '2027-01-08' } },
        { ...form, day: '2027-01-07' }
      )
    ).toMatch(/before the approval/);
    const after = { ...form, day: '2027-01-10' };
    expect(missingFor('late', r, after)).toMatch(/words/);
    expect(
      missingFor('late', r, { ...after, madeAnyway: 'It was' })
    ).toBeNull();
    expect(missingFor('keep', r, { ...form, note: '' })).toMatch(/reason/);
  });

  it('ask for the reason and the partner check of a held reward', () => {
    const form = { note: '', partnerNotPaid: false, day: '' };
    expect(missingFor('approve', { holdReasons: [] }, form)).toBeNull();
    expect(missingFor('decline', { holdReasons: [] }, form)).toMatch(/reason/);
    expect(missingFor('settle', { holdReasons: [] }, form)).toMatch(/day/);
    const held = { holdReasons: ['partner' as const] };
    expect(missingFor('approve', held, form)).toMatch(/reason/);
    const noted = { ...form, note: 'Checked' };
    expect(missingFor('approve', held, noted)).toMatch(/partner/);
    expect(
      missingFor('approve', held, { ...noted, partnerNotPaid: true })
    ).toBeNull();
  });
});
