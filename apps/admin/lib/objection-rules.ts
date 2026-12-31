/**
 * Objections on the claim page: what the panel offers and says. Plain
 * functions; the backend (services/objections) checks everything again.
 */

export type ObjectionState = 'preparing' | 'pending' | 'resolved' | 'cancelled';

export const OUTCOME_LABELS = {
  upheld: 'The pension office agreed',
  partly_upheld: 'The pension office agreed in part',
  rejected: 'The pension office rejected the objection',
  withdrawn: 'The objection was withdrawn',
  other: 'Other outcome',
} as const;
export type ObjectionOutcome = keyof typeof OUTCOME_LABELS;

export const REVIEW_LABELS = {
  enquire: 'Ask the pension office',
  wait: 'Go on waiting',
} as const;
export type ReviewDecision = keyof typeof REVIEW_LABELS;

export interface ObjectionFacts {
  objection: {
    state: ObjectionState;
    agreement: object | null;
    review: { opened: boolean; decision: ReviewDecision | null };
  } | null;
  canStart: boolean;
  allowed: { decide: boolean; review: boolean };
}

export type ObjectionAction =
  | 'agreement'
  | 'start'
  | 'review'
  | 'outcome'
  | 'reopen';

/** The buttons this person sees now, the most urgent first. */
export function objectionActions(v: ObjectionFacts): ObjectionAction[] {
  const o = v.objection;
  const state = o?.state ?? null;
  const out: ObjectionAction[] = [];
  if (v.allowed.review && state === 'pending' && o!.review.opened)
    if (!o!.review.decision) out.push('review');
  if (!v.allowed.decide) return out;
  if (v.canStart) out.push('start');
  if (state === 'pending') out.push('outcome');
  if (state === 'resolved') out.push('reopen');
  else out.push('agreement');
  return out;
}

/** Filed without a note of what the client agreed to. */
export const agreementMissing = (v: ObjectionFacts): boolean =>
  (v.objection?.state === 'pending' || v.canStart) && !v.objection?.agreement;

export interface UpdateFacts {
  everyDays: number;
  nextOn: string | null;
  draftWaits: boolean;
  onHold: string | null;
}

/** One line about the updates to the client while it is pending. */
export function updatesText(
  u: UpdateFacts,
  format: (date: string) => string
): string {
  if (u.onHold) return `On hold. ${u.onHold}`;
  if (u.draftWaits) return 'A draft is ready below: check it and send it.';
  return u.nextOn
    ? `The next draft comes in time for ${format(u.nextOn)}, then every ${u.everyDays} days.`
    : 'No update is planned.';
}

export interface WaitingDraft {
  id: string;
  label: string;
  promisedDate: string | null;
  sending: boolean;
}

/**
 * "Client e-mails": drafts that are edited and sent on the DRV rejection
 * card (W1, W2 and the other rejection messages).
 */
export const waitingDrafts = (
  rejections: {
    message: {
      draft: {
        id: string;
        label: string;
        promisedDate: string | null;
        status: string;
      } | null;
    } | null;
  }[]
): WaitingDraft[] =>
  rejections.flatMap(({ message }) =>
    message?.draft
      ? [
          {
            id: message.draft.id,
            label: message.draft.label,
            promisedDate: message.draft.promisedDate,
            sending: message.draft.status === 'sending',
          },
        ]
      : []
  );

const filled = (s: string) => s.trim() || null;

/** The body of each form; null while something is missing. */
export function agreementBody(
  f: { agreedOn: string; scope: string; costs: string },
  version: number | null,
  today: string
) {
  const [scope, costs] = [filled(f.scope), filled(f.costs)];
  return f.agreedOn && f.agreedOn <= today && scope && costs
    ? { version, agreedOn: f.agreedOn, scope, costs }
    : null;
}

export function reviewBody(
  f: { decision: ReviewDecision | ''; note: string },
  version: number
) {
  const note = filled(f.note);
  return f.decision && note ? { version, decision: f.decision, note } : null;
}

export function outcomeBody(
  f: { outcome: ObjectionOutcome | ''; decidedOn: string; note: string },
  version: number,
  filedOn: string | null,
  today: string
) {
  const note = filled(f.note);
  if (!f.outcome || !f.decidedOn || f.decidedOn > today) return null;
  if (filedOn && f.decidedOn < filedOn) return null;
  if (f.outcome === 'other' && !note) return null;
  return { version, outcome: f.outcome, decidedOn: f.decidedOn, note };
}
