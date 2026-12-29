import apiClient from './api';
import type { MatchReason } from '@/components/portal-payouts/api';

// Client for /api/admin/payouts/reconciliation: escrow receipts from the
// firms' account statements that no case could be matched to. ATLAES
// assigns each to a case (→ E1 "Funds received") or dismisses it.

export interface ReconciliationCase {
  claimId: string;
  name: string;
  vsnr: string | null;
  lawFirmRef: string | null;
}

export interface UnmatchedPayment {
  id: string;
  lineNo: number;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  matchReason: MatchReason | null;
  matchReasonText: string | null;
  firmSuggestion: string | null;
  /** Why it waits: possible duplicate, booking failed or interrupted. */
  resolutionNote: string | null;
  importId: string;
  fileName: string;
  firm: { id: string; name: string } | null;
  suggestions: ReconciliationCase[];
}

const BASE = '/admin/payouts/reconciliation';

/** Shared by the page and the nav count. */
export const UNMATCHED_PAYMENTS_KEY = ['admin-unmatched-payments'];

export async function getUnmatchedPayments(): Promise<UnmatchedPayment[]> {
  const { data } = await apiClient.get(BASE);
  return data.lines;
}

export async function searchPaymentCases(
  lineId: string,
  q: string
): Promise<ReconciliationCase[]> {
  const { data } = await apiClient.get(`${BASE}/${lineId}/cases`, {
    params: { q },
  });
  return data.cases;
}

export async function assignPayment(
  lineId: string,
  claimId: string,
  note?: string
): Promise<void> {
  await apiClient.post(`${BASE}/${lineId}/assign`, {
    claimId,
    note: note || undefined,
  });
}

export async function dismissPayment(
  lineId: string,
  note: string
): Promise<void> {
  await apiClient.post(`${BASE}/${lineId}/dismiss`, { note });
}
