/**
 * Texts and rules of the page "Privacy requests" and its cards. Pure;
 * tested from packages/functions/src/utils/privacy-screen-rules.test.ts,
 * which also compares the labels with the server's lists.
 */
import type {
  BatchView,
  PeriodView,
  PrivacyRequestDetail,
  PrivacyRequestView,
  RetentionItem,
} from './privacy-api';

export const REQUEST_KINDS = {
  deletion: 'Deletion',
  access: 'Access to their data',
  correction: 'Correction',
  consent_withdrawal: 'Withdrawal of consent',
} as const;
export const REQUEST_STATUSES = {
  new: 'New',
  waiting_for_person: 'Waiting for the person',
  in_progress: 'In progress',
  completed: 'Completed',
} as const;
export const IDENTITY_STATUSES = {
  pending: 'Not checked',
  confirmed: 'Confirmed',
  not_needed: 'Not needed',
  failed: 'Could not be confirmed',
} as const;
export const REQUEST_CHANNELS = {
  email: 'E-mail',
  phone: 'Phone',
  letter: 'Letter',
  account: 'Client account',
  other: 'Other',
} as const;
export const REQUEST_OUTCOMES = {
  fulfilled: 'Done as asked',
  partly_fulfilled: 'Done in part, with exceptions',
  refused: 'Refused',
  withdrawn: 'Taken back by the person',
} as const;

export const HOLD_KINDS = {
  dispute: 'Dispute',
  payment: 'Active payment',
  tax: 'Tax',
  legal: 'Legal reason',
  other: 'Other reason',
} as const;
export const CLOSURE_KINDS = {
  incomplete: 'Contract ended with incomplete paperwork',
  withdrawal: 'Withdrawal: payments reversed, or shown that none were due',
  rejection_final: 'Rejection is final, or the objection was given up',
  discontinued: 'Discontinued for good',
  refund_paid: 'Refund: last payment to the client, supplements included',
} as const;
export const CLOCK_BASES = {
  last_contact: 'Last contact',
  last_sign_in: 'Last sign-in',
  recording_began: 'Sign-ins recorded since',
  closure_recorded: 'End of contract, recorded by a manager',
  last_payout: 'Last payment to the client',
  own_year: 'Year of the record',
  later_correspondence: 'Year of a later letter',
  missing: 'No date',
} as const;
/** Why something is left out of a run, or skipped by a later check. */
export const REASONS = {
  hold_dispute: 'Hold: dispute',
  hold_payment: 'Hold: active payment',
  hold_tax: 'Hold: tax',
  hold_legal: 'Hold: legal reason',
  hold_other: 'Hold: other reason',
  privacy_request: 'A privacy request is open',
  payout_hold: 'The payout is on hold',
  submission_hold: 'The claim is on hold',
  claim_open: 'The claim is still running',
  payment_open: 'A payment or a payment check is still open',
  objection_open: 'An objection against a rejection is open',
  rejection_open:
    'A rejection is not decided yet, or its objection deadline still runs',
  refiling_open: 'A second application is planned, prepared or not decided yet',
  return_open: 'A returned payment or a reported transfer is not settled',
  release_hold: 'A payout is stopped',
  correction_hold: 'The claim is stopped for a correction',
  complaint_open: 'A complaint to the pension office is open',
  withdrawal_open:
    'The client withdrew from the contract; its end is not recorded yet',
  client_request_open: 'A request to the client is not finished',
  staff_task_open: 'A staff task about it is open',
  letter_action_open: 'Something a letter asks for is not done yet',
  internal_review_open: 'An internal question is not answered',
  client_update_open: 'An update to the client is due and not sent yet',
  signature_waiting: 'A document is waiting for the signature of the client',
  letter_unmatched:
    'A letter that may belong to the claim is not assigned to a claim yet',
  clarification_open: 'A Kontenklärung with the pension office is not finished',
  child_raising_open: 'The forms about raising children are not finished',
  service_check_open: 'A check of another German pension is open',
  inactive_review_open: 'The review of the order without an answer is open',
  friend_reward_open:
    'A reward for a referred friend is not decided or not paid yet',
  partner_hold_open: 'It is not decided yet who introduced the client',
  enquiry_open: 'The enquiry is still open',
  reminder_waiting: 'A reminder the person asked for is still to be sent',
  order_unclear: 'Signed but not submitted: decide if there is a contract',
  other_product: 'The person also uses CompanyPension',
  product_unknown: 'Not clear which product the account belongs to',
  sign_in_unknown:
    'The last sign-in is not known: it was not recorded before this release',
  date_missing: 'The record has no date',
  closure_missing: 'The actual end of the contract is not recorded',
  closure_unproven:
    'An end of the contract is recorded, but the claim does not show it',
  no_longer_due: 'No longer over its period',
  records_changed: 'The records changed since the approval',
  period_not_confirmed: 'The period is no longer confirmed',
} as const;

/** Claim page: what a manager can do about a second application. */
export const givenUpActions = (r: {
  open: string[];
  givenUp: { withdrawn: unknown }[];
}): { record: boolean; withdraw: boolean } => ({
  record: r.open.includes('refiling_open'),
  withdraw: !!r.givenUp[0] && !r.givenUp[0].withdrawn,
});

/** The label of a stored key; an unknown one stays readable. */
export const labelOf = (labels: Record<string, string>, key: string): string =>
  labels[key] ?? key.replace(/_/g, ' ');

export const periodText = (amount: number, unit: string) =>
  `${amount} ${amount === 1 ? unit.replace(/s$/, '') : unit}`;

const REWARD_TEXT: Record<string, string> = {
  review: 'reward to be decided',
  held: 'reward held',
  approved: 'reward approved',
  declined: 'no reward',
};
/** One friend referral, without the other person: that is their data. */
export const friendReferralText = (
  r: {
    role: 'referrer' | 'friend';
    reward: {
      status: string;
      amountCents: number;
      paidOn: string | null;
    } | null;
  },
  day: string
): string => {
  const reward = r.reward
    ? r.reward.paidOn
      ? `reward of €${r.reward.amountCents / 100} paid on ${r.reward.paidOn}`
      : labelOf(REWARD_TEXT, r.reward.status)
    : null;
  return [
    `${day}: ${r.role === 'referrer' ? 'introduced a friend' : 'was introduced by a client'}`,
    reward,
  ]
    .filter(Boolean)
    .join(', ');
};

export type RequestTone = 'neutral' | 'info' | 'wait' | 'good' | 'bad';

export function requestState(
  r: Pick<PrivacyRequestView, 'status' | 'outcome' | 'overdue'>
): { tone: RequestTone; text: string } {
  if (r.status === 'completed')
    return {
      tone: 'good',
      text: r.outcome
        ? REQUEST_OUTCOMES[r.outcome]
        : REQUEST_STATUSES.completed,
    };
  if (r.overdue)
    return {
      tone: 'bad',
      text: `${REQUEST_STATUSES[r.status]}, answer overdue`,
    };
  return {
    tone: r.status === 'waiting_for_person' ? 'wait' : 'info',
    text: REQUEST_STATUSES[r.status],
  };
}

const EVENT_TEXT: Record<string, string> = {
  created: 'Request recorded',
  note: 'Note',
  status_changed: 'Status',
  updated: 'Changed',
  identity_checked: 'Identity check',
  response_due_changed: 'Answer due',
  deletion_authorised: 'Deletion authorised (nothing was deleted by this)',
  deletion_authorisation_withdrawn: 'Authorisation of the deletion withdrawn',
  completed: 'Completed',
  reopened: 'Opened again',
};
const FIELD_TEXT: Record<string, string> = {
  actionTaken: 'what was done',
  exceptions: 'exceptions',
  outstandingWork: 'outstanding work',
  completionEvidence: 'evidence',
  responseText: 'answer',
  responseSentOn: 'date of the answer',
  responseChannel: 'way of the answer',
};

export function eventText(e: {
  action: string;
  detail: string | null;
}): string {
  const what = labelOf(EVENT_TEXT, e.action);
  if (!e.detail) return what;
  if (e.action === 'status_changed')
    return `${what}: ${labelOf(REQUEST_STATUSES, e.detail)}`;
  if (e.action === 'completed')
    return `${what}: ${labelOf(REQUEST_OUTCOMES, e.detail)}`;
  if (e.action === 'updated')
    return `${what}: ${e.detail
      .split(', ')
      .map((f) => labelOf(FIELD_TEXT, f))
      .join(', ')}`;
  if (e.action === 'identity_checked') {
    const [status, ...note] = e.detail.split(': ');
    return [`${what}: ${labelOf(IDENTITY_STATUSES, status)}`, ...note].join(
      ': '
    );
  }
  return `${what}: ${e.detail}`;
}

/** Fields of the manager's form; saved together. */
export const WORK_FIELDS = [
  'actionTaken',
  'exceptions',
  'outstandingWork',
  'completionEvidence',
  'responseText',
  'responseSentOn',
  'responseChannel',
] as const;
export type WorkForm = Record<(typeof WORK_FIELDS)[number], string>;

export const workForm = (r: PrivacyRequestDetail): WorkForm =>
  Object.fromEntries(WORK_FIELDS.map((f) => [f, r[f] ?? ''])) as WorkForm;

/** Only what changed; an emptied field is null. */
export function workPatch(
  form: WorkForm,
  r: PrivacyRequestDetail
): Record<string, string | null> {
  const patch: Record<string, string | null> = {};
  for (const f of WORK_FIELDS) {
    const value = form[f].trim() || null;
    if (value !== (r[f] ?? null)) patch[f] = value;
  }
  return patch;
}

// ---------------------------------------------------------------- retention

export function batchState(
  b: Pick<BatchView, 'status'> & { deleted?: number; deletedPartly?: number }
): {
  tone: RequestTone;
  text: string;
} {
  if (b.deletedPartly)
    return {
      tone: 'wait',
      text: `Approved, ${b.deleted ?? 0} items deleted, ${b.deletedPartly} partly`,
    };
  if (b.deleted)
    return { tone: 'good', text: `Approved, ${b.deleted} items deleted` };
  if (b.status === 'dismissed') return { tone: 'neutral', text: 'Not used' };
  if (b.status === 'approved')
    return { tone: 'good', text: 'Approved, nothing deleted' };
  return { tone: 'wait', text: 'To be checked' };
}

export const eligibleItems = (b: Pick<BatchView, 'classes'>) =>
  b.classes.reduce((n, c) => n + c.eligible, 0);

/** Of these: items that were set aside in an earlier run. */

/**
 * Why the approval is not possible yet; null: it is. Items that were set
 * aside before are approved only when they are `confirmed` separately.
 */
export function approvalBlock(
  b: Pick<BatchView, 'classes' | 'status'>,
  confirmed = false
): string | null {
  if (b.status !== 'prepared') return 'This trial run was already decided.';
  if (!eligibleItems(b)) return 'There is nothing to approve in this run.';
  const listed = b.classes.filter(
    (c) => c.eligible > (confirmed ? 0 : (c.setAsideBefore ?? 0))
  );
  if (!listed.length)
    return 'Every item of this run was set aside before. Confirm them separately, or do not use this run.';
  const names = (cs: BatchView['classes']) => cs.map((c) => c.label).join('; ');
  const changed = listed.filter((c) => c.changed);
  if (changed.length)
    return `The period changed since this run: ${names(changed)}. Prepare a new trial run.`;
  const open = listed.filter((c) => !c.confirmed);
  if (open.length)
    return `Period not confirmed yet: ${names(open)}. Confirm it below, or set the items aside.`;
  return null;
}

export const recordsText = (records: RetentionItem['records']) =>
  records
    .map((r) => `${r.count} × ${r.table.split('.')[1]?.replace(/_/g, ' ')}`)
    .join(', ');

export function subjectHref(s: { type: string; id: string }): string | null {
  if (s.type === 'claim') return `/claims/${s.id}`;
  if (s.type === 'lead') return `/eligibility-leads?lead=${s.id}`;
  return null;
}

export const isDefault = (p: PeriodView) => p.amount === p.defaultAmount;
