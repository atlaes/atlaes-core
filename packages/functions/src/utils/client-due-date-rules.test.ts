/** Requests with a date: the examples of the handover (05-18), and more. */
import { describe, expect, it } from 'vitest';
import {
  documentRemindersSettingSchema,
  DEFAULT_DOCUMENT_REMINDERS,
} from '../services/ops-settings';
import {
  againOnFor,
  clientDateOf,
  defaultClientDate,
  dueDatePlan,
  needsStaffFirst,
  pauseUntil,
  workingDaysBefore,
  type RequestDates,
} from './client-due-date-rules';

const rules = DEFAULT_DOCUMENT_REMINDERS.officeRequests;
const plan = (over: Partial<RequestDates>, startsOn: string | null = null) => {
  const p = dueDatePlan(
    {
      dayZero: '2027-01-04',
      dueDate: '2027-01-18',
      officeDeadline: null,
      ...over,
    },
    rules,
    startsOn
  );
  return [...p.steps.map((s) => `${s.key} ${s.on}`), `task ${p.followUpOn}`];
};

describe('the date for the client', () => {
  it('is 14 days on, or five working days before the office', () => {
    expect(defaultClientDate('2027-01-04', null, rules)).toBe('2027-01-18');
    expect(defaultClientDate('2027-01-04', '2027-01-21', rules)).toBe(
      '2027-01-14'
    );
    expect(defaultClientDate('2027-01-04', '2027-03-31', rules)).toBe(
      '2027-01-18'
    );
  });

  it('counts Berlin holidays: Good Friday and Easter Monday 2027', () => {
    expect(workingDaysBefore('2027-03-31', 5)).toBe('2027-03-22');
  });

  it('goes to staff first when it is today or earlier', () => {
    const date = defaultClientDate('2027-01-04', '2027-01-11', rules);
    expect(date).toBe('2027-01-04');
    expect(needsStaffFirst(date, '2027-01-04')).toBe(true);
    expect(needsStaffFirst('2027-01-05', '2027-01-04')).toBe(false);
  });

  it('stays as told, whatever the office’s own deadline does', () => {
    expect(clientDateOf({ dueDate: '2027-02-10' })).toBe('2027-02-10');
    // A deadline alone is for staff: no date is made up for the client.
    expect(clientDateOf({ dueDate: null })).toBeNull();
  });

  it('a pause past the office deadline ends in time', () => {
    const until = (day: string, today = '2027-01-04') =>
      pauseUntil(day, '2027-01-21', rules, today);
    expect(until('2027-01-14')).toBe('2027-01-14');
    // Five working days before it, also when the pause ends just in time.
    for (const day of ['2027-01-16', '2027-01-20', '2027-01-21'])
      expect(until(day)).toBe('2027-01-15');
    // The deadline has passed: staff decide.
    expect(until('2027-02-10', '2027-01-22')).toBe('2027-02-10');
  });

  it('“again on” too, unless staff chose it knowing the deadline', () => {
    const again = (day: string, chosenOn: string) =>
      againOnFor(day, '2027-01-21', rules, chosenOn);
    expect(again('2027-01-20', '2027-01-10')).toBe('2027-01-15');
    expect(again('2027-01-20', '2027-01-15')).toBe('2027-01-20');
    // The deadline came forward since: at once.
    expect(again('2027-02-10', '2027-01-18')).toBe('2027-01-15');
    expect(again('2027-02-10', '2027-01-22')).toBe('2027-02-10');
  });
});

describe('the reminders', () => {
  it('sent on 4 January without a deadline: 11, 16 and 19 January', () => {
    expect(plan({})).toEqual([
      'r1 2027-01-11',
      'r2 2027-01-16',
      'task 2027-01-19',
    ]);
  });

  it('office deadline 21 January: only the reminder of the 12th', () => {
    expect(
      plan({ dueDate: '2027-01-14', officeDeadline: '2027-01-21' })
    ).toEqual(['r2 2027-01-12', 'task 2027-01-15']);
  });

  it('four days are too few: a person at once, no e-mail', () => {
    expect(plan({ dueDate: '2027-01-08' })).toEqual(['task 2027-01-04']);
    expect(plan({ dueDate: '2027-01-09' })).toEqual([
      'r2 2027-01-07',
      'task 2027-01-10',
    ]);
  });

  it('keeps the first when the second is exactly three days later', () => {
    expect(plan({ dueDate: '2027-01-16' })[0]).toBe('r1 2027-01-11');
    expect(plan({ dueDate: '2027-01-15' })[0]).toBe('r2 2027-01-13');
  });

  it('staff take over when the office leaves too few working days', () => {
    expect(
      plan({ dueDate: '2027-01-20', officeDeadline: '2027-01-21' })
    ).toContain('task 2027-01-15');
    // Fewer than five are left on the day of the request.
    expect(
      plan({ dueDate: '2027-01-08', officeDeadline: '2027-01-08' })
    ).toEqual(['task 2027-01-04']);
  });

  it('no date given: no e-mail, a person after the usual time', () => {
    expect(plan({ dueDate: null })).toEqual(['task 2027-01-19']);
  });

  it('a reason from before the start date does not hide the next one', () => {
    expect(plan({ dueDate: '2027-01-08' }, '2027-01-06')).toEqual([
      'task 2027-01-09',
    ]);
    expect(plan({ dueDate: '2027-01-08' }, '2027-02-01')).toEqual([
      'task 2027-01-09',
    ]);
  });

  it('a moved date: one step for it, or a person at once when it is near', () => {
    const moved = { movedOn: '2027-01-19', remindedBeforeMove: true };
    expect(plan({ ...moved, dueDate: '2027-02-10' })).toEqual([
      'r2:2027-02-10 2027-02-08',
      'task 2027-02-11',
    ]);
    expect(plan({ ...moved, dueDate: '2027-01-23' })).toEqual([
      'task 2027-01-19',
    ]);
  });

  it('a later date from the start keeps the names of the steps', () => {
    expect(plan({ dueDate: '2027-01-25' })).toEqual([
      'r1 2027-01-11',
      'r2 2027-01-23',
      'task 2027-01-26',
    ]);
  });
});

describe('the setting', () => {
  it('is off at first, and old values without this part still read', () => {
    const old = documentRemindersSettingSchema.parse({
      a1002: {},
      evidence: {},
    });
    expect(old.officeRequests).toEqual({
      windowDays: 14,
      officeWorkingDays: 5,
      firstAfterDays: 7,
      lastBeforeDays: 2,
      minSpacingDays: 3,
      shortWindowDays: 5,
      followUpAfterDays: 1,
      startsOn: null,
    });
  });

  it('refuses numbers that contradict each other', () => {
    const ok = (over: object) =>
      documentRemindersSettingSchema.safeParse({ officeRequests: over })
        .success;
    expect(ok({ windowDays: 21, firstAfterDays: 10 })).toBe(true);
    expect(ok({ lastBeforeDays: 5 })).toBe(false);
    expect(ok({ shortWindowDays: 15 })).toBe(false);
    expect(ok({ followUpAfterDays: 0 })).toBe(false);
    expect(ok({ windowDays: 1.5 })).toBe(false);
  });
});
