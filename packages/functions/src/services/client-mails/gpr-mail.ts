/**
 * One layout and one sender for GPR client mails about an application:
 * paragraphs, a button, "Best regards, Germany Pension Refund Team" and, for
 * reminders, a small link that stops them. Replies go to the refund mailbox.
 */
import {
  escapeHtml,
  renderPayoutEmailHtml,
  renderPayoutEmailText,
  type PayoutEmailBlock,
  type PayoutEmailContent,
} from '../gpr-payout/email-templates/layout';
import { env } from '../../utils/env';
import { MAIL_BRANDS } from '../mail-brand';
import { OpsSettingsService } from '../ops-settings';
import { sendRawPayoutEmail } from '../payout-emails/send';

export interface GprMail {
  subject: string;
  preheader: string;
  blocks: PayoutEmailBlock[];
  /** Last line of the mail, in small print. */
  smallLink?: { label: string; url: string } | null;
}

export const p = (text: string): PayoutEmailBlock => ({ kind: 'p', text });

/** `Hi Juan,`; without a name `Hi,`. */
export const greeting = (firstName: string | null | undefined) =>
  p(firstName?.trim() ? `Hi ${firstName.trim()},` : 'Hi,');

const siteUrl = () =>
  (process.env.GPR_FRONTEND_URL || env.FRONTEND_URL).replace(/\/$/, '');
/** The claim in the client's account: signed out, they sign in first. */
export const claimUrl = (claimId: string) => `${siteUrl()}/claims/${claimId}`;
export const pageUrl = (path: string) => `${siteUrl()}${path}`;

const TEXT =
  "margin:0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";

export function renderGprMail(
  mail: GprMail,
  team: string = MAIL_BRANDS.gpr.team
): { subject: string; html: string; text: string } {
  const link = mail.smallLink;
  const content: PayoutEmailContent = {
    subject: mail.subject,
    preheader: mail.preheader,
    blocks: mail.blocks,
    closing: '',
    signature: '',
    customSignoff: {
      html: `<tr><td style="padding:0;"><p style="${TEXT}font-size:15px;line-height:23px;color:#181818;">Best regards,<br>${escapeHtml(team)}</p></td></tr>${
        link
          ? `<tr><td style="padding:18px 0 0 0;"><p style="${TEXT}font-size:12px;line-height:18px;"><a href="${escapeHtml(link.url)}" target="_blank" style="color:#8c8c8c;text-decoration:underline;">${escapeHtml(link.label)}</a></p></td></tr>`
          : ''
      }`,
      text: `Best regards,\n${team}${link ? `\n\n${link.label}: ${link.url}` : ''}`,
    },
  };
  return {
    subject: mail.subject,
    html: renderPayoutEmailHtml(content),
    text: renderPayoutEmailText(content),
  };
}

/** False when it could not be sent. */
export async function sendGprMail(to: string, mail: GprMail): Promise<boolean> {
  const names = await OpsSettingsService.payoutSigner();
  return sendRawPayoutEmail({
    fromName: names.senderName,
    to,
    replyTo: MAIL_BRANDS.gpr.supportEmail,
    ...renderGprMail(mail, names.teamName),
  });
}
