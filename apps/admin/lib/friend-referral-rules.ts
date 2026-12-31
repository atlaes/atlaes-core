/**
 * What the friend referral screens say and allow. The server decides
 * (services/friend-referrals). Tested in packages/functions/src/utils/
 * friend-referral-screen.test.ts, so no imports.
 */

export type RewardStatus = 'review' | 'held' | 'approved' | 'declined';
export type HoldReason =
  | 'partner'
  | 'same_person'
  | 'same_account'
  | 'two_referrers'
  | 'order_unclear'
  | 'order_day'
  | 'conflict'
  | 'refund_gone';

export const HOLD_TEXT: Record<HoldReason, string> = {
  partner: 'A partner is in the records of this client',
  same_person: 'Referrer and friend could be the same person',
  same_account: 'Referrer and friend use the same bank account',
  two_referrers:
    'More than one client introduced this person. Ask them who it was',
  order_unclear: 'It is not clear who introduced the client first',
  order_day:
    'The introduction is from the day of the order, without a time. Check that it came first',
  conflict: 'Somebody of the team reported a conflict',
  refund_gone:
    'The refund was cancelled, withdrawn or paid back, or it is below the minimum. The reward cannot be approved like this',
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

type Facts = {
  status: RewardStatus;
  settled: unknown;
  /** Set while an earlier transfer can still be recorded. */
  late?: { goneOn: string } | null;
  recovery?: { state: 'open' | 'get_back' | 'keep' } | null;
};

export const RECOVERY_TEXT = {
  open: 'Not decided yet',
  get_back: 'The referrer pays it back',
  keep: 'The referrer keeps it',
} as const;

export function rewardState(r: Facts): {
  text: string;
  tone: 'wait' | 'bad' | 'good' | 'info' | 'neutral';
} {
  if (r.recovery?.state === 'open')
    return { text: 'Paid, but the refund is gone: decide', tone: 'bad' };
  if (r.status === 'held') return { text: 'Held', tone: 'bad' };
  if (r.status === 'review') return { text: 'Waiting for you', tone: 'wait' };
  if (r.status === 'declined') return { text: 'Declined', tone: 'neutral' };
  return r.settled
    ? { text: 'Paid outside the platform', tone: 'good' }
    : { text: 'Approved, not paid yet', tone: 'info' };
}

export type RewardAction =
  | 'approve'
  | 'decline'
  | 'settle'
  | 'reopen'
  | 'late'
  | 'get_back'
  | 'keep';

export function rewardActions(r: Facts): RewardAction[] {
  if (r.recovery?.state === 'open') return ['get_back', 'keep'];
  const late: RewardAction[] = r.late ? ['late'] : [];
  if (r.status === 'review' || r.status === 'held')
    return ['approve', 'decline', ...late];
  if (r.status === 'declined') return ['reopen', ...late];
  return r.settled ? [] : ['settle', 'decline'];
}

/** Declining an approved reward takes the approval back. */
export const actionLabel = (
  action: RewardAction,
  status: RewardStatus
): string =>
  action === 'decline' && status === 'approved'
    ? 'Take the approval back'
    : {
        approve: 'Approve',
        decline: 'Decline',
        settle: 'Record as paid',
        reopen: 'Open again',
        late: 'It was paid before the cancellation',
        get_back: 'Get the reward back',
        keep: 'Leave it with the referrer',
      }[action];

/** Null: the list is complete. */
export const cutText = (shown: number, total: number): string | null =>
  total > shown
    ? `Only the newest ${shown} of ${total} rewards are shown here.`
    : null;

/** The transfer is not from before the cancellation: say that it was made. */
export const needsConfirmation = (
  late: { goneOn: string } | null | undefined,
  day: string
): boolean => !!late && !!day && day >= late.goneOn;

/** Null: the form can be sent. */
export function missingFor(
  action: RewardAction,
  reward: {
    holdReasons: HoldReason[];
    late?: { goneOn: string; approvedOn?: string | null } | null;
  },
  form: {
    note: string;
    partnerNotPaid: boolean;
    day: string;
    madeAnyway?: string;
  }
): string | null {
  if (action === 'settle') return form.day ? null : 'Enter the day.';
  if (action === 'late' && !form.day) return 'Enter the day.';
  if (action === 'late' && form.day < (reward.late?.approvedOn ?? ''))
    return 'The day is before the approval of the reward.';
  const needsNote = action !== 'approve' || reward.holdReasons.length > 0;
  if (needsNote && form.note.trim().length < 3) return 'Write the reason.';
  if (
    action === 'late' &&
    needsConfirmation(reward.late, form.day) &&
    (form.madeAnyway ?? '').trim().length < 3
  )
    return 'Confirm in words that it was made anyway.';
  if (
    action === 'approve' &&
    reward.holdReasons.includes('partner') &&
    !form.partnerNotPaid
  )
    return 'Confirm that no partner is paid for this person.';
  return null;
}
