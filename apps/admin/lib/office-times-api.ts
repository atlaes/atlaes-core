import apiClient from './api';

// Client for /api/admin/office-times: how long the pension offices take and
// what follows a complaint, for managers (backend services/office-times).

export type OfficeState =
  | 'decided'
  | 'open'
  | 'transferred'
  | 'later'
  | 'missing_date'
  | 'inconsistent_date'
  | 'ended';

export type OfficeGap =
  | 'office_unknown'
  | 'office_by_hand'
  | 'move_reported'
  | 'early_transfer'
  | 'decision_other_office'
  | 'complaint_other_office'
  | 'early_complaint'
  | 'decision_unconfirmed';

export type OfficeMeasure = 'handling' | 'complaints' | 'gaps';

export interface WindowFigure {
  days: number;
  within: number;
  /** Denominator: decided and open claims at least that old. */
  mature: number;
  /** As old, without a usable decision date: not in the denominator. */
  undated: number;
  /** Too recent to say. */
  pending: number;
}

export interface OfficeFigures {
  total: number;
  states: Record<OfficeState, number>;
  moved: number;
  medianDays: number | null;
  windows: WindowFigure[];
}

export interface OfficeRow {
  /** Null: all offices together. */
  key: string | null;
  /** Null in an office's row: no record names the office. */
  name: string | null;
  handling: OfficeFigures;
  complaints: OfficeFigures & { dispatches: number; repeat: number };
}

/** First and last month of posting, "YYYY-MM"; null: no limit. */
export interface OfficePeriod {
  from: string | null;
  to: string | null;
}

export interface OfficeTimes {
  observedAt: string;
  today: string;
  period: OfficePeriod;
  comparableFrom: number;
  overall: OfficeRow;
  offices: OfficeRow[];
  months: { month: string; row: OfficeRow }[];
  gaps: { gap: OfficeGap; count: number }[];
}

/** One figure, and so the list it opens. */
export interface OfficeSelection {
  measure: OfficeMeasure;
  list: string;
  /** Key of the office; null: all together. */
  office: string | null;
  period: OfficePeriod;
}

export interface OfficeClaimRow {
  claimId: string;
  claimant: string;
  filedOn: string;
  office: string;
  officeName: string | null;
  startedOn: string;
  state: OfficeState;
  decidedOn: string | null;
  days: number | null;
  transferredOn: string | null;
  sentOn: string[];
  gaps: OfficeGap[];
}

export interface OfficeClaims {
  observedAt: string;
  rows: OfficeClaimRow[];
  total: number;
  page: number;
  limit: number;
}

export const OFFICE_TIMES_KEY = ['office-times'];

const params = (values: Record<string, string | number | null>) =>
  Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));

export async function getOfficeTimes(
  period: OfficePeriod
): Promise<OfficeTimes> {
  const { data } = await apiClient.get('/admin/office-times', {
    params: params({ ...period }),
  });
  return data.figures;
}

export async function getOfficeClaims(
  { period, ...selection }: OfficeSelection,
  page: number
): Promise<OfficeClaims> {
  const { data } = await apiClient.get('/admin/office-times/claims', {
    params: params({ ...period, ...selection, page }),
  });
  return data;
}
