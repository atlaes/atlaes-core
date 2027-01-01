/**
 * "DRV rejection" on the claim and on the letters page: labels and what a
 * form needs before it can be saved. The server checks everything again.
 * Tested in packages/functions/src/utils/rejection-rules.test.ts (this app
 * has no test runner), so no imports.
 */

export const REASON_LABELS = {
  pension_entitlement: 'Future pension entitlement',
  waiting_period: 'Waiting period incomplete',
  disputed_entitlement: 'Voluntary insurance or disputed entitlement',
  no_contributions: 'No refundable contributions',
  missing_documents: 'Missing documents',
  previous_refund: 'Previous refund',
  other: 'Other or unclear grounds',
} as const;
export type RejectionReason = keyof typeof REASON_LABELS;

export const NEXT_ACTION_LABELS = {
  explain_close: 'Explain the decision and close the claim',
  schedule_resubmission:
    'Submit the application again after the waiting period',
  refer: 'Have the decision assessed',
  request_evidence: 'Get the missing evidence',
} as const;
export type NextAction = keyof typeof NEXT_ACTION_LABELS;

/** What may follow a reason; the first is preselected. */
export const ACTIONS_OF: Record<RejectionReason, readonly NextAction[]> = {
  pension_entitlement: ['explain_close', 'refer'],
  waiting_period: ['schedule_resubmission', 'refer', 'explain_close'],
  disputed_entitlement: ['refer', 'request_evidence', 'explain_close'],
  no_contributions: ['request_evidence', 'refer', 'explain_close'],
  missing_documents: ['request_evidence', 'refer', 'explain_close'],
  previous_refund: ['explain_close', 'refer'],
  other: ['refer', 'request_evidence', 'explain_close'],
};

export const DISPOSITION_LABELS = {
  under_review: 'Under review',
  no_objection: 'No objection required',
  objection_submitted: 'Objection submitted',
} as const;
export type Disposition = keyof typeof DISPOSITION_LABELS;

export type DeadlineAlert =
  | 'unverified'
  | 'passed'
  | 'near'
  | 'monitoring'
  | 'closed';

export const DEADLINE_TEXT: Record<
  DeadlineAlert,
  { text: string; tone: 'red' | 'amber' | 'neutral' }
> = {
  unverified: {
    text: 'Pending verification: enter the checked dates today',
    tone: 'red',
  },
  passed: { text: 'The deadline has passed', tone: 'red' },
  near: { text: 'The deadline is near', tone: 'amber' },
  monitoring: { text: 'The deadline is being watched', tone: 'neutral' },
  closed: { text: 'This deadline is no longer watched', tone: 'neutral' },
};

export interface RecordForm {
  decisionDate: string;
  officeReference: string;
  filedOn: string;
  filingReference: string;
  reason: RejectionReason | '';
  reasonNote: string;
  nextAction: NextAction | '';
  nextActionNote: string;
  ownerId: string;
  nextDate: string;
  resubmitFrom: string;
  neededFromClient: string;
  approveClosing: boolean;
}

/** The body of the request; null while something is missing. */
export function recordBody(
  f: RecordForm,
  version: number | null,
  today: string
): Record<string, unknown> | null {
  const complete =
    f.reason &&
    f.nextAction &&
    ACTIONS_OF[f.reason].includes(f.nextAction) &&
    f.decisionDate &&
    f.decisionDate <= today &&
    f.filedOn &&
    f.filedOn <= f.decisionDate &&
    f.ownerId &&
    f.nextDate >= today &&
    (f.reason !== 'other' || f.reasonNote.trim()) &&
    (f.nextAction !== 'schedule_resubmission' || f.resubmitFrom > today) &&
    (f.nextAction !== 'explain_close' || f.approveClosing);
  if (!complete) return null;
  return {
    version,
    decisionDate: f.decisionDate,
    officeReference: f.officeReference.trim() || null,
    filedOn: f.filedOn,
    filingReference: f.filingReference.trim() || null,
    reason: f.reason,
    reasonNote: f.reasonNote.trim() || null,
    nextAction: f.nextAction,
    nextActionNote: f.nextActionNote.trim() || null,
    ownerId: f.ownerId,
    nextDate: f.nextDate,
    resubmitFrom:
      f.nextAction === 'schedule_resubmission' ? f.resubmitFrom : null,
    neededFromClient:
      f.nextAction === 'request_evidence'
        ? f.neededFromClient.trim() || null
        : null,
    approveClosing: f.nextAction === 'explain_close',
  };
}

export interface DispositionForm {
  disposition: Disposition;
  reason: string;
  filedOn: string;
  evidenceLetterId: string;
  hasFile: boolean;
}

/** The body without the file; null while something is missing. */
export function dispositionBody(
  f: DispositionForm,
  version: number,
  today: string
): Record<string, string | number> | null {
  const reason = f.reason.trim();
  const body = { version, disposition: f.disposition, reason };
  if (f.disposition === 'no_objection') return reason ? body : null;
  if (f.disposition === 'under_review') return body;
  if (!f.filedOn || f.filedOn > today) return null;
  if (f.hasFile) return { ...body, filedOn: f.filedOn };
  return f.evidenceLetterId
    ? { ...body, filedOn: f.filedOn, evidenceLetterId: f.evidenceLetterId }
    : null;
}

/** Shown with an objection filed after the verified deadline, or null. */
export const lateFiling = (
  filedOn: string | null,
  deadline: { objectionDeadline: string | null; verifiedAt: string | null }
): string | null =>
  filedOn &&
  deadline.verifiedAt &&
  deadline.objectionDeadline &&
  filedOn > deadline.objectionDeadline
    ? 'Filed after the verified deadline. Check both dates. An urgent task is opened for the owner.'
    : null;

/** Why "Send" is not possible yet, or null. */
export function sendBlocked(
  m: { status: string; outdated: boolean; otherKind: boolean },
  unsaved: boolean
): string | null {
  if (m.status !== 'draft') return 'The message is being sent.';
  if (m.otherKind)
    return 'The record says something else now. Write the message again.';
  if (unsaved) return 'Save your changes first.';
  if (m.outdated)
    return 'The record changed since this was written. Read the text and save it again.';
  return null;
}
