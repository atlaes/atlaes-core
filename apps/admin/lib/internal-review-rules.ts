/**
 * What the internal review forms show and send, apart from React. Tested in
 * packages/functions/src/utils/internal-review-rules.test.ts (this app has
 * no test runner), so import types only.
 */
import type {
  AdviceChannel,
  DecisionInput,
  InternalReview,
  ReviewRequestInput,
} from './internal-reviews-api';

export const PASSAGE_MAX = 10000;

/** The text marked inside `box`; empty when it is marked elsewhere. */
export function selectedPassage(
  selection: Pick<Selection, 'anchorNode' | 'focusNode' | 'toString'> | null,
  box: Pick<Node, 'contains'> | null
): string {
  if (!selection || !box) return '';
  // Both ends: a marking that runs out of the letter is not a passage of it.
  if (!box.contains(selection.anchorNode) || !box.contains(selection.focusNode))
    return '';
  return selection.toString().trim().slice(0, PASSAGE_MAX);
}

export interface AskForm {
  question: string;
  passage: string;
  /** Null: not chosen yet, the reviewer from Settings applies. */
  reviewerId: string | null;
}

export const chosenReviewer = (
  form: Pick<AskForm, 'reviewerId'>,
  defaultReviewerId: string | null
) => form.reviewerId ?? defaultReviewerId ?? '';

export function askInput(
  form: AskForm,
  defaultReviewerId: string | null,
  letterId: string | null,
  requestId: string
): ReviewRequestInput {
  return {
    question: form.question.trim(),
    passage: form.passage.trim() || null,
    letterId,
    reviewerId: chosenReviewer(form, defaultReviewerId),
    requestId,
  };
}

export interface DecisionForm {
  decision: string;
  adviceFrom: string;
  adviceOn: string;
  adviceChannel: AdviceChannel;
  question: string;
  passage: string;
}

export function decisionInput(
  form: DecisionForm,
  requestId: string
): DecisionInput {
  return {
    ...form,
    decision: form.decision.trim(),
    adviceFrom: form.adviceFrom.trim(),
    question: form.question.trim() || null,
    passage: form.passage.trim() || null,
    requestId,
  };
}

/** The state next to an entry; `date` formats a stored date. */
export function reviewState(
  r: Pick<InternalReview, 'state' | 'overdue' | 'dueDate'>,
  date: (value: string | null) => string
): { tone: 'bad' | 'wait' | 'good' | 'neutral'; text: string } {
  if (r.state === 'recorded')
    return { tone: 'neutral', text: 'Internal decision' };
  if (r.state === 'answered') return { tone: 'good', text: 'Answered' };
  if (!r.dueDate) return { tone: 'wait', text: 'Waiting for an answer' };
  return r.overdue
    ? { tone: 'bad', text: `Overdue since ${date(r.dueDate)}` }
    : { tone: 'wait', text: `Waiting, due ${date(r.dueDate)}` };
}
