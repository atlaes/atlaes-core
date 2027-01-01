/** Rules of the client update cards; tested from packages/functions. */

/** The templates a draft can change to, its own first. */
export function templateChoices<T extends { key: string; title: string }>(
  templates: T[],
  applicable: string[],
  current: string | null
): T[] {
  return [
    ...templates.filter((t) => t.key === current),
    ...templates.filter((t) => t.key !== current && applicable.includes(t.key)),
  ];
}

/** The line under the template list: why texts are missing, if they are. */
export function templateHint(heldReason?: string | null): string {
  return heldReason || 'Only texts that fit what is on file.';
}

/** Changing the template throws away what staff wrote: ask first. */
export function switchNeedsConfirm(
  task: { edited?: boolean },
  unsaved: boolean
): boolean {
  return unsaved || !!task.edited;
}

/** The server stopped only for something logged after the draft. */
export function needsEvidenceCheck(problems: string[]): boolean {
  return problems.some((p) => p.includes('was logged after this draft'));
}

/** Why the server marked an edited draft as outdated; null: it is not. */
export function outdatedNote(task: {
  variables?: Record<string, string | null> | null;
}): string | null {
  return task.variables?.__outdated ?? null;
}

/** The name of that reason: a confirmation is for the one on screen. */
export function outdatedKey(task: {
  variables?: Record<string, string | null> | null;
}): string | null {
  return task.variables?.__outdatedKey ?? null;
}

/** Why the platform set a draft aside; null: it did not. */
export function setAsideBecause(task: {
  status: string;
  variables?: Record<string, string | null> | null;
}): string | null {
  return task.status === 'superseded'
    ? (task.variables?.__supersededBecause ?? null)
    : null;
}

type News = 'funds' | 'decision';
/** The box about good news, for the text it was shown with. */
export interface NewsTick {
  news: News;
  told: boolean;
  text: string;
}

/** The box as the server asked for it, filled in from the wording. */
export const newsTick = (
  question: { news: News; suggested: boolean } | undefined,
  text: string
): NewsTick | null =>
  question ? { news: question.news, told: question.suggested, text } : null;

/** The answer that goes along; a text changed since is asked about again. */
export const newsAnswer = (
  tick: NewsTick | null,
  text: string
): { news: News; told: boolean } | null =>
  tick && tick.text === text ? { news: tick.news, told: tick.told } : null;

export const NEWS_LABEL: Record<News, string> = {
  funds: 'This e-mail tells the client that the refund has arrived',
  decision: 'This e-mail tells the client that the refund was approved',
};

export interface DraftText {
  subject: string;
  body: string;
}

/**
 * The server has another text than the one that was loaded, for example
 * because money arrived. What staff typed and did not save is kept until
 * they decide; without typing the new text is shown.
 */
export function keepTyped(
  loaded: DraftText,
  typed: DraftText,
  incoming: DraftText
): boolean {
  const same = (a: DraftText, b: DraftText) =>
    a.subject === b.subject && a.body === b.body;
  return (
    !same(loaded, incoming) && !same(typed, loaded) && !same(typed, incoming)
  );
}

/**
 * How the client e-mails name the person who reviewed the case; the same as
 * on the server (services/client-updates/senior-review.ts).
 */
export const REVIEWER_ROLES = [
  'senior case manager',
  'managing director',
] as const;

/** The role on file as a choice; one no longer offered is chosen anew. */
export const offeredRole = (role: string | null): string =>
  REVIEWER_ROLES.find((r) => r === role) ?? '';

export interface ReviewForm {
  reviewerId: string;
  reviewerRole: string;
  reviewerName: string;
  reason: string;
}

/** What is still missing before a review can be saved; null: ready. */
export function reviewMissing(
  form: ReviewForm,
  people: { id: string; name: string | null }[],
  withReason = true
): string | null {
  const person = people.find((p) => p.id === form.reviewerId);
  if (!person) return 'Choose who reviewed the case.';
  if (!person.name && !form.reviewerName.trim())
    return 'Enter the name the client will read.';
  if (!form.reviewerRole) return 'Choose the role the client will read.';
  if (withReason && form.reason.trim().length < 3)
    return 'Write down the reason.';
  return null;
}
