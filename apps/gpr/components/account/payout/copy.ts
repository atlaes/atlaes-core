/**
 * Payout-flow copy. The review screens (1, 1a) follow "Refund decision &
 * payout release" v1.5 (18 Dec 2026; Figma section G), as does screen 2.
 * The payout method and signing screens still carry the platform brief of
 * 2026-09-16 (Part 3 F, verbatim) and Figma section B, 11–12.
 */

import type { PayoutRelease } from '@/lib/payout-api';

/** Refund decision & payout release v1.5 (18 Dec 2026), screen 1. */
export const ENTGELT_EXPLAINER = {
  title: 'Why might “Entgelt” be lower than my pay?',
  text: '“Entgelt” is the earnings figure used to calculate pension contributions. An earnings cap applies, so it may be lower than your gross pay. This alone doesn’t mean contributions are missing.',
};

/** Spec v1.5, screen 1 — verbatim, except the labels marked as chrome. */
export const REVIEW_COPY = {
  title: 'Review your refund decision',
  approved: 'Refund approved by the pension office',
  /** Chrome: bAV decisions come from the pension provider. */
  approvedProvider: 'Refund approved',
  beforeFees: 'Before service fees',
  reviewBy: (date: string) => `Please review by ${date}`,
  lead: 'Check the periods when you paid German pension contributions, especially the first and last months of each job.',
  openDocument: 'Open the official decision',
  documentMeta: (pages: number | null) =>
    pages ? `Bescheid · ${pages} page${pages === 1 ? '' : 's'}` : 'Bescheid',
  /** Chrome. */
  download: 'Download',
  tableTitle: 'Periods and amounts',
  colPeriod: 'Period',
  colEntgelt: 'Earnings (Entgelt)',
  colContributions: 'Contributions',
  total: 'Total refund',
  tableNote: 'The official decision is the original record.',
  eitherWayTitle: 'Your payout can go ahead either way.',
  eitherWay:
    'Reporting an issue won’t hold up the approved refund. If we receive an additional refund, we’ll arrange a separate payout.',
  question: 'Do the periods and amounts look right?',
  optionConfirm: 'Everything looks right',
  optionReport: 'A period or amount may be wrong',
  ctaConfirm: 'Confirm and continue',
  ctaReport: 'Report an issue',
  /** Chrome: no payout step follows (direct route, or bAV before funds). */
  ctaConfirmOnly: 'Confirm',
  ctaNone: 'Continue',
  chooseOne: 'Please choose one of the two options.',
  nextStepByEmail: 'We’ll email you about the next step.',
};

/** Spec v1.5, screen 1a — verbatim, except the labels marked as chrome. */
export const REPORT_COPY = {
  title: 'Report a missing period or amount',
  descriptionLabel: 'Which period or amount looks wrong?',
  descriptionHint: 'Include the employer and the affected months.',
  descriptionPlaceholder:
    'My last month at Example GmbH was October 2021. The decision only lists contributions up to September.',
  uploadTitle: 'Upload your payslips',
  uploadText:
    'Please upload the payslips for the months in question. Look for a pension deduction under “Rentenversicherung” or “RV” in the employee column.',
  choose: 'Choose payslips',
  chooseHint: 'PDF, JPG or PNG · Up to 10 MB per file',
  uploaded: 'Uploaded',
  addMore: '+ Add more files',
  remove: 'Remove',
  tryAgain: 'Try again',
  uploadFailed: 'This file was not uploaded.',
  removeFailed: 'The file could not be removed. Please try again.',
  noPayslips: 'I don’t have the relevant payslips',
  exempt:
    'Some jobs are exempt from pension contributions. If no pension contributions were deducted from your pay, the gap may be correct.',
  askEmployer:
    'Ask your former employer for copies or upload a payroll record showing your pension deductions for the months in question.',
  otherRecord: 'Upload another record',
  noEvidence: 'I don’t have evidence of the deduction at the moment.',
  noEvidenceNote:
    'You can still report the issue and continue with your payout. We need evidence before we can consider helping with the missing contributions.',
  submit: 'Submit report and continue to payout',
  /** Chrome: no payout step follows. */
  submitOnly: 'Submit report',
  back: 'Back to your decision',
  draftNotSaved:
    'Your text could not be saved yet. Please keep this page open until you submit.',
  submitFailed: 'Your report did not go through. Please try again.',
};

/** Spec v1.5, after a report was submitted — verbatim. */
export const ACK_COPY = {
  received: {
    title: 'Report received',
    text: 'We’ve saved your report. No objection has been filed through this form.',
  },
  needed: {
    title: 'Evidence needed',
    text: 'We’ve recorded your concern. You can add documents in your account. The objection deadline still applies.',
  },
  add: 'Add documents',
};

/** Chrome of the "Add documents" screen (no frame in section G). */
export const DOCUMENTS_COPY = {
  lead: 'Add payslips or a payroll record showing your pension deductions for the months in question.',
  yourReport: 'Your report',
  drop: 'Choose payslips or drag them here',
  send: 'Send documents',
  sent: 'We’ve added your documents to your report.',
  choose: 'Please choose a file.',
  failed: 'Your documents were not sent. Please try again.',
};

/** Formal objection deadline (refund decision & payout release v1.5). */
export const DEADLINE_COPY = {
  verified: (date: string) => `Formal objection deadline · ${date}`,
  unverified: 'Check the objection deadline in your decision now',
  passed: (date: string) =>
    `The recorded objection deadline was ${date}. Please contact our partner law firm, Vividius, promptly.`,
  report:
    'Filing objections is outside our service. This report does not file an objection or extend the deadline. To object, follow the instructions in your decision without waiting for our reply or for payslips.',
  open: 'View the instructions in your decision',
  openFailed: 'The document could not be opened.',
};

/** Spec v1.5, screen 2 — verbatim, except the labels marked as chrome. */
export const REFUND_COPY = {
  title: 'Your refund breakdown',
  lead: 'Below you’ll find a breakdown of your approved refund, the applicable service fee and the amount available for payout.',
  coverTitle: 'What does the service fee cover?',
  cover:
    'Your service fee covers the preparation and coordination of your application, legal review and submission, and the handling of your refund through the law firm’s escrow account.',
  allocation: (a: { serviceFee: string; lawFirm: string; atlaes: string }) =>
    `Of your ${a.serviceFee} service fee, ${a.lawFirm} goes to Vividius Rechtsanwälte and ${a.atlaes} to ATLAES GmbH, the company behind Germany Pension Refund. Both amounts are already included.`,
  costs:
    'Depending on your payout method, currency conversion costs or bank charges may apply. You’ll see your options next.',
  whenTitle: 'When will I receive my refund?',
  when: 'Once you’ve signed your payment instruction, we’ll prepare your payout. Please allow around 10 working days for this process. We’ll email you as soon as your transfer is on its way.',
  cta: 'Continue to payout options',
  ctaSepa: 'Check bank details',
  back: 'Back',
  /** Chrome: staff check the figures first. */
  heldTitle: 'We’re checking your refund amounts',
  held: 'We’ll email you when you can continue. There’s nothing you need to do.',
};

/** Bank details step. */
export const RELEASE_FIGMA = {
  title: 'Check your bank details',
  lead: (x: string) => `You have ${x} available for payout.`,
  bankTitle: 'Bank details',
  bankHint: 'Pre-filled from your application',
  /** Nothing to pre-fill: the client chose "Add bank details later". */
  bankHintDeferred: 'You chose to add these later',
  /** Nothing to pre-fill, for another reason (e.g. an older claim). */
  bankHintEmpty: 'Add the account for your payout',
  sepaCheck:
    'Checked: valid IBAN · account currency EUR → paid by SEPA, no route choice needed.',
  reviewNotice:
    'If you change your bank details, name an account holder other than yourself, or use an account in a country other than your residence or nationality, we send a notice to your registered email and ATLAES reviews the payout details before the transfer.',
};

/**
 * Hint on the release bank-details card (Figma 10 / 23 / 31): "Pre-filled"
 * only when there is an account to show; otherwise say why the fields are
 * empty.
 */
export function releaseBankHint(
  release: Pick<PayoutRelease, 'account' | 'prefill' | 'bankDetailsDeferred'>
): string {
  const p = release.prefill;
  if (release.account || p.iban || p.accountNumber || p.routingValue) {
    return RELEASE_FIGMA.bankHint;
  }
  return release.bankDetailsDeferred
    ? RELEASE_FIGMA.bankHintDeferred
    : RELEASE_FIGMA.bankHintEmpty;
}

/** Part 3 F — verbatim, with the placeholders filled. Provisional copy. */
export const ROUTE_COPY = {
  title: 'How would you like to receive your refund?',
  lead: (x: string) =>
    `Choose how your ${x} available for payout reaches your account.`,
  option1Title: 'Keep it in euros',
  option1:
    'Best if you already have a EUR account. We transfer your refund to a EUR account that accepts SEPA payments — no transfer fee from us. Your refund stays in euros; if you convert it later, your account provider’s exchange rate and fees apply.',
  option2Title: 'Leave the conversion to us',
  option2: (v: {
    currency: string;
    p: string;
    y: string;
    x: string;
    /** null: no ECB reference rate for the currency, so no estimate. */
    z: string | null;
    institution: string;
  }) =>
    `Best if you want to receive ${v.currency} without arranging the conversion yourself. We coordinate the conversion and payout through our payment partner SummitFX. Your conversion cost: ${v.p} — approximately ${v.y} on your ${v.x} payout, included in the exchange rate and not charged separately.${v.z !== null ? ` You receive approximately ${v.currency} ${v.z}.*` : ''} Your payment is executed by ${v.institution}, and you receive a receipt showing the exchange rate applied.`,
  option2Disclosure:
    'Our connection to SummitFX: Anna Kliem and Johannes Kühn, the founders of ATLAES GmbH, are also minority shareholders in SummitFX and therefore have a personal financial interest in this service.',
  option3Title: 'Let my bank handle the conversion',
  option3:
    'We send your refund in euros to your foreign-currency account by international bank transfer (SWIFT). The banks involved set the exchange rate and any transfer or receiving fees, so the amount arriving depends on their rates and charges. In our experience this route usually costs more and takes longer than option 2.',
  handTitle: 'Need a hand choosing?',
  hand1: 'Already have a EUR account and want your refund paid into it?',
  hand2: (currency: string) =>
    `Need your refund in ${currency} and want us to arrange the conversion and payout?`,
  hand3:
    'Want euros sent to your foreign-currency account for your bank to convert?',
  footnote: (when: string) =>
    `* Estimated using the mid-market rate at ${when}, adjusted for the conversion cost shown above. The final amount depends on the exchange rate when the conversion takes place.`,
  /** Figma 11 wording of the brief's tier rule. */
  tierRule:
    'Tier rule for the conversion cost: 1.5% below EUR 15,000 · 1.0% from EUR 15,000 to 25,000 · 0.7% above EUR 25,000, applied to the amount available for payout.',
  /** Figma 11 info box (chrome). */
  info: (currency: string) =>
    `Your account is in ${currency}, so your refund has to be converted at some point. None of the options is preselected.`,
};

/** Figma 12 chrome. */
export const SIGN_FIGMA = {
  title: 'Sign the payment instruction',
  lead: 'Read the Zahlungserklärung below, then draw your signature. The German version is authoritative; the English translation follows below it in the same document.',
  firm: 'Vividius Rechtsanwälte',
  docLabel: 'Zahlungserklärung',
  drawLabel: 'Draw your signature',
  clear: 'Clear',
  padHint: 'Sign here with your finger or mouse',
  confirm:
    'I have read the payment instruction above and confirm the amounts and the recipient account. The signed PDF is stored on my case and shown to me after signing.',
  submit: 'Sign and submit',
};

export const EUR = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const eur = (n: number) => `€${EUR.format(n)}`;
