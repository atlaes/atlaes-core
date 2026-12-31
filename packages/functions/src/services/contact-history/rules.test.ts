import { describe, expect, it } from 'vitest';
import { permissionOf, scheduleOptional, type PlannedItem } from './rules';

const at = (day: number) => new Date(Date.UTC(2027, 0, day));
const none = { choices: [], reviewOptOutAt: null, remindersStoppedAt: null };
const said = (choice: 'given' | 'opted_out' | 'cleared', day: number) => [
  { id: 'c', choice, byStaff: false, at: at(day) },
];

describe('permission for optional e-mails', () => {
  it('is not given until the client gives it', () => {
    expect(permissionOf(none).state).toBe('not_given');
    expect(permissionOf({ ...none, choices: said('cleared', 3) }).state).toBe(
      'not_given'
    );
    expect(permissionOf({ ...none, choices: said('given', 3) })).toEqual({
      state: 'given',
      id: 'c',
      since: at(3),
    });
  });
  it('an opt-out from reviews or reminders counts', () => {
    expect(permissionOf({ ...none, reviewOptOutAt: at(4) })).toMatchObject({
      state: 'opted_out',
      from: 'review',
    });
    expect(
      permissionOf({
        ...none,
        choices: said('given', 3),
        remindersStoppedAt: at(4),
      })
    ).toMatchObject({ state: 'opted_out', from: 'reminders' });
  });
  it('a permission given after such an opt-out is the newer word', () => {
    expect(
      permissionOf({
        choices: said('given', 5),
        reviewOptOutAt: at(4),
        remindersStoppedAt: at(2),
      }).state
    ).toBe('given');
  });
  it('the opt-out from all counts by itself', () => {
    expect(
      permissionOf({ ...none, choices: said('opted_out', 6) })
    ).toMatchObject({ state: 'opted_out', from: 'optional' });
  });
});

const item = (kind: PlannedItem['kind'], dueOn: string): PlannedItem => ({
  id: kind,
  kind,
  dueOn,
});
const days = (
  items: PlannedItem[],
  last: string | null = null,
  today = '2027-01-01'
) =>
  Object.fromEntries(
    [...scheduleOptional(items, last, today)].map(([id, d]) => [
      id,
      d.movedReason ? `${d.plannedOn} moved` : d.plannedOn,
    ])
  );

describe('seven days between optional e-mails', () => {
  it('the example of the handover', () => {
    const tax = item('income_tax', '2027-01-17');
    const referral = item('referral', '2027-01-15');
    expect(days([item('company_pension', '2027-01-15')])).toEqual({
      company_pension: '2027-01-15',
    });
    // Sent on the 15th.
    expect(days([tax, referral], '2027-01-15', '2027-01-15')).toEqual({
      income_tax: '2027-01-22 moved',
      referral: '2027-01-29 moved',
    });
    expect(days([referral], '2027-01-15', '2027-01-15')).toEqual({
      referral: '2027-01-22 moved',
    });
  });
  it('the earlier due date goes first, on a tie the company pension', () => {
    const pension = item('company_pension', '2027-01-15');
    expect(days([pension, item('income_tax', '2027-01-14')])).toEqual({
      income_tax: '2027-01-14',
      company_pension: '2027-01-21 moved',
    });
    expect(days([item('income_tax', '2027-01-15'), pension])).toEqual({
      company_pension: '2027-01-15',
      income_tax: '2027-01-22 moved',
    });
  });
  it('a referral never moves a service, and uses a gap that is wide enough', () => {
    expect(
      days([item('referral', '2027-01-10'), item('income_tax', '2027-01-15')])
    ).toEqual({ income_tax: '2027-01-15', referral: '2027-01-22 moved' });
    expect(
      days([item('referral', '2027-01-10'), item('income_tax', '2027-03-01')])
    ).toEqual({ income_tax: '2027-03-01', referral: '2027-01-10' });
  });
  it('one that did not go out on its day moves nobody any more', () => {
    const both = [
      item('company_pension', '2027-01-15'),
      item('income_tax', '2027-01-17'),
      item('referral', '2027-01-16'),
    ];
    expect(days(both, null, '2027-01-15')).toEqual({
      company_pension: '2027-01-15',
      income_tax: '2027-01-22 moved',
      referral: '2027-01-29 moved',
    });
    expect(days(both, null, '2027-01-16')).toEqual({
      company_pension: '2027-01-15',
      income_tax: '2027-01-17',
      referral: '2027-01-24 moved',
    });
    // Only what was really sent counts after that.
    expect(days(both, null, '2027-03-01')).toEqual({
      company_pension: '2027-01-15',
      income_tax: '2027-01-17',
      referral: '2027-01-16',
    });
  });
});
