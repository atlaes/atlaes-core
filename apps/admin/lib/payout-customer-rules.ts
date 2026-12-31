/**
 * Rules of the "Create payout customer" form and the terms check of a first
 * credit (task 110). Pure; tested in
 * packages/functions/src/utils/payout-customer-rules.test.ts. The server
 * decides the same again.
 */

export type CustomerSource = { letterId: string } | { lineId: string };

export interface CustomerForm {
  firstName: string;
  lastName: string;
  email: string;
  vsnr: string;
  az: string;
  mandateRef: string;
  /** The payout goes to a survivor; the insured person is somebody else. */
  survivor: boolean;
  insuredFirstName: string;
  insuredLastName: string;
  line1: string;
  line2: string;
  postalCode: string;
  city: string;
  country: string;
  billingConfirmed: boolean;
  submissionDate: string;
  submissionUnknown: boolean;
  citizenship: string;
  citizenshipUnknown: boolean;
  residence: string;
  residenceUnknown: boolean;
}

export const EMPTY_CUSTOMER: CustomerForm = {
  firstName: '',
  lastName: '',
  email: '',
  vsnr: '',
  az: '',
  mandateRef: '',
  survivor: false,
  insuredFirstName: '',
  insuredLastName: '',
  line1: '',
  line2: '',
  postalCode: '',
  city: '',
  country: '',
  billingConfirmed: false,
  submissionDate: '',
  submissionUnknown: false,
  citizenship: '',
  citizenshipUnknown: false,
  residence: '',
  residenceUnknown: false,
};

/** "Last, First" or "First Middle Last"; staff check it. */
export function splitName(name: string | null): {
  firstName: string;
  lastName: string;
} {
  const text = (name ?? '').trim().replace(/\s+/g, ' ');
  const comma = text.indexOf(',');
  if (comma > 0)
    return {
      firstName: text.slice(comma + 1).trim(),
      lastName: text.slice(0, comma).trim(),
    };
  const space = text.lastIndexOf(' ');
  return space < 0
    ? { firstName: '', lastName: text }
    : { firstName: text.slice(0, space), lastName: text.slice(space + 1) };
}

const orNull = (v: string) => v.trim() || null;

/** What the records are searched with; null while a name is missing. */
export function personBody(f: CustomerForm) {
  if (!f.firstName.trim() || !f.lastName.trim()) return null;
  if (f.survivor && (!f.insuredFirstName.trim() || !f.insuredLastName.trim()))
    return null;
  return {
    firstName: f.firstName.trim(),
    lastName: f.lastName.trim(),
    // Half an address is no reason to refuse the search.
    email: isEmail(f.email) ? f.email.trim() : null,
    vsnr: orNull(f.vsnr),
    az: orNull(f.az),
    mandateRef: orNull(f.mandateRef),
    insured: f.survivor
      ? {
          firstName: f.insuredFirstName.trim(),
          lastName: f.insuredLastName.trim(),
        }
      : null,
  };
}
export type PersonBody = NonNullable<ReturnType<typeof personBody>>;

/** Another person, number or address: the records are searched again. */
export const searchKey = (f: CustomerForm) =>
  JSON.stringify(personBody(f))?.toLowerCase() ?? '';

const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** What is still missing, in the order of the form. */
export function customerProblems(f: CustomerForm): string[] {
  const out: string[] = [];
  const need = (ok: unknown, text: string) => {
    if (!ok) out.push(text);
  };
  need(f.firstName.trim() && f.lastName.trim(), 'first and last name');
  need(
    !f.survivor || (f.insuredFirstName.trim() && f.insuredLastName.trim()),
    'the name of the insured person'
  );
  need(isEmail(f.email), 'an e-mail address');
  need(
    f.line1.trim().length >= 3 &&
      f.postalCode.trim() &&
      f.city.trim() &&
      f.country.trim(),
    'the full address for the invoice'
  );
  need(f.billingConfirmed, 'the confirmation of the invoice name and address');
  need(
    f.submissionDate || f.submissionUnknown,
    'the date of the first application, or "not known"'
  );
  need(
    f.citizenship.trim() || f.citizenshipUnknown,
    'the citizenship, or "not known"'
  );
  need(
    f.residence.trim() || f.residenceUnknown,
    'the country of residence, or "not known"'
  );
  return out;
}

export interface CustomerMatch {
  claimId: string;
  name: string;
  email: string | null;
  status: string;
  payoutOnly: boolean;
  lawFirmRef: string | null;
  vsnr: string | null;
  reasons: string[];
  strong: boolean;
  hold: string | null;
  payouts: {
    status: string;
    amountEur: number;
    valueDate: string;
    feeEur: number;
    invoiceNumber: string | null;
  }[];
}

export interface FoundRecords {
  matches: CustomerMatch[];
  oldProcess: string[];
  outside: { reference: string; responsible: string }[];
}

const REASONS: Record<string, string> = {
  insurance_number: 'same insurance number',
  case_number: 'same Aktenzeichen',
  mandate_reference: 'same mandate reference',
  name: 'same name',
  email: 'same e-mail address',
};
export const matchReasons = (m: CustomerMatch) =>
  m.reasons.map((r) => REASONS[r] ?? r).join(', ');

/**
 * What stands between the records found and a new one: nothing, a reason,
 * a manager, or it is not possible.
 */
export function matchGate(
  found: FoundRecords,
  maySplit: boolean
): 'free' | 'reason' | 'manager' | 'outside' {
  if (found.outside.length) return 'outside';
  if (!found.matches.length) return 'free';
  return found.matches.some((m) => m.strong) && !maySplit
    ? 'manager'
    : 'reason';
}

export interface AccountInUse {
  userId: string;
  name: string | null;
  createdAt: string;
}

export function customerBody(
  f: CustomerForm,
  source: CustomerSource,
  found: FoundRecords,
  matchReason: string,
  account: { userId: string; reason: string } | null
) {
  const person = personBody(f);
  if (!person || customerProblems(f).length) return null;
  return {
    ...person,
    email: f.email.trim(),
    source,
    address: {
      line1: f.line1.trim(),
      line2: orNull(f.line2),
      postalCode: f.postalCode.trim(),
      city: f.city.trim(),
      country: f.country.trim(),
    },
    billingConfirmed: true as const,
    originalSubmissionDate: f.submissionUnknown ? null : f.submissionDate,
    citizenship: f.citizenshipUnknown ? null : f.citizenship.trim(),
    residence: f.residenceUnknown ? null : f.residence.trim(),
    seen: found.matches.map((m) => m.claimId),
    matchReason: found.matches.length ? orNull(matchReason) : null,
    account: account && {
      userId: account.userId,
      reason: account.reason.trim(),
    },
  };
}
export type CustomerBody = NonNullable<ReturnType<typeof customerBody>>;

// --- terms of the first credit ---------------------------------------------

export interface TermsForm {
  ratePercent: string;
  capEur: string;
  noAgreement: boolean;
  agreement: string;
  minimumFee: boolean;
  /** '' until answered: "nothing was charged" is an answer, not a default. */
  charged: '' | 'no' | 'yes';
  priorFee: string;
  priorDeregistration: boolean;
  priorNote: string;
  deregistration: boolean;
  deregistrationEvidence: string;
  exceptionReason: string;
  verified: boolean;
}

/** The standard figures are a start, never proof of what was agreed. */
export interface StandardTerms {
  ratePercent: number;
  capEur: number;
  /** The law firm's share of a first payout, taken from the fee. */
  lawFirmFeeEur: number;
  /** The deregistration service. */
  deregistrationEur: number;
}

export const emptyTerms = (s: StandardTerms): TermsForm => ({
  ratePercent: String(Math.round(s.ratePercent * 100) / 100),
  capEur: String(s.capEur),
  noAgreement: false,
  agreement: '',
  minimumFee: false,
  charged: '',
  priorFee: '',
  priorDeregistration: false,
  priorNote: '',
  deregistration: false,
  deregistrationEvidence: '',
  exceptionReason: '',
  verified: false,
});

/**
 * "1.234,56", "1234.56" and "2,500": the last separator is the decimal one
 * when one or two digits follow it. Null when it is not a figure.
 */
export function figure(text: string): number | null {
  const t = text.trim();
  if (!/^\d[\d.,]*$/.test(t)) return null;
  const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(t)!;
  if (!/^(\d+|\d{1,3}([.,]\d{3})+)$/.test(m[1]!)) return null;
  return Number(`${m[1]!.replace(/[.,]/g, '')}.${m[2] ?? '0'}`);
}

/** Why only a manager may book with these terms; empty: standard terms. */
export function termsExceptions(f: TermsForm, s: StandardTerms): string[] {
  const out: string[] = [];
  if (f.noAgreement) out.push('no agreement was found');
  if (f.minimumFee) out.push('the agreement names a minimum fee');
  const rate = figure(f.ratePercent);
  const cap = figure(f.capEur);
  if (rate !== null && Math.abs(rate - s.ratePercent) > 0.001)
    out.push('the rate is not the standard rate');
  if (cap !== null && Math.abs(cap - s.capEur) > 0.001)
    out.push('the cap is not the standard cap');
  return out;
}

const typed = (v: string) => v.trim().length >= 3;

export function termsProblems(f: TermsForm, s: StandardTerms): string[] {
  const out: string[] = [];
  const need = (ok: unknown, text: string) => {
    if (!ok) out.push(text);
  };
  const cap = figure(f.capEur);
  need(figure(f.ratePercent) !== null, 'the rate');
  need(cap !== null, 'the cap');
  need(f.noAgreement || typed(f.agreement), 'where the agreement is');
  need(f.charged, 'whether fees were charged before');
  if (f.charged === 'yes') {
    const prior = figure(f.priorFee);
    need(prior, 'the fee charged before');
    need(typed(f.priorNote), 'the invoice or payment that shows it');
    need(
      prior === null || cap === null || prior <= cap,
      'a fee charged before that is not above the cap'
    );
  }
  need(
    !f.deregistration || typed(f.deregistrationEvidence),
    'what shows that the EUR 50 service was agreed and not paid'
  );
  need(
    !(f.deregistration && f.charged === 'yes' && f.priorDeregistration),
    'one answer on the EUR 50 service: charged before, or still to charge'
  );
  need(
    !termsExceptions(f, s).length || typed(f.exceptionReason),
    'the manager’s decision and its reason'
  );
  need(f.verified, 'the confirmation that you checked the terms');
  return out;
}

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const money = (n: number) =>
  `EUR ${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface TermsPreview {
  received: number;
  /** Percentage fee of this payment, after the cap. */
  percentageFee: number;
  deregistration: number;
  clientReceives: number;
  /** Left of the cap for later payments. */
  capLeft: number;
  /** Agreed without a fee. */
  noFee: boolean;
  /** The firm is paid in the annual settlement. */
  smallRefund: boolean;
  /** The earlier invoice as typed, with the EUR 50 when it is ticked. */
  earlierInvoice: number | null;
  /** The refund an earlier fee of this size belongs to. */
  earlierRefund: number | null;
}

/**
 * What the figures mean for this payment, before anything is saved; null
 * while one is missing. The same arithmetic as the booking on the server.
 */
export function termsPreview(
  f: TermsForm,
  s: StandardTerms,
  received: number | null
): TermsPreview | null {
  const percent = figure(f.ratePercent);
  const cap = figure(f.capEur);
  const before = f.charged === 'yes';
  const prior = before ? figure(f.priorFee) : 0;
  if (!received || percent === null || cap === null || prior === null)
    return null;
  if (before && !prior) return null;
  const rate = Math.round(percent * 100) / 10_000;
  const left = Math.max(0, cents(cap - prior));
  const percentageFee = Math.min(cents(received * rate), left);
  const deregistration =
    f.deregistration && !(before && f.priorDeregistration)
      ? Math.min(s.deregistrationEur, cents(received - percentageFee))
      : 0;
  const noFee = rate === 0 || cap === 0;
  return {
    received,
    percentageFee,
    deregistration,
    clientReceives: cents(received - percentageFee - deregistration),
    capLeft: cents(left - percentageFee),
    noFee,
    smallRefund: !before && !noFee && percentageFee <= s.lawFirmFeeEur,
    earlierInvoice: before
      ? cents(prior + (f.priorDeregistration ? s.deregistrationEur : 0))
      : null,
    earlierRefund: before && rate > 0 ? cents(prior / rate) : null,
  };
}

/** Figures that are possible, but more often a slip than an agreement. */
export function termsWarnings(
  f: TermsForm,
  s: StandardTerms,
  received: number | null
): string[] {
  const out: string[] = [];
  const percent = figure(f.ratePercent);
  const cap = figure(f.capEur);
  if (percent !== null && percent > 0 && percent < 1)
    out.push(
      `The rate is below 1%. Enter percent: ${cents(s.ratePercent)}, not ${cents(s.ratePercent) / 100}.`
    );
  if (percent !== null && percent > 15)
    out.push('The rate is above 15%. Check it in the agreement.');
  if (cap !== null && cap > 0 && cap <= s.lawFirmFeeEur)
    out.push(
      `The cap is not above the law firm's share of ${money(s.lawFirmFeeEur)}. Check it in the agreement.`
    );
  if (f.charged === 'yes') {
    const prior = figure(f.priorFee);
    if (prior) {
      if (cap !== null && prior > cap)
        out.push(
          cents(prior - s.deregistrationEur) === cents(cap)
            ? `The earlier fee is exactly the cap plus ${money(s.deregistrationEur)}. Enter it without the ${money(s.deregistrationEur)} and tick the box below.`
            : 'The earlier fee is above the cap. One of the two figures is wrong.'
        );
      if (prior <= s.deregistrationEur)
        out.push(
          `The earlier fee is not above ${money(s.deregistrationEur)}. Was only the deregistration charged? Then no percentage fee was charged before.`
        );
      if (cap !== null && prior === cap)
        out.push(
          'The earlier fee used up the cap: no percentage fee is charged on this payment.'
        );
    }
  }
  const p = termsPreview(f, s, received);
  if (p?.noFee)
    out.push(
      'No percentage fee is charged with these terms. The case is not part of the annual settlement of small refunds.'
    );
  if (p?.smallRefund)
    out.push(
      `The fee is not above the law firm's share of ${money(s.lawFirmFeeEur)}: a small refund, settled with the firm once a year.`
    );
  return out;
}

export function termsBody(f: TermsForm, s: StandardTerms) {
  if (termsProblems(f, s).length) return null;
  return {
    ratePercent: figure(f.ratePercent)!,
    capEur: figure(f.capEur)!,
    agreement: f.noAgreement ? null : f.agreement.trim(),
    minimumFee: f.minimumFee,
    prior:
      f.charged === 'yes'
        ? {
            feeEur: figure(f.priorFee)!,
            deregistration: f.priorDeregistration,
            note: f.priorNote.trim(),
          }
        : null,
    deregistration: f.deregistration ? f.deregistrationEvidence.trim() : null,
    exceptionReason: termsExceptions(f, s).length
      ? f.exceptionReason.trim()
      : null,
    verified: true as const,
  };
}
export type TermsBody = NonNullable<ReturnType<typeof termsBody>>;
