/**
 * The panel for a payment that came back, apart from React. Tested in
 * packages/functions/src/utils/returned-payment-rules.test.ts, so import
 * types only.
 */
import type {
  PaymentReturn,
  ReturnCheckInput,
  ReturnedPaymentView,
} from './returned-payments-api';

export type ReturnStep = 'none' | 'record' | 'check' | 'decide';

/** The one step the panel offers; the server checks it again. */
export function returnStep(v: ReturnedPaymentView): ReturnStep {
  if (!v.open) return v.returnable.length ? 'record' : 'none';
  return v.open.checkedAt && v.open.location !== 'unknown' ? 'decide' : 'check';
}

/** ATLAES's money has to be with the law firm first. */
export const needsCover = (r: PaymentReturn): boolean =>
  r.atlaesError && r.location === 'law_firm' && (r.chargesEur ?? 0) > 0;

const eur = (n: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }).format(
    n
  );

/** What the manager's authority does, in one or two sentences. */
export function retryText(v: ReturnedPaymentView): string {
  const r = v.open;
  if (!r || v.proposedEur === null) return '';
  if (r.location === 'summitfx')
    return 'SummitFX may send the payment again. The platform works out no new amount and no exchange loss: agree it with SummitFX and record the new payment once SummitFX confirms it.';
  const lost = r.chargesEur ?? 0;
  const signed =
    v.signedEur === null
      ? ''
      : v.signedEur === v.proposedEur
        ? ` The client signed for ${eur(v.signedEur)}.`
        : ` The client signed for ${eur(v.signedEur)} before the payment came back.`;
  const start = `${eur(v.proposedEur)} goes back into the law firm’s queue. The law firm sends it; the platform never does.${signed}`;
  if (!lost) return start;
  return r.atlaesError
    ? `${start} ATLAES covers the missing ${eur(lost)}, so the client gets the full amount.`
    : `${start} ${eur(r.sentEur)} was sent and ${eur(r.sentEur - lost)} came back. The missing ${eur(lost)} is not paid again; the client sees this in the account.`;
}

export interface CheckForm {
  location: '' | ReturnCheckInput['location'];
  amount: string;
  currency: string;
  returnedOn: string;
  evidence: string;
  atlaesError: boolean;
}

/** The form as the server takes it; null while something is missing. */
export function checkInput(f: CheckForm): ReturnCheckInput | null {
  if (!f.location || f.evidence.trim().length < 5) return null;
  const amount = Number(f.amount);
  if (f.location === 'unknown')
    return {
      location: 'unknown',
      returnedAmount: null,
      returnedCurrency: null,
      returnedOn: null,
      evidence: f.evidence.trim(),
      atlaesError: f.atlaesError,
    };
  if (!f.amount || !(amount > 0)) return null;
  const currency =
    f.location === 'law_firm' ? 'EUR' : f.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  return {
    location: f.location,
    returnedAmount: amount,
    returnedCurrency: currency,
    returnedOn: f.returnedOn || null,
    evidence: f.evidence.trim(),
    atlaesError: f.atlaesError,
  };
}

export const RETURN_OUTCOME_TEXT: Record<
  NonNullable<PaymentReturn['outcome']>,
  string
> = {
  retry: 'sent again after a manager’s authority',
  not_sent: 'it had never left',
  mistake: 'it had not come back',
  sent_again: 'the law firm had already sent it again',
  cancelled: 'the payout was taken off this case',
  to_sender: 'the money went back to the sender, who had paid twice',
};
