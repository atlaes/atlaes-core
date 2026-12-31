/**
 * What may be done with a payment that came back (returned-payments.ts).
 * Pure; every answer is a sentence for staff, null = it is possible.
 */

import type {
  PayoutReturn,
  ReturnLocation,
} from '../../drizzle/schema/payout-holds';

export interface ReturnCheck {
  location: ReturnLocation;
  /** What came back; null while it is not known. */
  returnedAmount: number | null;
  returnedCurrency?: string | null;
  returnedOn: string | null;
  /** Statement line, trace reference, message of the bank or SummitFX. */
  evidence: string;
  /** ATLAES caused the return and pays the difference. */
  atlaesError: boolean;
}

export interface ReturnFacts {
  signed: boolean;
  /** `isStoppedByAssignment` of the release (wrong-assignment.ts). */
  assignmentStopped: boolean;
  otherHold: boolean;
  claimHeld: boolean;
  reviewOpen: boolean;
  risk: string | null;
  linesKept: boolean;
  linesOpen: boolean;
  linesPaid: boolean;
  changedInstruction: boolean;
  /** What the client signed for in the instruction in force; null: open. */
  signedCents: number | null;
  /** `clientDueCents` of the release. */
  dueCents: number;
}

type Row = Pick<
  PayoutReturn,
  | 'leg'
  | 'sentEur'
  | 'location'
  | 'returnedAmount'
  | 'atlaesError'
  | 'checkedAt'
>;

const cents = (v: string | number | null) => Math.round(Number(v ?? 0) * 100);
const eur = (c: number | null) => ((c ?? 0) / 100).toFixed(2);

/**
 * Euros of the new transfer: what came back, or all of it when ATLAES
 * caused the return. With SummitFX the euros were already converted; the
 * platform works out no exchange loss and no new amount.
 */
export function retryAmountCents(r: Row): number {
  if (r.location === 'summitfx' || r.atlaesError) return cents(r.sentEur);
  return cents(r.returnedAmount);
}

/**
 * What this return takes off the payout, in cents: nothing until it is
 * checked, nothing while the money is not with the law firm, nothing when
 * it ended without a new transfer. `payout_releases.return_shortfall_eur`
 * is the sum over the returns of a release.
 */
export function shortfallCents(
  r: Row & Pick<PayoutReturn, 'closedAt' | 'outcome'>
): number {
  if (!r.checkedAt || r.location !== 'law_firm') return 0;
  if (r.closedAt && r.outcome !== 'retry') return 0;
  return cents(r.sentEur) - retryAmountCents(r);
}

/**
 * The amount a manager authorises, in cents. After a bank change there is
 * no transfer left to repeat: it is what the client signed for, the whole
 * payout.
 */
export function authorisedCents(
  r: Row,
  f: Pick<ReturnFacts, 'linesKept' | 'dueCents'>
): number {
  return r.location === 'law_firm' && !f.linesKept
    ? f.dueCents
    : retryAmountCents(r);
}

/** Why a returned payment does not count as back with the law firm yet. */
export function notBackProblem(
  r: Pick<PayoutReturn, 'checkedAt' | 'location'>
): string | null {
  if (r.checkedAt && r.location === 'law_firm') return null;
  return r.checkedAt && r.location === 'summitfx'
    ? 'The money is with SummitFX. It has to be back with the law firm first.'
    : 'Record first under “Returned payment” where the money is and how much came back.';
}

/** What of this return never came back, also when ATLAES would cover it. */
export const missingCents = (
  r: Pick<PayoutReturn, 'sentEur' | 'returnedAmount'>
): number => cents(r.sentEur) - cents(r.returnedAmount);

export function checkProblem(
  r: Row,
  c: ReturnCheck,
  today: string
): string | null {
  if (!c.evidence.trim())
    return 'Enter where you saw it: the statement, a trace reference or a message.';
  if (c.location === 'summitfx' && r.leg !== 'onward')
    return 'SummitFX has not paid the client yet, so the money cannot have come back there.';
  if (
    r.leg === 'onward' &&
    r.location === 'law_firm' &&
    c.location !== 'law_firm'
  )
    return 'The money is already recorded as back with the law firm.';
  if (c.returnedOn && c.returnedOn > today)
    return 'The day it came back is in the future.';
  if (c.location === 'unknown') return null;
  if (!c.returnedAmount || !(c.returnedAmount > 0))
    return 'Enter the amount that came back.';
  if (c.location === 'law_firm') {
    if ((c.returnedCurrency ?? 'EUR').toUpperCase() !== 'EUR')
      return 'The law firm receives euros. Enter the amount in EUR.';
    if (cents(c.returnedAmount) > cents(r.sentEur))
      return `No more than the EUR ${Number(r.sentEur).toFixed(2)} that were sent can come back.`;
  } else if (!/^[A-Za-z]{3}$/.test(c.returnedCurrency ?? ''))
    return 'Enter the currency SummitFX holds the money in.';
  return null;
}

/**
 * After a short return without a bank change the client does not sign again:
 * the signed instruction stays, less than it says is sent, and client and
 * manager see both figures. For the strict rule ("always sign again") set
 * this to true. The strict rule also needs a way to sign again without a
 * bank change, for one part of a split transfer: today only a bank change
 * reopens the instruction, and it covers the whole payout.
 */
const SIGN_AGAIN_AFTER_SHORT_RETURN: boolean = false;

export function authoriseProblem(
  r: Row,
  f: ReturnFacts,
  coverOn: string | null
): string | null {
  if (f.assignmentStopped)
    return 'This payout is stopped, because its payment may belong to another case or was paid twice by the sender. A manager decides that first, under “Does the payment belong to this case?”.';
  if (!r.checkedAt || !r.location)
    return 'Record first where the money is and how much came back.';
  if (r.location === 'unknown')
    return 'It is not known yet where the money is.';
  if (f.risk) return f.risk;
  if (f.otherHold)
    return 'A bank change is under way. Finish it first: the client signs the new instruction and a manager lifts that hold.';
  if (!f.signed) return 'The client has not signed the new instruction yet.';
  // The instruction from before the return names what was sent then.
  if (
    (f.changedInstruction || SIGN_AGAIN_AFTER_SHORT_RETURN) &&
    f.signedCents !== f.dueCents
  )
    return `The client signed for EUR ${eur(f.signedCents)}, but EUR ${eur(f.dueCents)} is to be sent. Reopen the instruction with a bank change, so that the client signs the new amount.`;
  if (f.claimHeld)
    return 'The whole case has a payout hold. A manager lifts that one first.';
  if (f.reviewOpen)
    return 'The bank details still need their review ("Mark details reviewed").';
  if (r.location === 'law_firm' && f.linesKept && !f.linesOpen)
    return 'The law firm has recorded this transfer as sent again.';
  if (
    r.location === 'law_firm' &&
    r.atlaesError &&
    cents(r.returnedAmount) < cents(r.sentEur) &&
    !coverOn
  )
    return 'ATLAES covers the difference. Enter the day the law firm received it.';
  return null;
}

/** It never left the law firm's account: open again for the full amount. */
export function notSentProblem(r: Row, f: ReturnFacts): string | null {
  if (r.leg !== 'line')
    return 'SummitFX recorded this payment; ask SummitFX whether it was sent.';
  if (r.location === 'law_firm')
    return 'The money is recorded as come back, so it had left.';
  if (f.risk) return f.risk;
  if (f.otherHold) return 'Finish the bank change first.';
  if (f.changedInstruction || !f.linesOpen)
    return 'The transfer has changed since. Authorise the new one instead.';
  return null;
}

/** The payment had arrived after all. */
export function mistakeProblem(r: Row, f: ReturnFacts): string | null {
  if (r.location === 'law_firm')
    return 'The money is recorded as back with the law firm.';
  if (f.risk) return f.risk;
  if (f.otherHold || f.changedInstruction)
    return 'The payment instruction is being replaced; the first record cannot be restored.';
  if (r.leg === 'line' && !f.linesOpen)
    return 'The transfer has changed since.';
  return null;
}

/** A refused "Mark paid" of the firm turned out to be a second transfer. */
export function sentAgainProblem(r: Row, f: ReturnFacts): string | null {
  if (!f.linesPaid || r.leg !== 'line')
    return 'No new transfer of the law firm is recorded.';
  if (f.risk) return f.risk;
  if (f.otherHold) return 'Finish the bank change first.';
  return null;
}
