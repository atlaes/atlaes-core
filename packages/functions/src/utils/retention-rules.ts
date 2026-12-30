/**
 * Retention rules, part (a): until when a record is kept and what keeps it
 * longer (handover v1.2 ch. 03). Pure. Nothing here deletes anything; a
 * trial run only lists what the rules would affect.
 */

import {
  addDaysIso,
  addOneMonth,
  type IsoDate,
} from '../services/payout-flow/deadlines';
import {
  RETENTION_CLASS_KEYS,
  type PeriodUnit,
  type RetentionClass,
} from './privacy-periods';

export interface Period {
  amount: number;
  unit: PeriodUnit;
  confirmed: boolean;
}
export type Periods = Record<RetentionClass, Period>;

/** Counted from the end of the calendar year of the clock date. */
const FROM_YEAR_END: ReadonlySet<RetentionClass> = new Set([
  'contract_case',
  'contract_correspondence',
  'accounting',
] as const);

/** Same day `months` later; the month end when that day does not exist. */
export function addMonthsIso(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number);
  // One month at a time would lose the day (31 Jan, 28 Feb, 28 Mar).
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const next = addOneMonth(first.toISOString().slice(0, 10));
  const last = Number(addDaysIso(next, -1).slice(8));
  const day = String(Math.min(d, last)).padStart(2, '0');
  return `${first.toISOString().slice(0, 7)}-${day}`;
}

export function addPeriod(
  from: IsoDate,
  { amount, unit }: Pick<Period, 'amount' | 'unit'>
): IsoDate {
  if (unit === 'days') return addDaysIso(from, amount);
  return addMonthsIso(from, unit === 'years' ? amount * 12 : amount);
}

/** Last day on which the record is kept. */
export function keepUntil(
  cls: RetentionClass,
  clockOn: IsoDate,
  period: Pick<Period, 'amount' | 'unit'>
): IsoDate {
  const from = FROM_YEAR_END.has(cls)
    ? `${clockOn.slice(0, 4)}-12-31`
    : clockOn;
  return addPeriod(from, period);
}

export const isPast = (until: IsoDate, asOf: IsoDate) => until < asOf;

export type Cadence = 'quarterly' | 'annual';

/** Periods of up to 12 months: every quarter. Longer: every January. */
export function cadenceOf(period: Pick<Period, 'amount' | 'unit'>): Cadence {
  const months = period.unit === 'years' ? period.amount * 12 : period.amount;
  return period.unit === 'days' || months <= 12 ? 'quarterly' : 'annual';
}

export const classesOf = (cadence: Cadence, periods: Periods) =>
  RETENTION_CLASS_KEYS.filter((c) => cadenceOf(periods[c]) === cadence);

/** 2027-Q1, or 2027. */
export function periodKey(cadence: Cadence, date: IsoDate): string {
  const year = date.slice(0, 4);
  if (cadence === 'annual') return year;
  return `${year}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
}

/** Which batches the daily job prepares on this day, if not done yet. */
export function cadencesDue(date: IsoDate): Cadence[] {
  return date.slice(5, 7) === '01' ? ['quarterly', 'annual'] : ['quarterly'];
}

/** Why a record whose period is over is still not listed for deletion. */
export const EXCLUSIONS = {
  hold_dispute: 'Hold: dispute',
  hold_payment: 'Hold: active payment',
  hold_tax: 'Hold: tax',
  hold_legal: 'Hold: legal reason',
  hold_other: 'Hold: other reason',
  privacy_request: 'A privacy request is open',
  payout_hold: 'The payout is on hold',
  submission_hold: 'The claim is on hold',
  payment_open: 'A payment or a payment check is still open',
  enquiry_open: 'The enquiry is still open',
  reminder_waiting: 'A reminder the person asked for is still to be sent',
  order_unclear: 'Signed but not submitted: decide if there is a contract',
  other_product: 'The person also uses CompanyPension',
  product_unknown: 'Not clear which product the account belongs to',
  sign_in_unknown:
    'The last sign-in is not known: it was not recorded before this release',
  date_missing: 'The record has no date',
  closure_missing: 'The actual end of the contract is not recorded',
} as const;
export type Exclusion = keyof typeof EXCLUSIONS;

export const HOLD_KINDS = [
  'dispute',
  'payment',
  'tax',
  'legal',
  'other',
] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];

/** How a contract ended, and what counts as evidence (handover ch. 03). */
export const CLOSURE_KINDS = {
  incomplete: 'Contract ended with incomplete paperwork',
  withdrawal: 'Withdrawal: payments reversed, or shown that none were due',
  rejection_final: 'Rejection is final, or the objection was given up',
  discontinued: 'Discontinued for good',
  refund_paid: 'Refund: last payment to the client, supplements included',
} as const;
export type ClosureKind = keyof typeof CLOSURE_KINDS;

export type SubjectType = 'claim' | 'user' | 'lead';

export interface Records {
  table: string;
  ids: string[];
}

/** One group of records with one date, before the period is applied. */
export interface Candidate {
  class: RetentionClass;
  subjectType: SubjectType;
  subjectId: string;
  /** Tells several groups of one subject and class apart (the year). */
  part?: string;
  clockBasis: ClockBasis;
  /** Null: the date is missing, for the reason in `missing`. */
  clockOn: IsoDate | null;
  missing?: Exclusion;
  /** Without a date: it cannot be earlier than this. */
  notBefore?: IsoDate | null;
  /** Without a date: counts once its own period is over. */
  fallback?: { on: IsoDate; basis: ClockBasis } | null;
  records: Records[];
  exclusions: Exclusion[];
}

export const CLOCK_BASES = {
  last_contact: 'Last contact',
  last_sign_in: 'Last sign-in',
  recording_began: 'Sign-ins recorded since',
  closure_recorded: 'End of contract, recorded by a manager',
  last_payout: 'Last payment to the client',
  own_year: 'Year of the record',
  later_correspondence: 'Year of a later letter',
  missing: 'No date',
} as const;
export type ClockBasis = keyof typeof CLOCK_BASES;

export interface Item {
  key: string;
  class: RetentionClass;
  subjectType: SubjectType;
  subjectId: string;
  clockBasis: ClockBasis;
  clockOn: IsoDate | null;
  keepUntil: IsoDate | null;
  records: Records[];
  state: 'eligible' | 'excluded';
  exclusions: Exclusion[];
}

/**
 * The items of one run: records whose period is over, and records that
 * cannot be judged because a date is missing. What is still within its
 * period is left out.
 */
export function evaluate(
  candidates: Candidate[],
  periods: Periods,
  cadence: Cadence,
  asOf: IsoDate
): Item[] {
  return candidates.flatMap((c): Item[] => {
    const period = periods[c.class];
    if (cadenceOf(period) !== cadence || !c.records.some((r) => r.ids.length))
      return [];
    const until = (on: IsoDate) => keepUntil(c.class, on, period);
    const over = (on: IsoDate) => isPast(until(on), asOf);
    let { clockOn, clockBasis } = c;
    if (!clockOn && c.fallback && over(c.fallback.on)) {
      clockOn = c.fallback.on;
      clockBasis = c.fallback.basis;
    }
    // Still within its period, or it would be with any possible date.
    const earliest = clockOn ?? c.notBefore;
    if (earliest && !over(earliest)) return [];
    const exclusions = [
      ...new Set([
        ...(clockOn ? [] : [c.missing ?? 'date_missing']),
        ...c.exclusions,
      ]),
    ] as Exclusion[];
    return [
      {
        key: [
          c.class,
          c.subjectType,
          c.subjectId,
          ...(c.part ? [c.part] : []),
        ].join(':'),
        class: c.class,
        subjectType: c.subjectType,
        subjectId: c.subjectId,
        clockBasis: clockOn ? clockBasis : 'missing',
        clockOn,
        keepUntil: clockOn && until(clockOn),
        records: c.records,
        // Never eligible without a date.
        state: exclusions.length ? 'excluded' : 'eligible',
        exclusions,
      },
    ];
  });
}

/**
 * Checks approved items against a fresh evaluation. An item passes only if
 * it is still listed and every approved record is still part of it.
 */
export function recheckItem(
  approved: { key: string; records: Records[] },
  now: Item | undefined
): { ok: boolean; reasons: string[] } {
  if (!now) return { ok: false, reasons: ['no_longer_due'] };
  if (now.state !== 'eligible') return { ok: false, reasons: now.exclusions };
  const current = new Set(
    now.records.flatMap((r) => r.ids.map((id) => `${r.table}:${id}`))
  );
  const gone = approved.records.some((r) =>
    r.ids.some((id) => !current.has(`${r.table}:${id}`))
  );
  return gone
    ? { ok: false, reasons: ['records_changed'] }
    : { ok: true, reasons: [] };
}

export const RECHECK_REASONS: Record<string, string> = {
  ...EXCLUSIONS,
  no_longer_due: 'No longer over its period',
  records_changed: 'The records changed since the approval',
  period_not_confirmed: 'The period is no longer confirmed',
};

export const recordCount = (records: Records[]) =>
  records.reduce((n, r) => n + r.ids.length, 0);
