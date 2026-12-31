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
import { OPEN_MATTERS } from './open-matters';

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
  claim_open: 'The claim is still running',
  payment_open: 'A payment or a payment check is still open',
  ...OPEN_MATTERS,
  enquiry_open: 'The enquiry is still open',
  reminder_waiting: 'A reminder the person asked for is still to be sent',
  order_unclear: 'Signed but not submitted: decide if there is a contract',
  other_product: 'The person also uses CompanyPension',
  product_unknown: 'Not clear which product the account belongs to',
  sign_in_unknown:
    'The last sign-in is not known: it was not recorded before this release',
  date_missing: 'The record has no date',
  closure_missing: 'The actual end of the contract is not recorded',
  closure_unproven:
    'An end of the contract is recorded, but the claim does not show it',
} as const;
/** The last one: only right before a deletion (retention-delete-rules.ts). */
export type Exclusion = keyof typeof EXCLUSIONS | 'period_not_confirmed';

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

/** What the claim itself shows (services/privacy/closure-proof.ts). */
export interface ClosureFacts {
  status: string | null;
  /** The withdrawal of the contract that counts was received on this day. */
  withdrawnOn: IsoDate | null;
  /** A payment, a payment check or an objection is still open. */
  paymentOpen: boolean;
  /** Last payment to the client, all parts and supplements. */
  lastPaid: IsoDate | null;
}

/** Withdrawn, completed or rejected. A running claim starts no clock. */
export const hasEnded = (f: ClosureFacts) =>
  !!f.withdrawnOn || ['completed', 'rejected'].includes(f.status ?? '');

/** Why a recorded end does not count. */
export const CLOSURE_PROBLEMS = {
  claim_running:
    'This claim is still running. Reject or complete it first; only then the end of the contract can be recorded.',
  payment_open:
    'A payment, a payment check or an objection is still open on this claim.',
  needs_withdrawal: 'There is no withdrawal of the contract on this claim.',
  is_withdrawal:
    'The client withdrew from this contract: choose the withdrawal.',
  before_withdrawal: 'The withdrawal was received after this date.',
  needs_payment:
    'The claim is completed: the last payment to the client has to be on record, and the end is that payment.',
  not_completed: 'The claim was rejected, not completed with a refund.',
} as const;
export type ClosureProblem = keyof typeof CLOSURE_PROBLEMS;

/** Null: the claim shows that the contract ended in this way. */
export function closureProblem(
  end: { kind: string; closedOn: IsoDate },
  f: ClosureFacts
): ClosureProblem | null {
  if (!hasEnded(f)) return 'claim_running';
  if (f.paymentOpen) return 'payment_open';
  if (f.withdrawnOn) {
    if (end.kind !== 'withdrawal') return 'is_withdrawal';
    return end.closedOn < f.withdrawnOn ? 'before_withdrawal' : null;
  }
  if (end.kind === 'withdrawal') return 'needs_withdrawal';
  if (f.status === 'completed')
    return end.kind === 'refund_paid' && f.lastPaid ? null : 'needs_payment';
  return end.kind === 'refund_paid' ? 'not_completed' : null;
}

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
  /** Records of another group that these cannot do without (a parent row). */
  needs?: Records[];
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

interface Judged {
  clockOn: IsoDate | null;
  clockBasis: ClockBasis;
  until: IsoDate | null;
  /** Over its period, or a missing date is all that is left to find. */
  listed: boolean;
  exclusions: Exclusion[];
  /** Nothing in this group keeps its records any longer. */
  free: boolean;
}

function judge(c: Candidate, periods: Periods, asOf: IsoDate): Judged {
  const until = (on: IsoDate) => keepUntil(c.class, on, periods[c.class]);
  const over = (on: IsoDate) => isPast(until(on), asOf);
  let { clockOn, clockBasis } = c;
  if (!clockOn && c.fallback && over(c.fallback.on)) {
    clockOn = c.fallback.on;
    clockBasis = c.fallback.basis;
  }
  // Still within its period, or it would be with any possible date.
  const earliest = clockOn ?? c.notBefore;
  const listed = !earliest || over(earliest);
  const exclusions = [
    ...new Set([
      ...(clockOn ? [] : [c.missing ?? ('date_missing' as const)]),
      ...c.exclusions,
    ]),
  ];
  return {
    clockOn,
    clockBasis: clockOn ? clockBasis : 'missing',
    until: clockOn && until(clockOn),
    listed,
    exclusions,
    free: listed && !exclusions.length,
  };
}

const recordKeys = (records: Records[] = []) =>
  records.flatMap((r) => r.ids.map((id) => `${r.table}:${id}`));

/**
 * A record can belong to several groups (one file as a letter and as the
 * decision). It stays with the one that keeps it longest: first a group
 * that still protects it, then the later date; no date counts as longest.
 */
function longestHolders(
  candidates: Candidate[],
  judged: Judged[]
): Map<string, number> {
  const NEVER = '9999-12-31';
  const longer = (a: Judged, b: Judged) =>
    a.free !== b.free ? !a.free : (a.until ?? NEVER) > (b.until ?? NEVER);
  const holder = new Map<string, number>();
  const hold = (key: string, i: number) => {
    const now = holder.get(key);
    if (now === undefined || longer(judged[i], judged[now])) holder.set(key, i);
  };
  candidates.forEach((c, i) => {
    for (const key of recordKeys(c.records)) hold(key, i);
  });
  candidates.forEach((c, i) => {
    if (!judged[i].free) for (const key of recordKeys(c.needs)) hold(key, i);
  });
  return holder;
}

/**
 * The items of one run: records whose period is over, and records that
 * cannot be judged because a date is missing. What is still within its
 * period is left out. Needs all candidates, also those of the other rhythm:
 * the longest period of a record counts.
 */
export function evaluate(
  candidates: Candidate[],
  periods: Periods,
  cadence: Cadence,
  asOf: IsoDate
): Item[] {
  const judged = candidates.map((c) => judge(c, periods, asOf));
  const holder = longestHolders(candidates, judged);
  return candidates.flatMap((c, i): Item[] => {
    const j = judged[i];
    if (cadenceOf(periods[c.class]) !== cadence || !j.listed) return [];
    const records = c.records
      .map((r) => ({
        table: r.table,
        ids: r.ids.filter((id) => holder.get(`${r.table}:${id}`) === i),
      }))
      .filter((r) => r.ids.length);
    if (!records.length) return [];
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
        clockBasis: j.clockBasis,
        clockOn: j.clockOn,
        keepUntil: j.until,
        records,
        // Never eligible without a date.
        state: j.exclusions.length ? 'excluded' : 'eligible',
        exclusions: j.exclusions,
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
