import { describe, expect, it } from 'vitest';
import {
  PERIODS,
  estimateNotes,
  estimateRefund,
  formatEuro,
  monthSpan,
  salaryInDm,
} from './refund-estimate';

const ym = (year: number, month: number) => ({ year, month });

// GPR_Calculator_Mode_Brief_for_Karl_2026-11-13 v1.1, § 5 "Worked checks".
describe('estimateRefund — worked checks from the brief', () => {
  it('Jan 2022 – Dec 2024, €4,000, West → €13,392', () => {
    const e = estimateRefund({
      first: ym(2022, 1),
      last: ym(2024, 12),
      months: 36,
      region: 'west',
      salary: 4000,
    });
    expect(e.shownMonths).toBe(36);
    expect(formatEuro(e.total)).toBe('€13,392');
    expect(e.scaled).toBe(false);
  });

  // GPR_Creet_Page brief 2026-12-02 § 6 check 2 and its illustrative
  // calculation: above the ceiling in all four years.
  it('Jan 2021 – Dec 2024, €8,000, West → €32,364 (Creet page)', () => {
    const e = estimateRefund({
      first: ym(2021, 1),
      last: ym(2024, 12),
      months: 48,
      region: 'west',
      salary: 8000,
    });
    expect(formatEuro(e.total)).toBe('€32,364');
    // 9.3 % of the full salary would be €35,712; €3,348 was never contributed.
    expect(formatEuro(8000 * 48 * 0.093)).toBe('€35,712');
  });

  it('Jan 2025 – Dec 2025, €9,000, West → ceiling → €8,984', () => {
    const e = estimateRefund({
      first: ym(2025, 1),
      last: ym(2025, 12),
      months: 12,
      region: 'west',
      salary: 9000,
    });
    expect(formatEuro(e.total)).toBe('€8,984');
  });

  it('Jan 2023 – Dec 2023, €7,200, East → East ceiling 7,100 → €7,924', () => {
    const e = estimateRefund({
      first: ym(2023, 1),
      last: ym(2023, 12),
      months: 12,
      region: 'east',
      salary: 7200,
    });
    expect(formatEuro(e.total)).toBe('€7,924');
  });

  it('Jan 1999 – Dec 1999, DM 5,000, West (DM entry) → €3,022', () => {
    const e = estimateRefund({
      first: ym(1999, 1),
      last: ym(1999, 12),
      months: 12,
      region: 'west',
      salary: 5000,
    });
    expect(e.dmEntry).toBe(true);
    expect(e.incomeEur).toBeCloseTo(2556.46, 2);
    expect(formatEuro(e.total)).toBe('€3,022');
  });

  it('Jan 1990 – Dec 1990, DM 3,000, East → Jan–Jun excluded → €774', () => {
    const e = estimateRefund({
      first: ym(1990, 1),
      last: ym(1990, 12),
      months: 12,
      region: 'east',
      salary: 3000,
    });
    expect(e.skippedEast).toBe(6);
    expect(e.shownMonths).toBe(6);
    expect(formatEuro(e.total)).toBe('€774');
    expect(estimateNotes(e)).toContain(
      '6 months in East Germany up to June 1990 are excluded — contributions from that period are not refundable.'
    );
  });

  // Lowered count: whole months, split as the period is (6 of 12 count).
  it.each([
    [11, 6, 5],
    [6, 3, 3],
    [1, 1, 0],
  ])(
    'Jan 1990 – Dec 1990, East, Months %i → %i count, %i excluded',
    (months, counted, excluded) => {
      const e = estimateRefund({
        first: ym(1990, 1),
        last: ym(1990, 12),
        months,
        region: 'east',
        salary: 2000,
      });
      expect(e.total).toBeCloseTo((0.0935 * 2000 * counted) / 1.95583, 6);
      const notes = estimateNotes(e).join('\n');
      expect(notes).toContain(`Based on ${counted} contribution months`);
      expect(notes).toContain(`You entered ${months} contribution months`);
      if (excluded)
        expect(notes).toContain(`${excluded} months in East Germany up to`);
      else expect(notes).not.toContain('East Germany');
    }
  );

  it('a period with one refundable month never shows €0', () => {
    const e = estimateRefund({
      first: ym(1989, 1),
      last: ym(1990, 7),
      months: 3,
      region: 'east',
      salary: 2000,
    });
    expect(e).toMatchObject({ shownMonths: 1, excludedMonths: 2 });
    expect(e.total).toBeGreaterThan(0);
  });

  it('Jan 2022 – Dec 2024, €4,000, West, Months 30 → scaled → €11,160', () => {
    const e = estimateRefund({
      first: ym(2022, 1),
      last: ym(2024, 12),
      months: 30,
      region: 'west',
      salary: 4000,
    });
    expect(e.scaled).toBe(true);
    expect(e.shownMonths).toBe(30);
    expect(formatEuro(e.total)).toBe('€11,160');
    expect(estimateNotes(e)).toContain(
      'You entered 30 contribution months across a 36-month period, so the estimate assumes those months were spread evenly.'
    );
  });
});

describe('estimateRefund — rules around the table', () => {
  it('East months after June 1990 count at the East ceiling', () => {
    const e = estimateRefund({
      first: ym(1990, 7),
      last: ym(1990, 7),
      months: 1,
      region: 'east',
      salary: 9999,
    });
    expect(e.skippedEast).toBe(0);
    expect(e.total).toBeCloseTo((0.0935 * 2700) / 1.95583, 6);
  });

  it('East from 2025 uses the unified (West) ceiling', () => {
    const e = estimateRefund({
      first: ym(2025, 1),
      last: ym(2025, 1),
      months: 1,
      region: 'east',
      salary: 9000,
    });
    expect(e.total).toBeCloseTo(0.093 * 8050, 6);
  });

  it('months before the table are skipped', () => {
    const e = estimateRefund({
      first: ym(1974, 11),
      last: ym(1975, 2),
      months: 4,
      region: 'west',
      salary: 1000,
    });
    expect(e.shownMonths).toBe(2);
  });

  it('a period that starts before 2002 and ends later is entered in euros', () => {
    expect(salaryInDm(ym(2001, 12))).toBe(true);
    expect(salaryInDm(ym(2002, 1))).toBe(false);
    const e = estimateRefund({
      first: ym(2001, 6),
      last: ym(2002, 6),
      months: 13,
      region: 'west',
      salary: 3000,
    });
    expect(e.dmEntry).toBe(false);
    expect(e.pre2002).toBe(true);
    expect(estimateNotes(e)).toContain(
      'Pre-2002 contributions were made in Deutsche Mark and are converted at the official rate of 1.95583 DM per euro.'
    );
  });

  it('monthSpan counts both ends', () => {
    expect(monthSpan(ym(2022, 1), ym(2024, 12))).toBe(36);
    expect(monthSpan(ym(2024, 5), ym(2024, 5))).toBe(1);
    expect(monthSpan(ym(2024, 6), ym(2024, 5))).toBe(0);
  });

  it('the table is contiguous from 1975 to 2027', () => {
    for (let i = 1; i < PERIODS.length; i++) {
      const prev = PERIODS[i - 1];
      const cur = PERIODS[i];
      const prevEnd = prev[2] * 12 + prev[3];
      const curStart = cur[0] * 12 + cur[1];
      expect(curStart - prevEnd).toBe(1);
    }
    expect(PERIODS[0].slice(0, 2)).toEqual([1975, 1]);
    expect(PERIODS[PERIODS.length - 1].slice(2, 4)).toEqual([2027, 12]);
  });
});

// Months after the last year of the table were left out without a word.
describe('estimateRefund — months after the last year of the table', () => {
  const lastRow = PERIODS[PERIODS.length - 1];
  const lastYear = lastRow[2];
  const next = lastYear + 1;
  const run = (
    first: ReturnType<typeof ym>,
    last: ReturnType<typeof ym>,
    region: 'west' | 'east' = 'west'
  ) =>
    estimateRefund({
      first,
      last,
      months: monthSpan(first, last),
      region,
      salary: 99_999,
    });
  const lateNotes = (e: ReturnType<typeof run>) =>
    estimateNotes(e).filter((n) => n.includes(`${lastYear} values`));

  it('counts them with the values of the last year, and says so', () => {
    const e = run(ym(next, 1), ym(next, 1));
    expect(e.total).toBeCloseTo(lastRow[4] * lastRow[5], 6);
    expect(e.shownMonths).toBe(1);
    expect(lateNotes(e)).toEqual([
      `This calculator does not have the contribution figures for ${next} yet. Months in ${next} are estimated with the ${lastYear} values.`,
    ]);
  });

  it('does so in the East as well', () => {
    expect(run(ym(next, 1), ym(next, 1), 'east').total).toBeCloseTo(
      lastRow[4] * (lastRow[6] ?? lastRow[5]),
      6
    );
  });

  it('counts every month of a period that crosses into the new year', () => {
    const e = run(ym(lastYear, 11), ym(next, 2));
    expect(e.total).toBeCloseTo(4 * lastRow[4] * lastRow[5], 6);
    expect(e.shownMonths).toBe(4);
    expect(e.estimatedYears).toEqual([next]);
  });

  it('names every missing year', () => {
    const e = run(ym(next, 12), ym(next + 1, 1));
    expect(lateNotes(e)).toEqual([
      `This calculator does not have the contribution figures for ${next} and ${next + 1} yet. Months in ${next} and ${next + 1} are estimated with the ${lastYear} values.`,
    ]);
  });

  it('says nothing while the table covers the whole period', () => {
    const e = run(ym(lastYear, 1), ym(lastYear, 12));
    expect(e.estimatedYears).toEqual([]);
    expect(lateNotes(e)).toEqual([]);
  });
});

describe('the ceiling of 2027 (calculator handover, 30 December 2026)', () => {
  const share = (year: number, month: number, region: 'west' | 'east') =>
    estimateRefund({
      first: { year, month },
      last: { year, month },
      months: 1,
      region,
      salary: 20000,
    }).total;

  it.each(['west', 'east'] as const)('%s: applies from January 2027', (r) => {
    expect(share(2026, 12, r)).toBeCloseTo(785.85, 2);
    expect(share(2027, 1, r)).toBeCloseTo(823.05, 2);
  });
});
