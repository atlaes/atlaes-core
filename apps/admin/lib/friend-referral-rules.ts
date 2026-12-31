/**
 * What the friend referral screens say and allow. The server decides
 * (services/friend-referrals). Tested in packages/functions/src/utils/
 * friend-referral-screen.test.ts, so no imports.
 */

export type RewardStatus = 'review' | 'held' | 'approved' | 'declined';
export type HoldReason =
  | 'partner'
  | 'same_person'
  | 'order_unclear'
  | 'conflict';

export const HOLD_TEXT: Record<HoldReason, string> = {
  partner: 'A partner is in the records of this client',
  same_person: 'Referrer and friend could be the same person',
  order_unclear: 'It is not clear who introduced the client first',
  conflict: 'Somebody of the team reported a conflict',
};

export const ENTRY_TEXT: Record<string, string> = {
  reminder: 'with a reminder request',
  review: 'with a request for a free review',
  signup: 'when signing up',
  account: 'in the account',
  staff: 'entered by staff',
};

export const ORDER_TEXT = {
  partner_first: 'before the friend',
  friend_first: 'after the friend',
  unclear: 'not clear who came first',
} as const;

export const BANK_TEXT = {
  missing:
    'Bank details are missing: the referrer has not chosen an account yet.',
  other:
    'The referrer wants another account. Ask them for it outside the platform.',
  changed:
    'The referrer signed another payment instruction since. They have to choose the account again.',
  chosen: 'Account the referrer chose',
} as const;

export const eur = (cents: number) =>
  `€${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;

type Facts = { status: RewardStatus; settled: unknown };

export function rewardState(r: Facts): {
  text: string;
  tone: 'wait' | 'bad' | 'good' | 'info' | 'neutral';
} {
  if (r.status === 'held') return { text: 'Held', tone: 'bad' };
  if (r.status === 'review') return { text: 'Waiting for you', tone: 'wait' };
  if (r.status === 'declined') return { text: 'Declined', tone: 'neutral' };
  return r.settled
    ? { text: 'Paid outside the platform', tone: 'good' }
    : { text: 'Approved, not paid yet', tone: 'info' };
}

export type RewardAction = 'approve' | 'decline' | 'settle' | 'reopen';

export function rewardActions(r: Facts): RewardAction[] {
  if (r.status === 'review' || r.status === 'held')
    return ['approve', 'decline'];
  if (r.status === 'declined') return ['reopen'];
  return r.settled ? [] : ['settle'];
}

/** Null: the form can be sent. */
export function missingFor(
  action: RewardAction,
  reward: { holdReasons: HoldReason[] },
  form: { note: string; partnerNotPaid: boolean; day: string }
): string | null {
  if (action === 'settle') return form.day ? null : 'Enter the day.';
  const needsNote = action !== 'approve' || reward.holdReasons.length > 0;
  if (needsNote && form.note.trim().length < 3) return 'Write the reason.';
  if (
    action === 'approve' &&
    reward.holdReasons.includes('partner') &&
    !form.partnerNotPaid
  )
    return 'Confirm that no partner is paid for this person.';
  return null;
}
