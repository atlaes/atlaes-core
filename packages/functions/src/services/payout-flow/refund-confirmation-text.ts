/**
 * "Vividius Confirmation of Pension Refund and Transfer of Funds" (launch
 * handover ch. 08): what the document may say. Pure. One template for GPR
 * and CompanyPension; where the money came from and how it left are chosen
 * independently.
 *
 * DRAFT wording: no document is written before a manager has recorded the
 * law firm's approval of this version (Settings, "refund_confirmation").
 * No signature, no tax statement and no word that the money arrived. A
 * figure that is missing or does not add up stops the document; it is never
 * filled with zero.
 */

import { LAW_FIRM } from '../bav-letters/constants';
import { longDate, money } from './summary';
import type { IsoDate } from './deadlines';

export { REFUND_CONFIRMATION_VERSION } from './refund-confirmation-version';
export const REFUND_CONFIRMATION_TITLE =
  'Vividius Confirmation of Pension Refund and Transfer of Funds';

export interface ConfirmationInput {
  origin:
    | { kind: 'statutory'; office: string | null }
    /** The payer and its own word for the payment, as staff verified them. */
    | { kind: 'company'; payer: string | null; nature: string | null };
  /** Who made the payment to the client: only the law firm's own counts. */
  paidBy: 'law_firm' | 'provider';
  customer: string;
  /** Account holder on the signed instruction; may be a third party. */
  recipient: string | null;
  grossEur: number | null;
  receivedOn: IsoDate | null;
  deductions: { label: string; amount: number | null }[];
  netEur: number | null;
  transfer:
    | { kind: 'direct'; parts: { amount: number; on: IsoDate | null }[] }
    | { kind: 'conversion'; released: number | null; on: IsoDate | null };
}

/** What a version states; compared to notice a correction. */
export interface ConfirmationFacts extends Record<string, unknown> {
  rows: [string, string][];
  paragraphs: string[];
}

const cents = (n: number) => Math.round(n * 100);
const amount = (n: number | null): n is number =>
  n !== null && Number.isFinite(n) && n > 0;

/** Why the document cannot be written; empty when it can. */
export function confirmationProblems(c: ConfirmationInput): string[] {
  const out: string[] = [];
  if (c.paidBy !== 'law_firm')
    out.push('The provider paid the client directly, not the law firm.');
  if (!c.customer.trim()) out.push('The client’s name is missing.');
  if (!c.recipient?.trim())
    out.push('The account holder on the signed instruction is missing.');
  if (c.origin.kind === 'company') {
    if (!c.origin.payer?.trim()) out.push('The payer is missing.');
    if (!c.origin.nature?.trim())
      out.push('The nature of the payment is missing.');
  }
  if (!amount(c.grossEur)) out.push('The amount received is missing.');
  if (!c.receivedOn) out.push('The day the money was received is missing.');
  if (!amount(c.netEur)) out.push('The amount for the client is missing.');
  if (c.deductions.some((d) => !amount(d.amount)))
    out.push('An amount among the fees and deductions is missing.');
  if (out.length) return out;
  const less = c.deductions.reduce((s, d) => s + cents(d.amount!), 0);
  if (cents(c.grossEur!) - less !== cents(c.netEur!))
    out.push(
      'Amount received, fees and deductions do not add up to the amount for the client.'
    );
  const t = c.transfer;
  if (t.kind === 'direct') {
    if (!t.parts.length || t.parts.some((p) => !p.on || !amount(p.amount)))
      out.push('A transfer to the client has no amount or date.');
    else if (
      t.parts.reduce((s, p) => s + cents(p.amount), 0) !== cents(c.netEur!)
    )
      out.push('The transfers do not add up to the amount for the client.');
  } else if (!t.on || !amount(t.released))
    out.push('The release for conversion has no amount or date.');
  else if (cents(t.released) !== cents(c.netEur!))
    out.push('The amount released differs from the amount for the client.');
  return out;
}

const payerOf = (o: ConfirmationInput['origin']): string =>
  o.kind === 'company'
    ? o.payer!.trim()
    : o.office && /deutsche rentenversicherung/i.test(o.office)
      ? o.office.trim()
      : 'Deutsche Rentenversicherung';

/** Rows and paragraphs. Only for input without problems. */
export function confirmationFacts(c: ConfirmationInput): ConfirmationFacts {
  const problems = confirmationProblems(c);
  if (problems.length) throw new Error(problems.join(' '));
  const payer = payerOf(c.origin);
  const nature =
    c.origin.kind === 'company'
      ? c.origin.nature!.trim()
      : 'Refund of statutory pension contributions';
  const eur = (n: number) => money(n, 'EUR');
  const other =
    c.recipient!.trim().toLowerCase() !== c.customer.trim().toLowerCase();
  const t = c.transfer;
  const account = other
    ? `the account of ${c.recipient!.trim()}, designated in the payment instruction signed by ${c.customer.trim()}`
    : `the account designated in the payment instruction signed by ${c.customer.trim()}`;
  const sent =
    t.kind === 'conversion'
      ? [
          `${LAW_FIRM.name} released ${eur(t.released!)} for conversion on ${longDate(t.on!)}, for payment to ${account}.`,
          'The amount and the currency sent onward are stated in the Exchange & Payment Summary.',
        ]
      : t.parts.length > 1
        ? [
            `${LAW_FIRM.name} sent ${eur(c.netEur!)} in ${t.parts.length} transfers to ${account}. The last transfer was sent on ${longDate(
              t.parts
                .map((p) => p.on!)
                .sort()
                .at(-1)!
            )}.`,
          ]
        : [
            `${LAW_FIRM.name} sent ${eur(c.netEur!)} on ${longDate(t.parts[0].on!)} to ${account}.`,
          ];
  return {
    rows: [
      ['Client', c.customer.trim()],
      ['Payer', payer],
      ['Payment', nature],
      ['Received on', longDate(c.receivedOn!)],
      ['Amount received', eur(c.grossEur!)],
      ...c.deductions.map((d): [string, string] => [
        d.label,
        `– ${eur(d.amount!)}`,
      ]),
      ['Net amount', eur(c.netEur!)],
      ...(t.kind === 'conversion'
        ? ([['Released for conversion', longDate(t.on!)]] as [string, string][])
        : t.parts.map((p, i): [string, string] => [
            t.parts.length > 1 ? `Transfer ${i + 1}` : 'Transfer',
            `${eur(p.amount)} on ${longDate(p.on!)}`,
          ])),
      ['Account holder', c.recipient!.trim()],
    ],
    paragraphs: [
      c.origin.kind === 'statutory'
        ? `${LAW_FIRM.name} received ${eur(c.grossEur!)} from ${payer} for ${c.customer.trim()}. The payment is the refund of statutory pension contributions.`
        : `${LAW_FIRM.name} received ${eur(c.grossEur!)} from ${payer} for ${c.customer.trim()}. The payer describes the payment as: ${nature}.`,
      ...sent,
      'This document records what was received and transferred. It does not confirm that the money has arrived in the recipient’s account.',
    ],
  };
}
