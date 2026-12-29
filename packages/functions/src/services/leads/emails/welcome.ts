/**
 * Welcome letter to a new Germany Pension Refund account, sent once after
 * the first sign-in (Johannes, 29 Dec 2026; wording verbatim). A personal
 * letter from the founder: the only automated GPR mail not signed by the
 * team. It replaced the auto-reply of the manual process, which asked for
 * passport and bank details by e-mail.
 */
import {
  escapeHtml,
  renderPayoutEmailHtml,
  renderPayoutEmailText,
  type PayoutEmailContent,
} from '../../gpr-payout/email-templates/layout';
import type { RenderedEmail } from './delivery';

export interface WelcomeEmailInput {
  /** Usually unknown at sign-up: the greeting is then a plain "Hi,". */
  firstName: string | null;
  /** Opens the client's claims; asks for a sign-in first when needed. */
  continueUrl: string;
  /** Public URL of the portrait; null leaves it out. */
  photoUrl: string | null;
  /** Shown as www.GermanyPensionRefund.com. */
  siteUrl: string;
}

export const WELCOME_SUBJECT = 'Welcome to Germany Pension Refund 🇩🇪';

const NAME = 'Johannes Kühn';
const ROLE = 'Co-Founder, Germany Pension Refund';
const ADDRESS = 'Kaskelstraße 46, 10317 Berlin, Germany';
const SITE_LABEL = 'www.GermanyPensionRefund.com';
const TRUSTPILOT_URL =
  'https://www.trustpilot.com/review/germanypensionrefund.com?utm_medium=Trustbox&utm_source=EmailSignature2';
const TRUSTPILOT_IMG =
  'https://emailsignature.trustpilot.com/signature/en-US/2/5f09439ba4828200012059b1';

const FONT =
  "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const TEXT = `margin:0;font-family:${FONT};font-size:15px;line-height:23px;color:#181818;`;

/** Trustpilot's e-mail signature code as sent by Johannes, 29 Dec 2026. */
const TRUSTPILOT_HTML = (() => {
  const href = escapeHtml(TRUSTPILOT_URL);
  const a = `<a href="${href}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;text-underline:none">`;
  return (
    `<p style="margin:0;font-family:Arial,Arial Black,Tahoma,Trebuchet MS,Verdana,sans-serif;font-size:12px;color:#aaa;text-decoration:none">${a}` +
    `<img src="${TRUSTPILOT_IMG}/text.png" border="0" height="16" style="max-height:16px;margin:0;padding:0;width:auto;border:none" alt="Trustpilot rating"><br>` +
    `<img src="${TRUSTPILOT_IMG}/stars.png" border="0" width="160" height="40" style="max-width:160px;width:100%;max-height:40px;border:none" alt="Trustpilot Stars"></a><br>` +
    `${a}<img src="https://emailsignature.trustpilot.com/brand/s/2/logo.png" border="0" width="79" height="20" style="max-width:79px;width:100%;max-height:20px;border:none" alt="Trustpilot Logo"></a></p>`
  );
})();

function signoff(
  input: WelcomeEmailInput
): NonNullable<PayoutEmailContent['customSignoff']> {
  // Two inline blocks: side by side, or the text below the photo on phones.
  const photo = input.photoUrl
    ? `<div style="display:inline-block;vertical-align:middle;padding:0 16px 12px 0;"><img src="${escapeHtml(input.photoUrl)}" width="110" alt="${NAME}" style="display:block;width:110px;height:auto;border-radius:8px;border:0;"></div>`
    : '';
  const html =
    `<tr><td style="padding:0 0 18px 0;"><p style="${TEXT}">Warm regards from Berlin,</p></td></tr>` +
    `<tr><td style="padding:0 0 18px 0;"><p style="${TEXT}">Johannes</p></td></tr>` +
    `<tr><td style="padding:0 0 18px 0;">${photo}` +
    `<div style="display:inline-block;vertical-align:middle;padding:0 0 12px 0;"><p style="${TEXT}"><strong>${NAME}</strong><br>${ROLE}<br>` +
    `<a href="${escapeHtml(input.siteUrl)}" target="_blank" style="color:#002691;">${SITE_LABEL}</a><br>${ADDRESS}</p></div>` +
    `</td></tr><tr><td style="padding:0;">${TRUSTPILOT_HTML}</td></tr>`;
  const text = [
    'Warm regards from Berlin,',
    'Johannes',
    [NAME, ROLE, SITE_LABEL, ADDRESS].join('\n'),
    `See our reviews on Trustpilot: ${TRUSTPILOT_URL}`,
  ].join('\n\n');
  return { html, text };
}

export function renderWelcomeEmail(input: WelcomeEmailInput): RenderedEmail {
  const firstName = input.firstName?.trim();
  const p = (text: string) => ({ kind: 'p' as const, text });
  const mail: PayoutEmailContent = {
    subject: WELCOME_SUBJECT,
    preheader: 'A personal welcome from Johannes, one of the founders.',
    blocks: [
      p(firstName ? `Hi ${firstName},` : 'Hi,'),
      p(
        'I’m Johannes, one of the founders of Germany Pension Refund, and I wanted to personally welcome you.'
      ),
      p(
        'You may have left Germany quite some time ago and now live thousands of miles away. Dealing with German authorities from abroad can be complicated, especially when you no longer speak the language regularly or have easy access to your old documents.'
      ),
      p(
        'That’s precisely why we created Germany Pension Refund. We wanted to make it possible for people like you to claim back their pension contributions from anywhere in the world, with someone here in Germany taking care of things for them.'
      ),
      p(
        'We’ve designed your online application to guide you through the process step by step. You can complete it at your own pace and return whenever it’s convenient for you.'
      ),
      {
        kind: 'button',
        label: 'Continue my application',
        url: input.continueUrl,
      },
      p(
        'Once you’ve completed your application, our team will carefully review everything, let you know if anything is missing and take care of the next steps. We’ll keep you informed throughout the process, right up to the moment you receive your refund.'
      ),
      p('And there’s one thing I’d particularly like you to know.'),
      p(
        'Behind this platform is a team of real people who are here to help you. If you’re unsure about a question, can’t find a document or simply want to speak to someone about your situation, just reply to this email. One of us will get back to you personally.'
      ),
      p(
        'Thank you for placing your trust in us. I look forward to helping you get your pension contributions back.'
      ),
    ],
    closing: '',
    signature: '',
    customSignoff: signoff(input),
  };
  return {
    subject: mail.subject,
    html: renderPayoutEmailHtml(mail),
    text: renderPayoutEmailText(mail),
  };
}
