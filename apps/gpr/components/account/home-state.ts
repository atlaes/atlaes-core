/**
 * What the overview (`/account`) says about the case: headline, line below
 * it and "Anything for you to do", from the same data as the task banners
 * above it, so they never contradict each other.
 */
import type { AccountCase, AccountCaseRef } from '@/lib/account-api';
import type {
  PayoutCaseChoice,
  PayoutState,
  PayoutTask,
} from '@/lib/payout-api';
import { withClaim } from '@/lib/payout-claim';
import { ACK_COPY, CASES_COPY, eur, REVIEW_COPY } from './payout/copy';
import { formatLongDate } from './format';

export const HEADLINE_COPY = {
  // The client ended it at the confirm step. Wording to be confirmed.
  stopped: 'Your application has been stopped',
  stoppedLead:
    "You asked us not to continue with this application, so we're not working on it and there is nothing for you to do. If you have any questions, please reply to any of our emails.",
  closed: 'We could not continue with your application',
  closedLead:
    'This application is closed and we are no longer working on it. If you have any questions, or would like to know what you can do next, please contact us.',
  // Not on file who ended it.
  ended: 'This application is closed',
  endedLead: 'If you have questions, contact us.',
  preparing: 'We are preparing your application',
  submitted: 'Your application has been submitted',
  decision: 'The pension office has decided on your refund',
  payout: 'Your refund has reached the payout stage',
  reviewDecision: 'Your refund decision is ready for you to review',
  releaseRefund: 'Your refund is waiting for your authorisation',
  submittedLead: (office: string, date: string) =>
    `Your application was sent to ${office} on ${date}. We'll handle the correspondence and follow-up, and keep you informed as we wait for their decision.`,
  decidedLead: (office: string, date: string) =>
    `Your application was sent to ${office} on ${date}.`,
};

export const PAYOUT_BUTTON: Record<PayoutTask['kind'], string> = {
  review_decision: 'Review my decision',
  release_refund: 'Authorise my payout',
  upload_decision: 'Upload my decision',
  confirm_receipt: 'Confirm receipt',
};

type Payout = Pick<
  PayoutState,
  'tasks' | 'report' | 'decisionRequest' | 'cases' | 'choose'
> & {
  release?: Pick<NonNullable<PayoutState['release']>, 'additional'> | null;
  decision: Pick<NonNullable<PayoutState['decision']>, 'award'> | null;
};

/** The payout of one refund; the start page goes on to its open step. */
export const caseHref = (claimId: string) =>
  withClaim('/account/payout', claimId);

/** The case shown, when the account has several; its links name it. */
export const shownCase = (
  data: Pick<AccountCase, 'caseId'> &
    Partial<Pick<AccountCase, 'cases' | 'companyPayout'>>,
  /** The case of the last payout link in this tab (`usePayoutClaim`). */
  looked: string | null = null
): string | null =>
  data.cases?.length || data.companyPayout || leftBehind(data, looked)
    ? data.caseId
    : null;

/**
 * A payout link of another claim was opened in this tab, e.g. the company
 * pension's of the same account. The overview is about its own case, so the
 * other one is left; without a choice of cases nothing else would do that.
 */
export const leftBehind = (
  data: Pick<AccountCase, 'caseId'> & Partial<Pick<AccountCase, 'cases'>>,
  looked: string | null
): boolean =>
  !data.cases?.length && !!data.caseId && !!looked && looked !== data.caseId;

/** A case in the list to change over: whose, and its own state. */
export const accountCaseTitle = (c: AccountCaseRef): string =>
  [
    CASES_COPY.refundOf(c.name),
    ...(c.receivedOn
      ? [CASES_COPY.received(formatLongDate(c.receivedOn))]
      : []),
    HEADLINE_COPY[c.status],
    ...(c.asked ? [CASES_COPY.asked] : []),
  ].join(' · ');

export function caseTitle(c: PayoutCaseChoice): string {
  return [
    CASES_COPY.refundOf(c.insuredName ?? c.name),
    CASES_COPY.received(formatLongDate(c.receivedOn)),
    c.amountEur === null ? CASES_COPY.checking : eur(c.amountEur),
  ].join(' · ');
}

export function payoutButton(task: PayoutTask, payout: Payout): string {
  return task.kind === 'review_decision' &&
    (payout.decision?.award || payout.release?.additional)
    ? REVIEW_COPY.award.title
    : PAYOUT_BUTTON[task.kind];
}

/**
 * The client ended the application and nothing is open. A payout they were
 * invited to all the same comes first.
 */
export function isStopped(
  data: Pick<AccountCase, 'stopped'>,
  payout: Payout | undefined
): boolean {
  return !!data.stopped && payoutTodo(payout).length === 0;
}

/** Closed otherwise. As above, an open payout step comes first. */
export function isClosed(
  data: Pick<AccountCase, 'closed'>,
  payout: Payout | undefined
): boolean {
  return !!data.closed && payoutTodo(payout).length === 0;
}

/**
 * What `/account` may show for an application that ended: a payout step can
 * still be open, so nothing is said before the payout request has answered.
 * Null: not ended, or a payout step comes first.
 */
export function endedView(
  data: Pick<AccountCase, 'stopped' | 'closed'>,
  payout: { data: Payout | undefined; failed: boolean }
): 'stopped' | 'closed' | 'loading' | 'error' | null {
  if (!data.stopped && !data.closed) return null;
  if (!payout.data) return payout.failed ? 'error' : 'loading';
  if (isStopped(data, payout.data)) return 'stopped';
  return isClosed(data, payout.data) ? 'closed' : null;
}

/** The explained rejection, unless a payout step is open all the same. */
export function shownRejection(
  data: Pick<AccountCase, 'rejection' | 'stopped'>,
  payout: Payout | undefined
): AccountCase['rejection'] {
  return data.stopped || payoutTodo(payout).length ? null : data.rejection;
}

export function headline(
  data: Pick<
    AccountCase,
    | 'stage'
    | 'stopped'
    | 'closed'
    | 'closedByUs'
    | 'preparingNote'
    | 'submissionDate'
    | 'pensionOffice'
  >,
  payout: Payout | undefined
): { title: string; lead?: string } {
  if (isStopped(data, payout))
    return { title: HEADLINE_COPY.stopped, lead: HEADLINE_COPY.stoppedLead };
  if (isClosed(data, payout))
    return data.closedByUs
      ? { title: HEADLINE_COPY.closed, lead: HEADLINE_COPY.closedLead }
      : { title: HEADLINE_COPY.ended, lead: HEADLINE_COPY.endedLead };
  // Several refunds, none chosen: the tasks of one of them say nothing here.
  const open = (kind: PayoutTask['kind']) =>
    !payout?.choose && payout?.tasks.some((t) => t.kind === kind);
  const title = open('review_decision')
    ? HEADLINE_COPY.reviewDecision
    : open('release_refund')
      ? HEADLINE_COPY.releaseRefund
      : HEADLINE_COPY[data.stage];
  // A decision is there, whatever the stage says: nobody waits for it.
  const decided =
    data.stage === 'decision' ||
    data.stage === 'payout' ||
    title !== HEADLINE_COPY[data.stage];
  if (data.submissionDate && (decided || data.stage === 'submitted')) {
    const lead = decided
      ? HEADLINE_COPY.decidedLead
      : HEADLINE_COPY.submittedLead;
    return {
      title,
      lead: lead(
        data.pensionOffice || 'the pension office',
        formatLongDate(data.submissionDate)
      ),
    };
  }
  return {
    title,
    lead: decided ? undefined : (data.preparingNote ?? undefined),
  };
}

/**
 * The line of "Anything for you to do" while nothing is asked for: an order
 * that waits for its filing date, or a change we are checking.
 */
export const nothingToDo = (
  data: Pick<AccountCase, 'identityNote'>,
  standard: string
): string => data.identityNote || standard;

export interface TodoItem {
  text: string;
  href: string;
  label: string;
}

/** Everything the client has to do; the identity step comes first. */
export function clientTodo(
  data: Pick<AccountCase, 'caseId' | 'identityStep'> &
    Partial<Pick<AccountCase, 'cases' | 'companyPayout'>>,
  payout: Payout | undefined
): TodoItem[] {
  const identity = data.identityStep
    ? [
        {
          text: 'Before your claim can be filed, your identity must be confirmed.',
          href: `/claims/${data.caseId}`,
          label: 'Confirm your identity',
        },
      ]
    : [];
  const claim = shownCase(data);
  return [
    ...identity,
    ...payoutTodo(payout).map((i) => ({
      ...i,
      href: withClaim(i.href, claim),
    })),
  ];
}

/** The payout steps the client has to take, as the banners show them. */
export function payoutTodo(payout: Payout | undefined): TodoItem[] {
  if (!payout) return [];
  if (payout.choose)
    return (payout.cases ?? [])
      .filter((c) => c.open)
      .map((c) => ({
        text: caseTitle(c),
        href: caseHref(c.claimId),
        label: CASES_COPY.open,
      }));
  const items = payout.tasks.map((t) => ({
    text: t.title,
    href: t.href,
    label: payoutButton(t, payout),
  }));
  if (payout.report?.evidence === 'needed' && payout.report.status !== 'done')
    items.push({
      text: ACK_COPY.needed.text,
      href: '/account/payout/documents',
      label: ACK_COPY.add,
    });
  return items;
}
