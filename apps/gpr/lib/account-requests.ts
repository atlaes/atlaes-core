/** Rules of the page for one request (/account/tasks/[id]). Pure. */
import type { AccountTaskAccepts } from './account-api';

/** Why the form cannot be sent yet; null when it can. */
export function answerProblem(
  accepts: AccountTaskAccepts,
  fileCount: number,
  answer: string
): string | null {
  const written = !!answer.trim();
  if (accepts === 'text') return written ? null : 'Please write your answer.';
  if (accepts === 'files')
    return fileCount ? null : 'Please add at least one document.';
  return fileCount || written
    ? null
    : 'Please add a document or write your answer.';
}

/** As on the server, which decides (services/client-requests/rules.ts). */
export const MORE_TIME_MAX_DAYS = 180;

const plusDays = (day: string, days: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** First and last day of the date field "I need more time". */
export const moreTimeRange = (today: string) => ({
  min: plusDays(today, 1),
  max: plusDays(today, MORE_TIME_MAX_DAYS),
});
