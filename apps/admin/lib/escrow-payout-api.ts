import apiClient from './api';
import { todayBerlin } from './portal/format';

/** Escrow payout controls on a claim (backend escrow spec 30 Oct 2026). */
export interface EscrowConfirmation {
  id: string;
  part: number;
  amount: number;
  currency: string;
  reference: string;
  transferDate: string;
  rate: number | null;
  chargesEur: number | null;
  /** null: private, the client does not see it. */
  publishedAt: string | null;
  documentUrl: string | null;
  /** Why it cannot be published. */
  problems: string[];
  /** v1.6: published as proof of payment. */
  proof?: boolean;
}

export interface EscrowTransfer {
  releaseId: string;
  route: 'A' | 'B' | 'C' | null;
  invitedAt: string | null;
  signedAt: string | null;
  onwardAmount: number | null;
  onwardCurrency: string | null;
  onwardTransferDate: string | null;
  /** The client withdrew before it was sent: nothing may be recorded. */
  withdrawalOpen?: boolean;
  /** GPR: the law firm's transfer to SummitFX is not recorded as paid. */
  waitsForFunding?: boolean;
  hasReceipt: boolean;
  expectedArrivalDate: string | null;
  receiptStatus: 'confirmed' | 'not_received' | null;
  receiptStatusAt: string | null;
  completedAt?: string | null;
  completionReason?: 'receipt_confirmed' | 'no_issue_reported' | null;
  accountEnding: string | null;
  /** GPR (spec v1.5): one confirmation per transfer. */
  partsToConfirm: number;
  confirmations: EscrowConfirmation[];
  /** Handover v1.6: the platform's payment summary, newest version first. */
  summaries?: EscrowSummary[];
  /** v1.6 §7: the missing-payment follow-up, newest entry first. */
  investigation?: EscrowInvestigation | null;
  /** The one "Your refund is on its way" e-mail, once sent. */
  summaryEmail?: { template: string; status: string; at: string | null } | null;
}

export interface EscrowInvestigation {
  open: boolean;
  owner: string | null;
  nextFollowUpOn: string | null;
  entries: {
    id: string;
    action: string | null;
    owner: string | null;
    nextFollowUpOn: string | null;
    by: string | null;
    at: string;
  }[];
}

export interface EscrowSummary {
  id: string;
  version: number;
  kind: 'payment' | 'exchange_payment';
  status: 'pending' | 'ready' | 'failed' | 'withdrawn';
  dispatchedOn: string;
  fileName: string;
  readyAt: string | null;
  error: string | null;
  withdrawnAt: string | null;
  withdrawnReason: string | null;
  url: string | null;
}

export interface EscrowEmail {
  id: string;
  template: string;
  status: 'sending' | 'sent' | 'settled';
  recipient: string | null;
  bcc: string | null;
  sentAt: string | null;
  templateVersion: string | null;
}

export interface EscrowTask {
  id: string;
  kind: string;
  label: string;
  urgent: boolean;
  /** Ends when the missing item is matched, not by hand. */
  closesItself?: boolean;
  /** Settles money: only with this right, and with a note. */
  managerCapability?: string | null;
  detail: string | null;
  status: 'open' | 'done';
  createdAt: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface EscrowRelease {
  releaseId: string;
  status: 'open' | 'signed';
  amountReceivedEur: number;
  /** Its bank statement was refused; a manager had it booked. */
  statementOverride?: { reason: string; by: string | null } | null;
  valueDate: string | null;
  clientAmountEur: number;
  /** Additional refund: fees the earlier payouts already charged. */
  additional: {
    priorFees: {
      percentageFee: number;
      lawFirmFee: number;
      deregistration: number;
    } | null;
  } | null;
  invoiceNumber: string | null;
  /** Entered by hand; no Lexware document of ours has it. */
  typedInvoiceNumber?: string | null;
  /** false once earlier payouts used up the fee cap. */
  invoiceNeeded: boolean;
  /** Latest Lexware invoice for the release; null until one was attempted. */
  invoice: {
    status: 'pending' | 'issued' | 'paid' | 'cancelled';
    invoiceNumber: string | null;
    error: string | null;
    /** No answer from Lexware: the invoice may exist there. */
    unconfirmed: boolean;
  } | null;
  reviewPending: boolean;
  reviewReasons: { kind: string; detail: string }[];
  reviewClearedAt: string | null;
  /** When the client saved the bank details shown. */
  accountConfirmedAt: string | null;
  /** What the client asked for (spec v1.5, screen 3). */
  method: {
    route: 'A' | 'B' | 'C' | null;
    destination: { country: string; currency: string } | null;
    restricted: boolean;
    /** Managed conversion waits for staff to confirm it for the account. */
    needsClearance: boolean;
    /** Managed conversion: the agreed cost; estimate null: none shown. */
    estimate: {
      currency: string;
      tier: number;
      costEur: number;
      estimate: number | null;
      clientRate: number | null;
      rateDate: string | null;
    } | null;
  };
  /**
   * An open contract withdrawal stops the payment; false once the client's
   * money and our share are out.
   */
  withdrawalOpen?: boolean;
  /** Signed, and all of the client's money is out. */
  clientPaid?: boolean;
  /** The firm's "sent" on a stopped transfer waits for an answer. */
  transferReportOpen?: boolean;
  /** Told to the client in place of the usual estimate. */
  delay: { reason: string; updateBy: string } | null;
  /** "Priority payout requested", shown to the law firm. */
  priority: { reason: string | null; at: string | null } | null;
  /** The law firm's transfer(s) for the client; null until queued. */
  transfer: {
    total: number;
    sent: number;
    completedOn: string | null;
    parts: {
      id: string;
      part: number;
      amount: number;
      paidOn: string | null;
      reference: string;
    }[];
    /** Over two days' limit: staff set the plan. */
    needsPlan: boolean;
  } | null;
  /** Payout spec v1.5: GPR releases open once matched to the decision. */
  readiness: {
    gated: boolean;
    matchedAt: string | null;
    matchedBy: 'auto' | 'backfill' | 'staff' | null;
    gap:
      | 'decision_missing'
      | 'decision_paid'
      | 'award_unclear'
      | 'amount_missing'
      | 'amount_mismatch'
      | null;
    /** Additional award: the newly payable amount. */
    decisionAmountEur: number | null;
    /** The difference that was seen, also after a correction. */
    heldReason?: string | null;
    /** A newer decision with another amount ended the match: why. */
    rematch?: string | null;
    /** Set while only a manager may match, with the reason. */
    managerNote?: string | null;
    /** Matched, but a newer decision came since and waits for its check. */
    uncheckedSinceMatch?: boolean;
    /** A newer decision has to be checked or matched before anything else. */
    decisionHold?: string | null;
    /** Signed: a newer decision is unchecked. Said, not stopped. */
    uncheckedNote?: string | null;
    /** Decisions the payment can belong to, latest first. */
    decisionChoices?: {
      decisionId: string;
      decisionDate: string | null;
      amountEur: number | null;
      suggested: boolean;
    }[];
    /** Matched, but not invited: a manager has to decide. */
    endedCauses?: ('rejected' | 'withdrawn')[];
    /** Matched by hand with a reason: who (e-mail) and why. */
    approval?: { by: string | null; reason: string } | null;
    /** "Invite anyway" by a manager, latest first. */
    inviteDecisions?: {
      at: string | null;
      by: string | null;
      reason: string;
      causes: ('rejected' | 'withdrawn')[];
    }[];
  };
}

/** Formal objection deadline as verified by Vividius; never calculated. */
export interface FormalDeadline {
  status: 'verified' | 'passed' | 'unverified';
  date: string | null;
}

export type AwardBasis = 'additional' | 'cumulative';

export interface EscrowDecision {
  decisionId: string;
  /** False until the payout is matched, or while `endedUndecided`. */
  openToClient: boolean;
  /** Matched, but the claim ended and no manager decided to go on. */
  endedUndecided: boolean;
  receivedAt: string;
  /** Review date requested from the client (separate from the deadline). */
  reviewBy: string;
  reviewOutcome: 'confirmed' | 'disputed' | null;
  notificationDate: string | null;
  /** null for bAV. */
  formalDeadline: FormalDeadline | null;
  deadlineVerifiedAt: string | null;
  documentUrl: string | null;
  refundAmountEur: number | null;
  /** The case was paid out before; null for a first refund. */
  award: {
    state: 'paid' | 'unclear' | 'additional';
    basis: AwardBasis | null;
    priorAwardEur: number | null;
    suggestedPriorEur: number | null;
    figures: {
      priorEur: number;
      totalEur: number;
      additionalEur: number;
    } | null;
  } | null;
  periods: DecisionPeriod[];
  /** The client sees the table only when this is 'ok'. */
  periodsCheck: 'ok' | 'check' | 'none';
}

export interface DecisionPeriod {
  from: string;
  to: string;
  entgeltEur: number | null;
  contributionsEur: number | null;
}

/** What the client reported on "Report a missing period or amount". */
export interface DecisionReport {
  id: string;
  createdAt: string | null;
  status: 'open' | 'done';
  description: string;
  evidence: 'received' | 'needed';
  files: { id: string; name: string; url: string | null }[];
}

export interface DecisionFinding {
  code: string;
  text: string;
  /** Publishing needs a written reason … */
  blocking: boolean;
  /** … by a manager. */
  identity: boolean;
}

export interface WaitingDecision {
  decisionId: string;
  /** Uploaded by the client; else recorded by staff. */
  byClient: boolean;
  uploadedAt: string | null;
  documentUrl: string | null;
  /** The text (also) says that something is refused. */
  rejectionWording: boolean;
  receivedAt: string | null;
  /** The day ATLAES received it: as recorded, else the upload day. */
  atlaesReceivedAt: string;
  recipient: DecisionRecipient | null;
  notificationDate: string | null;
  objectionDeadline: string | null;
  decisionDate: string | null;
  office: string | null;
  refundAmountEur: number | null;
  findings: DecisionFinding[];
}

export interface DecisionFile {
  documentId: string;
  fileName: string;
  origin: 'letter' | 'correspondence' | 'client_letter' | 'client_task';
  addedAt: string | null;
}

export interface EscrowView {
  today: string;
  /** GPR (spec v1.5): no client payout contact before the match. */
  readinessGated: boolean;
  /** Latest published decision. */
  decision: EscrowDecision | null;
  /** Published decisions whose amount somebody corrected to 0.00. */
  zeroedAwards?: {
    decisionId: string;
    decisionDate: string | null;
    formerEur: number | null;
    by: string | null;
    at: string | null;
  }[];
  /** Earlier decisions whose money is missing: the claim stays open. */
  openAwards?: (Pick<
    EscrowDecision,
    'decisionId' | 'refundAmountEur' | 'award'
  > & { decisionDate: string | null; missingEur: number | null })[];
  reports: DecisionReport[];
  /** Decisions nobody has checked yet, newest first: internal until then. */
  pendingUploads: WaitingDecision[];
  /** Files of the case a decision can be recorded from. */
  decisionFiles: DecisionFile[];
  hold: { reason: string | null; at: string | null } | null;
  contactPause: {
    reason: string | null;
    at: string | null;
    nextContactDate: string | null;
  } | null;
  decisionDirectToClientAt: string | null;
  decisionNotReceivedAt: string | null;
  transfers: EscrowTransfer[];
  /** Lexware documents to settle that no live release shows. */
  openDocuments: OpenLexwareDocument[];
  releases: EscrowRelease[];
  emails: EscrowEmail[];
  tasks: EscrowTask[];
}

/** Not the refund decision: the client is asked in the account again. */
export async function rejectDecisionUpload(
  claimId: string,
  decisionId: string,
  reason: string
) {
  await apiClient.post(
    `${base(claimId)}/decision/${decisionId}/reject-upload`,
    {
      reason,
    }
  );
}

export type DecisionRecipient = 'law_firm' | 'client' | 'atlaes';

const base = (claimId: string) => `/admin/payout/claims/${claimId}`;

export async function getEscrow(claimId: string): Promise<EscrowView> {
  const { data } = await apiClient.get(`${base(claimId)}/escrow`);
  return data;
}

export async function setPayoutHold(claimId: string, reason: string | null) {
  await apiClient.put(`${base(claimId)}/hold`, { reason });
}

export async function setContactPause(
  claimId: string,
  pause: { reason: string; nextContactDate: string | null } | null
) {
  await apiClient.put(`${base(claimId)}/contact-pause`, pause);
}

export async function setDecisionDirect(claimId: string, direct: boolean) {
  await apiClient.put(`${base(claimId)}/decision-direct`, { direct });
}

export async function publishDecision(
  claimId: string,
  decisionId: string,
  input: {
    receivedAt: string | null;
    /** Entered here when the record has none. */
    decisionDate?: string | null;
    atlaesReceivedAt: string | null;
    reviewBy: string | null;
    recipient: DecisionRecipient | null;
    notificationDate?: string | null;
    objectionDeadline?: string | null;
    /** Staff read the upload: it grants the refund. */
    confirmRefundDecision?: boolean;
    /** "This is a refund decision after all": the written reason. */
    decisionTypeOverride?: string | null;
    /** Why it is right although something does not fit the case. */
    conflictReason?: string | null;
  }
) {
  await apiClient.post(
    `${base(claimId)}/decision/${decisionId}/publish`,
    input
  );
}

/** Records a decision from a file of the case; it stays internal. */
export async function recordDecisionFromFile(
  claimId: string,
  input: {
    documentId: string;
    receivedAt: string;
    recipient: DecisionRecipient;
    confirmRefundDecision: boolean;
    decisionTypeOverride: string | null;
  }
) {
  const form = new FormData();
  for (const [k, v] of Object.entries(input))
    if (v !== null) form.set(k, String(v));
  // Without it axios turns the FormData into JSON.
  await apiClient.post(`${base(claimId)}/decision`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

/** Dates verified by Vividius; both null = no longer verified. */
export async function saveDecisionDeadline(
  claimId: string,
  decisionId: string,
  input: { notificationDate: string | null; objectionDeadline: string | null }
) {
  await apiClient.patch(`${base(claimId)}/decision/${decisionId}`, input);
}

export async function saveDecisionPeriods(
  claimId: string,
  decisionId: string,
  periods: DecisionPeriod[]
) {
  await apiClient.patch(`${base(claimId)}/decision/${decisionId}`, { periods });
}

/** Basis and earlier award only for a further decision on the case. */
export async function saveDecisionAmount(
  claimId: string,
  decisionId: string,
  input: {
    refundAmountEur: number | null;
    awardBasis?: AwardBasis | null;
    priorAwardEur?: number | null;
  }
) {
  await apiClient.patch(`${base(claimId)}/decision/${decisionId}`, input);
}

/** Checked: also closes the report's payout tasks. */
export async function resolveReport(reportId: string) {
  await apiClient.post(`/admin/payout/customer-inputs/${reportId}/resolve`, {
    note: null,
  });
}

export async function recordOnwardTransfer(
  claimId: string,
  releaseId: string,
  input: {
    amount: string;
    currency: string;
    transferDate: string;
    expectedArrival: string;
    receipt: File | null;
    /** A manager corrects what SummitFX confirmed in its portal. */
    reason?: string;
  }
) {
  const form = new FormData();
  for (const k of [
    'amount',
    'currency',
    'transferDate',
    'expectedArrival',
    'reason',
  ] as const) {
    const value = input[k];
    if (value) form.append(k, value);
  }
  if (input.receipt) form.append('receipt', input.receipt);
  // Without this header the client's JSON default makes axios serialise the
  // FormData to JSON (the receipt becomes {}) and the backend 500s.
  await apiClient.post(`${base(claimId)}/releases/${releaseId}/onward`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

/** The payment partner's transfer came back. */
export async function reportOnwardReturned(
  claimId: string,
  releaseId: string,
  reason: string
) {
  await apiClient.post(
    `${base(claimId)}/releases/${releaseId}/onward-returned`,
    { reason }
  );
}

/** null clears it. After the signature the client also gets an e-mail. */
export async function setPayoutDelay(
  claimId: string,
  releaseId: string,
  delay: { reason: string; updateBy: string } | null
) {
  await apiClient.put(
    `${base(claimId)}/releases/${releaseId}/delay`,
    JSON.stringify(delay),
    { headers: { 'Content-Type': 'application/json' } }
  );
}

/** Evidence of a transfer; private until published. */
export async function addConfirmation(
  claimId: string,
  releaseId: string,
  input: {
    part: number;
    amount: string;
    currency: string;
    reference: string;
    transferDate: string;
    rate: string;
    chargesEur: string;
    file: File;
  }
) {
  const form = new FormData();
  const { file, part, ...fields } = input;
  form.append('part', String(part));
  for (const [k, v] of Object.entries(fields)) if (v) form.append(k, v);
  form.append('file', file);
  await apiClient.post(
    `${base(claimId)}/releases/${releaseId}/confirmations`,
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
}

/** "Publish & notify client". */
/** v1.6 H02: Record receipt / Mark as not received (customer service). */
export async function recordStaffReceipt(
  claimId: string,
  releaseId: string,
  input: {
    status: 'confirmed' | 'not_received';
    source?: 'account' | 'email' | 'phone' | 'other';
    problem?: 'not_received' | 'returned' | 'other';
    note?: string;
  }
) {
  await apiClient.post(`${base(claimId)}/releases/${releaseId}/receipt`, input);
}

/** v1.6 §7: Log update / Trace requested, next follow-up, owner. */
export async function logPayoutFollowUp(
  claimId: string,
  releaseId: string,
  input: {
    note?: string;
    traceRequested?: boolean;
    nextFollowUpOn?: string;
    owner?: string;
  }
) {
  await apiClient.post(
    `${base(claimId)}/releases/${releaseId}/follow-up`,
    input
  );
}

/** Create the summary again, or replace it with a reason. */
export async function createPaymentSummary(
  claimId: string,
  releaseId: string,
  reason: string | null
) {
  await apiClient.post(`${base(claimId)}/releases/${releaseId}/summary`, {
    reason,
  });
}

export async function withdrawPaymentSummary(
  claimId: string,
  releaseId: string,
  reason: string
) {
  await apiClient.post(
    `${base(claimId)}/releases/${releaseId}/summary/withdraw`,
    { reason }
  );
}

export async function publishConfirmation(
  claimId: string,
  releaseId: string,
  id: string
) {
  await apiClient.post(
    `${base(claimId)}/releases/${releaseId}/confirmations/${id}/publish`
  );
}

export async function withdrawConfirmation(
  claimId: string,
  releaseId: string,
  id: string,
  reason: string
) {
  await apiClient.post(
    `${base(claimId)}/releases/${releaseId}/confirmations/${id}/withdraw`,
    { reason }
  );
}

export async function setExpectedArrival(
  claimId: string,
  releaseId: string,
  date: string | null
) {
  await apiClient.put(`${base(claimId)}/releases/${releaseId}/arrival`, {
    date,
  });
}

/**
 * Creates the release's invoice in Lexware, or re-runs one that stayed
 * pending. Lexware assigns the number; it cannot be typed in.
 */
export async function createReleaseInvoice(
  releaseId: string,
  /** Staff looked in Lexware: an unconfirmed invoice is not there. */
  confirmedAbsent = false
) {
  await apiClient.post(`/admin/payout/releases/${releaseId}/invoice`, {
    confirmedAbsent,
  });
}

/** Lexware document of the case that no live release shows. */
export interface OpenLexwareDocument {
  id: string;
  kind: 'invoice' | 'cancellation';
  invoiceNumber: string | null;
  error: string | null;
  unconfirmed: boolean;
}

/**
 * Settles one: looks a cancellation document up in Lexware (and creates it
 * if it is missing), or cancels the invoice of a cancelled release.
 */
export async function settleLexwareDocument(
  d: OpenLexwareDocument,
  confirmedAbsent = false
) {
  if (d.kind === 'cancellation')
    await apiClient.post(`/admin/payouts/invoices/${d.id}/retry`, {
      confirmedAbsent,
    });
  else
    await apiClient.post(`/admin/payouts/invoices/${d.id}/cancel`, {
      reason: 'Release cancelled',
      reissue: false,
      confirmedAbsent,
    });
}

/** Clears "payout details need review"; a signed release is then queued. */
export async function clearReleaseReview(
  releaseId: string,
  accountConfirmedAt: string | null
) {
  await apiClient.post(`/admin/payout/releases/${releaseId}/clear-review`, {
    // The details on screen; refused if the client changed them since.
    accountConfirmedAt,
  });
}

/**
 * Matches the latest published decision to this release (spec v1.5); the
 * client is then invited once. A reason is required when the amounts
 * differ.
 */
export async function matchRelease(
  releaseId: string,
  note: string | null,
  evidenceDocumentId: string | null = null,
  decisionId: string | null = null
) {
  await apiClient.post(`/admin/payout/releases/${releaseId}/match`, {
    note,
    decisionId,
    evidenceDocumentId,
  });
}

/** Managed conversion is available for the country and currency asked for. */
export async function clearReleaseDestination(releaseId: string) {
  await apiClient.post(
    `/admin/payout/releases/${releaseId}/clear-destination`,
    {}
  );
}

/** One payout only; null clears it. Never shown to the client. */
export async function setReleasePriority(
  releaseId: string,
  reason: string | null
) {
  await apiClient.put(`/admin/payouts/releases/${releaseId}/priority`, {
    reason,
  });
}

/** Splits a transfer that needs more than two days at the daily limit. */
export async function setTransferPlan(releaseId: string) {
  await apiClient.post(`/admin/payouts/releases/${releaseId}/transfer-plan`);
}

/**
 * Rejected or withdrawn claim: a manager lets the invitation go out, or a
 * payout go on that an open withdrawal stopped.
 */
export async function inviteAnyway(releaseId: string, reason: string) {
  await apiClient.post(`/admin/payout/releases/${releaseId}/invite-anyway`, {
    reason,
  });
}

/**
 * Cancels a release the client has not signed (wrong amount or case). Its
 * invoice is cancelled and a statement line goes back to the queue.
 */
export async function cancelRelease(releaseId: string, reason: string) {
  await apiClient.post(`/admin/payout/releases/${releaseId}/cancel`, {
    reason,
  });
}

export async function resolvePayoutTask(taskId: string, note: string | null) {
  await apiClient.post(`/admin/payout/tasks/${taskId}/resolve`, { note });
}

/** Route-B payouts for the TransferMate sheet (columns A–Y). */
export async function downloadTransferMateCsv(): Promise<void> {
  const { data } = await apiClient.get('/admin/payouts/transfermate.csv', {
    responseType: 'blob',
  });
  const url = URL.createObjectURL(data as Blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `TransferMate_transfers_${todayBerlin()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
