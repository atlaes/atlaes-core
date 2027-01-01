/**
 * What the client reads about a rejection: the e-mail and the text in the
 * account, as a draft a case manager checks and sends. `[…]` left in a text
 * stops the sending. Change `TEXT_VERSION` with every change of a text; each
 * message keeps the version it was written from.
 *
 * source 'handover': launch handover v1.2 ch. 06, word for word.
 * source 'own': written here because the handover gives none; to be approved.
 */

import type { NextAction, RejectionReason } from '../../utils/rejections';

export const TEXT_VERSION = 'rejection-texts-2027-01-02';

export const MESSAGE_KINDS = [
  'waiting_period',
  'assessment',
  'evidence_needed',
  'objection_submitted',
  'objection_pending',
  'pension_entitlement',
  'previous_refund',
  'no_contributions',
  'closed_other',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** What the client's account says about the application. */
export const CLIENT_STATUSES = {
  waiting: 'Waiting for resubmission',
  reviewing: "We're reviewing the decision",
  need_help: 'We need your help',
  objection: 'Objection submitted',
  objection_withdrawn: 'Objection withdrawn',
  objection_update: 'Update on your objection',
  closed: 'Refund application closed',
} as const;
export type ClientStatus = keyof typeof CLIENT_STATUSES;

export const SIGN_OFF = 'Your Case Management Team';
export const BUTTON_LABEL = 'View my account';
/** Shown only while nothing is asked of the client. */
export const NOTHING_TO_DO = "You don't need to do anything right now.";
export const SOMETHING_TO_DO =
  'Please also see what we have asked you for in your account.';

/** W1 says it this way. */
const NOTHING_AT_THIS_STAGE = 'There is nothing you need to do at this stage.';

const NOTHING = [
  /\bnothing (?:else |more )?(?:for you|you need|you have) to (?:do|send|find|upload)/i,
  /\b(?:don't|do not) (?:need|have) to (?:do|send) anything/i,
  /\bno action (?:is )?(?:needed|required)/i,
];
/** Any wording of it, also one staff wrote. */
export const saysNothingToDo = (text: string): boolean =>
  NOTHING.some((r) => r.test(text.replace(/[’‘]/g, "'")));

type Source = 'handover' | 'own';

export interface MessageText {
  label: string;
  status: ClientStatus;
  subject: string;
  /** Between greeting and sign-off; `{button}` is the link to the account. */
  email: string[];
  emailSource: Source;
  heading: string;
  account: string[];
  accountSource: Source;
  /** The client is promised news by a day. */
  promise: boolean;
}

const QUESTIONS =
  'If you have any questions in the meantime, simply reply to this email.';
const DISAGREE =
  "If you have any questions about the decision or believe something is incorrect, please reply to this email as soon as possible. We'll be happy to take another look.";
const DECISION_IN_ACCOUNT =
  "We've added the official decision to your account.";
const NO_FEE_EMAIL = 'As promised, there is no refund service fee to pay.';
const CLOSED = 'Your refund application is now closed.';
const NO_FEE_ACCOUNT =
  'As you have not received a refund, you will not be charged our refund service fee.';
/** They did get a refund, only earlier. Own words, to be approved. */
const NO_FEE_ACCOUNT_REFUNDED_BEFORE =
  'There is no refund service fee to pay for this application.';
/**
 * Closings that say there is no fee. The handover's rule covers them all:
 * "Our service fee is only payable if your pension refund is successful."
 */
export const NO_FEE_KINDS: readonly MessageKind[] = [
  'pension_entitlement',
  'previous_refund',
  'no_contributions',
  'closed_other',
];

export const MESSAGE_TEXTS: Record<MessageKind, MessageText> = {
  waiting_period: {
    label: 'Waiting period: submitted again later',
    status: 'waiting',
    subject: 'An update on your German pension refund application',
    email: [
      "We've received a decision from the German pension office regarding your refund application.",
      'Unfortunately, your application has been declined because the required waiting period has not yet ended.',
      'However, we can resubmit your application from {resubmitFrom}.',
      "We've already scheduled this for you, so there's no need to start a new application. We'll get in touch before then to check whether anything has changed and whether we need any updated documents from you.",
      'You can find the official decision in your account.',
      '{button}',
      QUESTIONS,
    ],
    emailSource: 'handover',
    heading: 'We can resubmit your application from {resubmitFrom}',
    account: [
      'The German pension office has reviewed your application and declined it because the required waiting period has not yet ended.',
      'The good news is that we can submit your application again once this period has passed.',
      'What happens next?',
      "We've scheduled your application for resubmission. We'll contact you beforehand to confirm that your circumstances haven't changed and to collect any updated documents we may need.",
      '{todo}',
    ],
    accountSource: 'handover',
    promise: false,
  },
  assessment: {
    label: 'The decision is being assessed',
    status: 'reviewing',
    subject: 'An update on your German pension refund application',
    email: [
      "We've received a decision from the German pension office regarding your refund application.",
      'Unfortunately, the pension office has declined your application. {reason}',
      "We're currently assessing the reasons for the decision and whether there are grounds to challenge it.",
      "A formal objection is not automatically included in our refund service. If we recommend taking further action, we'll explain your options and any associated costs before you decide how to proceed.",
      "We'll get back to you by {promisedDate}, even if our assessment is not finished by then.",
      'You can find the official decision in your account.',
      '{button}',
      QUESTIONS,
    ],
    emailSource: 'own',
    heading: "We're reviewing the pension office's decision",
    account: [
      "We're currently assessing the reasons for the decision and whether there are grounds to challenge it.",
      "A formal objection is not automatically included in our refund service. If we recommend taking further action, we'll explain your options and any associated costs before you decide how to proceed.",
    ],
    accountSource: 'handover',
    promise: true,
  },
  evidence_needed: {
    label: 'We need something from the client',
    status: 'need_help',
    subject: 'We need your help with your German pension refund application',
    email: [
      "We've received a decision from the German pension office regarding your refund application.",
      'Unfortunately, the pension office has declined your application. {reason}',
      'To decide on the next step, we need the following from you:',
      '{needed}',
      'Please send it to us as soon as you can. You can reply to this email or upload it in your account, where you will also find the official decision.',
      '{button}',
      QUESTIONS,
    ],
    emailSource: 'own',
    heading: "We need your help with the pension office's decision",
    account: [
      'The German pension office has reviewed your application and declined it. {reason}',
      'To decide on the next step, we need the following from you:',
      '{needed}',
      'Please send it to us as soon as you can.',
    ],
    accountSource: 'own',
    promise: false,
  },
  objection_submitted: {
    label: 'The objection was submitted',
    status: 'objection',
    subject: 'Your objection has been submitted',
    // W1.
    email: [
      "Our partner law firm has formally submitted an objection (Widerspruch) against the German pension office's decision on your behalf.",
      'The pension office will now review its decision and consider the reasons we have provided.',
      'Please be aware that this process can take several months. {todoAtThisStage}',
      "We'll keep you informed of any developments and get back to you by {promisedDate}, even if we haven't received a response by then.",
      '{button}',
    ],
    emailSource: 'handover',
    heading: 'Your objection has been submitted',
    account: [
      "Our partner law firm submitted an objection (Widerspruch) against the pension office's decision on your behalf on {objectionFiledOn}.",
      'The pension office will now review its decision. This can take several months.',
    ],
    accountSource: 'own',
    promise: true,
  },
  objection_pending: {
    label: 'The objection is still pending',
    status: 'objection',
    subject: 'An update on your German pension refund',
    // W2, every four weeks (services/objections).
    email: [
      'We wanted to let you know that your objection is still pending with the German pension office.',
      "We haven't received a decision yet. As these proceedings can take several months, there is no reason for concern at this stage.",
      "We'll be in touch as soon as we receive any news, or by {promisedDate} at the latest.",
      'Thank you for your continued patience.',
      '{button}',
    ],
    emailSource: 'handover',
    heading: 'Your objection is still pending',
    account: [
      "Our partner law firm submitted an objection (Widerspruch) against the pension office's decision on your behalf on {objectionFiledOn}.",
      "We haven't received a decision yet. This can take several months.",
    ],
    accountSource: 'own',
    promise: true,
  },
  pension_entitlement: {
    label: 'Future pension entitlement, claim closed',
    status: 'closed',
    subject: 'Your German pension refund decision',
    email: [
      "We've received the pension office's decision on your refund application.",
      'Unfortunately, your application has been declined because you have already qualified for a future German pension.',
      "We understand that you were hoping to receive a refund, and we're sorry that we couldn't achieve that outcome for you.",
      'However, there is some good news. Your contributions have secured a future pension entitlement in Germany.',
      '{noFee}',
      DECISION_IN_ACCOUNT,
      '{button}',
      DISAGREE,
    ],
    emailSource: 'handover',
    heading: 'You qualify for a German pension',
    account: [
      'The German pension office has reviewed your application and confirmed that you have qualified for a future German pension.',
      'Unfortunately, this means that your application for a contribution refund has been declined.',
      'We understand that this may be disappointing news. However, your contributions have secured a future pension entitlement in Germany.',
      '{closed}',
    ],
    accountSource: 'handover',
    promise: false,
  },
  previous_refund: {
    label: 'Previous refund, claim closed',
    status: 'closed',
    subject: 'Your German pension refund decision',
    email: [
      "We've received the pension office's decision on your refund application.",
      'Unfortunately, your application has been declined because, according to the pension office, your contributions have already been refunded.',
      "We understand that you were hoping to receive a refund, and we're sorry that we couldn't achieve that outcome for you.",
      '{noFee}',
      DECISION_IN_ACCOUNT,
      '{button}',
      DISAGREE,
    ],
    emailSource: 'own',
    heading: 'Your contributions were already refunded',
    account: [
      'The German pension office has reviewed your application and declined it. According to its records, your contributions have already been refunded.',
      '{closed}',
    ],
    accountSource: 'own',
    promise: false,
  },
  no_contributions: {
    label: 'No refundable contributions, claim closed',
    status: 'closed',
    subject: 'Your German pension refund decision',
    email: [
      "We've received the pension office's decision on your refund application.",
      'Unfortunately, your application has been declined because the pension office found no contributions that can be refunded.',
      "We understand that you were hoping to receive a refund, and we're sorry that we couldn't achieve that outcome for you.",
      '{noFee}',
      DECISION_IN_ACCOUNT,
      '{button}',
      'If you have payslips or insurance records that show contributions to the German pension insurance, please reply to this email as soon as possible.',
    ],
    emailSource: 'own',
    heading: 'The pension office found no refundable contributions',
    account: [
      'The German pension office has reviewed your application and declined it because it found no contributions that can be refunded.',
      'If you have payslips or insurance records that show contributions, please contact us as soon as possible.',
      '{closed}',
    ],
    accountSource: 'own',
    promise: false,
  },
  closed_other: {
    label: 'Other reason, claim closed',
    status: 'closed',
    subject: 'Your German pension refund decision',
    email: [
      "We've received the pension office's decision on your refund application.",
      'Unfortunately, your application has been declined. {reason}',
      "We understand that you were hoping to receive a refund, and we're sorry that we couldn't achieve that outcome for you.",
      '{noFee}',
      DECISION_IN_ACCOUNT,
      '{button}',
      DISAGREE,
    ],
    emailSource: 'own',
    heading: "The pension office's decision on your application",
    account: [
      'The German pension office has reviewed your application and declined it. {reason}',
      '{closed}',
    ],
    accountSource: 'own',
    promise: false,
  },
};

/**
 * What the account says instead of W1 or W2 once an outcome without a
 * decision is recorded, until the next message or a new filing. What staff
 * noted for "other" is not shown. Own words, to be approved.
 */
export const OBJECTION_ENDED = {
  withdrawn: {
    status: 'objection_withdrawn',
    heading: 'Your objection was withdrawn',
    account: (on: string) => [
      `The objection (Widerspruch) against the pension office's decision was withdrawn on ${on}.`,
    ],
  },
  other: {
    status: 'objection_update',
    heading: 'There is an update on your objection',
    account: (on: string) => [
      `There was a change to your objection (Widerspruch) on ${on}.`,
      "We're checking what this means for your application.",
    ],
  },
} as const;

/** `{reason}`; one the person has to write themselves stays open. */
const REASON_SENTENCES: Record<RejectionReason, string> = {
  pension_entitlement:
    'According to the pension office, you have already qualified for a future German pension.',
  waiting_period:
    'According to the pension office, the required waiting period has not yet ended.',
  disputed_entitlement:
    'The pension office takes the view that you are not entitled to a refund at present.',
  no_contributions:
    'The pension office found no contributions that can be refunded.',
  missing_documents:
    'According to the pension office, documents it needed were missing.',
  previous_refund:
    'According to the pension office, your contributions have already been refunded.',
  other: '[Explain the reason in plain words]',
};

export interface RecordedFacts {
  reason: RejectionReason;
  nextAction: NextAction;
  disposition: string | null;
}

/** The message that fits the record. */
export function messageKind(r: RecordedFacts): MessageKind {
  if (r.disposition === 'objection_submitted') return 'objection_submitted';
  if (r.nextAction === 'schedule_resubmission') return 'waiting_period';
  if (r.nextAction === 'refer') return 'assessment';
  if (r.nextAction === 'request_evidence') return 'evidence_needed';
  return r.reason === 'pension_entitlement' ||
    r.reason === 'previous_refund' ||
    r.reason === 'no_contributions'
    ? r.reason
    : 'closed_other';
}

/** W2 fits the same record as W1: the objection was filed. */
export const kindFits = (kind: string, fitting: MessageKind): boolean =>
  kind === fitting ||
  (kind === 'objection_pending' && fitting === 'objection_submitted');

export interface MessageFacts {
  firstName: string | null;
  reason: RejectionReason;
  /** Written out, e.g. 1 June 2027. */
  resubmitFrom: string | null;
  promisedDate: string | null;
  objectionFiledOn: string | null;
  needed: string | null;
  somethingToDo: boolean;
  accountUrl: string;
  signOff?: string;
}

export function writeMessage(kind: MessageKind, facts: MessageFacts) {
  const text = MESSAGE_TEXTS[kind];
  const noFee = NO_FEE_KINDS.includes(kind);
  const values: Record<string, string> = {
    resubmitFrom: facts.resubmitFrom ?? '[date]',
    promisedDate: facts.promisedDate ?? '[date]',
    objectionFiledOn: facts.objectionFiledOn ?? '[date]',
    needed: facts.needed ?? '[What we need from the client]',
    reason: REASON_SENTENCES[facts.reason],
    todo: facts.somethingToDo ? SOMETHING_TO_DO : NOTHING_TO_DO,
    todoAtThisStage: facts.somethingToDo
      ? SOMETHING_TO_DO
      : NOTHING_AT_THIS_STAGE,
    noFee: noFee ? NO_FEE_EMAIL : '',
    closed: noFee
      ? `${CLOSED} ${kind === 'previous_refund' ? NO_FEE_ACCOUNT_REFUNDED_BEFORE : NO_FEE_ACCOUNT}`
      : CLOSED,
    button: `${BUTTON_LABEL}: ${facts.accountUrl}`,
  };
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_m, k) => values[k]);
  return {
    subject: fill(text.subject),
    body: [
      facts.firstName ? `Hi ${facts.firstName},` : 'Hello,',
      ...text.email.map(fill).filter(Boolean),
      `Best regards,\n${facts.signOff || SIGN_OFF}`,
    ].join('\n\n'),
    accountHeading: fill(text.heading),
    accountBody: text.account.map(fill).join('\n\n'),
  };
}
