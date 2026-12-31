/**
 * Text of the GPR review invitation E5, from the launch handover ch. 09.
 * The handover has no subject line and no opt-out: REVIEW_SUBJECT, PREHEADER
 * and REVIEW_OPT_OUT_LINK are ours. Change
 * the version with the text; it is stored with every e-mail.
 */
import type { PayoutEmailBlock } from '../gpr-payout/email-templates/layout';
import type {
  ReviewDestination,
  ReviewOpening,
} from '../../drizzle/schema/after-payout';

export const REVIEW_INVITATION_VERSION = 'review-v2-2026-12-31';

export const REVIEW_SUBJECT = 'How was your experience with us?';
const PREHEADER = 'A few sentences can help others decide.';

export const REVIEW_OPENINGS: Record<ReviewOpening, string> = {
  confirmed:
    'Thank you for letting us know that your refund has arrived safely. We’re delighted to hear that!',
  unconfirmed:
    'We hope your refund has arrived safely. If it hasn’t reached your account yet, please let us know and we’ll look into it for you.',
};

export const REVIEW_BUTTONS: Record<ReviewDestination, string> = {
  google: 'Share your experience on Google',
  provenexpert: 'Share your experience on ProvenExpert',
};

export const REVIEW_OPT_OUT_LINK = 'Don’t ask me for a review';

export function reviewInvitationEmail(v: {
  firstName: string;
  opening: ReviewOpening;
  destination: ReviewDestination;
  url: string;
  /** The Trustpilot copy goes out with this mail. */
  trustpilot: boolean;
  optOutUrl: string;
}): { subject: string; preheader: string; blocks: PayoutEmailBlock[] } {
  const p = (text: string): PayoutEmailBlock => ({ kind: 'p', text });
  return {
    subject: REVIEW_SUBJECT,
    preheader: PREHEADER,
    blocks: [
      p(`Hi ${v.firstName},`),
      p(REVIEW_OPENINGS[v.opening]),
      p(
        'A short review from someone who has completed the process can make a real difference to others considering applying for their German pension refund.'
      ),
      {
        kind: 'button',
        label: REVIEW_BUTTONS[v.destination],
        url: v.url,
      },
      p('Even a few sentences are greatly appreciated.'),
      ...(v.trustpilot
        ? [
            p(
              'You may also receive a separate review invitation from Trustpilot.'
            ),
          ]
        : []),
      { kind: 'link', label: REVIEW_OPT_OUT_LINK, url: v.optOutUrl },
    ],
  };
}
