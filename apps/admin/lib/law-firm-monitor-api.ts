import apiClient from './api';

// Client for /api/admin/law-firm-monitor: GPR work at the law firm, for
// managers (backend services/law-firm-monitor.ts).

export type MonitorList =
  | 'released'
  | 'submitted'
  | 'awaiting'
  | 'overdue'
  | 'originals'
  | 'letters'
  | 'statements';

export interface MonitorThresholds {
  postingDays: number;
  lettersDays: number;
  statementsDays: number;
}

export interface UploadAge {
  lastOn: string | null;
  days: number | null;
  late: boolean;
}

export interface MonitorOverview {
  firm: { id: string; name: string };
  today: string;
  thresholds: MonitorThresholds;
  counts: Record<Exclude<MonitorList, 'letters' | 'statements'>, number>;
  letters: UploadAge;
  statements: UploadAge & { coveredThrough: string | null };
}

export interface MonitorCase {
  claimId: string;
  claimant: string;
  lawFirmRef: string | null;
  releasedOn: string;
  downloadedOn: string | null;
  postedOn: string | null;
  /** Also when nobody recorded the day. */
  posted: boolean;
  days: number;
  onHold: boolean;
  ended: 'withdrawn' | 'rejected' | 'completed' | null;
  overdue: boolean;
  /** The client's paper originals are outstanding: not ready to post. */
  waitsForOriginals: boolean;
  /** Filed again after a rejection: the claim can be in a list twice. */
  secondApplication: boolean;
}

export interface MonitorUpload {
  id: string;
  fileName: string;
  uploadedAt: string;
  uploadedBy: string | null;
  claimId: string | null;
  lines: number | null;
  coveredThrough: string | null;
}

export interface MonitorRecords {
  firm: string | null;
  today: string;
  thresholds: MonitorThresholds;
  cases: MonitorCase[];
  uploads: MonitorUpload[];
}

/** A line of the intervention list; no task behind it. */
export interface FirmException {
  reason: 'firm_posting' | 'firm_letters' | 'firm_statements';
  list: MonitorList;
  count: number | null;
  days: number | null;
}

export interface FirmExceptions {
  firm: string | null;
  postingDays: number | null;
  failed: boolean;
  lines: FirmException[];
}

export const LAW_FIRM_MONITOR_KEY = ['law-firm-monitor'];

/** The choice of the management dashboard; empty: the plain report. */
export interface MonitorChoice {
  /** YYYY-MM for the first two figures; default: this month. */
  month?: string;
  /** A posting recorded by staff counts too. */
  posted?: 'any';
}

export async function getLawFirmMonitor(
  choice: MonitorChoice = {}
): Promise<MonitorOverview | null> {
  const { data } = await apiClient.get('/admin/law-firm-monitor', {
    params: { month: choice.month, posted: choice.posted },
  });
  return data.overview;
}

export async function getMonitorRecords(
  list: MonitorList,
  choice: MonitorChoice = {}
): Promise<MonitorRecords> {
  const { data } = await apiClient.get(`/admin/law-firm-monitor/${list}`, {
    params: { month: choice.month, posted: choice.posted },
  });
  return data;
}
