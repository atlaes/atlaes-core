import apiClient from './api';
import type { UnmatchedPayment } from './reconciliation-api';

// Client for /api/admin/funds: bank statements, all incoming credits and
// the yearly settlement of small refunds.

export type LineStatus =
  | 'matched'
  | 'assigned'
  | 'unmatched'
  | 'dismissed'
  | 'outside'
  | 'debit'
  | 'duplicate'
  | 'invalid';

interface Period {
  from: string;
  to: string;
}

export interface FirmMonitoring {
  firm: { id: string; name: string };
  lastUpload: {
    at: string;
    day: string;
    fileName: string;
    daysAgo: number;
  } | null;
  overdue: boolean;
  limitDays: number;
  coverage: {
    from: string | null;
    through: string | null;
    unbrokenThrough: string | null;
    gaps: Period[];
  };
}

/** A refused bank statement that a manager had booked. */
export interface OverrideNote {
  reason: string;
  by: string | null;
  at: string | null;
}

export interface BankStatement {
  id: string;
  firm: { id: string; name: string };
  fileName: string;
  uploadedAt: string | null;
  uploadedBy: string | null;
  uploadedVia: 'firm' | 'staff';
  state: 'not_stored' | 'received' | 'needs_columns' | 'failed' | 'done';
  error: string | null;
  stored: boolean;
  period: (Period & { source: string | null; note: string | null }) | null;
  rows: number;
  counts: Partial<Record<LineStatus, number>>;
  override: (OverrideNote & { refusals: string[] }) | null;
  /** Who confirmed its summary; null if nobody had to. */
  confirmed: { by: string | null; at: string } | null;
  /** complete null: imported before the rows of a file were counted. */
  check: { complete: boolean | null; reasons: string[] };
  /** Managers only. */
  totals?: { credits: number; booked: number; outside: number };
}

export interface StatementRow {
  id: string;
  lineNo: number;
  bookingDate: string | null;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  status: LineStatus;
  matchedCase: { claimId: string; name: string } | null;
  resolutionNote: string | null;
}

export interface IncomingPayment {
  id: string;
  source: 'statement' | 'by_hand';
  firm: string | null;
  importId: string | null;
  fileName: string | null;
  lineNo: number | null;
  valueDate: string | null;
  amount: number | null;
  reference: string | null;
  payer: string | null;
  status: LineStatus;
  case: { claimId: string; name: string; company: boolean } | null;
  decision: { amount: number | null; publishedAt: string } | null;
  payout:
    | 'waiting_for_decision'
    | 'waiting_for_client'
    | 'waiting_for_transfer'
    | 'partly_paid'
    | 'paid'
    | null;
  /** Its file was refused; why a manager had it booked. */
  overrideReason: string | null;
}

export interface FundsAttention {
  lines: UnmatchedPayment[];
  statements: BankStatement[];
  differences: {
    claimId: string;
    name: string;
    amountReceived: number;
    valueDate: string | null;
  }[];
}

export interface ColumnMap {
  valueDate: string;
  amount: string;
  reference: string;
  payer: string | null;
  /** true: outgoing amounts have a minus. false: the file does not show it. */
  amountSigned?: boolean;
  /** Per column nobody could explain: debit/credit marks, or nothing. */
  meanings?: Record<string, ColumnMeaning>;
  /** Of two amount columns never filled together: the incoming one. */
  incomingColumn?: string;
}

export type ColumnMeaning = 'marks' | 'none';

export type ColumnQuestion =
  | { kind: 'signed' }
  | { kind: 'column'; header: string; values: string[] }
  | { kind: 'pair'; headers: [string, string] };

export interface ColumnPreview {
  headers: string[];
  sampleRows: string[][];
  suggestedMap: Partial<ColumnMap>;
  /** What staff have to say about the direction for this choice. */
  questions: ColumnQuestion[];
  /** Why the server will not accept this choice, except from a manager. */
  refusals: string[];
  /** What it does to the whole file; null while a question is open. */
  effect: ColumnEffect | null;
  /** Who confirms it; null while a question is open. */
  summary: FileSummary | null;
}

export interface FileSummary {
  /** Sent back to confirm exactly what is shown. */
  hash: string;
  confirmBy: 'manager' | 'staff';
  why: string[];
  balance: {
    status: 'matches' | 'differs' | 'not_checked';
    text: string | null;
  };
}

/** `rows` has every row of the group. */
export interface EffectGroup {
  count: number;
  /** Not for unclear rows. */
  total?: number;
  rows: {
    line: number;
    valueDate: string | null;
    amount: number | null;
    /** As the file has it. */
    written: string;
    reference: string;
    payer: string;
    /** The other cells of the row. */
    other: string;
    reason: string | null;
  }[];
}
export interface ColumnEffect {
  incoming: EffectGroup;
  outgoing: EffectGroup;
  unclear: EffectGroup & { reasons: { reason: string; count: number }[] };
  /** First and last booking in the file. */
  period: Period | null;
}

/** Money booked from a bank statement. */
export interface StatementBooking {
  lineId: string;
  importId: string;
  fileName: string;
  lineNo: number;
  valueDate: string;
  amount: number;
  reference: string;
  claimId: string;
  name: string;
  /** Why it cannot be undone with its upload. */
  blocked: string | null;
  override: OverrideNote | null;
}

export interface SavedLayout {
  id: string;
  firm: { id: string; name: string };
  headers: string[];
  columnMap: ColumnMap;
  confirmedBy: string | null;
  confirmedAt: string;
  withdrawn: {
    at: string;
    by: string | null;
    reason: string | null;
    correction: ColumnMap | null;
  } | null;
  files: number;
  bookings: number;
}

export interface SmallRefund {
  claimId: string | null;
  name: string;
  service: string | null;
  year: number;
  valueDate: string | null;
  amountReceived: number | null;
  fee: number | null;
  owed: number;
  /** listed: CompanyPension payout, not settled here. */
  state: 'open' | 'retained' | 'settled' | 'listed';
  settledAt: string | null;
  reference: string | null;
}

interface Sum {
  mandates: number;
  total: number;
}
export interface SmallRefunds {
  years: { year: number; open: Sum; settled: Sum; listed: Sum }[];
  mandates: SmallRefund[];
}

const BASE = '/admin/funds';

/** Every query of this page starts with it, so one refresh reaches all. */
export const FUNDS_KEY = 'admin-funds';
export const FUNDS_COUNT_KEY = [FUNDS_KEY, 'count'];
export const FUNDS_MONITORING_KEY = [FUNDS_KEY, 'monitoring'];

export async function getFundsCount(): Promise<number> {
  const { data } = await apiClient.get(`${BASE}/attention/count`);
  return data.count;
}

export async function getFundsAttention(): Promise<FundsAttention> {
  const { data } = await apiClient.get(`${BASE}/attention`);
  return data;
}

export async function getMonitoring(): Promise<FirmMonitoring[]> {
  const { data } = await apiClient.get(`${BASE}/monitoring`);
  return data.firms;
}

export async function getPayments(params: {
  q?: string;
  status?: string;
  page: number;
}): Promise<{ payments: IncomingPayment[]; total: number; pageSize: number }> {
  const { data } = await apiClient.get(`${BASE}/payments`, { params });
  return data;
}

export async function getStatements(): Promise<BankStatement[]> {
  const { data } = await apiClient.get(`${BASE}/statements`);
  return data.statements;
}

export async function getStatement(
  id: string
): Promise<{ statement: BankStatement; lines: StatementRow[] }> {
  const { data } = await apiClient.get(`${BASE}/statements/${id}`);
  return data;
}

export async function uploadStatement(
  firmId: string,
  file: File
): Promise<{ id: string; repeat: boolean; state: BankStatement['state'] }> {
  const form = new FormData();
  form.append('firmId', firmId);
  form.append('file', file);
  const { data } = await apiClient.post(`${BASE}/statements`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function getColumns(id: string): Promise<ColumnPreview> {
  const { data } = await apiClient.get(`${BASE}/statements/${id}/columns`);
  return data.preview;
}

/** The same for these columns and answers. */
export async function tryColumns(
  id: string,
  columnMap: ColumnMap
): Promise<ColumnPreview> {
  const { data } = await apiClient.post(`${BASE}/statements/${id}/columns`, {
    columnMap,
  });
  return data.preview;
}

export async function getBookings(id: string): Promise<StatementBooking[]> {
  const { data } = await apiClient.get(`${BASE}/statements/${id}/bookings`);
  return data.bookings;
}

export async function undoStatement(
  id: string,
  input: { reason: string; leaveBlocked: boolean }
): Promise<{ undone: StatementBooking[]; blocked: StatementBooking[] }> {
  const { data } = await apiClient.post(`${BASE}/statements/${id}/undo`, input);
  return data;
}

export async function getLayouts(): Promise<SavedLayout[]> {
  const { data } = await apiClient.get(`${BASE}/layouts`);
  return data.layouts;
}

export async function getLayoutBookings(
  id: string
): Promise<StatementBooking[]> {
  const { data } = await apiClient.get(`${BASE}/layouts/${id}/bookings`);
  return data.bookings;
}

export async function withdrawLayout(
  id: string,
  input: { reason: string; correction?: ColumnMap }
): Promise<void> {
  await apiClient.post(`${BASE}/layouts/${id}/withdraw`, input);
}

export async function processStatement(
  id: string,
  columnMap?: ColumnMap,
  /** Managers: book a refused file; the figures are those they were shown. */
  override?: { reason: string; incoming: { count: number; total: number } },
  /** The hash of the summary on the screen. */
  confirm?: string
): Promise<void> {
  await apiClient.post(`${BASE}/statements/${id}/process`, {
    columnMap,
    override,
    confirm,
  });
}

export async function savePeriod(
  id: string,
  input: Period & { note: string }
): Promise<void> {
  await apiClient.put(`${BASE}/statements/${id}/period`, input);
}

async function download(
  path: string,
  fileName: string,
  params?: Record<string, string | number | undefined>
): Promise<void> {
  let blob: Blob;
  try {
    const res = await apiClient.get(`${BASE}${path}`, {
      params,
      responseType: 'blob',
    });
    blob = res.data as Blob;
  } catch (error) {
    // The answer to a file request is a blob, also when it is an error.
    const said = (error as { response?: { data?: unknown } }).response?.data;
    let message: string | undefined;
    if (said instanceof Blob)
      try {
        message = JSON.parse(await said.text()).error;
      } catch {
        // Not JSON: the general sentence below.
      }
    throw new Error(message ?? 'Could not download the file');
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Managers only; the server logs each download. */
export const downloadOriginal = (s: Pick<BankStatement, 'id' | 'fileName'>) =>
  download(`/statements/${s.id}/original`, s.fileName);
export const downloadPayments = (q?: string, status?: string) =>
  download('/payments.csv', 'funds-received.csv', { q, status });
export const downloadSmallRefunds = (year: number, state?: 'open') =>
  download('/small-refunds.csv', `small-refunds-${year}.csv`, { year, state });

export async function getSmallRefunds(): Promise<SmallRefunds> {
  const { data } = await apiClient.get(`${BASE}/small-refunds`);
  return data;
}

export async function settleSmallRefunds(input: {
  year: number;
  claimIds: string[];
  reference: string;
}): Promise<{ settled: number; already: number; total: number }> {
  const { data } = await apiClient.post(`${BASE}/small-refunds/settle`, input);
  return data;
}

export async function reopenSmallRefund(claimId: string, reason: string) {
  await apiClient.post(`${BASE}/small-refunds/reopen`, { claimId, reason });
}
