/**
 * The identity step of an order that waits for its filing date (handover
 * v1.2 ch. 03): waiting screen, "Has anything changed?", a reported change,
 * and the link sent again. WAITING_COPY is the handover's wording; the rest
 * is ours, to be confirmed. COME_BACK_COPY replaces its two promises of an
 * e-mail while no invitations are sent. E-mails and account lines are the backend's
 * (packages/functions/src/services/identity-window/copy.ts).
 * New wording: new version id.
 */
import { formatLongDate } from '@/components/account/format';
import type { IdentityChangesInput, IdentityWaiting } from '@/lib/claims-api';

export const IDENTITY_WINDOW_COPY_VERSION = 'identity-window-2026-12-31b';

export const WAITING_COPY = {
  title: 'Your order is confirmed',
  thanks:
    "Thank you for choosing Germany Pension Refund. We've received your application and saved your details.",
  fileFrom: (date: string) => `Your claim can be filed from ${date}`,
  waitingEnds: (month: string) =>
    `Based on the information you've provided, your waiting period ends in ${month}.`,
  nextHeading: 'What happens next?',
  identity: 'Identity confirmation',
  identityText:
    "We'll email you when it's time to confirm your identity. You'll receive a personalised certificate and instructions on where to have it certified.",
  filing: 'Earliest filing date',
  filingText:
    'Once your documents are complete and verified, we can file your claim with the German pension office.',
  nothing:
    "There is nothing you need to do right now. We'll keep track of the dates for you.",
  button: 'Go to my account',
};

export const COME_BACK_COPY = {
  identityText:
    "From this day, you can confirm your identity in your account. You'll find a personalised certificate and instructions on where to have it certified there.",
  nothing: (date: string) =>
    `There is nothing you need to do right now. Please come back to your account from ${date}.`,
};

export const waitingNothing = (w: IdentityWaiting) =>
  w.emailed
    ? WAITING_COPY.nothing
    : COME_BACK_COPY.nothing(formatLongDate(w.contactOn));

export const QUESTIONS_COPY = {
  title: 'Has anything changed?',
  lead: "It's time to confirm your identity. Before you download your certificate, please tell us whether anything has changed since you placed your order.",
  questions: [
    ['residence', 'Have you moved to another address or another country?'],
    ['citizenship', 'Has your citizenship changed?'],
    ['work', 'Have you started working in Germany or another country?'],
  ] as [keyof Omit<IdentityChangesInput, 'note'>, string][],
  yes: 'Yes',
  no: 'No',
  note: 'What has changed? (optional)',
  noteHint:
    'For example your new address, or the country and the date you started working.',
  button: 'Continue',
  saving: 'Saving...',
  failed: 'Could not save your answers. Please try again.',
};

export const REVIEW_COPY = {
  title: "We're checking your details",
  body: "Thank you for letting us know that something has changed. We're checking your details and will contact you. Please don't have your certificate confirmed until then.",
};

export const RESEND_COPY = {
  text: 'Would you like to continue later or on another device? We can email you the link to this page.',
  button: 'Resend email',
  sending: 'Sending...',
  sent: (email: string) => `We've sent the email to ${email}.`,
  failed: 'We could not send the email. Please try again later.',
};

/** The two dated steps of the waiting screen. */
export const waitingSteps = (w: IdentityWaiting) => [
  {
    title: `${formatLongDate(w.contactOn)} — ${WAITING_COPY.identity}`,
    text: w.emailed ? WAITING_COPY.identityText : COME_BACK_COPY.identityText,
  },
  {
    title: `${formatLongDate(w.fileFrom)} — ${WAITING_COPY.filing}`,
    text: WAITING_COPY.filingText,
  },
];

export type ChangeAnswers = Partial<
  Record<keyof Omit<IdentityChangesInput, 'note'>, boolean>
>;

/** Null until all three are answered. */
export function changesInput(
  answers: ChangeAnswers,
  note: string
): IdentityChangesInput | null {
  const { residence, citizenship, work } = answers;
  if (
    residence === undefined ||
    citizenship === undefined ||
    work === undefined
  )
    return null;
  const any = residence || citizenship || work;
  return { residence, citizenship, work, note: any ? note.trim() : '' };
}
