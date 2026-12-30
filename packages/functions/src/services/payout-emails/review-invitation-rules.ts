/**
 * When the GPR review invitation of a claim is due (launch handover ch. 09).
 * Pure. One invitation per claim, by the same rules for every client:
 *
 *  - receipt confirmed: at once;
 *  - an expected arrival date entered by staff: on that day;
 *  - no such date: when the payout completes without an answer.
 */
import type { IsoDate } from '../client-updates/schedule';
import type { ReviewOpening } from '../../drizzle/schema/after-payout';

export interface ReviewRelease {
  id: string;
  /** Day the last euro left for the client; null: not (fully) sent. */
  dispatchedOn: IsoDate | null;
  receiptStatus: 'confirmed' | 'not_received' | null;
  receiptStatusOn: IsoDate | null;
  /** Entered by staff; an estimate the platform works out does not count. */
  expectedArrival: IsoDate | null;
  completedOn: IsoDate | null;
  held: boolean;
}

export interface ReviewCase {
  today: IsoDate;
  /** Null: switched off. */
  startsOn: IsoDate | null;
  releases: ReviewRelease[];
  /** Invited before, also by the older e-mail. */
  invited: boolean;
  optedOut: boolean;
  contactPaused: boolean;
  /** Rejected, or the client withdrew. */
  ended: boolean;
  payoutHold: boolean;
  /** A report on the decision nobody has answered yet. */
  disputeOpen: boolean;
  /** An open alert that the payment itself is in question. */
  paymentProblem: boolean;
}

export type ReviewBlock =
  | 'off'
  | 'invited'
  | 'opted_out'
  | 'ended'
  | 'dispute'
  | 'payment_problem'
  | 'contact_paused'
  | 'not_due'
  | 'before_start';

export type ReviewDecision =
  | { due: true; releaseId: string; opening: ReviewOpening }
  | { due: false; block: ReviewBlock; dueOn: IsoDate | null };

/** The day this payout asks for the invitation, or null (nothing yet). */
export function triggerOf(r: ReviewRelease): IsoDate | null {
  if (!r.dispatchedOn) return null;
  if (r.receiptStatus === 'confirmed') return r.receiptStatusOn;
  if (r.receiptStatus) return null;
  return r.expectedArrival ?? r.completedOn;
}

export function reviewInvitationDue(c: ReviewCase): ReviewDecision {
  const no = (block: ReviewBlock, dueOn: IsoDate | null = null) =>
    ({ due: false, block, dueOn }) as const;
  if (!c.startsOn) return no('off');
  if (c.invited) return no('invited');
  if (c.optedOut) return no('opted_out');
  if (c.ended) return no('ended');
  if (c.disputeOpen) return no('dispute');
  if (
    c.payoutHold ||
    c.paymentProblem ||
    c.releases.some((r) => r.held || r.receiptStatus === 'not_received')
  )
    return no('payment_problem');
  const start = c.startsOn;
  const triggers = c.releases
    .map((r) => ({ r, on: triggerOf(r) }))
    .filter((x): x is { r: ReviewRelease; on: IsoDate } => !!x.on);
  const counted = triggers
    .filter(
      ({ r, on }) => on >= start && (!r.completedOn || r.completedOn >= start)
    )
    .sort((a, b) => a.on.localeCompare(b.on));
  if (!counted.length) return no(triggers.length ? 'before_start' : 'not_due');
  const first = counted[0];
  if (first.on > c.today) return no('not_due', first.on);
  if (c.contactPaused) return no('contact_paused', first.on);
  return {
    due: true,
    releaseId: first.r.id,
    opening:
      first.r.receiptStatus === 'confirmed' ? 'confirmed' : 'unconfirmed',
  };
}
