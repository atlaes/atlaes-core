/**
 * Rules of the DRV letters page. Pure; tested in
 * packages/functions/src/utils/letter-queue-rules.test.ts.
 */

export type LetterTab = 'pending' | 'needs_matching' | 'to_review' | 'handled';

/** The tabs of the page (handover ch. 05). `pending` is not one of them. */
export const LETTER_TABS: { key: LetterTab; label: string }[] = [
  { key: 'needs_matching', label: 'Needs matching' },
  { key: 'to_review', label: 'To review' },
  { key: 'handled', label: 'Handled' },
];

/** Without a tab the page shows all pending letters: the badge's link. */
export const parseTab = (value: string | null): LetterTab =>
  LETTER_TABS.find((t) => t.key === value)?.key ?? 'pending';

export type LetterChannel =
  | 'firm_bulk'
  | 'firm_case'
  | 'client_letter'
  | 'client_decision'
  | 'staff_email';

export const CHANNEL_LABELS: Record<LetterChannel, string> = {
  firm_bulk: 'Law firm, letter upload',
  firm_case: 'Law firm, uploaded on the case',
  client_letter: 'Uploaded by the client',
  client_decision: 'Uploaded by the client as the refund decision',
  staff_email: 'Received by e-mail, uploaded by staff',
};

interface LetterFacts {
  status: string;
  channel: LetterChannel;
  nextStepStatus: 'pending' | 'done' | null;
  case: unknown;
  outside: { acknowledgedAt: string | null } | null;
}

/** What staff can do with a letter now; the server decides the same. */
export function letterActions(l: LetterFacts) {
  const outside = l.status === 'outside';
  const decision = l.channel === 'client_decision';
  const open =
    (l.status === 'needs_review' || l.nextStepStatus === 'pending') && !outside;
  return {
    /** File it to a claim, or to another one. */
    match: open && !decision,
    readAgain: l.status === 'needs_review',
    dismiss: l.status === 'needs_review',
    nextStep: open && !decision && !!l.case && l.status !== 'needs_review',
    handOver: open && !decision,
    acknowledge: outside && !l.outside?.acknowledgedAt,
    takeBack: outside,
    /** The client's copy of the decision is checked on the claim. */
    verifyOnClaim: open && decision,
  };
}

/** "26–50 of 61"; null: nothing to page. */
export function pageLabel(
  page: number,
  pageSize: number,
  total: number
): string | null {
  if (total <= pageSize) return null;
  const from = (page - 1) * pageSize + 1;
  return `${from}–${Math.min(page * pageSize, total)} of ${total}`;
}

export interface OutsideForm {
  externalReference: string;
  responsiblePerson: string;
  deadline: string;
  /** Instead of a deadline: why there is none. */
  noDeadline: boolean;
  noDeadlineReason: string;
  handoffNote: string;
}

export interface OutsideInput {
  externalReference: string;
  responsiblePerson: string;
  deadline: string | null;
  noDeadlineReason: string | null;
  handoffNote: string;
}

/** Null while something is missing; else what is sent. */
export function outsideInput(form: OutsideForm): OutsideInput | null {
  const reason = form.noDeadlineReason.trim();
  const input = {
    externalReference: form.externalReference.trim(),
    responsiblePerson: form.responsiblePerson.trim(),
    deadline: form.noDeadline ? null : form.deadline || null,
    noDeadlineReason: form.noDeadline ? reason || null : null,
    handoffNote: form.handoffNote.trim(),
  };
  return input.externalReference &&
    input.responsiblePerson &&
    input.handoffNote &&
    (input.deadline || input.noDeadlineReason)
    ? input
    : null;
}
