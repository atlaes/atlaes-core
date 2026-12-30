import { describe, expect, it } from 'vitest';
import {
  identityPhase,
  invitationDue,
  invitationPromised,
  manualInvitation,
  mustWait,
  opensOn,
  waitingEnds,
  type IdentityFacts,
  type WindowFacts,
} from './identity-window-rules';

const NONE: WindowFacts = {
  waited: true,
  invitedAt: null,
  invitedFileFrom: null,
  answeredAt: null,
  answeredFileFrom: null,
  changes: null,
  checkedAt: null,
};
const facts = (
  today: string,
  over: Partial<IdentityFacts> = {},
  window: Partial<WindowFacts> = {}
): IdentityFacts => ({
  today,
  windowDays: 45,
  fileFrom: '2027-04-01',
  window: { ...NONE, ...window },
  ...over,
});
const at = (day: string) => new Date(`${day}T10:00:00Z`);
const CHANGED = { residence: true, citizenship: false, work: false };

describe('identity step of an order that waits', () => {
  it('has the dates of the handover', () => {
    expect(opensOn('2027-04-01', 45)).toBe('2027-02-15');
    expect(waitingEnds('2027-04-01')).toBe('March 2027');
    expect(waitingEnds('2027-01-01')).toBe('December 2026');
  });

  it('waits up to the day before, then asks first', () => {
    expect(identityPhase(facts('2027-02-14'))).toBe('waiting');
    expect(identityPhase(facts('2027-02-15'))).toBe('questions');
  });

  it('is open at once for an order inside the window', () => {
    for (const day of ['2027-02-15', '2027-03-20', '2027-04-02'])
      expect(mustWait('2027-04-01', 45, day)).toBe(false);
    // 46 days before: early.
    expect(mustWait('2027-04-01', 45, '2027-02-14')).toBe(true);
    expect(mustWait(null, 45, '2027-02-14')).toBe(false);
    // Also when the number of days is lowered afterwards.
    expect(
      identityPhase(facts('2027-02-20', { windowDays: 10 }, { waited: false }))
    ).toBe('open');
  });

  it('is open for orders from before this step', () => {
    expect(identityPhase(facts('2027-01-10', { window: null }))).toBe('open');
  });

  it('who waited is asked and invited, whatever happens to the date', () => {
    for (const over of [
      { windowDays: 180 },
      { fileFrom: '2027-01-20' },
      { fileFrom: '2027-01-05' },
      { fileFrom: null },
    ]) {
      const f = facts('2027-01-10', over);
      expect(identityPhase(f)).toBe('questions');
      expect(invitationDue(f, '2027-01-01')).toBe(true);
    }
  });

  it('an unchecked change keeps it closed on every date', () => {
    const changed = {
      answeredAt: at('2027-02-16'),
      answeredFileFrom: '2027-04-01',
      changes: CHANGED,
    };
    for (const fileFrom of [null, '2027-02-17', '2027-04-01', '2028-01-01'])
      expect(identityPhase(facts('2027-02-18', { fileFrom }, changed))).toBe(
        'review'
      );
  });

  it('opens after "nothing changed", and waits for staff after a change', () => {
    const answered = {
      answeredAt: at('2027-02-16'),
      answeredFileFrom: '2027-04-01',
    };
    expect(identityPhase(facts('2027-02-16', {}, answered))).toBe('open');
    const changed = { ...answered, changes: CHANGED };
    expect(identityPhase(facts('2027-02-16', {}, changed))).toBe('review');
    expect(
      identityPhase(
        facts('2027-02-18', {}, { ...changed, checkedAt: at('2027-02-18') })
      )
    ).toBe('open');
  });

  it('a new filing date asks and invites nobody again by itself', () => {
    const invited = {
      invitedAt: at('2027-02-15'),
      invitedFileFrom: '2027-04-01',
    };
    const answered = {
      ...invited,
      answeredAt: at('2027-02-16'),
      answeredFileFrom: '2027-04-01',
    };
    for (const [fileFrom, opening] of [
      ['2027-04-02', '2027-02-16'],
      ['2027-10-01', '2027-08-17'],
    ]) {
      const f = (today: string, w: Partial<WindowFacts>) =>
        facts(today, { fileFrom }, w);
      // Outside the 45 days again: it waits for the new day.
      expect(identityPhase(f('2027-02-15', answered))).toBe('waiting');
      expect(manualInvitation(f('2027-02-15', answered))).toBe('later');
      expect(identityPhase(f(opening, answered))).toBe('open');
      expect(identityPhase(f(opening, invited))).toBe('questions');
      for (const w of [invited, answered]) {
        expect(invitationDue(f(opening, w), '2027-01-01')).toBe(false);
        expect(manualInvitation(f(opening, w))).toBe('now');
      }
    }
    // Before the automatic one there is nothing to send again.
    expect(manualInvitation(facts('2027-02-15'))).toBeNull();
  });

  it('an earlier filing date asks and invites nobody twice', () => {
    const before = {
      invitedAt: at('2027-02-15'),
      invitedFileFrom: '2027-04-01',
    };
    const earlier = { fileFrom: '2027-03-01' };
    expect(
      invitationDue(facts('2027-02-20', earlier, before), '2027-01-01')
    ).toBe(false);
  });

  it('a changed number of days closes no step that was opened', () => {
    const invited = {
      invitedAt: at('2027-02-15'),
      invitedFileFrom: '2027-04-01',
    };
    expect(
      identityPhase(facts('2027-02-20', { windowDays: 30 }, invited))
    ).toBe('questions');
  });

  it('invites once, from the opening day, also when switched on late', () => {
    const due = (today: string, startsOn: string | null, w = {}) =>
      invitationDue(facts(today, {}, w), startsOn);
    expect(due('2027-02-14', '2027-01-01')).toBe(false);
    expect(due('2027-02-15', '2027-01-01')).toBe(true);
    expect(due('2027-02-15', null)).toBe(false);
    expect(due('2027-02-20', '2027-02-21')).toBe(false);
    // The day passed before the setting began.
    expect(due('2027-02-20', '2027-02-20')).toBe(true);
    expect(due('2027-04-02', '2027-04-02')).toBe(true);
    expect(
      due('2027-02-16', '2027-01-01', {
        invitedAt: at('2027-02-15'),
        invitedFileFrom: '2027-04-01',
      })
    ).toBe(false);
    expect(
      invitationDue(facts('2027-02-20', {}, { waited: false }), '2027-01-01')
    ).toBe(false);
  });

  it('promises the e-mail only for a day on which it is sent', () => {
    expect(invitationPromised('2027-02-15', null)).toBe(false);
    expect(invitationPromised('2027-02-15', '2027-02-16')).toBe(false);
    expect(invitationPromised('2027-02-15', '2027-02-15')).toBe(true);
  });
});
