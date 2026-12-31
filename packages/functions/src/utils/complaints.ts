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

/**
 * How many days ahead the complaint call may be moved without a manager. The
 * client was told when we follow up, so the next promised update limits it too.
 */
export const COMPLAINT_CALL_MOVE_DAYS = 14;

/** The last day staff who do not decide on complaints may choose. */
export function lastCallDay(
  today: IsoDate,
  /** The client's next promised update; one that has passed limits nothing. */
  promised: IsoDate | null
): IsoDate {
  const days = addDaysIso(today, COMPLAINT_CALL_MOVE_DAYS);
  return promised && promised >= today && promised < days ? promised : days;
}

/** Why the call may not be planned for `to`; null: it may. */
export function callMoveProblem(move: {
  /** May decide on complaints: managers. */
  manager: boolean;
  today: IsoDate;
  /** The day it has now, or by the setting; null: a new step. */
  from: IsoDate | null;
  to: IsoDate;
  promised: IsoDate | null;
  reason: string | null | undefined;
}): { message: string; status: 400 | 403; code?: string } | null {
  const { today, promised, to, from } = move;
  const free = lastCallDay(today, promised);
  const last = from && from > free ? from : free;
  if (to <= last) return null;
  if (!move.manager)
    return {
      message: `The call after a complaint can be planned for ${last} at the latest. For a later day ask a manager.`,
      status: 403,
      code: 'manager_only',
    };
  return move.reason?.trim()
    ? null
    : {
        message: `Give the reason why this call is made after ${last}`,
        status: 400,
      };
}

const NUMBERS =
  'one two three four five six seven eight nine ten eleven twelve'.split(' ');
/** "six months", for the text to the client. */
export const waitInWords = (months: number): string =>
  months < 1
    ? 'less than a month'
    : `${NUMBERS[months - 1] ?? months} month${months === 1 ? '' : 's'}`;
