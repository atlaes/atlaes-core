import type {
  PortalItem,
  PortalProgress,
  PortalProgressRelease,
  PortalQueue,
} from './summitfx-portal-api';

/** What the payment portal shows and accepts; the server decides again. */

export const QUEUES: { key: PortalQueue; label: string; empty: string }[] = [
  {
    key: 'setup',
    label: 'Set up recipients',
    empty: 'No recipient waits to be set up',
  },
  {
    key: 'booking',
    label: 'Book payments',
    empty: 'No funding has arrived that is not booked',
  },
  {
    key: 'dispatch',
    label: 'Confirm dispatch',
    empty: 'No booked payment waits for its dispatch',
  },
];

/** Those with an open question stay in their list, at its end. */
export function queueItems(
  items: PortalItem[],
  queue: PortalQueue
): PortalItem[] {
  const mine = items.filter((i) => i.queues.includes(queue));
  return [
    ...mine.filter((i) => !i.question),
    ...mine.filter((i) => i.question),
  ];
}

/** Set up, and no funding yet: nothing to do for now. */
export const waitingItems = (items: PortalItem[]): PortalItem[] =>
  items.filter((i) => i.queues.length === 0);

export function nextStep(item: PortalItem): string {
  if (item.question) return 'Details needed: waiting for customer service';
  switch (item.steps[0]) {
    case 'setup':
      return 'Set up the recipient';
    case 'funding':
      return item.funding.receivedEur > 0
        ? 'Waiting for the rest of the funding'
        : 'Waiting for the funding';
    case 'booking':
      return 'Record the booking';
    default:
      return 'Confirm the dispatch';
  }
}

/**
 * "905,000.50", "9,05,000.50" or "905000.5". A comma as decimal sign is
 * refused, not guessed.
 */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/\s/g, '');
  if (
    !/^\d+(\.\d{1,2})?$/.test(t) &&
    !/^\d{1,3}((,\d{2,3})*,\d{3})?(\.\d{1,2})?$/.test(t)
  )
    return null;
  const n = Number(t.replace(/,/g, ''));
  return n > 0 ? n : null;
}

/** Final amount per euro, as on the client's summary. */
export const rateText = (
  amount: number | null,
  amountEur: number,
  currency: string
): string | null =>
  amount && amountEur > 0
    ? `EUR 1 = ${currency} ${(amount / amountEur).toFixed(6)}`
    : null;

const WAITING = 'Waiting for an answer from customer service';

export function bookingBlocked(
  item: PortalItem,
  form: {
    bookedOn: string;
    /** Line ids the operator ticked as received in full. */
    received: string[];
  },
  today: string
): string | null {
  if (item.question) return WAITING;
  if (!item.setUpOn) return 'Mark the recipient as set up first';
  if (!item.funding.completedOn) return 'The funding is not complete yet';
  if (item.funding.transfers.some((t) => !form.received.includes(t.lineId)))
    return 'Confirm every funding transfer';
  if (!form.bookedOn) return 'Enter the booking date';
  if (form.bookedOn < item.funding.completedOn)
    return 'The booking cannot be before the last funding transfer';
  if (form.bookedOn > today) return 'The booking date is in the future';
  return null;
}

export interface DispatchForm {
  amount: string;
  sentOn: string;
  expectedArrival: string;
  recipientChecked: boolean;
  fullAmountChecked: boolean;
}

export function dispatchBlocked(
  item: PortalItem,
  form: DispatchForm,
  today: string
): string | null {
  if (item.question) return WAITING;
  if (!item.earliestDispatch) return 'Record the booking first';
  if (parseAmount(form.amount) === null)
    return 'Enter the final amount, for example 905,000.50';
  if (!form.sentOn) return 'Enter the day the payment was sent';
  if (form.sentOn < item.earliestDispatch)
    return `The payment cannot have been sent before ${item.earliestDispatch}`;
  if (form.sentOn > today) return 'The day is in the future';
  if (form.expectedArrival && form.expectedArrival < form.sentOn)
    return 'The arrival is before the day the payment was sent';
  if (!form.recipientChecked || !form.fullAmountChecked)
    return 'Confirm the recipient and the amount exchanged';
  return null;
}

// ---------------------------------------------------------------- sign-in

/** Where a link of this portal continues; anything else is ignored. */
export const paymentTarget = (redirect: string | null): string | null =>
  redirect && /^\/summitfx(\/|\?|$)/.test(redirect) ? redirect : null;

export const paymentSignIn = (next: string, reason?: 'expired'): string =>
  `/auth/payment-sign-in?next=${encodeURIComponent(next)}${
    reason ? `&reason=${reason}` : ''
  }`;

export function signInProblem(
  code: string | undefined,
  status: number | undefined,
  attemptsLeft?: number
): string {
  if (code === 'challenge_invalid')
    return 'This sign-in has expired. Please ask for a new link.';
  if (status === 429)
    return 'Too many attempts. Please wait a few minutes and try again.';
  if (status === undefined || status >= 500)
    return 'The code could not be checked right now. Please try again.';
  return attemptsLeft !== undefined
    ? `This code is not correct. Attempts left: ${attemptsLeft}.`
    : 'This code is not correct. Please try again.';
}

/** Switched off, the server answers as if the portal did not exist. */
export const portalClosed = (status: number | undefined): boolean =>
  status === 404;

// ------------------------------------------------------------------ staff

/** What the manager reads after an invitation. */
export const invitationNotice = (
  email: string,
  mailSent: boolean
): { ok: boolean; text: string } =>
  mailSent
    ? { ok: true, text: `Invitation sent to ${email}.` }
    : {
        ok: false,
        text: `The e-mail to ${email} could not be sent. Access is set up, but they have no link yet. Send the invitation again.`,
      };

/** Why staff cannot change what SummitFX confirmed; null: they can. */
export function correctionBlocked(
  confirmed: boolean,
  manager: boolean,
  reason: string
): string | null {
  if (!confirmed) return null;
  if (!manager)
    return 'SummitFX confirmed this payment. Only a manager can correct it.';
  return reason.trim() ? null : 'Enter the reason for the correction';
}

/**
 * What the claim page shows of a SummitFX payout. Null: the portal has no
 * part in it, and the staff form works as it always did.
 */
export function staffView(
  progress: PortalProgress | undefined,
  releaseId: string
): { release: PortalProgressRelease; hideForm: boolean } | null {
  const release = progress?.releases.find((r) => r.releaseId === releaseId);
  if (!progress || !release) return null;
  const begun =
    !!release.setUpOn ||
    !!release.confirmed ||
    !!release.question ||
    release.answered.length > 0;
  if (!progress.enabled && !begun) return null;
  return { release, hideForm: progress.enabled && !release.sentOn };
}
