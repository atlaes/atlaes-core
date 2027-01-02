/**
 * Refund estimate for the calculator mode of the eligibility flow
 * (GPR_Calculator_Mode_Brief_for_Karl_2026-11-13 v1.1, § 5).
 *
 * The PERIODS table and the algorithm are copied from the deployed widget
 * (`gpr-refund-widget.html`, `PERIODS` and `calcRefund()`), with the brief's
 * correction: East-German months up to and including June 1990 are excluded
 * (Rule Sheet § 6), not only those before January 1990.
 *
 * Maintenance: add a row to PERIODS each January from the ATLAES master
 * sheet. That is the only place to change. Until then the months of the new
 * year count with the last row's values, and the small print says so.
 */
import {
  monthIndex,
  type EligibilityDecision,
  type YearMonth,
} from '@/lib/eligibility-rules';

export const DEM_PER_EUR = 1.95583;

type Currency = 'DEM' | 'EUR';
/** [fromYear, fromMonth, toYear, toMonth, employeeRate, ceilingWest, ceilingEast, currency] */
type PeriodRow = [
  number,
  number,
  number,
  number,
  number,
  number,
  number | null,
  Currency,
];

export const PERIODS: readonly PeriodRow[] = [
  [1975, 1, 1975, 12, 0.09, 2800, null, 'DEM'],
  [1976, 1, 1976, 12, 0.09, 3100, null, 'DEM'],
  [1977, 1, 1977, 12, 0.09, 3400, null, 'DEM'],
  [1978, 1, 1978, 12, 0.09, 3700, null, 'DEM'],
  [1979, 1, 1979, 12, 0.09, 4000, null, 'DEM'],
  [1980, 1, 1980, 12, 0.09, 4200, null, 'DEM'],
  [1981, 1, 1981, 12, 0.0925, 4400, null, 'DEM'],
  [1982, 1, 1982, 12, 0.09, 4700, null, 'DEM'],
  [1983, 1, 1983, 8, 0.09, 5000, null, 'DEM'],
  [1983, 9, 1983, 12, 0.0925, 5000, null, 'DEM'],
  [1984, 1, 1984, 12, 0.0925, 5200, null, 'DEM'],
  [1985, 1, 1985, 5, 0.09375, 5400, null, 'DEM'],
  [1985, 6, 1985, 12, 0.096, 5400, null, 'DEM'],
  [1986, 1, 1986, 12, 0.096, 5600, null, 'DEM'],
  [1987, 1, 1987, 12, 0.0935, 5700, null, 'DEM'],
  [1988, 1, 1988, 12, 0.0935, 6000, null, 'DEM'],
  [1989, 1, 1989, 12, 0.0935, 6100, null, 'DEM'],
  [1990, 1, 1990, 12, 0.0935, 6300, 2700, 'DEM'],
  [1991, 1, 1991, 3, 0.0935, 6500, 3000, 'DEM'],
  [1991, 4, 1991, 12, 0.0885, 6500, 3400, 'DEM'],
  [1992, 1, 1992, 12, 0.0885, 6800, 4800, 'DEM'],
  [1993, 1, 1993, 12, 0.0875, 7200, 5300, 'DEM'],
  [1994, 1, 1994, 12, 0.096, 7600, 5900, 'DEM'],
  [1995, 1, 1995, 12, 0.093, 7800, 6400, 'DEM'],
  [1996, 1, 1996, 12, 0.096, 8000, 6800, 'DEM'],
  [1997, 1, 1997, 12, 0.1015, 8200, 7100, 'DEM'],
  [1998, 1, 1998, 12, 0.1015, 8400, 7000, 'DEM'],
  [1999, 1, 1999, 3, 0.1015, 8500, 7200, 'DEM'],
  [1999, 4, 1999, 12, 0.0975, 8500, 7200, 'DEM'],
  [2000, 1, 2000, 12, 0.0965, 8600, 7100, 'DEM'],
  [2001, 1, 2001, 12, 0.0955, 8700, 7300, 'DEM'],
  [2002, 1, 2002, 12, 0.0955, 4500, 3750, 'EUR'],
  [2003, 1, 2003, 12, 0.0975, 5100, 4250, 'EUR'],
  [2004, 1, 2004, 12, 0.0975, 5150, 4350, 'EUR'],
  [2005, 1, 2005, 12, 0.0975, 5200, 4400, 'EUR'],
  [2006, 1, 2006, 12, 0.0975, 5250, 4400, 'EUR'],
  [2007, 1, 2007, 12, 0.0995, 5250, 4550, 'EUR'],
  [2008, 1, 2008, 12, 0.0995, 5300, 4500, 'EUR'],
  [2009, 1, 2009, 12, 0.0995, 5400, 4550, 'EUR'],
  [2010, 1, 2010, 12, 0.0995, 5500, 4650, 'EUR'],
  [2011, 1, 2011, 12, 0.0995, 5500, 4800, 'EUR'],
  [2012, 1, 2012, 12, 0.098, 5600, 4800, 'EUR'],
  [2013, 1, 2013, 12, 0.0945, 5800, 4900, 'EUR'],
  [2014, 1, 2014, 12, 0.0945, 5950, 5000, 'EUR'],
  [2015, 1, 2015, 12, 0.0935, 6050, 5200, 'EUR'],
  [2016, 1, 2016, 12, 0.0935, 6200, 5400, 'EUR'],
  [2017, 1, 2017, 12, 0.0935, 6350, 5700, 'EUR'],
  [2018, 1, 2018, 12, 0.093, 6500, 5800, 'EUR'],
  [2019, 1, 2019, 12, 0.093, 6700, 6150, 'EUR'],
  [2020, 1, 2020, 12, 0.093, 6900, 6450, 'EUR'],
  [2021, 1, 2021, 12, 0.093, 7100, 6700, 'EUR'],
  [2022, 1, 2022, 12, 0.093, 7050, 6750, 'EUR'],
  [2023, 1, 2023, 12, 0.093, 7300, 7100, 'EUR'],
  [2024, 1, 2024, 12, 0.093, 7550, 7450, 'EUR'],
  [2025, 1, 2025, 12, 0.093, 8050, null, 'EUR'],
  [2026, 1, 2026, 12, 0.093, 8450, null, 'EUR'],
  [2027, 1, 2027, 12, 0.093, 8850, null, 'EUR'],
];

/** First year the First-month select offers (brief § 3). */
export const FIRST_TABLE_YEAR = PERIODS[0][0];

export type Region = 'west' | 'east';

/** Last month of the table; later months use its last row. */
const LAST_ROW = PERIODS[PERIODS.length - 1];
const TABLE_END = monthIndex({ year: LAST_ROW[2], month: LAST_ROW[3] });

/** East months up to and including this one are not refundable. */
const EAST_CUTOFF: YearMonth = { year: 1990, month: 6 };
const EURO_START: YearMonth = { year: 2002, month: 1 };

/** Months from `first` to `last` inclusive (0 when last is before first). */
export function monthSpan(first: YearMonth, last: YearMonth): number {
  return Math.max(0, monthIndex(last) - monthIndex(first) + 1);
}

/** The salary is entered in DM when the whole period ended before 2002. */
export function salaryInDm(last: YearMonth): boolean {
  return monthIndex(last) < monthIndex(EURO_START);
}

function rowFor(idx: number): PeriodRow | null {
  if (idx > TABLE_END) return LAST_ROW;
  for (const r of PERIODS) {
    const s = monthIndex({ year: r[0], month: r[1] });
    const e = monthIndex({ year: r[2], month: r[3] });
    if (idx >= s && idx <= e) return r;
  }
  return null;
}

export interface EstimateInput {
  first: YearMonth;
  last: YearMonth;
  /** Contribution months as used (1 ≤ months ≤ span). */
  months: number;
  region: Region;
  /** Average gross monthly salary as entered (DM when `salaryInDm(last)`). */
  salary: number;
}

export interface Estimate {
  /** Unrounded euros. */
  total: number;
  /** Whole euros, as displayed. */
  rounded: number;
  /** Months the small print names: the refundable ones of those entered. */
  shownMonths: number;
  span: number;
  months: number;
  scaled: boolean;
  /** East months through June 1990 in the period. */
  skippedEast: number;
  /** How many of the entered months fall on them. */
  excludedMonths: number;
  /** Years after the table, counted with its last year's values. */
  estimatedYears: number[];
  /** The period starts before 2002. */
  pre2002: boolean;
  /** The salary was entered in DM. */
  dmEntry: boolean;
  /** The monthly income in euros the calculation used. */
  incomeEur: number;
}

/** Brief § 5, steps 1–3. */
export function estimateRefund(input: EstimateInput): Estimate {
  const { first, last, region } = input;
  const span = monthSpan(first, last);
  const dmEntry = salaryInDm(last);
  const incomeEur = dmEntry ? input.salary / DEM_PER_EUR : input.salary;
  const cutoff = monthIndex(EAST_CUTOFF);

  let total = 0;
  let counted = 0;
  let skippedEast = 0;
  for (let i = monthIndex(first); i <= monthIndex(last); i++) {
    const row = rowFor(i);
    if (!row) continue; // before the table
    const [, , , , rate, capWest, capEast, currency] = row;
    let cap = capWest;
    if (region === 'east') {
      if (i <= cutoff) {
        skippedEast++;
        continue;
      }
      cap = capEast ?? capWest;
    }
    const capEur = currency === 'DEM' ? cap / DEM_PER_EUR : cap;
    total += rate * Math.min(incomeEur, capEur);
    counted++;
  }

  const estimatedYears: number[] = [];
  for (let y = Math.max(LAST_ROW[2] + 1, first.year); y <= last.year; y++) {
    estimatedYears.push(y);
  }

  const months = Math.min(Math.max(1, Math.floor(input.months)), span || 1);
  const scaled = span > 0 && months < span;
  // A lowered count is spread evenly over the period. When part of it is not
  // refundable (East up to June 1990), the entered months are split in whole
  // months, so that the amount and the two counts in the notes agree. At
  // least one counts while the period has a refundable month.
  const refundable =
    scaled && skippedEast > 0
      ? counted && Math.max(1, Math.round((months * counted) / span))
      : scaled
        ? months
        : counted;
  if (scaled) {
    total =
      skippedEast > 0
        ? counted && (total * refundable) / counted
        : (total * months) / span;
  }

  return {
    total,
    rounded: Math.round(total),
    shownMonths: refundable,
    span,
    months,
    scaled,
    skippedEast,
    excludedMonths: scaled ? skippedEast && months - refundable : skippedEast,
    estimatedYears,
    pre2002: monthIndex(first) < monthIndex(EURO_START),
    dmEntry,
    incomeEur,
  };
}

/** Every month entered lies in East Germany up to June 1990. */
export function noRefundableMonths(e: Estimate): boolean {
  return e.span > 0 && e.skippedEast === e.span;
}

/**
 * The calculator's result: the rule engine's decision, replaced as a whole
 * when no month of the period can be refunded (handover 30 Dec 2026). The
 * check without an estimate never comes here.
 */
export function calculatorDecision(
  d: EligibilityDecision,
  e: Estimate | null
): EligibilityDecision {
  return e && noRefundableMonths(e)
    ? { ...d, result: 'NOT_NOW', blockReason: 'no-refundable-months' }
    : d;
}

/** `€13,392`: whole euros, € in front, comma thousands separator. */
export function formatEuro(amount: number): string {
  return '€' + Math.round(amount).toLocaleString('en-US');
}

/** § 4 small-print lines, in order. */
export function estimateNotes(e: Estimate): string[] {
  const notes = [
    `Based on ${e.shownMonths} contribution months at the statutory employee rate and monthly ceiling of each year. The employer's share is never refunded and is not part of this number.`,
  ];
  if (e.estimatedYears.length > 0) {
    const years = e.estimatedYears.join(' and ');
    notes.push(
      `This calculator does not have the contribution figures for ${years} yet. Months in ${years} are estimated with the ${LAST_ROW[2]} values.`
    );
  }
  if (e.scaled) {
    notes.push(
      `You entered ${e.months} contribution months across a ${e.span}-month period, so the estimate assumes those months were spread evenly.`
    );
  }
  if (e.excludedMonths > 0) {
    notes.push(
      `${e.excludedMonths} months in East Germany up to June 1990 are excluded — contributions from that period are not refundable.`
    );
  }
  if (e.pre2002) {
    notes.push(
      e.dmEntry
        ? 'You entered your salary in Deutsche Mark — converted at 1.95583 DM per euro.'
        : 'Pre-2002 contributions were made in Deutsche Mark and are converted at the official rate of 1.95583 DM per euro.'
    );
  }
  return notes;
}
