import { describe, expect, it } from 'vitest';
import {
  changeOf,
  dayWithin,
  lastDayOf,
  resolvePeriod,
  startOf,
} from './periods';

/** 15:00 in Berlin on 29 December. */
const now = new Date('2026-12-29T14:00:00Z');

describe('periods', () => {
  it('compares 1–29 December, 15:00, with 1–29 November, 15:00', () => {
    expect(resolvePeriod('month', '2026-12-29', now)).toEqual({
      kind: 'month',
      firstDay: '2026-12-01',
      lastDay: '2026-12-31',
      running: true,
      current: { from: '2026-12-01T00:00:00', to: '2026-12-29T15:00:00' },
      previous: { from: '2026-11-01T00:00:00', to: '2026-11-29T15:00:00' },
    });
  });

  it('starts weeks on Monday and quarters on their first month', () => {
    expect(startOf('week', '2026-12-28')).toBe('2026-12-28');
    expect(startOf('week', '2027-01-03')).toBe('2026-12-28');
    expect(startOf('quarter', '2026-12-29')).toBe('2026-10-01');
    expect(resolvePeriod('week', '2026-12-29', now).previous).toEqual({
      from: '2026-12-21T00:00:00',
      to: '2026-12-22T15:00:00',
    });
    expect(resolvePeriod('quarter', '2026-12-29', now).previous).toEqual({
      from: '2026-07-01T00:00:00',
      // The 90th day of the quarter, like 29 December.
      to: '2026-09-28T15:00:00',
    });
  });

  it('stops at the end of a shorter month', () => {
    const p = resolvePeriod(
      'month',
      '2026-03-30',
      new Date('2026-03-30T13:00:00Z')
    );
    expect(p.previous).toEqual({
      from: '2026-02-01T00:00:00',
      to: '2026-03-01T00:00:00',
    });
    expect(lastDayOf(p.previous)).toBe('2026-02-28');
  });

  it('compares a finished period as a whole', () => {
    const p = resolvePeriod('month', '2026-02-10', now);
    expect(p.running).toBe(false);
    expect(p.current.to).toBe('2026-03-01T00:00:00');
    expect(p.previous).toEqual({
      from: '2026-01-01T00:00:00',
      to: '2026-02-01T00:00:00',
    });
  });

  it('keeps the local time across the change of the clocks', () => {
    // Summer time began on 29 March 2026.
    const p = resolvePeriod(
      'month',
      '2026-04-10',
      new Date('2026-04-10T13:00:00Z')
    );
    expect(p.current.to).toBe('2026-04-10T15:00:00');
    expect(p.previous.to).toBe('2026-03-10T15:00:00');
    // 23:30 UTC on 31 March is April in Berlin.
    expect(
      resolvePeriod('month', '2026-04-01', new Date('2026-03-31T23:30:00Z'))
        .current.to
    ).toBe('2026-04-01T01:30:00');
  });

  it('counts dates without a time on both ends', () => {
    const { current } = resolvePeriod('month', '2026-12-29', now);
    expect(dayWithin('2026-12-29', current)).toBe(true);
    expect(dayWithin('2026-12-30', current)).toBe(false);
    expect(dayWithin('2026-11-30', current)).toBe(false);
  });

  it('names the change', () => {
    expect(changeOf(60, 50)).toEqual({ kind: 'percent', percent: 20 });
    expect(changeOf(0, 3)).toEqual({ kind: 'percent', percent: -100 });
    expect(changeOf(4, 0)).toEqual({ kind: 'new' });
    expect(changeOf(0, 0)).toEqual({ kind: 'none' });
    expect(changeOf(4, null)).toEqual({ kind: 'unavailable' });
  });
});
