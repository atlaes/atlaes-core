/**
 * Words, addresses and choices of the management dashboard, apart from
 * React. Tested in packages/functions/src/utils/management-rules.test.ts
 * (this app has no test runner), so import types and other rules only.
 */
import type {
  Bucket,
  FilingBucket,
  ManagementService,
  Metric,
  Scope,
} from './management-api';
import { euros } from './management-figures-rules';

export const SERVICE_LABELS: Record<ManagementService, string> = {
  gpr: 'German pension refund',
  company_pension: 'Company pension',
};
const SERVICES = Object.keys(SERVICE_LABELS) as ManagementService[];
/** The first reporting month offered. */
const FIRST_MONTH = '2026-01';

/** The current month in Berlin, YYYY-MM. */
export const thisMonth = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .slice(0, 7);

/** "November 2026" */
export const monthLabel = (month: string): string => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
};

/** Newest first. */
export function monthOptions(now: Date = new Date()): string[] {
  const out: string[] = [];
  let [y, m] = thisMonth(now).split('-').map(Number);
  for (;;) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    if (month < FIRST_MONTH) return out;
    out.push(month);
    m -= 1;
    if (!m) [y, m] = [y - 1, 12];
  }
}

type Query = { get(name: string): string | null };

export function parseScope(query: Query, now: Date = new Date()): Scope {
  const service = query.get('service') as ManagementService;
  const month = query.get('month') ?? '';
  return {
    service: SERVICES.includes(service) ? service : 'gpr',
    month: monthOptions(now).includes(month) ? month : thisMonth(now),
  };
}

const scopeQuery = (s: Scope) => ({ service: s.service, month: s.month });

/** The dashboard with this choice; also the way back from a list. */
export const dashboardHref = (scope: Scope) =>
  `/home?${new URLSearchParams({ tab: 'management', ...scopeQuery(scope) })}`;

export function recordsHref(
  metric: Metric,
  scope: Scope,
  more: { bucket?: Bucket; page?: number } = {}
): string {
  const q = new URLSearchParams({ metric, ...scopeQuery(scope) });
  if (more.bucket) q.set('bucket', more.bucket);
  if (more.page && more.page > 1) q.set('page', String(more.page));
  return `/management-records?${q}`;
}

interface MetricText {
  label: string;
  /** Column heads of the list; without one the column is left out. */
  date?: string;
  until?: string;
  amount?: string;
  stage?: boolean;
}

const DRV = { date: 'Submitted', until: 'Bescheid dated' };
const DUE = { amount: 'Still to be paid out', stage: true };

export const METRICS: Record<Metric, MetricText> = {
  orders: { label: 'Successful online orders', date: 'Ordered' },
  releases: { label: 'Released to Vividius', date: 'Released', stage: true },
  completed: { label: 'Completed refunds', date: 'Completed' },
  completed_undated: { label: 'Completed at an unknown time' },
  open_intake: {
    label: 'Application not finished',
    date: 'Started',
    stage: true,
  },
  open_eligibility: {
    label: 'Future eligibility',
    date: 'Can be filed from',
    stage: true,
  },
  open_client: { label: 'Waiting for the customer', stage: true },
  open_atlaes: { label: 'ATLAES checks and release', stage: true },
  open_firm: { label: 'Waiting for submission', date: 'Released', stage: true },
  open_office: { label: 'With DRV', date: 'Submitted', stage: true },
  open_office_6m: {
    label: 'With DRV for six months or more',
    date: 'Submitted',
    stage: true,
  },
  open_payout: { label: 'Decision or payment stage', stage: true },
  funds_only: {
    label: 'Funds only, Bescheid missing',
    date: 'Funds received',
    amount: 'Received',
    stage: true,
  },
  decision_only: {
    label: 'Decision only, funds missing',
    date: 'Decision received',
    amount: 'Awarded',
    stage: true,
  },
  to_reconcile: {
    label: 'Both received, not matched',
    date: 'Funds received',
    amount: 'Received',
    stage: true,
  },
  awaiting_ze: {
    label: 'Awaiting payment instruction (ZE)',
    date: 'Funds received',
    amount: 'Due to the client',
  },
  awaiting_transfer: { label: 'Awaiting transfer', date: 'ZE signed', ...DUE },
  outstanding: {
    label: 'Authorised, not transferred yet',
    date: 'ZE signed',
    amount: 'Outstanding',
    stage: true,
  },
  payout_on_hold: {
    label: 'Payout on hold',
    date: 'ZE signed or funds received',
    ...DUE,
  },
  investigations: {
    label: 'Under investigation',
    date: 'ZE signed or funds received',
    amount: 'Due to the client',
    stage: true,
  },
  matched_in_month: {
    label: 'Matched incoming payments',
    date: 'Value date',
    amount: 'Received',
  },
  drv_posted: { label: 'Submitted to DRV', ...DRV },
  drv_decided: { label: 'Decided', ...DRV },
  drv_open: { label: 'Not decided yet', date: 'Submitted' },
  drv_undated: { label: 'Decided, date missing or impossible', ...DRV },
  drv_withdrawn: {
    label: 'Stopped by the client without a decision',
    date: 'Submitted',
  },
  drv_closed: {
    label: 'Closed by ATLAES without a decision',
    date: 'Submitted',
  },
  drv_90: { label: 'Decided within 90 days', ...DRV },
  drv_90_base: { label: 'Submitted at least 90 days ago', ...DRV },
  drv_180: { label: 'Decided within 180 days', ...DRV },
  drv_180_base: { label: 'Submitted at least 180 days ago', ...DRV },
};

/** The same figure in the words of the other service. */
const COMPANY_PENSION_LABELS: Partial<Record<Metric, string>> = {
  releases: 'Released to the law firm',
  completed: 'Completed cases',
  open_office: 'With the provider or pension fund',
  open_office_6m: 'With the provider or fund for six months or more',
};

export const metricLabel = (metric: Metric, service: ManagementService) =>
  (service === 'company_pension' && COMPANY_PENSION_LABELS[metric]) ||
  METRICS[metric].label;

export const isMetric = (v: string | null): v is Metric =>
  !!v && Object.prototype.hasOwnProperty.call(METRICS, v);

const OF_THE_MONTH: Metric[] = [
  'orders',
  'releases',
  'completed',
  'matched_in_month',
];

/** Which time a list is about. */
export function periodText(metric: Metric, month: string): string {
  if (OF_THE_MONTH.includes(metric)) return monthLabel(month);
  if (metric === 'completed_undated') return 'In no month';
  return metric.startsWith('drv_')
    ? `Submitted in the 12 months up to ${monthLabel(month)}`
    : 'Open now, whatever the month';
}

const BUCKETS: Bucket[] = ['m0', 'm1', 'm2', 'm3', 'm4', 'later'];
export const isBucket = (v: string | null): v is Bucket =>
  BUCKETS.includes(v as Bucket);

export function bucketLabel(
  b: Pick<FilingBucket, 'key' | 'from' | 'to'>
): string {
  if (b.key === 'm0') return `Later in ${monthLabel(b.from)}`;
  if (!b.to) return `${monthLabel(b.from)} or later`;
  if (b.from === b.to) return monthLabel(b.from);
  const [from, to] = [monthLabel(b.from), monthLabel(b.to)];
  const sameYear = b.from.slice(0, 4) === b.to.slice(0, 4);
  return `${sameYear ? from.split(' ')[0] : from}–${to}`;
}

/** "62.5% (5 of 8)"; without a base there is no percentage. */
export function shareText(within: number, of: number): string {
  if (!of) return 'No cases old enough';
  const share = Math.round((within / of) * 1000) / 10;
  return `${share}% (${within} of ${of})`;
}

/** "€11,392.52", as in all blocks of the dashboard and on Payouts. */
export const eurText = euros;

/** "29 Dec 2026": every date on the management page, by the Berlin day. */
export function dayText(value: string | null | undefined): string {
  if (!value) return '—';
  const day = new Date(value);
  if (Number.isNaN(day.getTime())) return value;
  return day.toLocaleDateString('en-GB', {
    timeZone: 'Europe/Berlin',
    dateStyle: 'medium',
  });
}

/** "29 Dec 2026, 15:00 (Berlin)" */
export const observedText = (iso: string): string =>
  `${new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Europe/Berlin',
    dateStyle: 'medium',
    timeStyle: 'short',
  })} (Berlin)`;

// ------------------------------------------------------------------- blocks

/**
 * The day that stands for a reporting month: today (undefined) in the
 * current one, else its last day.
 */
export function dayOfMonth(
  month: string,
  now: Date = new Date()
): string | undefined {
  if (month === thisMonth(now)) return undefined;
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** The twelve months that end with this one, as under DRV performance. */
export function yearUpTo(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 7);
  return { from, to: month };
}

/** Where a block of another part of the platform stands on the dashboard. */
export type BlockPlace = 'leads' | 'drv' | 'revenue';

interface BlockRules {
  place: BlockPlace;
  capability: string;
  services: ManagementService[];
  component: unknown;
}

/** The blocks of a place this person sees; an empty slot shows nothing. */
export const blocksAt = <T extends BlockRules>(
  blocks: T[],
  place: BlockPlace,
  service: ManagementService,
  can: (capability: string) => boolean
): T[] =>
  blocks.filter(
    (b) =>
      b.place === place &&
      !!b.component &&
      b.services.includes(service) &&
      can(b.capability)
  );
