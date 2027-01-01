import apiClient from './api';
import {
  queryOf,
  type Change,
  type Eligibility,
  type EstimateBasis,
  type Period,
  type PeriodKind,
} from './management-figures-rules';

// Client for /api/admin/management-figures: figures for managers, German
// pension refunds only (backend services/management-figures).

export const MANAGEMENT_FIGURES_KEY = ['management-figures'];

export interface PeriodQuery {
  period: PeriodKind;
  /** Any day of the period; today without it. */
  day?: string;
}
interface Observed {
  /** The moment the figures were read. */
  observedAt: string;
}
export interface Page<T> {
  rows: T[];
  total: number;
  page: number;
  limit: number;
}

export interface RefundFigures {
  period: Period;
  count: number;
  amountCents: number;
  previousCount: number | null;
  previousAmountCents: number | null;
  countChange: Change;
  amountChange: Change;
  /** Stopped until a manager has checked whose payment it is. */
  checking: { count: number; amountCents: number };
  corrected: { count: number; amountCents: number };
  allTime: { count: number; amountCents: number; since: string | null };
}
export type RefundList = 'counted' | 'checking' | 'corrected';
export interface RefundCredit {
  id: string;
  claimId: string;
  claimant: string;
  caseRef: string | null;
  reference: string | null;
  payer: string | null;
  amountCents: number;
  valueDate: string;
  correction: {
    kind: 'taken_back' | 'paid_twice';
    on: string | null;
    reason: string | null;
  } | null;
}

export interface LeadTotal {
  period: Period;
  count: number;
  previousCount: number | null;
  change: Change;
}
export type Counts = Record<Eligibility, number> & { total: number };
export interface SourceDetail extends Counts {
  key: string;
  label: string;
}
export interface SourceGroup extends Counts {
  key: string;
  kind: 'affiliate' | 'paid' | 'other' | 'unknown';
  label: string;
  previousTotal: number | null;
  change: Change;
  details: SourceDetail[];
}
export interface LeadFigures {
  totals: Record<PeriodKind, LeadTotal>;
  period: Period;
  sources: SourceGroup[];
  /** All affiliates together. */
  affiliates: Counts;
  recordedSince: string | null;
}
export interface LeadFilter {
  source?: string;
  detail?: string;
  affiliates?: boolean;
  eligibility?: Eligibility;
}
export interface Lead {
  id: string;
  at: string;
  via: string;
  email: string | null;
  name: string | null;
  claimId: string | null;
  refund: 'own' | 'survivor';
  eligibility: Eligibility;
  source: { label: string; detailLabel: string };
}

async function read<T>(path: string, filters: object): Promise<T> {
  const { data } = await apiClient.get(`/admin/management-figures${path}`, {
    params: queryOf(filters as Parameters<typeof queryOf>[0]),
  });
  return data;
}

export const getRefundFigures = (q: PeriodQuery) =>
  read<Observed & { figures: RefundFigures }>('/refunds', q);
export const getRefundCredits = (
  q: PeriodQuery & { list: RefundList; page: number }
) => read<Page<RefundCredit>>('/refunds/list', q);
export const getLeadFigures = (q: PeriodQuery) =>
  read<Observed & LeadFigures>('/leads', q);
export const getLeads = (q: PeriodQuery & LeadFilter & { page: number }) =>
  read<Page<Lead>>('/leads/list', q);

export interface RevenueFigures {
  period: Period;
  netCents: number;
  grossCents: number;
  previousNetCents: number | null;
  change: Change;
  invoices: { count: number; netCents: number };
  corrections: { count: number; netCents: number };
  breakdown: {
    refundCents: number;
    feeCents: number;
    firmCents: number;
    atlaesCents: number;
    atlaesNetCents: number;
    withoutRefund: number;
  };
  unconfirmed: number;
  correctionsOpen: number;
}
export type DocumentKind = 'invoice' | 'cancellation';
/** Amounts of a correction are negative. */
export interface RevenueLine {
  id: string;
  kind: DocumentKind;
  number: string | null;
  corrects: string | null;
  date: string;
  claimId: string;
  claimant: string;
  caseRef: string | null;
  netCents: number;
  grossCents: number;
  refundCents: number | null;
  feeCents: number | null;
  firmCents: number | null;
  pdfUrl: string | null;
}

export interface PipelineTotal {
  orders: number;
  withEstimate: number;
  withoutEstimate: number;
  refundCents: number;
  revenueCents: number;
}
export interface PipelineFigures {
  active: PipelineTotal;
  future: PipelineTotal;
  combined: PipelineTotal;
  bases: { basis: EstimateBasis; orders: number; refundCents: number }[];
}
export interface PipelineLeftOut {
  /** Open, with nothing left to invoice. */
  nothingLeft: number;
  /** Rejected by the pension office, no new application planned. */
  rejected: number;
}
export interface PipelineFilter {
  group?: 'active' | 'future';
  estimate?: 'with' | 'without';
}
export interface PipelineOrder {
  claimId: string;
  claimant: string;
  caseRef: string | null;
  orderedOn: string | null;
  fileFrom: string | null;
  group: 'active' | 'future';
  estimate: {
    basis: EstimateBasis;
    totalCents: number;
    on: string | null;
  } | null;
  staff: { amountEur: string; on: string; reason: string } | null;
  receivedCents: number;
  invoicedCents: number;
  remainingRefundCents: number | null;
  remainingRevenueCents: number | null;
}
export interface EstimateEntry {
  id: string;
  /** null: the staff value was taken back. */
  amountCents: number | null;
  reason: string;
  by: string | null;
  at: string;
}

export const getRevenueFigures = (q: PeriodQuery) =>
  read<Observed & { figures: RevenueFigures }>('/revenue', q);
export const getRevenueLines = (
  q: PeriodQuery & { kind?: DocumentKind; page: number }
) => read<Page<RevenueLine>>('/revenue/list', q);
export const getPipelineFigures = () =>
  read<Observed & { figures: PipelineFigures; leftOut: PipelineLeftOut }>(
    '/pipeline',
    {}
  );
export const getPipelineOrders = (q: PipelineFilter & { page: number }) =>
  read<Page<PipelineOrder>>('/pipeline/list', q);
export const getEstimates = (claimId: string) =>
  read<{ entries: EstimateEntry[] }>(`/pipeline/${claimId}/estimates`, {});
export async function setEstimate(
  claimId: string,
  body: { amountEur: number | null; reason: string }
): Promise<{ accountNumberRemoved?: boolean }> {
  const { data } = await apiClient.put(
    `/admin/management-figures/pipeline/${claimId}/estimate`,
    body
  );
  return data;
}
