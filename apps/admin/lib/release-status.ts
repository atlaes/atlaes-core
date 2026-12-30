import type { EscrowRelease } from './escrow-payout-api';

/** A Lexware invoice the client's payment instruction still waits for. */
export function waitsForInvoice(r: EscrowRelease): boolean {
  const issued = r.invoice?.status === 'issued' || r.invoice?.status === 'paid';
  // CompanyPension also accepts a number that was typed in by hand.
  return r.invoiceNeeded && !issued && (r.readiness.gated || !r.invoiceNumber);
}

/** What a release is really waiting for, in the order it gets cleared. */
export function releaseStatus(
  r: EscrowRelease,
  payoutOnHold: boolean
): { tone: 'good' | 'wait' | 'bad'; text: string } {
  const x = r.readiness;
  if (r.status === 'signed')
    return { tone: 'good', text: 'Payment instruction signed' };
  if (x.gated && !x.matchedAt) {
    if (x.gap === 'decision_missing')
      return { tone: 'wait', text: 'Waiting for the decision' };
    if (x.gap === 'award_unclear')
      return {
        tone: 'bad',
        text: 'Held: is the decision amount additional or the revised total?',
      };
    if (x.gap || x.heldReason)
      return { tone: 'bad', text: 'Held: waiting for a manager' };
    return { tone: 'wait', text: 'Waiting for the match with the decision' };
  }
  if (x.endedCauses?.length)
    return {
      tone: 'bad',
      text: x.endedCauses.includes('rejected')
        ? 'Not invited: claim is rejected'
        : 'Not invited: the client withdrew',
    };
  if (payoutOnHold) return { tone: 'bad', text: 'Payout on hold' };
  if (waitsForInvoice(r))
    return { tone: 'wait', text: 'Waiting for the invoice' };
  if (r.reviewPending)
    return { tone: 'bad', text: 'Waiting for the check of the payout details' };
  return { tone: 'wait', text: 'Waiting for the client to sign' };
}

/** Shown instead of what the client sees, on an ended claim. */
export const ENDED_CLIENT_TEXT =
  'The client is not asked to review or sign anything until a manager decides whether to invite them.';
