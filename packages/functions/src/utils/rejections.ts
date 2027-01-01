/**
 * Rejections by the pension office: reasons, next actions, the three
 * choices about the objection deadline and when it alarms (launch handover
 * v1.2 ch. 06, "Record a DRV rejection"). Pure.
 */

import { addDaysIso, type IsoDate } from '../services/payout-flow/deadlines';

export const REJECTION_REASONS = [
  'pension_entitlement',
  'waiting_period',
  'disputed_entitlement',
  'no_contributions',
  'missing_documents',
  'previous_refund',
  'other',
] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export const REASON_LABELS: Record<RejectionReason, string> = {
  pension_entitlement: 'Future pension entitlement',
  waiting_period: 'Waiting period incomplete',
  disputed_entitlement: 'Voluntary insurance or disputed entitlement',
  no_contributions: 'No refundable contributions',
  missing_documents: 'Missing documents',
  previous_refund: 'Previous refund',
  other: 'Other or unclear grounds',
};

export const NEXT_ACTIONS = [
  'explain_close',
  'schedule_resubmission',
  'refer',
  'request_evidence',
] as const;
export type NextAction = (typeof NEXT_ACTIONS)[number];

export const NEXT_ACTION_LABELS: Record<NextAction, string> = {
  explain_close: 'Explain the decision and close the claim',
  schedule_resubmission:
    'Submit the application again after the waiting period',
  refer: 'Have the decision assessed',
  request_evidence: 'Get the missing evidence',
};

/** What may follow a reason; the first is the one the handover names. */
export const ACTIONS_OF: Record<RejectionReason, readonly NextAction[]> = {
  pension_entitlement: ['explain_close', 'refer'],
  waiting_period: ['schedule_resubmission', 'refer', 'explain_close'],
  disputed_entitlement: ['refer', 'request_evidence', 'explain_close'],
  no_contributions: ['request_evidence', 'refer', 'explain_close'],
  missing_documents: ['request_evidence', 'refer', 'explain_close'],
  previous_refund: ['explain_close', 'refer'],
  other: ['refer', 'request_evidence', 'explain_close'],
};

export const DISPOSITIONS = [
  'under_review',
  'no_objection',
  'objection_submitted',
] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export const DISPOSITION_LABELS: Record<Disposition, string> = {
  under_review: 'Under review',
  no_objection: 'No objection required',
  objection_submitted: 'Objection submitted',
};

/** Calendar days before the deadline from which it is urgent. */
export const DEADLINE_ALERT_DAYS = 14;

/**
 * Where the monitoring of a deadline stands. Only the three choices and
 * "not a rejection" end it: the claim's status plays no part.
 */
export type DeadlineAlert =
  /** Nobody entered the verified dates. */
  | 'unverified'
  | 'passed'
  | 'near'
  | 'monitoring'
  /** Monitoring of this deadline is over. */
  | 'closed';

/** The filed objection was withdrawn (services/objections/withdrawn.ts). */
export interface WithdrawnObjection {
  on: IsoDate;
  /** False: recorded before withdrawals brought the alarm back. */
  watched: boolean;
}

export function deadlineAlert(
  r: {
    state: string;
    disposition: string | null;
    objectionDeadline: IsoDate | null;
    deadlineVerifiedAt: Date | null;
  },
  today: IsoDate,
  withdrawn: WithdrawnObjection | null = null
): DeadlineAlert {
  if (r.state === 'dismissed' || r.disposition === 'no_objection')
    return 'closed';
  const verified = !!r.objectionDeadline && !!r.deadlineVerifiedAt;
  // Withdrawn while the deadline ran: it is open again until a new choice.
  // An old withdrawal: only if there is still time to file.
  const openAgain =
    !!withdrawn &&
    (withdrawn.watched
      ? !verified || r.objectionDeadline! >= withdrawn.on
      : verified && r.objectionDeadline! >= today);
  if (r.disposition === 'objection_submitted' && !openAgain) return 'closed';
  if (!r.objectionDeadline || !r.deadlineVerifiedAt) return 'unverified';
  if (r.objectionDeadline < today) return 'passed';
  return r.objectionDeadline <= addDaysIso(today, DEADLINE_ALERT_DAYS)
    ? 'near'
    : 'monitoring';
}

export const isUrgent = (a: DeadlineAlert) =>
  a === 'unverified' || a === 'near' || a === 'passed';
