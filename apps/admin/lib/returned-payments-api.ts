import apiClient from './api';

// Client for /admin/payout/claims/:id/releases/:releaseId/returned: a
// payment that came back (launch handover ch. 09).

export type ReturnLocation = 'law_firm' | 'summitfx' | 'unknown';
export type ReturnOutcome =
  | 'retry'
  | 'not_sent'
  | 'mistake'
  | 'sent_again'
  | 'cancelled'
  | 'to_sender';

export interface PaymentReturn {
  id: string;
  leg: 'line' | 'onward';
  source: 'staff' | 'firm';
  reason: string;
  recordedAt: string;
  recordedBy: string | null;
  sentEur: number;
  transfers: { part: number; parts: number; amountEur: number; on: string }[];
  onward: { amount: number | null; currency: string | null; on: string } | null;
  location: ReturnLocation | null;
  returned: { amount: number; currency: string; on: string | null } | null;
  chargesEur: number | null;
  evidence: string | null;
  atlaesError: boolean;
  checkedAt: string | null;
  checkedBy: string | null;
  coverOn: string | null;
  retryEur: number | null;
  outcome: ReturnOutcome | null;
  note: string | null;
  closedAt: string | null;
  closedBy: string | null;
}

export interface ReturnedPaymentView {
  open: PaymentReturn | null;
  history: PaymentReturn[];
  instructionVersion: number;
  returnable: { lineId: string | null; label: string }[];
  proposedEur: number | null;
  /** What the client signed for in the instruction in force. */
  signedEur: number | null;
  /** Why the server would refuse the step; null = possible. */
  blocked: {
    authorise: string | null;
    notSent: string | null;
    mistake: string | null;
    sentAgain: string | null;
  };
}

export interface ReturnCheckInput {
  location: ReturnLocation;
  returnedAmount: number | null;
  returnedCurrency: string | null;
  returnedOn: string | null;
  evidence: string;
  atlaesError: boolean;
}

const url = (claimId: string, releaseId: string, step = '') =>
  `/admin/payout/claims/${claimId}/releases/${releaseId}/returned${step}`;

export async function recordReturn(
  claimId: string,
  releaseId: string,
  input: { reason: string; lineId: string | null }
) {
  await apiClient.post(url(claimId, releaseId), input);
}

export async function checkReturn(
  claimId: string,
  releaseId: string,
  input: ReturnCheckInput
) {
  await apiClient.post(url(claimId, releaseId, '/check'), input);
}

export async function authoriseReturn(
  claimId: string,
  releaseId: string,
  input: {
    note: string;
    bankDetailsChecked: true;
    coverOn: string | null;
    seen: { returnId: string; instructionVersion: number; retryEur: number };
  }
) {
  await apiClient.post(url(claimId, releaseId, '/authorise'), input);
}

export async function closeReturn(
  claimId: string,
  releaseId: string,
  input: {
    outcome: 'not_sent' | 'mistake' | 'sent_again';
    note: string;
    seen: { returnId: string };
  }
) {
  await apiClient.post(url(claimId, releaseId, '/close'), input);
}
