/**
 * Automatic reply to a contact-form message or a "claim-lead" of a widget:
 * confirms receipt, signed by the team. Asks for no documents or data.
 */
import {
  renderPayoutEmailHtml,
  renderPayoutEmailText,
  type PayoutEmailContent,
} from '../../gpr-payout/email-templates/layout';
import type { RenderedEmail } from './delivery';

export function renderReceiptEmail(input: {
  firstName: string | null;
  /** The visitor wrote a message (contact form). */
  hasMessage: boolean;
  /** The eligibility check, offered to widget leads without a message. */
  checkUrl: string;
  teamName: string;
}): RenderedEmail {
  const firstName = input.firstName?.trim();
  const noun = input.hasMessage ? 'message' : 'request';
  const mail: PayoutEmailContent = {
    subject: `We’ve received your ${noun}`,
    preheader: 'Our team will get back to you personally.',
    blocks: [
      { kind: 'p', text: firstName ? `Hi ${firstName},` : 'Hi,' },
      {
        kind: 'p',
        text: `Thank you for contacting us. We’ve received your ${noun}, and someone from our team will get back to you personally.`,
      },
      ...(input.hasMessage
        ? []
        : [
            {
              kind: 'p' as const,
              text: 'If you’d like to get started right away, you can check your eligibility online:',
            },
            {
              kind: 'button' as const,
              label: 'Check my eligibility',
              url: input.checkUrl,
            },
          ]),
      {
        kind: 'p',
        text: 'If you’d like to add anything, just reply to this email.',
      },
    ],
    closing: '',
    signature: input.teamName,
  };
  return {
    subject: mail.subject,
    html: renderPayoutEmailHtml(mail),
    text: renderPayoutEmailText(mail),
  };
}
