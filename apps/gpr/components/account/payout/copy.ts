/**
 * Payout-flow copy. The review screens (1, 1a) follow "Refund decision &
 * payout release" v1.5 (18 Dec 2026; Figma section G), as do the payout
 * screens 2 to 4.
 */

import type { PayoutQuote } from '@/lib/payout-api';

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
  /** Additional award; the labels and the three amounts are the spec's. */
  award: {
    title: 'Review additional refund',
    approved: 'Additional refund approved by the pension office',
    prior: 'Awarded before',
    total: 'Revised total',
    additional: 'Additional refund amount',
    paidBefore:
      'Your earlier refund was paid out separately. This payout covers the additional amount only.',
  },
};

/** An account with more than one refund case. Chrome. */
export const CASES_COPY = {
  title: 'Which refund would you like to see?',
  lead: 'Your account has more than one refund. Each has its own decision and payout.',
  refundOf: (name: string) => `Refund of ${name}`,
  received: (date: string) => `Received ${date}`,
  checking: 'We are checking the figures',
  open: 'Open',
  asked: 'We asked you for something',
  companyPension: 'Payout of your company pension',
};

/** A second payout is open: which one it is. */
export const OTHER_PAYOUT_COPY = {
  gpr: 'A second payout is open in your account: your German pension refund.',
  company_pension:
    'A second payout is open in your account: your company pension.',
};

/** Payouts of the case (Figma G14); labels other than the spec's are chrome. */
export const HISTORY_COPY = {
  title: 'Refund history',
  initial: 'Initial refund',
  additional: 'Additional refund',
  decision: (date: string) => `Decision ${date}`,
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
  /** A known delay replaces the usual estimate; CompanyPension has none. */
  when: (gated: boolean, delay: string | null) =>
    [
      'Once you’ve signed your payment instruction, we’ll prepare your payout.',
      delay ??
        (gated
          ? 'Please allow around 10 working days for this process.'
          : null),
      'We’ll email you as soon as your transfer is on its way.',
    ]
      .filter(Boolean)
      .join(' '),
  cta: 'Continue to payout options',
  ctaSepa: 'Check bank details',
  back: 'Back',
  /** Chrome: staff check the figures first. */
  heldTitle: 'We’re checking your refund amounts',
  held: 'We’ll email you when you can continue. There’s nothing you need to do.',
};

/**
 * Spec v1.5, screen 3, with the addendum of 21 Dec 2026 for managed
 * conversion — verbatim, except the labels marked as chrome.
 */
export const METHOD_COPY = {
  title: 'How would you like to receive your refund?',
  available: (x: string) => ['You have ', x, ' available for payout.'] as const,
  change: 'Change',
  cta: 'Check bank details',
  back: 'Back',
  managed: {
    title: (currency: string) => `Receive my refund in ${currency}`,
    amount: 'Amount for conversion',
    cost: (percent: string, eur: string) =>
      `SummitFX arranges the conversion and transfer through TransferMate. The conversion cost of ${percent} (${eur}) is included in the exchange rate.`,
    estimate: 'Estimated payout',
    rate: 'Estimated rate',
    basis: (date: string) =>
      `Based on the ECB reference rate for ${date}. The final amount depends on the exchange rate when your euros are converted. Your payment summary will show the amount sent and the rate used.`,
    noEstimate: (code: string) =>
      `We can’t show an estimated amount in ${code}. The final amount depends on the exchange rate when your euros are converted. Your payment summary will show the amount sent and the rate used.`,
    compare:
      'This can be more cost-effective than receiving an international transfer in euros and having your bank convert it.',
    howTitle: 'How is the exchange rate calculated?',
    how: (date: string) =>
      `Your estimate uses the reference rate from the European Central Bank on ${date}, adjusted for the conversion cost. The percentage depends on the full euro amount available for payout.`,
    /** Chrome: the same explanation without a rate to show. */
    howNoRate:
      'The exchange rate is set when your euros are converted and includes the conversion cost. The percentage depends on the full euro amount available for payout.',
    reference: 'Reference rate',
    afterCost: 'Estimated rate after conversion cost',
    tiers: [
      ['Below €15,000', '1.5%'],
      ['€15,000 through €25,000 inclusive', '1.0%'],
      ['Above €25,000', '0.7%'],
    ],
    included: 'The cost is included in the estimate. We don’t deduct it again.',
    /** Chrome. */
    includedNoRate:
      'The cost is included in the exchange rate. We don’t deduct it again.',
    founders:
      'Germany Pension Refund’s founders are also minority shareholders in SummitFX.',
  },
  swift: {
    title: 'Let my bank handle the conversion',
    text: 'Vividius sends euros directly to your bank by international transfer (SWIFT). Your bank applies its exchange rate if it converts the funds.',
    charges:
      'Sending, intermediary and receiving bank charges, exchange rates and taxes may reduce the amount you receive. We can’t confirm the final amount in advance.',
    chargeTitle: 'What could my bank charge?',
    charge:
      'Even if receiving a transfer is free, your bank may include a conversion margin in its rate. Ask your bank for its EUR buying rate and incoming transfer charges.',
    titleEur: 'Send euros to my bank account',
    textEur:
      'Vividius sends euros directly to your bank by international transfer (SWIFT). Bank charges may reduce the amount you receive.',
  },
  sepa: {
    title: 'Receive my refund in euros (SEPA)',
    payout: 'Payout',
    text: 'We’ll transfer euros to your own SEPA account. We charge no transfer fee. If you convert the money later, your provider’s rates and fees apply.',
  },
  tryAgain: 'Try again',
  checkTitle: 'We need to check your payout options',
  check: 'We’ll contact you if we need more information.',
  unsupported: (currency: string) =>
    `We can’t send ${currency} to this account. Please choose an available method or use a different account.`,
  /** Chrome. */
  loadFailed: 'Your payout options could not be loaded.',
};

/** Screen 3 without a usable destination. */
export const DESTINATION_COPY = {
  title: 'Where is your bank account?',
  /** Chrome (Figma G07). */
  lead: 'Tell us where your bank is and which currency you’d like. We’ll show the payout options available for that account.',
  country: 'Bank country',
  currency: 'Preferred payout currency',
  cta: 'Show payout options',
  /** Chrome. */
  countryError: 'Choose the country of your bank',
  currencyError: 'Choose a currency from the list',
  placeholder: 'Start typing…',
};

/** Spec v1.5, screen 3a — verbatim, except the labels marked as chrome. */
export const BANK_COPY = {
  changeMethod: 'Change method',
  edit: 'Edit',
  change: 'Change bank account',
  toOptions: 'Back to payout options',
  back: 'Back',
  cta: 'Review payout',
  /** Chrome. */
  saving: 'Saving…',
  saveFailed: 'Your bank details could not be saved.',
  country: 'Bank country',
  holder: 'Account holder',
  bank: 'Bank name',
  managed: {
    via: 'SummitFX via TransferMate',
    title: 'Check your bank details',
    lead: (currency: string) =>
      `TransferMate will send ${currency} to this account. Check the details before you continue.`,
    card: 'Your bank details',
    estimate: 'Estimated payout',
    included: (percent: string, eur: string) =>
      `Includes the ${percent} conversion cost (${eur}). The rate is set at conversion.`,
    /** Chrome: no estimate to include it in. */
    inRate: (percent: string, eur: string) =>
      `The conversion cost of ${percent} (${eur}) is included in the exchange rate.`,
  },
  swift: {
    via: 'SWIFT in euros',
    title: 'Bank details for a SWIFT transfer',
    lead: 'Use the bank address and SWIFT/BIC shown in your bank’s instructions for incoming euro transfers.',
    card: 'Your bank details',
    available: 'Amount available',
    confirm: (eurAccount: boolean) =>
      'I confirm that my account can receive international transfers in euros. ' +
      (eurAccount
        ? 'I understand that bank charges may apply.'
        : 'I understand that my bank and intermediary banks may apply their own exchange rates and charges.'),
  },
  sepa: {
    title: 'Receive your refund in euros',
    lead: (x: string) =>
      `We’ll transfer ${x} to your own SEPA account. We charge no transfer fee.`,
    payout: 'Payout by SEPA',
    card: 'Your SEPA account',
    enter: 'Enter your own IBAN for an account that accepts euros by SEPA.',
  },
  reviewTitle: 'We’re checking your bank details',
  review:
    'We’ll let you know when you can continue. If you didn’t make this change, please contact us immediately.',
  contact: 'Contact us',
};

/** Spec v1.5, screen 4 — verbatim, except the labels marked as chrome. */
export const SIGN_COPY = {
  title: 'Review and authorise your payout',
  lead: 'Check the amount, payout method and recipient account before signing.',
  card: 'Your payout',
  edit: 'Edit payout',
  splitTitle: 'Show how the fee is split',
  forConversion: 'Amount for conversion',
  method: 'Method',
  costInRate: 'Cost included in rate',
  rate: 'Estimated rate',
  estimate: 'Estimated payout',
  source: (date: string) => `European Central Bank reference rate · ${date}`,
  managedMethod: (currency: string) =>
    `SummitFX via TransferMate · ${currency}`,
  managedNote:
    'The final amount depends on the rate when your euros are converted.',
  swiftMethod: 'International transfer (SWIFT)',
  sent: 'Amount sent in euros',
  bank: 'Bank',
  bankAddress: 'Bank address',
  bic: 'SWIFT/BIC',
  swiftNote: 'The banks involved may deduct charges.',
  swiftNoteConversion: 'Any conversion uses your bank’s exchange rate.',
  sepaMethod: 'SEPA transfer',
  iban: 'IBAN',
  sepaNote: 'We charge no transfer fee.',
  twoTransfers: (x: string) =>
    `Your refund will be sent in two transfers. Together they total ${x}.`,
  docTitle: 'Payment instruction',
  docNote:
    'The German version is authoritative. The English translation follows in the same document.',
  open: 'Open full document',
  download: 'Download PDF',
  draw: 'Draw your signature',
  clear: 'Clear',
  /** Chrome. */
  padHint: 'Sign here with your finger or mouse',
  confirm:
    'I have reviewed the payment instruction and confirm the amounts, selected payout method and recipient account.',
  confirmManaged:
    ' I understand that the conversion cost is included in the exchange rate and that the final amount depends on the rate when my euros are converted.',
  later: 'You’ll be able to download the signed PDF from your account.',
  cta: 'Sign and authorise payout',
  submitting: 'Submitting…',
  help: 'Help with signing',
  back: 'Back',
  checking:
    'We’re checking whether your instruction was saved. Please wait before trying again.',
  tryAgain: 'Try again',
  /** Chrome. */
  notSaved: 'Your instruction was not saved.',
  changedTitle: 'Your payment instruction has changed',
  changed: 'Please review it and sign again.',
  drawFirst: 'Please draw your signature.',
  confirmFirst:
    'Please confirm that you have reviewed the payment instruction.',
  notReadyTitle: 'You can’t sign yet',
  notReady: (reasons: string) =>
    `We’re still preparing your payment instruction: ${reasons}.`,
  /** Chrome: staff paused signing for everyone. */
  pausedTitle: 'Signing is paused for now',
  paused:
    'We’re finishing our checks of the payment instruction. Your refund and the details you’ve entered are saved, and there’s nothing you need to do right now.',
  pdfFailed: 'The document could not be opened.',
};

export const EUR = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const eur = (n: number) => `€${EUR.format(n)}`;

/** "₹374,030.48", with the decimals the currency uses. */
export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
  }).format(amount);
}

/** "€1 = 97.5150 INR" */
export function rateText(rate: number, currency: string): string {
  return `€1 = ${new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(rate)} ${currency}`;
}

/** The estimate to show, or null when there is none. */
export function illustrationOf(q: PayoutQuote | null) {
  return q &&
    q.estimate !== null &&
    q.clientRate !== null &&
    q.referenceRate !== null &&
    q.rateDate !== null
    ? {
        estimate: q.estimate,
        clientRate: q.clientRate,
        referenceRate: q.referenceRate,
        rateDate: q.rateDate,
      }
    : null;
}

/** "1.5%" / "1.0%" / "0.7%" */
export const tierText = (q: Pick<PayoutQuote, 'tier'>) =>
  `${(q.tier * 100).toFixed(1)}%`;

/** After a transfer that came back short; null when nothing is missing. */
export function notReturnedText(t: {
  amountEur: number;
  notReturnedEur?: number;
}): string | null {
  const missing = t.notReturnedEur ?? 0;
  if (!(missing > 0)) return null;
  return `Your payout is ${eur(t.amountEur)} instead of ${eur(t.amountEur + missing)}: an earlier transfer came back, and ${eur(missing)} of it did not come back with it (for example because of bank charges).`;
}
