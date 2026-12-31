/**
 * The rules of the management dashboard (handover v1.2 ch. 12): which
 * figure belongs where, the reporting month, the filing months of future
 * eligibility and the time from posting to Bescheid. Pure; ./index.ts loads
 * the rows.
 */

import { resolveCaseType } from '../../drizzle/schema/claims';
import {
  addCalendarMonths,
  addDays,
  diffDays,
  type IsoDate,
} from '../client-updates/schedule';
import {
  sentAgain,
  type ClaimFacts,
  type Placement,
  type ReleaseFacts,
} from '../claims-list/rule';

export const MANAGEMENT_SERVICES = ['gpr', 'company_pension'] as const;
export type ManagementService = (typeof MANAGEMENT_SERVICES)[number];

export const serviceOfRow = (
  row: Parameters<typeof resolveCaseType>[0]
): ManagementService =>
  resolveCaseType(row) === 'drv_refund' ? 'gpr' : 'company_pension';

/** Each section is read on its own; every metric opens its own rows. */
export const SECTION_METRICS = {
  month: ['orders', 'releases', 'completed', 'completed_undated'],
  open: [
    'open_intake',
    'open_eligibility',
    'open_client',
    'open_atlaes',
    'open_firm',
    'open_office',
    'open_office_6m',
    'open_payout',
  ],
  payments: [
    'funds_only',
    'decision_only',
    'to_reconcile',
    'awaiting_ze',
    'awaiting_transfer',
    'outstanding',
    'payout_on_hold',
    'investigations',
    'matched_in_month',
  ],
  drv: [
    'drv_posted',
    'drv_decided',
    'drv_open',
    'drv_undated',
    'drv_withdrawn',
    'drv_closed',
    'drv_90',
    'drv_90_base',
    'drv_180',
    'drv_180_base',
  ],
} as const;
export type Section = keyof typeof SECTION_METRICS;
export type Metric = (typeof SECTION_METRICS)[Section][number];

export const SECTIONS = Object.keys(SECTION_METRICS) as Section[];
export const isSection = (v: string): v is Section =>
  (SECTIONS as string[]).includes(v);
export const sectionOf = (metric: string): Section | null =>
  SECTIONS.find((s) =>
    (SECTION_METRICS[s] as readonly string[]).includes(metric)
  ) ?? null;

/** Only German pension refunds have these. */
export const GPR_ONLY: readonly Section[] = ['payments', 'drv'];

// -------------------------------------------------------------------- month

/** 'YYYY-MM' up to the current month; null: anything else. */
export function reportingMonth(
  value: string | null | undefined,
  today: IsoDate
): string | null {
  return value &&
    /^20\d\d-(0[1-9]|1[0-2])$/.test(value) &&
    value <= today.slice(0, 7)
    ? value
    : null;
}

const monthNo = (date: string) =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthOf = (n: number) =>
  `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;

// ---------------------------------------------------------------- open cases

export type OpenMetric = Exclude<
  (typeof SECTION_METRICS)['open'][number],
  'open_office_6m'
>;

/** One place per claim, so that the figures add up; null: closed. */
export function openMetric(
  p: Pick<Placement, 'view' | 'waitingOn'>
): OpenMetric | null {
  switch (p.view) {
    case 'intake':
      return 'open_intake';
    case 'eligibility':
      return 'open_eligibility';
    case 'preparation':
      return p.waitingOn === 'client' ? 'open_client' : 'open_atlaes';
    case 'vividius':
      return 'open_firm';
    case 'office':
      return 'open_office';
    case 'payout':
      return 'open_payout';
    case 'closed':
      return null;
  }
}

/** Posted six calendar months ago or longer, and no decision since. */
export function openSixMonths(
  p: Pick<Placement, 'view'>,
  f: ClaimFacts
): boolean {
  return (
    p.view === 'office' &&
    !!f.postedOn &&
    addCalendarMonths(f.postedOn, 6) <= f.today &&
    (f.rejection?.state !== 'recorded' || sentAgain(f, f.rejection))
  );
}

/** The day a claim under "future eligibility" can first be filed. */
export const earliestFiling = (f: ClaimFacts): IsoDate | null =>
  (f.rejection?.state === 'recorded' && f.rejection.resubmitFrom) || f.fileFrom;

export interface FilingBucket {
  key: 'm0' | 'm1' | 'm2' | 'm3' | 'm4' | 'later';
  /** First and last month, YYYY-MM; `to` null: open end. */
  from: string;
  to: string | null;
}

/**
 * The next three months one by one, the three after them together, then the
 * rest. `m0`: later in the current month.
 */
export function filingBuckets(today: IsoDate): FilingBucket[] {
  const now = monthNo(today);
  const one = (key: FilingBucket['key'], n: number): FilingBucket => ({
    key,
    from: monthOf(now + n),
    to: monthOf(now + n),
  });
  return [
    one('m0', 0),
    one('m1', 1),
    one('m2', 2),
    one('m3', 3),
    { key: 'm4', from: monthOf(now + 4), to: monthOf(now + 6) },
    { key: 'later', from: monthOf(now + 7), to: null },
  ];
}

export function bucketOf(
  date: IsoDate | null,
  today: IsoDate
): FilingBucket['key'] {
  if (!date) return 'later';
  const n = monthNo(date) - monthNo(today);
  if (n <= 0) return 'm0';
  if (n <= 3) return `m${n as 1 | 2 | 3}`;
  return n <= 6 ? 'm4' : 'later';
}

// ----------------------------------------------------------------- payments

export type PayoutMetric =
  | 'awaiting_ze'
  | 'awaiting_transfer'
  | 'payout_on_hold'
  | 'investigations';

/**
 * Where one payout stands: one place each, so that a payment in parts or
 * through SummitFX counts once. Null: sent, or its money is not matched
 * yet (that is `funds_only`).
 */
export function payoutMetric(
  r: ReleaseFacts & { signed: boolean; caseHeld: boolean }
): PayoutMetric | null {
  if (r.returned || r.transfer === 'not_received') return 'investigations';
  if (r.transfer === 'sent' || r.transfer === 'done') return null;
  if (!r.matched && !r.signed) return null;
  if (r.held || r.caseHeld) return 'payout_on_hold';
  return r.signed ? 'awaiting_transfer' : 'awaiting_ze';
}

// ---------------------------------------------------------- DRV performance

/** Applications posted in so many months, the reporting month the last. */
export const DRV_COHORT_MONTHS = 12;
export const DRV_WINDOWS = [90, 180] as const;

export interface DrvCase {
  claimId: string;
  /** The first posting: a second application does not restart the time. */
  postedOn: IsoDate;
  /** The date on the first decision; null: none, or it is not known. */
  decisionDate: IsoDate | null;
  /** Decided (letter, money or a completed claim), whatever the date. */
  decided: boolean;
  /** Without a decision of the office: by the client, or by ATLAES. */
  ended: 'withdrawn' | 'closed' | null;
}

export interface DecisionLetter {
  /** The date on the letter. */
  date: IsoDate | null;
  receivedOn: IsoDate | null;
}

/** A date the letter can have; the posting day and today are possible. */
const usable = (l: DecisionLetter, postedOn: IsoDate, today: IsoDate) =>
  !!l.date && l.date >= postedOn && l.date <= today;

/** The day a letter stands for: its date, else the day it arrived. */
export const letterDay = (
  l: DecisionLetter,
  postedOn: IsoDate,
  today: IsoDate
): IsoDate => (usable(l, postedOn, today) ? l.date : l.receivedOn) ?? '9999';

/**
 * The date on the first decision. A letter without a usable date stands
 * where it arrived: a later letter never lends it its date.
 */
export function firstDecision(
  letters: DecisionLetter[],
  postedOn: IsoDate,
  today: IsoDate
): IsoDate | null {
  const at = (l: DecisionLetter) => letterDay(l, postedOn, today);
  // On the same day the one with a date: often the same letter twice.
  const [first] = [...letters].sort(
    (a, b) =>
      at(a).localeCompare(at(b)) ||
      Number(usable(b, postedOn, today)) - Number(usable(a, postedOn, today))
  );
  return first?.date ?? null;
}

/** What is recorded about the decision on one posted application. */
export interface DrvFacts {
  claimId: string;
  postedOn: IsoDate;
  /** Published refund decisions and recorded rejections. */
  letters: DecisionLetter[];
  /** A decision is noted on the claim: a letter without its date. */
  notedOn: IsoDate | null;
  /** Decided by the money or the state of the claim, letters aside. */
  settled: boolean;
  ended: DrvCase['ended'];
}

export const drvCaseOf = (f: DrvFacts, today: IsoDate): DrvCase => ({
  claimId: f.claimId,
  postedOn: f.postedOn,
  decisionDate: firstDecision(
    [
      ...f.letters,
      ...(f.notedOn ? [{ date: null, receivedOn: f.notedOn }] : []),
    ],
    f.postedOn,
    today
  ),
  decided: f.letters.length > 0 || !!f.notedOn || f.settled,
  ended: f.ended,
});

export type DrvState = 'decided' | 'open' | 'undated' | 'withdrawn' | 'closed';

export function drvState(c: DrvCase, today: IsoDate): DrvState {
  if (c.decisionDate)
    return c.decisionDate >= c.postedOn && c.decisionDate <= today
      ? 'decided'
      : 'undated';
  return c.decided ? 'undated' : (c.ended ?? 'open');
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Posting to Bescheid. A window counts only applications at least that old;
 * younger ones are pending, also when they are decided already. Cases with
 * a missing or impossible decision date, and those that ended without a
 * decision, are apart.
 */
export function drvPerformance(
  all: DrvCase[],
  month: string,
  today: IsoDate
): {
  from: string;
  to: string;
  medianDays: number | null;
  windows: { days: number; within: number; of: number; pending: number }[];
  rows: Record<(typeof SECTION_METRICS)['drv'][number], DrvCase[]>;
} {
  const last = monthNo(month);
  const posted = all.filter((c) => {
    const age = last - monthNo(c.postedOn);
    return age >= 0 && age < DRV_COHORT_MONTHS && c.postedOn <= today;
  });
  const by = (state: DrvState) =>
    posted.filter((c) => drvState(c, today) === state);
  const decided = by('decided');
  const open = by('open');
  const known = [...decided, ...open];
  const window = (days: number) => {
    const base = known.filter((c) => addDays(c.postedOn, days) <= today);
    return {
      base,
      within: base.filter(
        (c) => c.decisionDate && diffDays(c.postedOn, c.decisionDate) <= days
      ),
    };
  };
  const [d90, d180] = DRV_WINDOWS.map(window);
  return {
    from: monthOf(last - DRV_COHORT_MONTHS + 1),
    to: month,
    medianDays: median(
      decided.map((c) => diffDays(c.postedOn, c.decisionDate!))
    ),
    windows: [d90, d180].map((w, i) => ({
      days: DRV_WINDOWS[i],
      within: w.within.length,
      of: w.base.length,
      pending: known.length - w.base.length,
    })),
    rows: {
      drv_posted: posted,
      drv_decided: decided,
      drv_open: open,
      drv_undated: by('undated'),
      drv_withdrawn: by('withdrawn'),
      drv_closed: by('closed'),
      drv_90: d90.within,
      drv_90_base: d90.base,
      drv_180: d180.within,
      drv_180_base: d180.base,
    },
  };
}
