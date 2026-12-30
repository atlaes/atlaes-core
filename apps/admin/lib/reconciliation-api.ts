import apiClient from './api';
import type { OutsideHandoff } from './letters-api';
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
  /** Booked once and back after a cancelled release: managers only. */
  bookedBefore?: boolean;
  importId: string;
  fileName: string;
  firm: { id: string; name: string } | null;
  suggestions: ReconciliationCase[];
}

/** A payment of a case that is not on the platform. */
export interface OutsidePayment {
  id: string;
  lineNo: number;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  fileName: string;
  firm: string | null;
  outside: OutsideHandoff;
}

export const OUTSIDE_PAYMENTS_KEY = ['admin-outside-payments'];

export async function getOutsidePayments(): Promise<OutsidePayment[]> {
  const { data } = await apiClient.get('/admin/payouts/outside');
  return data.payments;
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

/** What staff confirmed after the server found money that looks the same. */
export interface AssignConfirmation {
  /** Known from another case; a manager books it here, with the reason. */
  confirmOtherCase?: boolean;
  reassignmentReason?: string;
  /** Why this is a second, separate payment for the same case. */
  separateReason?: string;
}

/**
 * Refusals with a next step: the first two take an AssignConfirmation, the
 * third is a second payment that has to wait for the client's signature.
 */
export type AssignQuestion =
  | 'recorded_on_other_case'
  | 'funds_already_recorded'
  | 'second_payment_waits';

export function assignQuestion(error: unknown): AssignQuestion | null {
  const code = (error as { response?: { data?: { code?: string } } } | null)
    ?.response?.data?.code;
  return code === 'recorded_on_other_case' ||
    code === 'funds_already_recorded' ||
    code === 'second_payment_waits'
    ? code
    : null;
}

export async function assignPayment(
  lineId: string,
  claimId: string,
  note?: string,
  confirmation: AssignConfirmation = {}
): Promise<void> {
  await apiClient.post(`${BASE}/${lineId}/assign`, {
    claimId,
    note: note || undefined,
    ...confirmation,
  });
}

export async function dismissPayment(
  lineId: string,
  note: string
): Promise<void> {
  await apiClient.post(`${BASE}/${lineId}/dismiss`, { note });
}
