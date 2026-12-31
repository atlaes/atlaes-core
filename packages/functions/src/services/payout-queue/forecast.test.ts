/** Spec v1.5 (18 Dec 2026), part C and acceptance tests D. */
import { describe, expect, it } from 'vitest';
import {
  planTransfers,
  proposeParts,
  splitProblem,
  type ForecastLine,
} from './forecast';
import {
  businessDayN,
  businessDaysElapsed,
  nextBusinessDay,
  NO_CLOSURES,
} from '../working-days';

const LIMIT = 50_000;
// Friday; the next working day is Monday 21 Dec.
const FRI = '2026-12-18';
const MON = '2026-12-21';
const TUE = '2026-12-22';

const plan = (
  lines: ForecastLine[],
  used: Record<string, number> = {},
  today = FRI
) =>
  planTransfers({
    today,
    limit: LIMIT,
    closures: NO_CLOSURES,
    usedByDate: new Map(Object.entries(used)),
    lines,
  });

describe('working days', () => {
  it('counts the next working day as day 1', () => {
    // Signed Wednesday 2 Dec 2026: day 8 and day 10 of the spec.
    expect(businessDayN('2026-12-02', 8, NO_CLOSURES)).toBe('2026-12-14');
    expect(businessDayN('2026-12-02', 10, NO_CLOSURES)).toBe('2026-12-16');
    // Credited Monday 2 Nov 2026: day 7, first alert and escalation.
    expect(businessDaysElapsed('2026-11-02', '2026-11-11', NO_CLOSURES)).toBe(
      7
    );
    expect(businessDaysElapsed('2026-11-02', '2026-11-12', NO_CLOSURES)).toBe(
      8
    );
    expect(businessDaysElapsed('2026-11-02', '2026-11-18', NO_CLOSURES)).toBe(
      12
    );
    expect(businessDaysElapsed('2026-11-02', '2026-11-02', NO_CLOSURES)).toBe(
      0
    );
  });

  it('skips weekends and closures', () => {
    const closed = new Set(['2026-12-24', '2026-12-25']);
    expect(nextBusinessDay('2026-12-23', closed)).toBe('2026-12-28');
  });
});

describe('daily limit forecast', () => {
  it('previews what each transfer leaves and does not change when one is paid', () => {
    const next: ForecastLine = { id: 'b', amount: 2_000 };
    const before = plan([{ id: 'a', amount: 28_000 }, next], { [FRI]: 7_500 });
    expect(before.get('a')).toEqual({ date: FRI, leftAfter: 14_500 });
    const after = plan([next], { [FRI]: 35_500 });
    expect(after.get('b')).toEqual(before.get('b'));
  });

  it('moves an ordinary transfer to the next working day and keeps the order', () => {
    const p = plan(
      [
        { id: 'first', amount: 9_950 },
        { id: 'later', amount: 100 },
      ],
      { [FRI]: 47_500 }
    );
    expect(p.get('first')).toEqual({ date: MON, leftAfter: 40_050 });
    // 100 would still fit today, but it was signed later.
    expect(p.get('later')?.date).toBe(MON);
  });

  it('leaves out held rows', () => {
    const p = plan([
      { id: 'held', amount: 40_000, blocked: true },
      { id: 'next', amount: 20_000 },
    ]);
    expect(p.has('held')).toBe(false);
    expect(p.get('next')).toEqual({ date: FRI, leftAfter: 30_000 });
  });

  it('proposes 50,000 + 28,000 for 78,000', () => {
    const p = plan([{ id: 'x', amount: 78_000 }]);
    expect(p.get('x')?.proposal).toEqual([
      { amount: 50_000, date: FRI },
      { amount: 28_000, date: MON },
    ]);
  });

  it('starts a day later when today leaves too little for two parts', () => {
    const p = plan([{ id: 'x', amount: 78_000 }], { [FRI]: 30_000 });
    expect(p.get('x')?.proposal).toEqual([
      { amount: 50_000, date: MON },
      { amount: 28_000, date: TUE },
    ]);
  });

  it('uses the free capacity of the first day', () => {
    const p = plan([{ id: 'x', amount: 78_000 }], { [FRI]: 7_500 });
    expect(p.get('x')?.proposal).toEqual([
      { amount: 42_500, date: FRI },
      { amount: 35_500, date: MON },
    ]);
  });

  it('worked example: second part and ATLAES after 7,500 on day 2', () => {
    const p = plan(
      [
        {
          id: 'part2',
          amount: 28_000,
          part: { releaseId: 'r', number: 2, plannedOn: MON },
        },
        { id: 'atlaes', amount: 2_321.5 },
      ],
      { [FRI]: 50_000, [MON]: 7_500 }
    );
    expect(p.get('part2')).toEqual({ date: MON, leftAfter: 14_500 });
    expect(p.get('atlaes')).toEqual({ date: MON, leftAfter: 12_178.5 });
  });

  it('keeps an overdue first part and its second part on separate days', () => {
    const p = plan(
      [
        {
          id: 'p1',
          amount: 30_000,
          part: { releaseId: 'r', number: 1, plannedOn: FRI },
        },
        {
          id: 'p2',
          amount: 20_000,
          part: { releaseId: 'r', number: 2, plannedOn: MON },
        },
      ],
      {},
      MON
    );
    expect(p.get('p1')?.date).toBe(MON);
    expect(p.get('p2')?.date).toBe(TUE);
  });

  it('plans more than two days for amounts over 100,000', () => {
    expect(
      proposeParts(120_000, FRI, LIMIT, NO_CLOSURES)?.map((x) => x.amount)
    ).toEqual([50_000, 50_000, 20_000]);
  });
});

describe('split check', () => {
  const check = (parts: [number, string][]) =>
    splitProblem(
      parts.map(([amount, date]) => ({ amount, date })),
      78_000,
      LIMIT,
      NO_CLOSURES,
      FRI
    );
  it('accepts an adjusted split and rejects the rest', () => {
    expect(
      check([
        [40_000, FRI],
        [38_000, MON],
      ])
    ).toBeNull();
    expect(
      check([
        [40_000, FRI],
        [38_000, FRI],
      ])
    ).toMatch(/later day/);
    expect(
      check([
        [40_000, FRI],
        [37_999.99, MON],
      ])
    ).toMatch(/add up/);
    expect(
      check([
        [51_000, FRI],
        [27_000, MON],
      ])
    ).toMatch(/daily limit/);
    expect(
      check([
        [40_000, '2026-12-19'],
        [38_000, MON],
      ])
    ).toMatch(/working days/);
    expect(
      check([
        [78_000, FRI],
        [0, MON],
      ])
    ).toMatch(/more than zero/);
  });
});

describe('ATLAES after the client', () => {
  it('waits for the last part of its own client and holds up nobody else', () => {
    const part = (number: number, plannedOn: string) => ({
      releaseId: 'a',
      number,
      plannedOn,
    });
    const p = plan([
      { id: 'p1', amount: 30_000, releaseId: 'a', part: part(1, FRI) },
      { id: 'p2', amount: 40_000, releaseId: 'a', part: part(2, TUE) },
      { id: 'share', amount: 500, releaseId: 'a' },
      { id: 'next', amount: 1_000, releaseId: 'b' },
    ]);
    expect(p.get('p2')?.date).toBe(TUE);
    expect(p.get('share')?.date).toBe(TUE);
    expect(p.get('next')).toEqual({ date: FRI, leftAfter: 19_000 });
  });
});
