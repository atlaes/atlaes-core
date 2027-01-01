/** Rules of the page for one request (/account/tasks/[id]). Pure. */
import type { AccountOpenTask, AccountTaskAccepts } from './account-api';

/** A request for a clearer or corrected document (handover v1.2 ch. 03). */
export const REPLACEMENT_COPY = {
  heading: 'Action required',
  title: 'Replacement requested',
  button: 'Upload replacement',
} as const;

/** "Passport copy — Replacement requested"; other requests keep their title. */
export const requestTitle = (
  task: Pick<AccountOpenTask, 'title' | 'replacement'>
): string | null =>
  task.replacement
    ? [task.title, REPLACEMENT_COPY.title].filter(Boolean).join(' — ')
    : task.title;

/** Why the form cannot be sent yet; null when it can. */
export function answerProblem(
  accepts: AccountTaskAccepts,
  fileCount: number,
  answer: string
): string | null {
  if (accepts === 'signature') return 'Please sign the documents instead.';
  if (accepts === 'questions' || accepts === 'children')
    return 'Please answer the questions instead.';
  const written = !!answer.trim();
  if (accepts === 'text') return written ? null : 'Please write your answer.';
  if (accepts === 'files')
    return fileCount ? null : 'Please add at least one document.';
  return fileCount || written
    ? null
    : 'Please add a document or write your answer.';
}

const plusDays = (day: string, days: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * First and last day of the date field "I need more time". The server
 * gives the last one and decides; null when there is no day left.
 */
export function moreTimeRange(
  today: string,
  until: string | null
): { min: string; max: string } | null {
  const min = plusDays(today, 1);
  return until && until >= min ? { min, max: until } : null;
}

/**
 * What the client still owes, for the page the reminders link to: answered
 * requests are left out, the earliest due date comes first.
 */
export const owedTasks = (
  tasks: readonly AccountOpenTask[]
): AccountOpenTask[] =>
  tasks
    .filter((t) => !t.receivedAt)
    .sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9'));

/**
 * The date in plain words. `dueDate` never is later than the pension
 * office's own deadline (server). Ours, to be confirmed.
 */
export const dueSentence = (
  dueDate: string,
  today: string,
  formatDate: (iso: string) => string
): string =>
  dueDate < today
    ? `We asked for this by ${formatDate(dueDate)}. You can still send it now.`
    : `Please send this by ${formatDate(dueDate)}.`;
