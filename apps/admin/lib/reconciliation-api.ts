import apiClient from './api';
import { FUNDS_KEY } from './funds-received-api';
import type { OutsideHandoff } from './letters-api';

// Client for /api/admin/payouts/reconciliation: escrow receipts from the
// firms' account statements that no case could be matched to. ATLAES
// assigns each to a case (→ E1 "Funds received") or dismisses it.

export interface ReconciliationCase {
  claimId: string;
  name: string;
  vsnr: string | null;
  lawFirmRef: string | null;
}

/** Another credit with the same amount or reference within 14 days. */
export interface SimilarCredit {
  lineId: string;
  fileName: string;
  lineNo: number;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  sameAmount: boolean;
  sameReference: boolean;
  case: { claimId: string; name: string } | null;
}

export interface UnmatchedPayment {
  id: string;
  /** invalid: the row could not be read; it can only be dismissed. */
  status: 'unmatched' | 'invalid';
  bookingDate: string | null;
  lineNo: number;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  matchReasonText: string | null;
  /** What the matching rule compared, and why it did not book it. */
  matchWhy?: string | null;
  firmSuggestion: string | null;
  /** Why it waits: possible duplicate, booking failed or interrupted. */
  resolutionNote: string | null;
  /** Booked once and back after a cancelled release: managers only. */
  bookedBefore?: boolean;
  similar: SimilarCredit[];
  /** It may be the payment in `similar`: staff decide, with evidence. */
  disputed: boolean;
  /** Marked as disputed: only a manager can assign or dismiss it. */
  dispute?: { at: string; reason: string } | null;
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

export const OUTSIDE_PAYMENTS_KEY = [FUNDS_KEY, 'outside'];

export async function getOutsidePayments(): Promise<OutsidePayment[]> {
  const { data } = await apiClient.get('/admin/payouts/outside');
  return data.payments;
}

const BASE = '/admin/payouts/reconciliation';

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
  /** With `separateReason`: what shows that they are two payments. */
  duplicateEvidence?: string;
  /** The payout customer it was entered for: that case, confirmed. */
  earlierCase?: string;
}

/**
 * Refusals with a next step: the first four take an AssignConfirmation, the
 * fifth is a second payment that has to wait for the client's signature, the
 * last a payout customer's first credit: its terms are checked first.
 */
export type AssignQuestion =
  | 'recorded_on_other_case'
  | 'credit_of_other_customer'
  | 'funds_already_recorded'
  | 'possible_duplicate'
  | 'second_payment_waits'
  | 'terms_check_required';

export function assignQuestion(error: unknown): AssignQuestion | null {
  const code = (error as { response?: { data?: { code?: string } } } | null)
    ?.response?.data?.code;
  return code === 'recorded_on_other_case' ||
    code === 'credit_of_other_customer' ||
    code === 'funds_already_recorded' ||
    code === 'possible_duplicate' ||
    code === 'second_payment_waits' ||
    code === 'terms_check_required'
    ? code
    : null;
}

export async function assignPayment(
  lineId: string,
  claimId: string,
  note: string,
  confirmation: AssignConfirmation = {}
): Promise<void> {
  await apiClient.post(`${BASE}/${lineId}/assign`, {
    claimId,
    note,
    ...confirmation,
  });
}

export async function dismissPayment(
  lineId: string,
  note: string,
  duplicateEvidence?: string
): Promise<void> {
  await apiClient.post(`${BASE}/${lineId}/dismiss`, {
    note,
    duplicateEvidence,
  });
}

/** A possible duplicate that a manager has to decide on. */
export async function disputePayment(
  lineId: string,
  reason: string
): Promise<void> {
  await apiClient.post(`${BASE}/${lineId}/dispute`, { reason });
}
