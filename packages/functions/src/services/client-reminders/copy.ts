/**
 * The reminders for documents (handover v1.2 ch. 03, words of the handover).
 * NEUTRAL is used when we do not know whether the client has the current
 * certificate. New wording: new version id.
 */
import type { FormEvidence } from '../../utils/client-reminder-rules';
import type { PayoutEmailBlock } from '../gpr-payout/email-templates/layout';
import { greeting, p, type GprMail } from '../client-mails/gpr-mail';

export const DOCUMENT_REMINDER_COPY_VERSION = 'document-reminders-2026-12-31';

const QUESTIONS =
  "If you have any questions, simply reply to this email. We're happy to help.";
const NEUTRAL =
  'If you still need the form, you can download it in your account. If it’s already certified, you can upload a clear photo or scan there.';
const STILL_WAITING =
  "We're still waiting for your completed identity confirmation form (A1002) so we can proceed with your pension refund claim.";

const button = (label: string, url: string): PayoutEmailBlock => ({
  kind: 'button',
  label,
  url,
});
const bullets = (items: string[]): PayoutEmailBlock => ({
  kind: 'bullets',
  items,
});

export interface A1002Input {
  firstName: string | null;
  url: string;
  evidence: FormEvidence;
}

/** `step`: r1 (day 7), r2 (day 14) or r3 (day 28). */
export function a1002Mail(step: string, input: A1002Input): GprMail {
  const { firstName, url, evidence } = input;
  const hi = greeting(firstName);
  if (step === 'r1') {
    if (evidence === 'none')
      return {
        subject: 'One more step before we can file your pension refund claim',
        preheader: 'We still need your identity confirmation (form A1002).',
        blocks: [
          hi,
          p('Thank you for completing your online application.'),
          p(
            'Before we can file your pension refund claim, we still need your identity confirmation (form A1002).'
          ),
          p("We've already filled in the form for you. All you need to do is:"),
          bullets([
            'Download and print your certificate.',
            'Have your identity confirmed by an authorised official.',
            'Upload a clear photo or scan of the completed certificate.',
          ]),
          p(
            "You'll find your certificate and instructions for your country in your account."
          ),
          button('Confirm my identity', url),
          p(QUESTIONS),
        ],
      };
    const subject = 'A quick reminder about your identity certificate';
    if (evidence === 'unclear')
      return {
        subject,
        preheader: 'Your identity confirmation (form A1002) is still open.',
        blocks: [
          hi,
          p(NEUTRAL),
          button('Confirm my identity', url),
          p(QUESTIONS),
        ],
      };
    return {
      subject,
      preheader: 'Upload a clear photo or scan once it is confirmed.',
      blocks: [
        hi,
        p(
          'If you’ve already had your certificate confirmed, please upload a clear photo or scan in your account.'
        ),
        button('Upload my completed certificate', url),
        p(
          'If your appointment is still ahead, remember to take your passport and leave section A3 unsigned until you’re in front of the official. Before you leave, check that the official has signed and dated Part B and added a stamp or seal.'
        ),
        p(
          'If you need more time, you can choose I need more time in your account to pause reminders.'
        ),
      ],
    };
  }
  if (step === 'r2') {
    const base = {
      subject: 'Do you need help confirming your identity?',
      preheader: 'We are still waiting for your completed form A1002.',
    };
    if (evidence === 'none')
      return {
        ...base,
        blocks: [
          hi,
          p(STILL_WAITING),
          p(
            'Your prefilled certificate is ready in your account, along with instructions for your country.'
          ),
          button('Get my certificate and instructions', url),
          p(
            'If you’re having trouble opening or printing the form, simply reply to this email. We’re happy to help.'
          ),
        ],
      };
    if (evidence === 'unclear')
      return {
        ...base,
        blocks: [
          hi,
          p(STILL_WAITING),
          p(NEUTRAL),
          button('Confirm my identity', url),
          p(QUESTIONS),
        ],
      };
    return {
      ...base,
      blocks: [
        hi,
        p(STILL_WAITING),
        p(
          'We understand that finding the right place to have your identity confirmed can sometimes be challenging.'
        ),
        p(
          'Your account contains guidance on where to go in your country and what to bring with you.'
        ),
        button('View instructions and upload certificate', url),
        p(
          "If you're having difficulty finding someone who can certify your form, or if an official has refused to complete it, please let us know. We may be able to suggest an alternative."
        ),
      ],
    };
  }
  return {
    subject: 'Do you need more time to complete your identity confirmation?',
    preheader: 'You can tell us in your account.',
    blocks: [
      hi,
      p(
        'We understand that arranging an appointment or obtaining official certification can sometimes take longer than expected.'
      ),
      p(
        "If you're still waiting for an appointment or need a little more time, you can let us know directly in your account by selecting I need more time. We'll adjust our reminders accordingly."
      ),
      button('Go to my application', url),
      p(
        "If something else is preventing you from completing your identity confirmation, simply reply to this email. We'll be happy to help you find a solution."
      ),
    ],
  };
}

export interface DocumentsInput {
  firstName: string | null;
  url: string;
  items: { label: string; guidance: string | null }[];
}

/** `step`: r1 (day 3), r2 (day 7) or r3 (day 14). */
export function documentsMail(step: string, input: DocumentsInput): GprMail {
  const { firstName, url, items } = input;
  const list = bullets(items.map((i) => i.label));
  const hi = greeting(firstName);
  if (step === 'r1')
    return {
      subject: 'A few more steps to complete your pension refund application',
      preheader: 'We still need documents from you.',
      blocks: [
        hi,
        p('Thank you for choosing Germany Pension Refund.'),
        p(
          'Before we can prepare your application for submission, we still need the following documents:'
        ),
        list,
        p('You can upload your documents directly in your account.'),
        button('Complete my application', url),
        p(QUESTIONS),
      ],
    };
  if (step === 'r2')
    return {
      subject: 'Do you need help with your documents?',
      preheader: 'We are still waiting for documents from you.',
      blocks: [
        hi,
        p(
          "We'd like to help you get your pension refund application underway."
        ),
        p("We're still waiting for:"),
        list,
        ...items.flatMap((i) =>
          i.guidance
            ? [p(items.length > 1 ? `${i.label}: ${i.guidance}` : i.guidance)]
            : []
        ),
        button('View instructions and upload documents', url),
        p(
          "Having difficulties obtaining a document? Just reply to this email and we'll help you find a solution."
        ),
      ],
    };
  return {
    subject: 'Do you need a little more time?',
    preheader: 'We are still waiting for documents from you.',
    blocks: [
      hi,
      p(
        'We understand that obtaining documents can sometimes take a little longer, particularly if you need to arrange an appointment with a local authority or German consulate.'
      ),
      p("We're still waiting for the following to complete your application:"),
      list,
      button('Continue my application', url),
      p(
        "If you've already arranged an appointment or are still waiting for a document, please let us know. We can adjust our follow-up accordingly."
      ),
    ],
  };
}
