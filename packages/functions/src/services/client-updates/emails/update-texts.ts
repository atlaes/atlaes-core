/**
 * The texts of handover v1.2 ch. 04 (28 Dec 2026, launch tasks 73 and 74):
 * the missed call, the three rotating updates while nothing has changed, and
 * the interim updates while a refund has only its money or only its decision.
 * Copied word for word; the handover gives no button for them.
 *
 * F1_FUNDS_NEXT and F2_DECISION_NEXT follow a first interim update. The
 * handover gives no text for them, only what they have to do: acknowledge the
 * delay, describe the action taken or planned, no second announcement. So
 * they carry the promise and a placeholder staff have to fill before the mail
 * can go out. The approved sentence about the missing decision stays; the one
 * about the missing money repeats the decision, so staff say it themselves.
 */

import type { ClientUpdateTemplate } from '../../../drizzle/schema/client-updates';
import type { EmailTemplate } from './templates';

/** The order of the rotation. */
export const ROTATION: ClientUpdateTemplate[] = [
  'R1_ROUTINE',
  'R2_PROCESSING',
  'R3_WAIT',
];
export const FUNDS_TEXTS: ClientUpdateTemplate[] = [
  'F1_FUNDS',
  'F1_FUNDS_NEXT',
];
export const DECISION_TEXTS: ClientUpdateTemplate[] = [
  'F2_DECISION',
  'F2_DECISION_NEXT',
];
export const INTERIM_TEXTS = [...FUNDS_TEXTS, ...DECISION_TEXTS];
/** Every text of this file. */
export const UPDATE_TEXTS: ClientUpdateTemplate[] = [
  'CALL_MISSED',
  ...ROTATION,
  ...INTERIM_TEXTS,
];

const HI = 'Hi {{firstName}},';
/** No subject is given for the interim texts: the one of an approved text. */
const LATEST_UPDATE = 'Your pension refund — latest update';
const DECISION_MISSING =
  "We're now waiting for the official written decision from the pension office.";
/** Also repeats the decision: only for the first update. */
export const FUNDS_MISSING =
  "We've received the official decision and are now waiting for the funds to arrive in our partner law firm's escrow account.";
const FUNDS_PROMISE =
  "There's nothing you need to do at this stage. We'll be in touch as soon as everything is ready, or by {{customerUpdateDate}} at the latest.";
const DECISION_PROMISE =
  "We'll be in touch by {{customerUpdateDate}} at the latest.";

export const UPDATE_TEXT_TEMPLATES = {
  CALL_MISSED: {
    key: 'CALL_MISSED',
    title: 'Unanswered call to the pension office',
    note: 'Use when the update is due and the last call to the office reached nobody.',
    subject: 'Your refund application — checking in as promised',
    paragraphs: [
      HI,
      "Just a quick update, as promised. We're still waiting for the pension office's decision.",
      "We've tried to reach them by phone and will continue following up. There's nothing you need to do at this stage.",
      "We'll be in touch as soon as we have news, or by {{customerUpdateDate}} at the latest.",
    ],
    button: '',
  },
  R1_ROUTINE: {
    key: 'R1_ROUTINE',
    title: 'Routine update',
    note: 'One of three texts for an update without news. They take turns; the next one follows once this one was sent.',
    subject: 'A quick update on your pension refund',
    paragraphs: [
      HI,
      "Just checking in as promised. We're still waiting for the pension office's decision on your refund application.",
      "Our next follow-up is scheduled for {{actionDate}}. There's nothing you need to do at the moment.",
      "We'll keep you informed as soon as there's any news. In any case, you'll hear from us again by {{customerUpdateDate}}.",
    ],
    button: '',
  },
  R2_PROCESSING: {
    key: 'R2_PROCESSING',
    title: 'Continued processing',
    note: 'One of three texts for an update without news. Only when no letter or reply came since the last update.',
    subject: LATEST_UPDATE,
    paragraphs: [
      HI,
      'We wanted to let you know that your refund application is still pending with {{pensionOffice}}.',
      "Since our last update, we haven't received any further correspondence. We're keeping track of your application and will follow up again on {{actionDate}}.",
      "We'll be back in touch by {{customerUpdateDate}}, or sooner if anything changes.",
    ],
    button: '',
  },
  R3_WAIT: {
    key: 'R3_WAIT',
    title: 'Longer wait',
    note: 'One of three texts for an update without news.',
    subject: 'Checking in on your refund application',
    paragraphs: [
      HI,
      "We appreciate that waiting for your refund can be frustrating, especially when there hasn't been much news to share.",
      "We're continuing to monitor your application and have our next follow-up scheduled for {{actionDate}}.",
      "You can leave this with us. We'll keep you informed and get back to you by {{customerUpdateDate}} at the latest.",
    ],
    button: '',
  },
  F1_FUNDS: {
    key: 'F1_FUNDS',
    title: 'Funds received, decision outstanding',
    note: 'The refund is with the law firm; the decision letter is still missing. The next update follows within 7 days.',
    subject: LATEST_UPDATE,
    paragraphs: [
      HI,
      'Good news! The pension office has transferred your refund to our partner law firm.',
      `${DECISION_MISSING} Once we've received and checked it, we'll invite you to review your refund and arrange your payout.`,
      FUNDS_PROMISE,
    ],
    button: '',
  },
  F1_FUNDS_NEXT: {
    key: 'F1_FUNDS_NEXT',
    title: 'Decision still outstanding, further update',
    note: 'The client already knows that the refund arrived. Acknowledge the delay and say what we have done or will do next; do not announce the money again.',
    subject: LATEST_UPDATE,
    paragraphs: [HI, '{{interimProgress}}', DECISION_MISSING, FUNDS_PROMISE],
    button: '',
  },
  F2_DECISION: {
    key: 'F2_DECISION',
    title: 'Decision received, funds outstanding',
    note: 'The decision was checked and published; the money is still missing. The next update follows within 7 days.',
    subject: LATEST_UPDATE,
    paragraphs: [
      HI,
      'Good news! The pension office has approved your refund.',
      FUNDS_MISSING,
      "As soon as everything is ready, we'll invite you to review your refund and arrange your payout.",
      DECISION_PROMISE,
    ],
    button: '',
  },
  F2_DECISION_NEXT: {
    key: 'F2_DECISION_NEXT',
    title: 'Funds still outstanding, further update',
    note: 'The client already knows about the approval. Acknowledge the delay and say what we have done or will do next; do not announce the decision again. Say that the money is still missing.',
    subject: LATEST_UPDATE,
    paragraphs: [HI, '{{interimProgress}}', DECISION_PROMISE],
    button: '',
  },
} satisfies Partial<Record<ClientUpdateTemplate, EmailTemplate>>;

/** In a draft's variables: the case is past six months. */
export const PAST_SIX_MONTHS = '__pastSixMonths';

/** From month six each update names the next action (as in M6_ONWARD). */
const NEXT_ACTION = "We'll {{specificNextAction}} by {{actionDate}}.";
const NOTHING_TO_DO =
  /^(There's nothing you need to do\b|You can leave this with us\.)/;

/**
 * The paragraphs that are true for this case: whole sentences are left out,
 * none is reworded.
 *  - No follow-up ahead: no sentence about one.
 *  - The client owes us something: no "nothing you need to do".
 *  - From six months: the next action and its date, always. Without one the
 *    placeholder stays, and the mail cannot go out.
 */
export function updateParagraphs(
  template: ClientUpdateTemplate,
  paragraphs: string[],
  vars: Record<string, string | null | undefined>,
  customerTaskOpen: boolean
): string[] {
  if (!UPDATE_TEXTS.includes(template) || INTERIM_TEXTS.includes(template))
    return customerTaskOpen && INTERIM_TEXTS.includes(template)
      ? paragraphs.map((p) => sentences(p, (s) => !NOTHING_TO_DO.test(s)))
      : paragraphs;
  const late = vars[PAST_SIX_MONTHS] === 'true';
  return paragraphs
    .map((p) => {
      const named = p
        .split(SENTENCE)
        .flatMap((s) => {
          if (s.includes('{{actionDate}}'))
            return late ? [NEXT_ACTION] : vars.actionDate ? [s] : [];
          // The missed call has no sentence about the next action.
          return late && s.startsWith("We've tried to reach them")
            ? [s, NEXT_ACTION]
            : [s];
        })
        .join(' ');
      return customerTaskOpen
        ? sentences(named, (s) => !NOTHING_TO_DO.test(s))
        : named;
    })
    .filter((p) => p !== '');
}

const SENTENCE = /(?<=[.!?])\s+/;
const sentences = (paragraph: string, keep: (s: string) => boolean) =>
  paragraph.split(SENTENCE).filter(keep).join(' ');
