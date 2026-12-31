/**
 * What the claim list and the claim page say about a claim. An open or
 * ended claim reads as on `/account` (the backend's `accountStatus`), so
 * the two never contradict each other.
 */
import { STEP_LABELS, type AccountStage } from './account-api';
import { identityStepOpen } from '@/components/claims/form-state';
import type { Claim, ClaimStatus } from './claims-api';

/** 'closed' by us, 'stopped' by the client, 'ended': not known by whom. */
export type ClaimEnding = 'closed' | 'stopped' | 'ended';
export type AccountStatus = AccountStage | ClaimEnding;

type StatusFields = Pick<Claim, 'status' | 'accountStatus' | 'rejection'>;

/** What the account says about an explained rejection. */
const rejectionLabel = (claim: StatusFields): string | null =>
  claim.accountStatus === 'stopped' ? null : (claim.rejection?.label ?? null);

/** The account shows the decision, also when the claim is rejected. */
const isDecided = (s: AccountStatus | undefined): s is 'decision' | 'payout' =>
  s === 'decision' || s === 'payout';

/** How a rejected claim ended. Null while it is open or shows a decision. */
export function endedAs(claim: StatusFields): ClaimEnding | null {
  const s = claim.accountStatus;
  if (claim.status !== 'rejected' || isDecided(s)) return null;
  return s === 'closed' || s === 'stopped' ? s : 'ended';
}

const ENDED_LABELS: Record<ClaimEnding, string> = {
  closed: 'Not continued',
  stopped: 'Stopped',
  ended: 'Closed',
};

/** Claims without an account state: the other services. */
const STATUS_LABELS: Partial<Record<ClaimStatus, string>> = {
  submitted: 'Submitted',
  processing: 'Under Review',
  rejected: 'Requires Attention',
};

export function claimStatusLabel(
  claim: StatusFields &
    Partial<
      Pick<
        Claim,
        'orderFlow' | 'completedSteps' | 'identityStep' | 'identityPhase'
      >
    >
): string {
  const rejected = rejectionLabel(claim);
  if (rejected) return rejected;
  const ended = claim.accountStatus && endedAs(claim);
  if (ended) return ENDED_LABELS[ended];
  if (claim.identityPhase === 'waiting') return 'Waiting for eligibility';
  if (identityStepOpen(claim)) return 'Confirm your identity';
  if (claim.status === 'draft') return 'In Progress';
  if (claim.status === 'completed') return 'Completed';
  const stage = claim.accountStatus as AccountStage | undefined;
  return (
    (stage ? STEP_LABELS[stage] : STATUS_LABELS[claim.status]) ?? claim.status
  );
}

export interface ClaimNotice {
  title: string;
  body: string;
  /** Show the contact link below the text. */
  contact?: boolean;
  /** Show the link to the account below the text. */
  account?: boolean;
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

/** With ATLAES or the law firm, not yet with the pension office. */
const PREPARING_NOTICE: ClaimNotice = {
  title: 'We are preparing your application',
  body: 'We have received your claim and are preparing your application for the pension office. You can follow the progress in your account.',
  account: true,
};

/** Decision or payout stage; the account has the details. */
const NEWS_NOTICE: ClaimNotice = {
  title: 'There is news on your application',
  body: 'You can see the details in your account.',
  account: true,
};

/** Rejected, but the account shows the pension office's decision. */
const DECIDED_NOTICE: ClaimNotice = {
  title: 'The pension office has decided on your refund',
  body: 'You can see where your application stands in your account. Please contact us if you have any questions.',
  contact: true,
};

const ENDED_NOTICES: Record<ClaimEnding, ClaimNotice> = {
  closed: {
    title: 'We could not continue with this claim',
    body: 'This claim is closed. Please contact us if you have any questions or would like to know what you can do next.',
    contact: true,
  },
  stopped: {
    title: 'This claim has been stopped',
    body: 'You asked us not to continue with this claim, so there is nothing for you to do. Please contact us if you have any questions.',
    contact: true,
  },
  ended: {
    title: 'This application is closed',
    body: 'If you have questions, contact us.',
    contact: true,
  },
};

/** The claim page of a claim that can no longer be edited. */
export function claimNotice(claim: StatusFields): ClaimNotice {
  const rejected = rejectionLabel(claim);
  if (rejected) return { ...NEWS_NOTICE, title: rejected };
  const ended = endedAs(claim);
  if (ended) return ENDED_NOTICES[ended];
  if (claim.status === 'rejected') return DECIDED_NOTICE;
  if (
    claim.accountStatus &&
    (claim.status === 'submitted' || claim.status === 'processing')
  )
    return isDecided(claim.accountStatus)
      ? NEWS_NOTICE
      : claim.accountStatus === 'preparing'
        ? PREPARING_NOTICE
        : NOTICES.processing;
  return NOTICES[claim.status as keyof typeof NOTICES] ?? NOTICES.submitted;
}
