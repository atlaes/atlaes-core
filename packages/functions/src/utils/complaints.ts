/**
 * Complaints to the pension office about the delay (launch task 69). Pure.
 * The same lists are in apps/admin/lib/complaint-rules.ts.
 */

import { addDaysIso, type IsoDate } from '../services/payout-flow/deadlines';

/** `none`: a manager decided that no complaint is sent, and why. */
export const COMPLAINT_DECISIONS = ['file', 'none'] as const;
export type ComplaintDecision = (typeof COMPLAINT_DECISIONS)[number];

/** `decided`: not sent (yet). `withdrawn`: taken back, or by mistake. */
export type ComplaintStatus = 'decided' | 'sent' | 'withdrawn';

export const COMPLAINT_CHANNELS = ['portal', 'written'] as const;
export type ComplaintChannel = (typeof COMPLAINT_CHANNELS)[number];

/**
 * What proves that it was sent. Not on the list, and never a proof: the
 * copy e-mailed to the law firm, a draft, an approval or an internal note.
 */
export const PROOF_KINDS = [
  'portal_confirmation',
  'delivery_receipt',
  'fax_report',
] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

export const PROOF_OF_CHANNEL: Record<ComplaintChannel, readonly ProofKind[]> =
  {
    portal: ['portal_confirmation'],
    written: ['delivery_receipt', 'fax_report'],
  };

/** The complaint call: `days` calendar days after sending, never past. */
export function complaintCallDue(
  sentOn: IsoDate,
  days: number,
  today: IsoDate
): IsoDate {
  const due = addDaysIso(sentOn, days);
  return due < today ? today : due;
}

const NUMBERS =
  'one two three four five six seven eight nine ten eleven twelve'.split(' ');
/** "six months", for the text to the client. */
export const waitInWords = (months: number): string =>
  months < 1
    ? 'less than a month'
    : `${NUMBERS[months - 1] ?? months} month${months === 1 ? '' : 's'}`;
