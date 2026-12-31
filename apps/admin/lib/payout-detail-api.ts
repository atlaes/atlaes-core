import type { ReturnedPaymentView } from './returned-payments-api';
import apiClient from './api';
import type { PayoutOverviewRow } from './payouts-overview-api';

// Client for /api/admin/payout/claims/:id/releases/:releaseId: one payout
// with everything about it, bank data masked, and the bank change hold.

export interface MaskedBeneficiary {
  holder: string;
  bank: string;
  country: string;
  currency: string;
  accountLabel: string;
  accountEnding: string;
}

export interface ReleaseHold {
  id: string;
  reason: string;
  firmReason: string | null;
  execution: 'not_started' | 'uncertain';
  placedAt: string;
  placedBy: string | null;
  reconciledAt: string | null;
  reconciledBy: string | null;
  reconcileNote: string | null;
  reopenedAt: string | null;
  reopenedBy: string | null;
  reopenNote: string | null;
  liftedAt: string | null;
  liftedBy: string | null;
  liftNote: string | null;
}

export interface TransferReport {
  id: string;
  kind: 'client' | 'atlaes';
  replaced: boolean;
  part: number;
  parts: number;
  amountEur: number;
  paidOn: string;
  reportedAt: string;
  reportedBy: string | null;
  outcome: 'sent' | 'not_sent' | null;
  note: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface BankChangeView {
  hold: ReleaseHold | null;
  history: ReleaseHold[];
  stage: 'nothing_sent' | 'part_sent' | 'funded' | 'sent';
  sentEur: number;
  outstandingEur: number;
  instructionVersion: number;
  signed: boolean;
  superseded: { version: number; listedAt: string | null }[];
  /** The SummitFX list with the account in force was downloaded. */
  listedAt: string | null;
  /** Transfers of replaced instructions; `sentOn`: it went out after all. */
  replaced: {
    lineId: string;
    part: number;
    parts: number;
    amountEur: number;
    sentOn: string | null;
  }[];
  /** Refused "sent" clicks of the law firm, newest first. */
  reports: TransferReport[];
  /** Why a step is not possible now; null = it is. */
  blocked: {
    request: string | null;
    reopen: string | null;
    lift: string | null;
  };
}

export interface PayoutInstructionView {
  version: number;
  signedAt: string | null;
  documentNumber: string | null;
  hasDocument: boolean;
  method: string | null;
  beneficiary: MaskedBeneficiary | null;
}

export interface PayoutDetail {
  claimId: string;
  releaseId: string;
  payoutId: string;
  state: PayoutOverviewRow | null;
  claimHold: { reason: string | null; at: string | null } | null;
  bankChange: BankChangeView | null;
  returned: ReturnedPaymentView | null;
  instruction: PayoutInstructionView;
  superseded: (PayoutInstructionView & { supersededAt: string | null })[];
  decision: {
    date: string | null;
    office: string | null;
    refundAmountEur: number | null;
    url: string | null;
  } | null;
  figures: {
    grossEur: number;
    netEur: number;
    receivedOn: string | null;
    breakdown: {
      rows: { kind: string; label: string; amount: string }[];
      allocation: {
        serviceFee: string;
        lawFirm: string;
        atlaes: string;
      } | null;
    };
    invoiceNumber: string | null;
  };
  transfers: {
    id: string;
    kind: 'client' | 'atlaes';
    part: number;
    parts: number;
    amountEur: number;
    plannedOn: string | null;
    paidOn: string | null;
  }[];
  dispatch: {
    on: string;
    amount: number | null;
    currency: string | null;
  } | null;
  expectedArrival: string | null;
  receipt: { status: 'confirmed' | 'not_received'; at: string | null } | null;
  completion: {
    at: string | null;
    reason: 'receipt_confirmed' | 'no_issue_reported' | null;
  } | null;
  investigation: {
    open: boolean;
    owner: string | null;
    nextFollowUpOn: string | null;
    entries: { id: string; action: string | null; at: string }[];
  } | null;
  messages: {
    id: string;
    template: string;
    status: string;
    at: string | null;
  }[];
  tasks: {
    id: string;
    label: string;
    detail: string | null;
    open: boolean;
    at: string | null;
  }[];
  summaries: {
    id: string;
    version: number;
    status: string;
    url: string | null;
  }[];
}

export interface BankDetails {
  version: number;
  method: string | null;
  rows: { label: string; value: string }[];
}

const base = (claimId: string, releaseId: string) =>
  `/admin/payout/claims/${claimId}/releases/${releaseId}`;

export const payoutDetailKey = (claimId: string, releaseId: string) => [
  'admin-payout-detail',
  claimId,
  releaseId,
];

export async function getPayoutDetail(
  claimId: string,
  releaseId: string
): Promise<PayoutDetail> {
  const { data } = await apiClient.get(base(claimId, releaseId));
  return data.detail;
}

/** Every call is written to the audit log. */
export async function showBankDetails(
  claimId: string,
  releaseId: string,
  version: number
): Promise<BankDetails> {
  const { data } = await apiClient.post(
    `${base(claimId, releaseId)}/bank-details`,
    { version }
  );
  return data.details;
}

/** Link to the signed PDF; every call is written to the audit log. */
export async function openInstruction(
  claimId: string,
  releaseId: string,
  version: number
): Promise<string | null> {
  const { data } = await apiClient.post(
    `${base(claimId, releaseId)}/instruction`,
    { version }
  );
  return data.url;
}

export async function answerTransferReport(
  claimId: string,
  releaseId: string,
  reportId: string,
  input: { outcome: 'sent' | 'not_sent'; note: string; paidOn?: string }
) {
  await apiClient.post(
    `${base(claimId, releaseId)}/transfer-reports/${reportId}/answer`,
    input
  );
}

export interface BankChangeRequest {
  reason: string;
  firmReason: string | null;
  execution: 'not_started' | 'uncertain';
}

export async function requestBankChange(
  claimId: string,
  releaseId: string,
  input: BankChangeRequest
) {
  await apiClient.post(`${base(claimId, releaseId)}/bank-change`, input);
}

export interface BankChangeResult {
  note: string;
  /** Null takes back the record of a replaced transfer. */
  sent: { lineId: string; paidOn: string | null }[];
  onward: { amount: number; currency: string; transferDate: string } | null;
}

export async function reconcileBankChange(
  claimId: string,
  releaseId: string,
  input: BankChangeResult
) {
  await apiClient.post(
    `${base(claimId, releaseId)}/bank-change/reconcile`,
    input
  );
}

export async function reopenBankChange(
  claimId: string,
  releaseId: string,
  note: string
) {
  await apiClient.post(`${base(claimId, releaseId)}/bank-change/reopen`, {
    note,
  });
}

export async function liftBankChange(
  claimId: string,
  releaseId: string,
  input: { note: string; seen: { holdId: string; instructionVersion: number } }
) {
  await apiClient.post(`${base(claimId, releaseId)}/bank-change/lift`, input);
}
