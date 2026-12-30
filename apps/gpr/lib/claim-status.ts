/**
 * What the claim list and the claim page say about a claim. An open or
 * ended claim reads as on `/account` (the backend's `accountStatus`), so
 * the two never contradict each other.
 */
import { STEP_LABELS, type AccountStage } from './account-api';
import type { Claim, ClaimStatus } from './claims-api';

export type AccountStatus = AccountStage | 'closed' | 'stopped';

type StatusFields = Pick<Claim, 'status' | 'accountStatus'>;

/** Rejected: 'stopped' by the client, else 'closed'. Null while it is not. */
export function endedAs(claim: StatusFields): 'closed' | 'stopped' | null {
  if (claim.status !== 'rejected') return null;
  return claim.accountStatus === 'stopped' ? 'stopped' : 'closed';
}

export function claimStatusLabel(claim: StatusFields): string {
  const ended = endedAs(claim);
  if (ended) return ended === 'stopped' ? 'Stopped' : 'Not continued';
  if (claim.status === 'draft') return 'In Progress';
  if (claim.status === 'completed') return 'Completed';
  const stage = claim.accountStatus as AccountStage | undefined;
  // Sent to ATLAES, not to the pension office, unless the backend says so.
  return STEP_LABELS[stage ?? 'preparing'] ?? STEP_LABELS.preparing;
}

export interface ClaimNotice {
  title: string;
  body: string;
  /** Show the contact link below the text. */
  contact?: boolean;
}

const NOTICES: Record<
  Exclude<ClaimStatus, 'draft' | 'rejected'>,
  ClaimNotice
> = {
  ready: {
    title: 'Claim ready for submission',
    body: 'Your claim is complete and queued for submission. You will receive an email once it has been filed.',
  },
  submitted: {
    title: 'Claim submitted',
    body: 'We have received your claim and are reviewing your documents. You will receive updates by email.',
  },
  processing: {
    title: 'Claim in progress',
    body: 'Your claim is being processed with the German pension authorities. You will receive updates by email.',
  },
  completed: {
    title: 'Claim completed',
    body: 'This claim has been completed. Thank you for using Germany Pension Refund.',
  },
};

const ENDED_NOTICES: Record<'closed' | 'stopped', ClaimNotice> = {
  closed: {
    title: 'We could not continue with this claim',
    body: 'We could not process this claim as submitted. Please contact us if you have any questions or would like to know what you can do next.',
    contact: true,
  },
  stopped: {
    title: 'This claim has been stopped',
    body: 'You asked us not to continue with this claim, so there is nothing for you to do. Please contact us if you have any questions.',
    contact: true,
  },
};

/** The claim page of a claim that can no longer be edited. */
export function claimNotice(claim: StatusFields): ClaimNotice {
  const ended = endedAs(claim);
  if (ended) return ENDED_NOTICES[ended];
  return NOTICES[claim.status as keyof typeof NOTICES] ?? NOTICES.submitted;
}
