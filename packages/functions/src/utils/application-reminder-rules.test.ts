import { describe, expect, it } from 'vitest';
import {
  pauseAction,
  remindersBody,
  reminderText,
  type ReminderStatus,
} from '../../../../apps/admin/lib/application-reminder-rules';
import {
  nextReminder,
  reminderDue,
  reminderOutcome,
  type ReminderFacts,
} from './application-reminder-rules';

const at = (iso: string) => new Date(`${iso}:00Z`);
const A = at('2027-01-10T10:00');
const facts = (over: Partial<ReminderFacts> = {}): ReminderFacts => ({
  firstHours: 24,
  secondDays: 7,
  startsOn: '2027-01-01',
  activityAt: A,
  sent: {},
  stoppedAt: null,
  pausedAt: null,
  resumedAt: null,
  ...over,
});
const FIRST_SENT = { application_first: at('2027-01-11T10:15') };

describe('reminders of an unfinished application', () => {
  it('24 hours and seven days after the last step, once each', () => {
    const f = facts();
    expect(reminderDue(f, at('2027-01-11T09:59'))).toBeNull();
    expect(reminderDue(f, at('2027-01-11T10:00'))).toBe('application_first');
    const g = facts({ sent: FIRST_SENT });
    expect(reminderDue(g, at('2027-01-12T10:00'))).toBeNull();
    expect(reminderDue(g, at('2027-01-17T09:59'))).toBeNull();
    expect(reminderDue(g, at('2027-01-17T10:00'))).toBe('application_second');
    const both = { ...FIRST_SENT, application_second: at('2027-01-17T10:15') };
    expect(nextReminder(facts({ sent: both }), at('2027-01-17T11:00'))).toBe(
      null
    );
  });

  it('a new step moves what is to come and gives no third e-mail', () => {
    const later = facts({
      sent: FIRST_SENT,
      activityAt: at('2027-01-14T08:00'),
    });
    expect(reminderDue(later, at('2027-01-15T08:30'))).toBeNull();
    expect(reminderDue(later, at('2027-01-17T10:00'))).toBeNull();
    expect(reminderDue(later, at('2027-01-21T08:00'))).toBe(
      'application_second'
    );
    // The second went out alone: the first does not follow it.
    const onlySecond = facts({
      sent: { application_second: at('2027-01-17T10:15') },
      activityAt: at('2027-01-20T10:00'),
    });
    expect(nextReminder(onlySecond, at('2027-01-21T10:00'))).toBeNull();
  });

  it('none: not begun, off, stopped, paused', () => {
    const now = at('2027-01-11T10:15');
    for (const over of [
      { activityAt: null },
      { startsOn: null },
      { stoppedAt: A },
      { pausedAt: A },
    ])
      expect(nextReminder(facts(over), now)).toBeNull();
  });

  it('nothing for what fell due before the start date', () => {
    const f = facts({ startsOn: '2027-01-12' });
    expect(reminderDue(f, at('2027-01-11T10:15'))).toBeNull();
    expect(reminderDue(f, at('2027-01-12T09:00'))).toBeNull();
    expect(reminderDue(f, at('2027-01-17T10:15'))).toBe('application_second');
  });

  it('what fell due in a pause or an outage is dropped', () => {
    const resumed = facts({ resumedAt: at('2027-01-11T12:00') });
    expect(reminderDue(resumed, at('2027-01-11T12:15'))).toBeNull();
    expect(nextReminder(resumed, at('2027-01-11T12:15'))?.kind).toBe(
      'application_second'
    );
    expect(reminderDue(facts(), at('2027-01-12T10:01'))).toBeNull();
  });

  it('what followed each e-mail', () => {
    const first = { sentAt: at('2027-01-11T10:15') };
    const none = { sent: true, returned: false, ordered: false };
    expect(
      reminderOutcome({
        first,
        second: null,
        lastActivityAt: A,
        orderedAt: null,
      }).application_first
    ).toEqual(none);
    const back = at('2027-01-12T09:00');
    expect(
      reminderOutcome({
        first,
        second: null,
        lastActivityAt: back,
        orderedAt: back,
      }).application_first
    ).toEqual({ sent: true, returned: true, ordered: true });
    // Came back after the second only: that one gets the credit.
    const end = at('2027-01-18T09:00');
    expect(
      reminderOutcome({
        first,
        second: { sentAt: at('2027-01-17T10:15'), activityAt: A },
        lastActivityAt: end,
        orderedAt: end,
      })
    ).toEqual({
      application_first: none,
      application_second: { sent: true, returned: true, ordered: true },
    });
  });
});

describe('admin: reminders on the sign-up row', () => {
  const status = (over: Partial<ReminderStatus> = {}): ReminderStatus => ({
    sent: [],
    stoppedAt: null,
    pausedAt: null,
    next: { kind: 'application_first', dueAt: '2027-01-11' },
    ...over,
  });
  const text = (s: ReminderStatus, open = true) =>
    reminderText(s, open, (d) => d);

  it('says what went out, what comes and why nothing comes', () => {
    expect(text(status())).toBe('Reminders: first due 2027-01-11');
    const sent = [{ kind: 'application_first' as const, sentAt: '2027-01-11' }];
    expect(text(status({ sent, next: null }))).toBe(
      'Reminders: first sent 2027-01-11'
    );
    expect(text(status({ sent, stoppedAt: '2027-01-12' }))).toBe(
      'Reminders: first sent 2027-01-11 · stopped by the client 2027-01-12'
    );
    expect(text(status({ pausedAt: '2027-01-12', next: null }))).toBe(
      'Reminders: paused 2027-01-12'
    );
    expect(text(status(), false)).toBe('Reminders: none');
  });

  it('can be paused while something may still come', () => {
    expect(pauseAction(status(), true)).toBe('pause');
    expect(pauseAction(status({ pausedAt: 'x' }), true)).toBe('resume');
    expect(pauseAction(status({ stoppedAt: 'x' }), true)).toBeNull();
    expect(pauseAction(status(), false)).toBeNull();
  });

  it('the settings form', () => {
    expect(remindersBody('24', '7', '')).toEqual({
      firstHours: 24,
      secondDays: 7,
      startsOn: null,
    });
    expect(remindersBody('48', '2', '')).toBeNull();
    expect(remindersBody('', '7', '')).toBeNull();
  });
});
