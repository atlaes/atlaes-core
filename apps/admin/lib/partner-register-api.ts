import apiClient from './api';

/** Partner register, terms and report (backend partner-register-admin.ts). */
export type PartnerKind = 'paid' | 'track' | 'manual';
export type PartnerLinkKind =
  | 'entry_path'
  | 'placement'
  | 'utm_source_medium'
  | 'utm_source'
  | 'landing_page'
  | 'referrer_domain';
export type CountedEvent = 'qualified_lead' | 'order' | 'refund_completed';
export type TermsGap = 'terms' | 'rate' | 'counted_event' | 'start_date';

export interface PartnerLinkRow {
  id: string;
  kind: PartnerLinkKind;
  value: string;
  medium: string;
  placement: string;
  review: string | null;
}

export interface PartnerTermsRow {
  id: string;
  placement: string | null;
  ratePercent: string | null;
  rateEur: string | null;
  countedEvent: CountedEvent | null;
  startsOn: string | null;
  note: string | null;
  backdatedReason: string | null;
  createdAt: string;
  withdrawnAt: string | null;
  withdrawnReason: string | null;
}

export interface ManagedPartner {
  id: string;
  label: string;
  kind: PartnerKind;
  inactiveSince: string | null;
  note: string | null;
  links: PartnerLinkRow[];
  terms: PartnerTermsRow[];
}

export interface TermsView {
  status: 'complete' | 'missing' | 'not_paid';
  missing: TermsGap[];
  ratePercent: string | null;
  rateEur: string | null;
  countedEvent: CountedEvent | null;
  startsOn: string | null;
  note: string | null;
}

export interface PartnerCounts {
  persons: number;
  personsCounted: number;
  guideOnly: number;
  websiteOnly: number;
  orders: number;
  ordersCounted: number;
  pending: number;
  completed: number;
  completedCounted: number;
  closedUnconfirmed: number;
  feeNetEur: string;
  onHold: number;
}

interface QuarterTerms {
  terms: TermsView;
  /** The terms of each part of the quarter. */
  termsPeriods: { from: string; to: string; terms: TermsView }[];
}

export interface TermsChange {
  action: 'added' | 'withdrawn';
  at: string;
  by: string | null;
  reason: string | null;
  placement: string | null;
  terms: TermsView;
}

export interface PartnerReportRow extends PartnerCounts, QuarterTerms {
  partner: string;
  label: string;
  kind: PartnerKind;
  inactiveSince: string | null;
  /** Entered or withdrawn after days of this quarter they apply to. */
  termsChanges: TermsChange[];
  placements: (PartnerCounts & QuarterTerms & { placement: string | null })[];
}

export interface PartnerReport {
  quarter: string;
  from: string;
  to: string;
  rows: PartnerReportRow[];
  /** Every person and refund once. */
  totals: PartnerCounts;
}

const BASE = '/admin/partners';
type Answer = Promise<{ data: { partners: ManagedPartner[] } }>;
const partnersOf = async (call: Answer) => (await call).data.partners;

export const getManagedPartners = () =>
  partnersOf(apiClient.get(`${BASE}/manage`));

export const createPartner = (input: {
  id: string;
  label: string;
  kind: PartnerKind;
}) => partnersOf(apiClient.post(`${BASE}/manage`, input));

export const changePartner = (
  id: string,
  input: {
    label?: string;
    kind?: PartnerKind;
    note?: string | null;
    active?: boolean;
  }
) => partnersOf(apiClient.patch(`${BASE}/manage/${id}`, input));

export const addPartnerLink = (
  id: string,
  input: {
    kind: PartnerLinkKind;
    value: string;
    medium: string | null;
    placement: string;
  }
) => partnersOf(apiClient.post(`${BASE}/manage/${id}/links`, input));

export const removePartnerLink = (id: string, linkId: string) =>
  partnersOf(apiClient.delete(`${BASE}/manage/${id}/links/${linkId}`));

export const addPartnerTerms = (
  id: string,
  input: {
    placement: string | null;
    ratePercent: string | null;
    rateEur: string | null;
    countedEvent: CountedEvent | null;
    startsOn: string | null;
    note: string | null;
    /** Needed when the terms start in the past. */
    reason: string | null;
  }
) => partnersOf(apiClient.post(`${BASE}/manage/${id}/terms`, input));

export const withdrawPartnerTerms = (
  id: string,
  termsId: string,
  reason: string
) =>
  partnersOf(
    apiClient.post(`${BASE}/manage/${id}/terms/${termsId}/withdraw`, {
      reason,
    })
  );

export const getPartnerReport = async (
  quarter: string
): Promise<PartnerReport> =>
  (await apiClient.get(`${BASE}/report`, { params: { quarter } })).data;

export const flagPartnerConflict = (claimId: string, reason: string) =>
  apiClient.post(`${BASE}/claims/${claimId}/conflict`, { reason });

export const decidePartnerConflict = (
  claimId: string,
  resolution: string,
  counts: 'partner' | 'friend' | null
) =>
  apiClient.post(`${BASE}/claims/${claimId}/conflict/decide`, {
    resolution,
    counts,
  });

export interface SourceCheck {
  counts: Record<
    'total' | 'match' | 'differs' | 'undecidable' | 'websiteOnly',
    number
  >;
  rows: Array<{
    row: number;
    evidence: string;
    expected: string;
    expectedPlacement: string;
    found: string | null;
    foundPlacement: string | null;
    websiteOnly: boolean;
    result: 'match' | 'differs' | 'undecidable';
    notes: string[];
  }>;
}

export const checkPartnerSources = async (csv: string): Promise<SourceCheck> =>
  (await apiClient.post(`${BASE}/source-check`, { csv })).data;
