import apiClient from './api';

// Client for /api/admin/management: the figures of Home → Management and
// the cases behind them (backend services/management).

export type ManagementService = 'gpr' | 'company_pension';
export type Section = 'month' | 'open' | 'payments' | 'drv';
export type Bucket = 'm0' | 'm1' | 'm2' | 'm3' | 'm4' | 'later';

export type Metric =
  | 'orders'
  | 'releases'
  | 'completed'
  | 'completed_undated'
  | 'open_intake'
  | 'open_eligibility'
  | 'open_client'
  | 'open_atlaes'
  | 'open_firm'
  | 'open_office'
  | 'open_office_6m'
  | 'open_payout'
  | 'funds_only'
  | 'decision_only'
  | 'to_reconcile'
  | 'awaiting_ze'
  | 'awaiting_transfer'
  | 'outstanding'
  | 'payout_on_hold'
  | 'investigations'
  | 'matched_in_month'
  | 'drv_posted'
  | 'drv_decided'
  | 'drv_open'
  | 'drv_undated'
  | 'drv_withdrawn'
  | 'drv_closed'
  | 'drv_90'
  | 'drv_90_base'
  | 'drv_180'
  | 'drv_180_base';

export interface Scope {
  service: ManagementService;
  /** YYYY-MM */
  month: string;
}

type Counts = Partial<Record<Metric, number>>;

export interface FilingBucket {
  key: Bucket;
  from: string;
  to: string | null;
  count: number;
}

export interface SectionData extends Scope {
  section: Section;
  /** When the figures were counted. */
  observedAt: string;
  /** False: the service has no such figures; nothing below is set. */
  available: boolean;
  counts?: Counts;
  /** open */
  buckets?: FilingBucket[];
  /** payments, in cents */
  amounts?: Counts;
  withoutAmount?: Counts;
  statementGaps?: number;
  /** drv: submitted from one month to another */
  from?: string;
  to?: string;
  medianDays?: number | null;
  windows?: { days: number; within: number; of: number; pending: number }[];
}

export interface ManagementRow {
  key: string;
  claimId: string;
  client: string;
  reference: string | null;
  date: string | null;
  until?: string | null;
  stage?: string | null;
  amountCents?: number | null;
}

export interface ManagementRecords extends Scope {
  metric: Metric;
  /** The filing months of the list. */
  bucket: Omit<FilingBucket, 'count'> | null;
  observedAt: string;
  total: number;
  totalCents: number;
  page: number;
  limit: number;
  rows: ManagementRow[];
}

export const MANAGEMENT_KEY = ['management'];

export async function getManagementSection(
  section: Section,
  scope: Scope
): Promise<SectionData> {
  const { data } = await apiClient.get(`/admin/management/${section}`, {
    params: { service: scope.service, month: scope.month },
  });
  return data;
}

export async function getManagementRecords(
  metric: Metric,
  query: Scope & { bucket?: Bucket; page: number }
): Promise<ManagementRecords> {
  const { data } = await apiClient.get(`/admin/management/records/${metric}`, {
    params: {
      service: query.service,
      month: query.month,
      bucket: query.bucket,
      page: query.page,
    },
  });
  return data;
}
