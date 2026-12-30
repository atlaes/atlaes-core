import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKING_CALENDAR } from '../services/ops-settings';
import { addDaysIso } from '../services/payout-flow/deadlines';
import { berlinHolidays } from './berlin-holidays';
import { can, type StaffRole } from './staff-roles';
import {
  STAFF_TASK_TYPES,
  mayAssign,
  mayChange,
  mayEdit,
  mayOwn,
  mayRaise,
  lastAlertedDueDate,
  maySee,
  overdueAlertDay,
  taskDueDate,
} from './staff-tasks';

const viewer = (id: string, role: StaffRole) => ({ id, role });
const task = (
  over: Partial<{
    ownerId: string | null;
    createdBy: string | null;
    type: string;
  }>
) => ({
  ownerId: 'a' as string | null,
  createdBy: null as string | null,
  type: 'general',
  ...over,
});

describe('due dates of automatic tasks', () => {
  const none = new Set<string>();

  it('counts the next Berlin working day as day one', () => {
    // Handover example: a letter received Monday is due Tuesday.
    expect(taskDueDate('drv_letter', '2027-01-11', none)).toBe('2027-01-12');
    expect(taskDueDate('application_review', '2027-01-11', none)).toBe(
      '2027-01-13'
    );
    // Friday: over the weekend. Saturday: the first day is Monday.
    expect(taskDueDate('drv_letter', '2027-01-15', none)).toBe('2027-01-18');
    expect(taskDueDate('application_review', '2027-01-16', none)).toBe(
      '2027-01-19'
    );
  });

  it('skips closed days', () => {
    const closed = new Set(['2027-01-12']);
    expect(taskDueDate('drv_letter', '2027-01-11', closed)).toBe('2027-01-13');
  });

  it('knows the Berlin holidays without a list to extend', () => {
    // 8 March (a Monday in 2027) is a holiday in Berlin.
    expect(taskDueDate('drv_letter', '2027-03-05', none)).toBe('2027-03-09');
    // Easter 2028 and 2035, New Year across the year end.
    expect(taskDueDate('drv_letter', '2028-04-13', none)).toBe('2028-04-18');
    expect(taskDueDate('drv_letter', '2035-03-22', none)).toBe('2035-03-27');
    expect(taskDueDate('drv_letter', '2030-12-31', none)).toBe('2031-01-02');
  });

  it('agrees with the calendar in Settings but for 8 March', () => {
    expect(berlinHolidays(2027).filter((d) => d !== '2027-03-08')).toEqual(
      DEFAULT_WORKING_CALENDAR.closures
        .map((c) => c.date)
        .filter((d) => d.startsWith('2027'))
    );
    // Payouts count with that calendar: nothing regional in it.
    expect(
      DEFAULT_WORKING_CALENDAR.closures.some((c) => c.date.endsWith('-03-08'))
    ).toBe(false);
  });

  it('uses the target from Settings', () => {
    expect(taskDueDate('drv_letter', '2027-01-11', none, 3)).toBe('2027-01-14');
    expect(taskDueDate('drv_letter', '2027-01-11', none, 0)).toBe('2027-01-11');
  });

  it('puts a payment alert on the day itself', () => {
    expect(taskDueDate('payout_alert', '2027-01-11', none)).toBe('2027-01-11');
  });
});

describe('the alert for an overdue task', () => {
  const none = new Set<string>();

  it('comes after one full working day overdue', () => {
    // Handover example: due Tuesday, overdue Wednesday, flagged Thursday.
    expect(overdueAlertDay('2027-01-12', 1, none)).toBe('2027-01-14');
    // Due Friday: Monday is the full day. Due on a weekend: the same.
    expect(overdueAlertDay('2027-01-15', 1, none)).toBe('2027-01-19');
    expect(overdueAlertDay('2027-01-16', 1, none)).toBe('2027-01-19');
    expect(overdueAlertDay('2027-01-12', 0, none)).toBe('2027-01-13');
    expect(overdueAlertDay('2027-01-12', 3, none)).toBe('2027-01-18');
  });

  it('knows the latest due date for a day', () => {
    // The mirror of overdueAlertDay, over holidays and weekends.
    for (const fullDays of [0, 1, 3, 30])
      for (
        let day = '2027-03-01';
        day < '2027-04-10';
        day = addDaysIso(day, 1)
      ) {
        const last = lastAlertedDueDate(day, fullDays, none);
        expect(overdueAlertDay(last, fullDays, none) <= day).toBe(true);
        expect(
          overdueAlertDay(addDaysIso(last, 1), fullDays, none) > day ||
            addDaysIso(last, 1) === day
        ).toBe(true);
      }
  });

  it('does not count holidays and closed days', () => {
    // 8 March 2027, a Monday, is a holiday in Berlin.
    expect(overdueAlertDay('2027-03-05', 1, none)).toBe('2027-03-10');
    expect(overdueAlertDay('2027-01-12', 1, new Set(['2027-01-13']))).toBe(
      '2027-01-15'
    );
  });
});

describe('who may do what', () => {
  it('a case manager works on own, unowned and self-created tasks', () => {
    const v = viewer('me', 'case_manager');
    expect(maySee(v, task({}))).toBe(true);
    expect(mayChange(v, task({}))).toBe(false);
    expect(mayAssign(v, task({}))).toBe(false);
    for (const t of [
      task({ ownerId: 'me' }),
      task({ ownerId: null }),
      task({ createdBy: 'me' }),
    ])
      expect(mayChange(v, t) && mayAssign(v, t)).toBe(true);
    expect(mayChange(viewer('me', 'manager'), task({}))).toBe(true);
  });

  it('any case staff raise the priority, the owner or a manager lower it', () => {
    const v = viewer('me', 'case_manager');
    expect(mayRaise(v)).toBe(true);
    expect(mayRaise(viewer('me', 'caller'))).toBe(false);
    expect(mayEdit(v, task({}))).toBe(false);
    expect(mayEdit(v, task({ ownerId: null, createdBy: 'me' }))).toBe(false);
    expect(mayEdit(v, task({ ownerId: 'me' }))).toBe(true);
    expect(mayEdit(viewer('me', 'manager'), task({}))).toBe(true);
    const call = task({ ownerId: 'me', type: 'pension_office_call' });
    expect(mayEdit(viewer('me', 'caller'), call)).toBe(false);
  });

  it('a caller has their own calls and those nobody owns, and assigns nothing', () => {
    const v = viewer('me', 'caller');
    const call = task({ ownerId: 'me', type: 'pension_office_call' });
    expect(maySee(v, call) && mayChange(v, call)).toBe(true);
    expect(mayAssign(v, call)).toBe(false);
    const free = { ...call, ownerId: null };
    expect(maySee(v, free) && mayChange(v, free)).toBe(true);
    expect(mayAssign(v, free)).toBe(false);
    expect(maySee(v, { ...call, ownerId: 'other', createdBy: 'me' })).toBe(
      false
    );
    expect(maySee(v, task({ ownerId: null }))).toBe(false);
    expect(maySee(v, task({ ownerId: 'me' }))).toBe(false);
  });

  it('the owner needs the right of the task type', () => {
    for (const [type, def] of Object.entries(STAFF_TASK_TYPES))
      expect(mayOwn('caller', type), type).toBe(can('caller', def.capability));
    expect(mayOwn('manager', 'unknown')).toBe(false);
  });
});
