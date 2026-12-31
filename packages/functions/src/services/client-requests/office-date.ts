/**
 * The client's date against the office's deadline. `client_requests.due_date`
 * is the only place the client's date is kept: the account, the reminders and
 * the drafted e-mail read it there, and every route that sets it asks
 * `checkClientDate`. A date the client was told never changes by itself.
 */
import type { Executor } from '../staff-tasks/store';
import type { IsoDate } from '../payout-flow/deadlines';
import { ClientRequestError } from './store';

/**
 * The office deadline that counts, per request.
 *
 * MERGE WITH LANE X2 (letter actions): replace the body with
 *   const all = await officeDeadlinesOf(exec, requests);
 *   return new Map([...all].map(([id, d]) => [id, latestClientDate(d)]));
 * (services/letter-actions/deadline.ts, services/client-requests/rules.ts),
 * so a newer letter counts. This is the only place to change.
 */
export async function latestClientDates(
  _exec: Executor,
  requests: { id: string; officeDeadline: IsoDate | null }[]
): Promise<Map<string, IsoDate | null>> {
  return new Map(requests.map((r) => [r.id, r.officeDeadline]));
}

/** The office's deadline moved to before the date the client works to. */
export const clientDateTooLate = (r: {
  dueDate: IsoDate | null;
  officeDeadline: IsoDate | null;
}): boolean =>
  !!r.dueDate && !!r.officeDeadline && r.dueDate > r.officeDeadline;

/** Why the client cannot be given this date; null: they can. */
export function clientDateProblem(
  dueDate: IsoDate | null,
  latest: IsoDate | null,
  today: IsoDate
): { message: string; code: string } | null {
  if (!dueDate) return null;
  if (dueDate < today)
    return {
      message: `The client’s date (${dueDate}) is in the past. Choose a later date.`,
      code: 'past_date',
    };
  if (latest && dueDate > latest)
    return {
      message: `The client’s date is after the office deadline (${latest}). Choose an earlier date, or correct the deadline.`,
      code: 'after_office_deadline',
    };
  return null;
}

export function checkClientDate(
  dueDate: IsoDate | null,
  latest: IsoDate | null,
  today: IsoDate
): void {
  const problem = clientDateProblem(dueDate, latest, today);
  if (problem) throw new ClientRequestError(problem.message, 400, problem.code);
}
