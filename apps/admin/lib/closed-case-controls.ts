/**
 * What the claim page still offers on a closed case. The server decides
 * (packages/functions/src/middleware/closed-case-guard.ts); this keeps the
 * page from offering what it would refuse. A test compares the two.
 */

export const CLOSED_CASE_REASON = 'Closed case: only a manager can change it.';

/** Groups of controls on the claim page; true = also on a closed case. */
export const CLAIM_CONTROLS = {
  status: false,
  handling: false,
  package: false,
  firmRelease: false,
  postingDate: false,
  hold: false,
  correctionHold: false,
  review: false,
  clientRequests: false,
  accountFiles: false,
  clientDetails: false,
  identity: false,
  documentSigning: false,
  clarification: false,
  manualApplication: false,
  packData: false,
  v0901: false,
  directSubmission: false,
  surcharge: false,
  payoutHold: false,
  payoutDecision: false,
  payoutInvoices: false,
  payoutRelease: false,
  payoutTransfer: false,
  // Follow-up work.
  notes: true,
  staffTasks: true,
  internalReviews: true,
  privacyRequests: true,
  clientEmails: true,
  contactPause: true,
  paymentReceipt: true,
  payoutTasks: true,
  clientReports: true,
  clientFiles: true,
  // Changes nothing; the view itself is limited on a closed case.
  viewAsCustomer: true,
} as const;
export type ClaimControl = keyof typeof CLAIM_CONTROLS;

/**
 * Why this person cannot use these controls, or null when they can: the
 * case is open, they are a manager, or a manager restored the access.
 */
export function closedCaseBlock(
  control: ClaimControl,
  closedCase: { access: unknown } | null | undefined,
  manager: boolean
): string | null {
  if (!closedCase || closedCase.access || manager) return null;
  // Only a known name marked true is allowed; any other name is blocked.
  return CLAIM_CONTROLS[control] === true ? null : CLOSED_CASE_REASON;
}
