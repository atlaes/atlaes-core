import apiClient from './api';
import {
  queryOf,
  type Change,
  type Eligibility,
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
  corrected: { count: number; amountCents: number };
  allTime: { count: number; amountCents: number; since: string | null };
}
export type RefundList = 'counted' | 'corrected';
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
