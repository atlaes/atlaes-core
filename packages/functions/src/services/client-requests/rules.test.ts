import { describe, expect, it } from 'vitest';
import {
  MORE_TIME_MAX_DAYS,
  chaseFrom,
  clientOrder,
  isRealDate,
  lateForOffice,
  moreTimeProblem,
  moreTimeUntil,
  remindersPaused,
} from './rules';

const today = '2026-12-30';

describe('"I need more time"', () => {
  it('takes a real date after today, up to the limit', () => {
    expect(moreTimeProblem('2026-12-31', today)).toBeNull();
    expect(moreTimeProblem('2027-06-28', today)).toBeNull();
    expect(MORE_TIME_MAX_DAYS).toBe(180);
    for (const bad of [
      today,
      '2026-12-01',
      '2027-06-29',
      '2027-02-30',
      '31.12.2026',
      '',
    ])
      expect(moreTimeProblem(bad, today), bad).toBeTruthy();
    expect(isRealDate('2028-02-29')).toBe(true);
    expect(isRealDate('2027-02-29')).toBe(false);
  });

  it('counts from the first time asked', () => {
    expect(moreTimeUntil(null, today)).toBe('2027-06-28');
    const until = moreTimeUntil('2026-12-01', today, 60);
    expect(until).toBe('2027-01-30');
    expect(moreTimeProblem('2027-01-30', today, until)).toBeNull();
    expect(moreTimeProblem('2027-01-31', today, until)).toBeTruthy();
  });

  it('pauses reminders before that day, not on it', () => {
    const r = {
      state: 'open' as const,
      dueDate: '2027-01-04',
      expectedDate: '2027-01-20',
    };
    expect(chaseFrom(r)).toBe('2027-01-20');
    expect(chaseFrom({ ...r, expectedDate: null })).toBe('2027-01-04');
    expect(chaseFrom({ ...r, state: 'received' })).toBeNull();
    expect(remindersPaused(r, '2027-01-19')).toBe(true);
    expect(remindersPaused(r, '2027-01-20')).toBe(false);
  });

  it('is amber only when later than the office deadline', () => {
    const late = (officeDeadline: string | null, expectedDate: string | null) =>
      lateForOffice({ officeDeadline, expectedDate });
    expect(late('2027-01-10', '2027-01-11')).toBe(true);
    expect(late('2027-01-10', '2027-01-10')).toBe(false);
    expect(late(null, '2027-01-11')).toBe(false);
    expect(late('2027-01-10', null)).toBe(false);
  });
});

it('the client sees what to do first, by date, then what is checked', () => {
  const at = new Date('2026-12-01');
  const r = (
    id: string,
    state: 'open' | 'received' | 'accepted' | 'closed',
    dueDate: string | null
  ) => ({ id, state, dueDate, createdAt: at });
  expect(
    clientOrder([
      r('checked', 'received', '2026-12-01'),
      r('no date', 'open', null),
      r('done', 'accepted', null),
      r('gone', 'closed', null),
      r('later', 'open', '2027-02-01'),
      r('soon', 'open', '2027-01-01'),
    ]).map((x) => x.id)
  ).toEqual(['soon', 'later', 'no date', 'checked']);
});
