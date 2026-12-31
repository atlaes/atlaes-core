/**
 * What the client reads about the identity step of an order that waits
 * (handover v1.2 ch. 03). The e-mail IDENTITY_INVITATION and WAITING_NOTE
 * are the handover's words; the others are ours, to be confirmed. The
 * screens have theirs in apps/gpr/components/claims/identity-window-copy.ts.
 * New wording: new version id.
 */
import { formatLongDate } from '../client-updates/schedule';
import type { IsoDate } from '../payout-flow/deadlines';
import { greeting, p, type GprMail } from '../client-mails/gpr-mail';

export const IDENTITY_WINDOW_COPY_VERSION = 'identity-window-2026-12-31b';

/** Account overview, "Anything for you to do". */
export const waitingNote = (contactOn: IsoDate, emailed: boolean) =>
  emailed
    ? `Everything is on track. We'll contact you on ${formatLongDate(contactOn)} to complete your identity confirmation.`
    : `Everything is on track. From ${formatLongDate(contactOn)}, please come back to your account to complete your identity confirmation.`;

/** Account overview, below the headline. */
export const waitingLead = (fileFrom: IsoDate) =>
  `Your order is confirmed. Your claim can be filed from ${formatLongDate(fileFrom)}.`;

/** A reported change is being checked. */
export const REVIEW_NOTE =
  "Thank you for letting us know that something has changed. We're checking your details and will contact you. Please don't have your certificate confirmed until then.";

/** Refusals of the form and the upload. */
export const REFUSALS = {
  draft: 'Your certificate will be available after you have placed your order.',
  waiting: (contactOn: IsoDate) =>
    `Your certificate will be available from ${formatLongDate(contactOn)}. There is nothing you need to do right now.`,
  questions:
    'Please tell us first whether anything has changed since you placed your order.',
  review: REVIEW_NOTE,
};

export function invitationMail(input: {
  firstName: string | null;
  fileFrom: IsoDate;
  url: string;
}): GprMail {
  return {
    subject: "It's time to prepare your German pension refund claim",
    preheader: `We can file your claim from ${formatLongDate(input.fileFrom)}.`,
    blocks: [
      greeting(input.firstName),
      p(
        'Good news! The waiting period for your German pension refund is coming to an end.'
      ),
      p(
        `We can file your claim from ${formatLongDate(input.fileFrom)}, and it's now time to complete the final step — confirming your identity.`
      ),
      p(
        "We've already prepared your Certificate of Life and Nationality (form A1002) for you."
      ),
      p("Here's what you need to do:"),
      {
        kind: 'bullets',
        items: [
          'Download and print your certificate.',
          'Have your identity confirmed by an authorised official.',
          'Upload a clear photo or scan of the completed certificate.',
        ],
      },
      p(
        "You'll find your personalised certificate and instructions for your country in your account."
      ),
      { kind: 'button', label: 'Confirm my identity', url: input.url },
      p('Has anything changed?'),
      p(
        "If you've moved, changed your citizenship or resumed employment in Germany or another country since placing your order, please let us know before having your certificate confirmed."
      ),
      p(
        "Once we've received and checked your documents, we'll prepare everything for filing at the earliest possible date."
      ),
      p(
        "If you have any questions, simply reply to this email. We're happy to help."
      ),
    ],
  };
}

/** "Resend email with secure return link" (03-13). Ours, to be confirmed. */
export function returnLinkMail(input: {
  firstName: string | null;
  url: string;
}): GprMail {
  return {
    subject: 'Your link to confirm your identity',
    preheader: 'Continue where you left off.',
    blocks: [
      greeting(input.firstName),
      p(
        'Your online application is complete. Before your claim can be filed, your identity must be confirmed.'
      ),
      p(
        "Use the button below to open your certificate and the instructions, or to upload the completed certificate. For your security, we'll ask you to sign in first."
      ),
      { kind: 'button', label: 'Confirm my identity', url: input.url },
      p(
        "If you have any questions, simply reply to this email. We're happy to help."
      ),
    ],
  };
}
