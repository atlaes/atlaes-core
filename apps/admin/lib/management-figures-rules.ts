/**
 * Words and numbers of the management figures. Tested in
 * packages/functions/src/utils/management-figures-rules.test.ts.
 */

export type PeriodKind = 'week' | 'month' | 'quarter';

/** Berlin time without a zone, `2026-12-29T15:00:00`; `to` is exclusive. */
export interface Window {
  from: string;
  to: string;
}
export interface Period {
  kind: PeriodKind;
  firstDay: string;
  lastDay: string;
  running: boolean;
  current: Window;
  previous: Window;
}
export type Change =
  | { kind: 'percent'; percent: number }
  | { kind: 'new' }
  | { kind: 'none' }
  | { kind: 'unavailable' };

export const PERIOD_LABELS: Record<PeriodKind, string> = {
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
};

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

function dayText(iso: string, year: boolean): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
}

const dayBefore = (iso: string) =>
  new Date(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);

/** `1 Dec – 29 Dec 2026, to 15:00`; `byDay` for dates without a time. */
export function windowText(w: Window, byDay = false): string {
  const whole = w.to.slice(11) === '00:00:00';
  const last = whole ? dayBefore(w.to) : w.to.slice(0, 10);
  const from = w.from.slice(0, 10);
  const time = whole || byDay ? '' : `, to ${w.to.slice(11, 16)}`;
  if (last <= from) return `${dayText(from, true)}${time}`;
  const years = from.slice(0, 4) !== last.slice(0, 4);
  return `${dayText(from, years)} – ${dayText(last, true)}${time}`;
}

/**
 * The day that stands for a reporting month (YYYY-MM): today (undefined) in
 * the current month, else its last day.
 */
export function dayOfMonth(
  month: string,
  now: Date = new Date()
): string | undefined {
  const current = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .slice(0, 7);
  if (month === current) return undefined;
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

const NO_TEST_ACCOUNTS = 'Test accounts are left out.';
/** What a figure does not cover, shown under it, one line each. */
export const LIMITS = {
  refunds: [
    'Refunds recorded only in the external payment sheet are not included.',
    'Payments of the old process are not included.',
    'Money the pension office takes back later is not deducted.',
    'A refund that arrives in two credits counts as two credits.',
    NO_TEST_ACCOUNTS,
  ],
  leads: [
    'Accounts without a claim or an enquiry are not counted.',
    'Spam that left an address is not recognised and still counts.',
    'Test and staff accounts are left out.',
  ],
  revenue: [
    'Net amounts are calculated from the invoice total and can differ from Lexware by a cent.',
    NO_TEST_ACCOUNTS,
  ],
  pipeline: [
    'There is no forecast by date: the amounts do not say when the money comes.',
    'Payout customers from old mandates are not included.',
    NO_TEST_ACCOUNTS,
  ],
} as const;

/** `1 invoice is`, `3 invoices are`. */
export const several = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/** 123456 → `€1,234.56`. Whole cents in, no floating point on the way. */
export function euros(cents: number): string {
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ','
  );
  return `${cents < 0 ? '−' : ''}€${whole}.${String(abs % 100).padStart(2, '0')}`;
}

export function changeText(change: Change): string {
  switch (change.kind) {
    case 'new':
      return 'New';
    case 'none':
      return 'No change';
    case 'unavailable':
      return 'Unavailable';
    default:
      return `${change.percent > 0 ? '+' : change.percent < 0 ? '−' : ''}${Math.abs(change.percent)}%`;
  }
}

/** `+20% · 50 in 1 Nov – 29 Nov 2026, to 15:00` */
export function comparisonText(
  change: Change,
  previous: string | number | null,
  period: Period,
  byDay = false
): string {
  const when = windowText(period.previous, byDay);
  return previous === null
    ? `${changeText(change)}: no records for ${when}`
    : `${changeText(change)} · ${previous} in ${when}`;
}

export const ELIGIBILITY_LABELS = {
  now: 'Eligible now',
  later: 'Eligible later',
  undetermined: 'Undetermined',
  not_eligible: 'Not eligible',
} as const;
export type Eligibility = keyof typeof ELIGIBILITY_LABELS;
export const ELIGIBILITY_KEYS = Object.keys(
  ELIGIBILITY_LABELS
) as Eligibility[];

export const LEAD_VIA_LABELS: Record<string, string> = {
  enquiry: 'Enquiry',
  review: 'Eligibility review',
  reminder: 'Filing reminder',
  signup: 'Sign-up',
  introduction: 'Introduced by a partner',
};

/** Leaves out what is not set, so that a page link keeps every filter. */
export function queryOf(
  filters: Record<string, string | number | boolean | null | undefined>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters))
    if (
      value !== null &&
      value !== undefined &&
      value !== '' &&
      value !== false
    )
      out[key] = String(value);
  return out;
}

/** Where the expected refund of an order comes from, the first that is there. */
export const ESTIMATE_LABELS = {
  staff: 'Entered by staff',
  decision: 'Decision of the pension office',
  received: 'Money received',
  check: 'Client’s eligibility check',
  calculator: 'Old calculator',
} as const;
export type EstimateBasis = keyof typeof ESTIMATE_LABELS;

/** `12,345.6` or `12345.60` → 12345.6; null when it is no amount above 0. */
export function amountOf(text: string): number | null {
  const plain = text.trim().replace(/^€\s*/, '');
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(plain)) return null;
  const value = Number(plain.replace(/,/g, ''));
  return value > 0 ? value : null;
}
