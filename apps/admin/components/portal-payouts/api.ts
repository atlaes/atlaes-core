import apiClient from '@/lib/api';
import { todayBerlin } from '@/lib/portal/format';
import type {
  LastStatement,
  StatementReceipt,
} from '@/lib/portal/statement-rules';

// Client for /api/law-firm/payouts — payout queue and statement upload.
// Scoped server-side to the caller's firm.

export interface TransferPart {
  amount: number;
  date: string;
}

/** One outgoing transfer (backend services/payout-queue/firm-queue.ts). */
export interface QueueLine {
  id: string;
  kind: 'atlaes' | 'client';
  route: string | null;
  currency: string | null;
  part: number;
  parts: number;
  recipient: string;
  account: string;
  bic: string | null;
  bank: string | null;
  /** Another account than when it was queued: has to be confirmed. */
  accountChanged: boolean;
  /** SWIFT only. */
  bankAddress: string | null;
  routing: { label: string; value: string } | null;
  transferMethod: string;
  amount: number;
  reference: string;
  plannedOn: string | null;
  leftAfter: number | null;
  state: 'open' | 'split' | 'plan' | 'earlier_part' | 'no_account';
  split: TransferPart[] | null;
}

export interface QueueRelease {
  claimId: string;
  releaseId: string;
  instructionVersion: number;
  clientName: string;
  aktenzeichen: string | null;
  signedAt: string | null;
  priority: boolean;
  instructionChanged: boolean;
  onHold: boolean;
  holdReason: string | null;
  hasInstruction: boolean;
  hasDecision: boolean;
  receivedOn: string;
  received: number;
  lawFirmFee: number;
  atlaesShare: number;
  lines: QueueLine[];
}

export interface QueueGroup {
  mandates: number;
  transfers: number;
  totalEur: number;
  releases: QueueRelease[];
}

export interface OtherDebit {
  id: string;
  paidOn: string;
  amount: number;
  note: string | null;
}

export interface QueueView {
  today: string;
  dailyLimitEur: number;
  recordedTodayEur: number;
  remainingTodayEur: number;
  afterTodayEur: number;
  due: QueueGroup;
  onHold: QueueRelease[];
  later: QueueGroup;
  debits: OtherDebit[];
  overruns: { date: string; totalEur: number }[];
}

export interface RecordedTransfer {
  id: string;
  clientName: string;
  aktenzeichen: string | null;
  kind: 'atlaes' | 'client';
  route: string | null;
  currency: string | null;
  part: number;
  parts: number;
  amount: number;
  paidOn: string;
}

const BASE = '/law-firm/payouts';

export async function getPayoutQueue(): Promise<QueueView> {
  const { data } = await apiClient.get(BASE);
  return data;
}

export async function markLinePaid(
  line: QueueLine,
  instructionVersion: number,
  paidOn: string,
  accountConfirmed: boolean
) {
  const { data } = await apiClient.post(`${BASE}/lines/${line.id}/paid`, {
    paidOn,
    // What was on screen; refused if any of it has changed since.
    seen: {
      amount: line.amount,
      part: line.part,
      parts: line.parts,
      recipient: line.recipient,
      account: line.account,
      reference: line.reference,
      instructionVersion,
    },
    ...(accountConfirmed ? { confirmedAccount: line.account } : {}),
  });
  return data as { repeated: boolean; paidOn: string | null };
}

/** Recorded transfers to correct: by text or by day, never a full list. */
export async function findRecorded(search: { q?: string; day?: string }) {
  const { data } = await apiClient.get(`${BASE}/recorded`, { params: search });
  return data as { transfers: RecordedTransfer[]; debits: OtherDebit[] };
}

export async function splitLine(lineId: string, parts: TransferPart[]) {
  await apiClient.post(`${BASE}/lines/${lineId}/split`, { parts });
}

/** paidOn null: the transfer did not go out or came back. */
export async function correctLine(
  lineId: string,
  paidOn: string | null,
  reason: string
) {
  await apiClient.post(`${BASE}/lines/${lineId}/correct`, { paidOn, reason });
}

export async function addDebit(input: {
  /** Kept for a repeated save, so that it stays one debit. */
  id: string;
  paidOn: string;
  amount: number;
  note: string | null;
}) {
  await apiClient.post(`${BASE}/debits`, input);
}

export async function removeDebit(id: string) {
  await apiClient.delete(`${BASE}/debits/${id}`);
}

export async function downloadPayoutCsv(): Promise<void> {
  const res = await apiClient.get(`${BASE}/export.csv`, {
    responseType: 'blob',
  });
  const url = URL.createObjectURL(res.data as Blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Uebersicht_Ueberweisungen_${todayBerlin()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export type PayoutDocumentKind = 'ze' | 'bescheid';

export async function getPayoutDocument(
  claimId: string,
  releaseId: string,
  kind: PayoutDocumentKind,
  mode: 'view' | 'download'
) {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}/${kind}`, {
    params: { release: releaseId, mode },
  });
  return data as { url: string; fileName: string };
}

export async function getLastUpload(): Promise<LastStatement | null> {
  const { data } = await apiClient.get(`${BASE}/statements/last`);
  return data.last ?? null;
}

export async function uploadStatement(file: File): Promise<StatementReceipt> {
  const form = new FormData();
  form.append('file', file);
  const { data } = await apiClient.post(`${BASE}/statements`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.receipt;
}
