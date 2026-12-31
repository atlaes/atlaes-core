/**
 * Escrow payout e-mails E1A–E5 (owner spec "GPR and bAV escrow payouts",
 * v1.0, 30 Oct 2026, e-mail appendix). Text verbatim; square-bracket
 * fields are filled from the case and the product fields below, so the
 * same templates serve Germany Pension Refund and CompanyPension.
 *
 * GPR follows "Refund decision & payout release" v1.5 (18 Dec 2026): one
 * combined invitation E1R once the decision is matched to the funds, and
 * its reminders E2G (gentle, day 3) and E2R. Neither mentions escrow status or processing time.
 * E1A/E1B/E1C/E2A/E2C/EM stay for CompanyPension.
 *
 * Pure: `payoutEmail()` returns subject, preheader and blocks; the layout
 * (`email-templates/layout.ts`) renders HTML and text.
 */

import type { PayoutEmailBlock } from '../gpr-payout/email-templates/layout';

export const PAYOUT_TEMPLATE_VERSION = 'v1.5-2026-12-18';

export const PAYOUT_TEMPLATES = [
  'E1R',
  'E1P',
  'E2R',
  'E2G',
  'E1A',
  'E1B',
  'E1C',
  'E2A',
  'E2B',
  'E2C',
  'EM',
  'E3',
  'E3R',
  'ED',
  'E4D',
  'E4R',
  'E4S',
  'EP',
  'E4A',
  'E4B',
  'E5',
] as const;
export type PayoutTemplate = (typeof PAYOUT_TEMPLATES)[number];

export type PayoutProduct = 'gpr' | 'bav';

/** Product wording (spec "Email configuration"). */
export const PRODUCT_FIELDS: Record<
  PayoutProduct,
  {
    brand: string;
    paymentDescription: string;
    decisionDescription: string;
    reviewDocument: string;
    reviewGuidance: string;
    combinedButton: string;
    reviewButton: string;
  }
> = {
  gpr: {
    brand: 'Germany Pension Refund',
    paymentDescription: 'pension refund',
    decisionDescription: 'official refund decision',
    reviewDocument: 'refund decision',
    reviewGuidance:
      'Check the periods and contributions listed, and let us know through your account if anything appears missing or incorrect.',
    combinedButton: 'Review my refund and authorise payout',
    reviewButton: 'Review my refund decision',
  },
  bav: {
    brand: 'CompanyPension',
    paymentDescription: 'company pension payout',
    decisionDescription: 'provider’s payout statement',
    reviewDocument: 'payout statement',
    reviewGuidance:
      'Check the amount and calculation shown in the statement, and let us know through your account if anything appears missing or incorrect.',
    combinedButton: 'Review my statement and authorise payout',
    reviewButton: 'Review my payout statement',
  },
};

export interface PayoutEmailVars {
  product: PayoutProduct;
  firstName: string;
  /** "€4,256.50" — formatted by the caller. */
  amountReceived?: string;
  /** Full date ("14 October 2026"); null once the review date has passed. */
  reviewDeadline?: string | null;
  /** Links into the client account (the case opens after sign-in). */
  links: {
    review: string;
    payout: string;
    decisionUpload: string;
    receipt: string;
  };
  /** E1R, E2R: an additional refund after an earlier payout. */
  additional?: boolean;
  /** E2R: the review is done, only the payment instruction is open. */
  reviewDone?: boolean;
  /** E3: an assigned manager writes "I'm sorry", a team "We're sorry". */
  hasManager?: boolean;
  /** E4A */
  amountSent?: string;
  transferDate?: string;
  bankName?: string | null;
  accountEnding?: string | null;
  /** E3R, ED: why it takes longer and when the next update comes. */
  delay?: { reason: string; updateBy: string } | null;
  /** E4D: the day the last transfer went to the client's bank. */
  sentOn?: string;
  /** E4S: SEPA, SWIFT or a managed conversion; a direct split. */
  transferKind?: 'sepa' | 'swift' | 'fx';
  splitTransfer?: boolean;
  /** E4B */
  finalAmount?: string;
  onwardTransferDate?: string;
  expectedArrival?: string;
  /** E5 */
  receiptConfirmed?: boolean;
  reviewLinks?: { label: string; url: string }[];
  /** E5: the review invitation (once per client). */
  inviteReview?: boolean;
  /** E5: the Trustpilot BCC goes out, so mention it. */
  trustpilotInvite?: boolean;
}

export interface PayoutEmailParts {
  template: PayoutTemplate;
  subject: string;
  preheader: string;
  blocks: PayoutEmailBlock[];
  /** The blocks end with the sign-off; no signature is added. */
  ownSignoff?: boolean;
}

const p = (text: string): PayoutEmailBlock => ({ kind: 'p', text });
const btn = (label: string, url: string): PayoutEmailBlock => ({
  kind: 'button',
  label,
  url,
});

/** Fields a template cannot go without; missing ones open an admin task. */
export function requiredFields(
  template: PayoutTemplate
): Array<keyof PayoutEmailVars> {
  switch (template) {
    case 'E1A':
    case 'E1C':
    case 'E2A':
    case 'E2C':
      return ['amountReceived'];
    case 'ED':
      return ['delay'];
    case 'E4D':
    case 'E4S':
      return ['sentOn'];
    case 'E4A':
      return ['amountSent', 'transferDate'];
    case 'E4B':
      return ['finalAmount', 'onwardTransferDate', 'expectedArrival'];
    default:
      return [];
  }
}

export function missingFields(
  template: PayoutTemplate,
  vars: PayoutEmailVars
): string[] {
  return requiredFields(template).filter((k) => {
    const v = vars[k];
    return v === undefined || v === null || v === '';
  });
}

export function payoutEmail(
  template: PayoutTemplate,
  v: PayoutEmailVars
): PayoutEmailParts {
  const f = PRODUCT_FIELDS[v.product];
  const hi = p(`Hi ${v.firstName},`);
  const deadlineSentence = (prefix: string) =>
    v.reviewDeadline
      ? `${prefix} by ${v.reviewDeadline}.`
      : 'Please review the decision as soon as possible and contact us if you need help.';
  const award = v.additional
    ? 'An additional German pension refund'
    : 'Your German pension refund';
  const granted = `Good news! ${award} has been granted.`;

  switch (template) {
    case 'E1R':
      // Spec v1.5 "Combined invitation", verbatim except for an additional
      // refund. The layout adds the case contact's sign-off.
      return {
        template,
        subject: v.additional
          ? 'Your additional refund is ready to review'
          : 'Your refund statement is ready to review',
        preheader: granted,
        blocks: [
          hi,
          p(granted),
          p(
            'Please review your official refund statement and check that all employment periods are correct and complete.'
          ),
          p(
            'You can then choose how you would like to receive your refund and sign your payment instruction.'
          ),
          btn('Review my refund', v.links.review),
          p(
            'You can also sign in to Germany Pension Refund as usual and open your case.'
          ),
        ],
      };
    case 'E1P':
      // Launch handover v1.2 ch. 08, invitation of a payout customer,
      // verbatim with its own sign-off.
      return {
        template,
        subject: 'Your German pension refund is ready for payout',
        preheader: 'Good news! Your German pension refund has been approved.',
        ownSignoff: true,
        blocks: [
          p(`Dear ${v.firstName},`),
          p(
            'Good news! Your German pension refund has been approved, and the funds have arrived in the escrow account of our partner law firm, Vividius Rechtsanwälte.'
          ),
          p('You can now arrange your payout through our secure portal.'),
          p('There, you can:'),
          {
            kind: 'bullets',
            items: [
              'Review your official refund decision.',
              'See the exact amount you will receive.',
              'Choose how you would like to receive your money.',
              'Confirm your bank details and digitally sign your payment instruction.',
            ],
          },
          p(
            'Even if you have previously provided us with your bank details, we kindly ask you to enter them again in the secure portal. This ensures that your refund is transferred to the account of your choice.'
          ),
          btn('Review my refund and arrange payout →', v.links.review),
          p(
            'If you have any questions, we’re always happy to help. For your security, please do not send bank details by email.'
          ),
          p('Kind regards,\nYour Germany Pension Refund Team'),
        ],
      };
    case 'E2G':
      // Launch handover v1.2 ch. 08 "Day 3 email", verbatim.
      return {
        template,
        subject: 'Your pension refund is ready for the next step',
        preheader:
          'Just a quick reminder that your pension refund is ready for payout.',
        blocks: [
          hi,
          p(
            'Just a quick reminder that your pension refund is ready for payout.'
          ),
          p(
            'Please log in to your account to review your refund decision and confirm how you’d like to receive your money.'
          ),
          btn(
            'Continue to your refund',
            v.reviewDone ? v.links.payout : v.links.review
          ),
          p(
            'If you have any questions, simply reply to this email. We’re happy to help.'
          ),
        ],
      };
    case 'E2R':
      return {
        template,
        subject: v.reviewDone
          ? 'Reminder: please sign your payment instruction'
          : v.additional
            ? 'Reminder: your additional refund is ready to review'
            : 'Reminder: your refund statement is ready to review',
        preheader: v.reviewDone
          ? 'Choose how to receive your refund and sign online.'
          : `${award} has been granted.`,
        blocks: [
          hi,
          p(
            v.reviewDone
              ? 'Thank you for reviewing your refund statement.'
              : `${award} has been granted, and your official refund statement is waiting in your account.`
          ),
          p(
            v.reviewDone
              ? 'Please choose how you would like to receive your refund and sign your payment instruction.'
              : `Please review it ${v.reviewDeadline ? `by ${v.reviewDeadline}` : 'as soon as possible'} and check that all employment periods are correct and complete. You can then choose how you would like to receive your refund and sign your payment instruction.`
          ),
          btn(
            v.reviewDone ? 'Continue to my payout' : 'Review my refund',
            v.reviewDone ? v.links.payout : v.links.review
          ),
          p(
            'If anything is unclear or you need help, just reply to this email.'
          ),
        ],
      };
    case 'E1A':
      return {
        template,
        subject: `Your ${f.paymentDescription} has arrived — review and authorise your payout`,
        preheader: 'Review the decision and authorise your payout online.',
        blocks: [
          hi,
          p(
            `Good news — your ${f.paymentDescription} of ${v.amountReceived} has arrived in our partner law firm’s escrow account. Your ${f.decisionDescription} is now available in your account.`
          ),
          p(
            `${deadlineSentence('Please review the decision')} ${f.reviewGuidance}`
          ),
          p(
            'You can also check the fee breakdown, confirm your bank details and sign the payment instruction online.'
          ),
          btn(f.combinedButton, v.links.review),
          p(
            'Our agreed service fee is deducted from your payout, so there is nothing to pay separately. Once you have signed the payment instruction, the law firm can arrange your transfer. We’ll email you again when it has been sent.'
          ),
          p(
            'If you have any questions or need help understanding the decision, just reply to this email.'
          ),
        ],
      };
    case 'E1B':
      return {
        template,
        subject: `Your ${f.reviewDocument} is ready to review`,
        preheader: `Your ${f.decisionDescription} is now available in your account.`,
        blocks: [
          hi,
          p(`Your ${f.decisionDescription} is now available in your account.`),
          p(
            `${v.reviewDeadline ? `Please review it by ${v.reviewDeadline}.` : 'Please review it as soon as possible and contact us if you need help.'} ${f.reviewGuidance} You can confirm the details or report an issue in your account.`
          ),
          btn(f.reviewButton, v.links.review),
          p(
            'We have not yet confirmed receipt of your payout in our partner law firm’s escrow account. You can complete your decision review now, and we’ll email you separately when the funds have arrived and your payout is ready to authorise.'
          ),
          p(
            'If you need help understanding the decision, just reply to this email.'
          ),
        ],
      };
    case 'E1C':
      return {
        template,
        subject: `Your ${f.paymentDescription} has arrived — please authorise your payout`,
        preheader: 'Sign your payment instruction online.',
        blocks: [
          hi,
          p(
            `Good news — your ${f.paymentDescription} of ${v.amountReceived} has now arrived in our partner law firm’s escrow account.`
          ),
          p(
            `Thank you for reviewing your ${f.reviewDocument}. The next step is to authorise your payout.`
          ),
          p(
            'Please sign in to check the fee breakdown, confirm your bank details and sign the payment instruction online.'
          ),
          btn('Authorise my payout', v.links.payout),
          p(
            'Our agreed service fee is deducted from your payout, so there is nothing to pay separately. Once you have signed, the law firm can arrange your transfer. We’ll email you again when it has been sent.'
          ),
          p(
            'If you have any questions or need help, just reply to this email.'
          ),
        ],
      };
    case 'E2A':
      return {
        template,
        subject: `Reminder: please review your ${f.reviewDocument} and authorise your payout`,
        preheader: 'We’re waiting for your authorisation.',
        blocks: [
          hi,
          p(
            `Your ${f.paymentDescription} of ${v.amountReceived} has arrived in our partner law firm’s escrow account. We’re waiting for your authorisation before the law firm can arrange your transfer.`
          ),
          p(
            `Please sign in to review your ${f.reviewDocument}, check the fee breakdown, confirm your bank details and sign the payment instruction.`
          ),
          p(deadlineSentence('Please review the decision')),
          btn(f.combinedButton, v.links.review),
          p(
            'If anything is unclear or you need help completing these steps, just reply to this email.'
          ),
        ],
      };
    case 'E2B':
      return {
        template,
        subject: `Reminder: please review your ${f.reviewDocument}`,
        preheader: 'We’re still waiting for your review.',
        blocks: [
          hi,
          p(
            `Your ${f.reviewDocument} is available in your account, and we’re still waiting for your review.`
          ),
          p(
            `Please review it by ${v.reviewDeadline}. ${f.reviewGuidance} You can confirm the details or report an issue in your account.`
          ),
          btn(f.reviewButton, v.links.review),
          p(
            'If you need help understanding the decision, just reply to this email.'
          ),
        ],
      };
    case 'E2C':
      return {
        template,
        // CompanyPension: avoid "payout payout".
        subject:
          v.product === 'bav'
            ? 'Reminder: please authorise your company pension payout'
            : `Reminder: please authorise your ${f.paymentDescription} payout`,
        preheader: 'We still need your signed payment instruction.',
        blocks: [
          hi,
          p(
            `Your ${f.paymentDescription} of ${v.amountReceived} is in our partner law firm’s escrow account. Thank you for reviewing your ${f.reviewDocument}.`
          ),
          p(
            'We still need your signed payment instruction before the law firm can arrange your transfer. Please sign in to check the fee breakdown, confirm your bank details and authorise the payout.'
          ),
          btn('Authorise my payout', v.links.payout),
          p(
            'If you need help or are unable to complete this step at the moment, just reply to this email so we can help.'
          ),
        ],
      };
    case 'EM':
      return {
        template,
        subject: `Have you received your ${f.reviewDocument}?`,
        preheader: `We’re still waiting for a copy of your ${f.reviewDocument}.`,
        blocks: [
          hi,
          p(
            `We’re still waiting for a copy of your ${f.reviewDocument}. It may have been sent directly to you.`
          ),
          p(
            'If you have received it, please sign in and upload a clear scan or photo of every page. If it has not arrived, you can let us know in the same place.'
          ),
          btn(
            'Upload my letter or tell you it has not arrived',
            v.links.decisionUpload
          ),
          p(
            'Once we have checked the document, we’ll make it available in your account and let you know the next step.'
          ),
          p(
            'If you are unsure which letter we need, just reply to this email and we’ll help.'
          ),
        ],
      };
    case 'E3':
      return {
        template,
        subject: 'Payout authorised — your transfer is being arranged',
        preheader: 'Your transfer has been added to the payout queue.',
        blocks: [
          hi,
          p(
            'Thank you for authorising your payout. We’ve received your signed payment instruction, and your transfer has been added to the payout queue.'
          ),
          p(
            'Our partner law firm makes transfers daily, but its bank limits the total amount that can be transferred each day. Depending on the amount of payouts awaiting transfer, it can take 3–7 days for your payment to be sent.'
          ),
          p(
            `${v.hasManager === false ? 'We’re' : 'I’m'} sorry for the additional wait, and thank you for your patience. You don’t need to do anything further at this stage.`
          ),
          p(
            'We’ll email you again once your transfer has been made. The time it takes to reach your account will depend on your chosen payment route and receiving bank.'
          ),
          p('If you have any questions, just reply to this email.'),
        ],
      };
    // GPR after the signature (spec v1.5, screens 5 and 6), verbatim.
    case 'E3R':
      return {
        template,
        subject: 'We’ve received your signed payment instruction',
        preheader: 'Your part is done — we’ll take it from here.',
        blocks: [
          hi,
          p('Your part is done — we’ll take it from here.'),
          p(
            'Thank you for signing your payment instruction. We’ll now prepare your payout.'
          ),
          p(
            `${
              v.delay
                ? `Preparing your payout may take longer than usual. ${v.delay.reason} We’ll update you by ${v.delay.updateBy}.`
                : 'This usually takes around 10 working days.'
            } You’ll receive an email once your transfer is on its way, including the payment confirmation and expected arrival date, where available.`
          ),
          p('There’s nothing more you need to do.'),
          btn('View my payout', v.links.receipt),
        ],
      };
    case 'ED':
      return {
        template,
        subject: 'An update on your payout',
        preheader: 'Your payout is taking longer than expected.',
        blocks: [
          hi,
          p(
            `Your payout is taking longer than expected. ${v.delay?.reason ?? ''} We’ll update you by ${v.delay?.updateBy ?? ''}, or sooner if your transfer is on its way.`
          ),
          btn('View my payout', v.links.receipt),
        ],
      };
    case 'E4D':
      return {
        template,
        subject: 'Your transfer is on its way',
        preheader: `Your payment was sent on ${v.sentOn}.`,
        blocks: [
          hi,
          p(
            `Your payment was sent on ${v.sentOn}. We’ll add the confirmation to your account as soon as it’s available.`
          ),
          btn('View my payout', v.links.receipt),
        ],
      };
    case 'E4R':
      return {
        template,
        subject: 'Your payment confirmation is available',
        preheader: 'Good news! Your refund transfer has been processed.',
        blocks: [
          hi,
          p(
            'Good news! Your refund transfer has been processed. You can now view the payment confirmation in your account.'
          ),
          ...(v.expectedArrival
            ? [p(`Expected arrival · ${v.expectedArrival}`)]
            : []),
          p(
            v.expectedArrival
              ? 'Please let us know when the funds arrive. If they haven’t arrived shortly after the expected date, reply to this email and we’ll check for you.'
              : 'Please let us know when the funds arrive. If you have any concerns, reply to this email and we’ll check for you.'
          ),
          btn('View payment confirmation', v.links.receipt),
        ],
      };
    case 'E4S': {
      // Handover v1.6 §3: no amounts, bank details or attachment.
      const fx = v.transferKind === 'fx';
      const first = v.splitTransfer
        ? `We sent your refund in two transfers. The final transfer was sent on ${v.sentOn}. The two amounts may arrive separately.`
        : `Your refund was sent on ${v.sentOn}.`;
      const arrival = fx
        ? v.expectedArrival
          ? `We expect the funds to reach your account by ${v.expectedArrival}.`
          : null
        : v.transferKind === 'swift'
          ? 'International transfers can take several banking days, depending on the banks involved.'
          : 'Standard SEPA transfers usually arrive within one banking day.';
      return {
        template,
        subject: 'Your refund is on its way',
        preheader: `Your refund was sent on ${v.sentOn}.`,
        blocks: [
          hi,
          p(
            `${first} We’ve saved your ${fx ? 'exchange and payment summary' : 'payment summary'} in your ${f.brand} account.`
          ),
          btn('View payment summary', v.links.receipt),
          ...(arrival ? [p(arrival)] : []),
          p(
            'Once the money arrives, please confirm receipt in your account or reply to this email. If it takes longer than expected, reply and we’ll check for you.'
          ),
        ],
      };
    }
    case 'EP':
      // Handover v1.6 §7, text as given.
      return {
        template,
        subject: 'Your proof of payment is available',
        preheader: 'You can download proof of payment from your account.',
        blocks: [
          hi,
          p(
            `You can now download proof of payment from your ${f.brand} account. You can show the document to your bank to help them locate the transfer.`
          ),
          btn('View proof of payment', v.links.receipt),
          p(
            'Please reply when the money arrives or if your bank needs more information.'
          ),
        ],
      };
    case 'E4A': {
      const facts = [
        `Amount sent: ${v.amountSent}`,
        `Transfer date: ${v.transferDate}`,
        ...(v.bankName ? [`Receiving bank: ${v.bankName}`] : []),
        ...(v.accountEnding ? [`Account ending: ${v.accountEnding}`] : []),
      ];
      return {
        template,
        subject: `Your ${f.paymentDescription} has been sent`,
        preheader: 'Our partner law firm has sent your payout.',
        blocks: [
          hi,
          p(
            'Good news — our partner law firm has sent your payout to the bank account you confirmed.'
          ),
          p(facts.join('\n')),
          p(
            'The payment is now on its way. When it appears in your account will depend on the receiving bank and any banks involved in processing the transfer.'
          ),
          p(
            'Please let us know once it arrives. If you have any questions about the payment, just reply to this email and we’ll help.'
          ),
          p(`Thank you for trusting us with your ${f.paymentDescription}.`),
        ],
      };
    }
    case 'E4B':
      return {
        template,
        subject: `Your ${f.paymentDescription} has been sent — transfer receipt attached`,
        preheader: 'Your payout has been converted and sent.',
        blocks: [
          hi,
          p(
            'Good news — your payout has now been converted and sent to your bank account. SummitFX arranged the currency conversion and payment through TransferMate.'
          ),
          p(
            [
              `Amount sent: ${v.finalAmount}`,
              `Transfer date: ${v.onwardTransferDate}`,
              `Expected arrival: ${v.expectedArrival}`,
            ].join('\n')
          ),
          p(
            'Your transfer receipt is attached and contains the payment details for your records. You can also find it in your account.'
          ),
          p(
            'The expected arrival date is an estimate; your receiving bank’s processing may affect when the funds appear in your account.'
          ),
          p(
            'Please let us know once the money arrives. If it has not arrived by the expected date, or you have any questions, just reply to this email and we’ll check it for you.'
          ),
          p(`Thank you for trusting us with your ${f.paymentDescription}.`),
        ],
      };
    case 'E5': {
      const review: PayoutEmailBlock[] =
        v.inviteReview && v.reviewLinks?.length
          ? [
              p(
                'We would also appreciate a short review of your experience. Your feedback helps other people decide whether our service is right for them.'
              ),
              ...v.reviewLinks.map((l) => btn(l.label, l.url)),
            ]
          : [];
      const trustpilot: PayoutEmailBlock[] =
        v.inviteReview && v.trustpilotInvite
          ? [
              p(
                'You may also receive a separate review invitation from Trustpilot. This comes directly from Trustpilot and gives you another way to share your experience.'
              ),
            ]
          : [];
      if (v.receiptConfirmed) {
        return {
          template,
          subject: `Thank you for trusting ${f.brand}`,
          preheader: `Thank you for confirming that your ${f.paymentDescription} has arrived.`,
          blocks: [
            hi,
            p(
              `Thank you for confirming that your ${f.paymentDescription} has arrived.`
            ),
            ...review,
            ...trustpilot,
            p('Thank you again for your trust.'),
          ],
        };
      }
      return {
        template,
        subject: `Has your ${f.paymentDescription} arrived?`,
        preheader: 'Please let us know whether it has arrived.',
        blocks: [
          hi,
          p(
            `Your ${f.paymentDescription} should now have reached your bank account. Please let us know whether it has arrived so we can update your case.`
          ),
          btn('Confirm receipt or report a missing payment', v.links.receipt),
          p(
            'If the money has not arrived, please tell us through your account or reply to this email, and we’ll check it for you.'
          ),
          ...review,
          ...trustpilot,
          p('Thank you again for your trust.'),
        ],
      };
    }
  }
}
