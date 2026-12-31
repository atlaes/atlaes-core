/**
 * The staff tasks of a request to a client (services/client-requests):
 *
 *   correction_review  something came back      → accepted, closed, reopened
 *   client_request     "I need help"            → settled, or request done
 *   client_request     "I need more time"       → due on the client's date,
 *                                                 at the latest on the office's;
 *                                                 sent, settled or done
 *   client_request     no answer in time        → services/client-reminders/
 *                                                 office-requests.ts
 *   client_request     client's date is after   → the date put right, or the
 *                      the office's deadline      client sent something, or
 *                                                 request done. Nothing is
 *                                                 sent or moved by itself
 *
 * One of each per request at most: the same record opens again. GPR claims
 * that have not ended only.
 */

import { asc, eq, sql } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import { isMissingColumn, isMissingTable } from '../../utils/missing-table';
import { endedState, type EndedState } from '../claim-ended';
import {
  CHECK_TITLES,
  clientDateTooLate,
  isActive,
} from '../client-requests/rules';
import { officeDeadlinesOf } from '../letter-actions/deadline';
import { guarded } from './guarded';
import { closeForSource, openForSource, type Executor } from './store';

/** As before migration 0075, so tasks already there are found. */
export const checkKey = (requestId: string) => `correction_review:${requestId}`;
export const helpKey = (requestId: string) => `client_help:${requestId}`;
export const moreTimeKey = (requestId: string) =>
  `client_more_time:${requestId}`;
export const lateDateKey = (requestId: string) =>
  `client_date_late:${requestId}`;

/**
 * Whether migration 0075 has run. Without it nobody can tell which checks
 * are waiting, so the daily job leaves them for its next run.
 */
export async function requestsReady(exec: Executor): Promise<boolean> {
  try {
    await exec.transaction((tx: any) =>
      tx.select().from(clientRequests).limit(1)
    );
    return true;
  } catch (error) {
    if (!isMissingTable(error) && !isMissingColumn(error)) throw error;
    return false;
  }
}

/** Null while the table does not exist; safe inside a transaction. */
export async function requestsOfClaim(
  exec: Executor,
  claimId: string
): Promise<ClientRequestRow[] | null> {
  try {
    return await exec.transaction((tx: any) =>
      tx
        .select()
        .from(clientRequests)
        .where(eq(clientRequests.claimId, claimId))
        .orderBy(asc(clientRequests.createdAt))
    );
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    return null;
  }
}

/** Opens and closes the tasks so that they match the requests. */
export async function syncRequestTasks(
  tx: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string },
  opts: {
    /** The client just gave this request a date: its task moves there. */
    movedDate?: string;
  } = {}
): Promise<void> {
  const requests = await requestsOfClaim(tx, claimId);
  if (!requests?.length) return;
  const [claim] = await tx
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      ended: sql<EndedState | null>`${endedState}`,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  const live =
    !!claim && !claim.ended && resolveCaseType(claim) === 'drv_refund';
  // Of the newest letter about it; the request holds its first letter's.
  const deadlines = await officeDeadlinesOf(tx, requests);
  const done: string[] = [];
  for (const r of requests) {
    const source = { type: 'client_request' as const, id: r.id };
    const about = r.title ?? undefined;

    if (live && r.state === 'received')
      await openForSource(tx, {
        type: 'correction_review',
        dedupeKey: checkKey(r.id),
        source,
        claimId,
        title: CHECK_TITLES[r.kind],
        detail: about,
        hardDeadline: deadlines.get(r.id),
        receivedAt: r.receivedAt ?? new Date(),
        rule: r.kind === 'correction' ? 'correction_uploaded' : 'client_answer',
        actorId: by.actorId,
        reopenReason: by.reason,
      });
    else done.push(checkKey(r.id));

    if (live && isActive(r.state) && r.helpAskedAt)
      await openForSource(tx, {
        type: 'client_request',
        dedupeKey: helpKey(r.id),
        source,
        claimId,
        title: 'Client needs help with a request',
        detail: about,
        hardDeadline: deadlines.get(r.id),
        receivedAt: r.helpAskedAt,
        rule: 'client_needs_help',
        reopenReason: 'The client asked for help again',
      });
    else done.push(helpKey(r.id));

    if (live && r.state === 'open' && r.expectedDate)
      await openForSource(tx, {
        type: 'client_request',
        dedupeKey: moreTimeKey(r.id),
        source,
        claimId,
        title: 'Client asked for more time: check what is still missing',
        detail: about,
        dueDate: r.expectedDate,
        moveDueDate: opts.movedDate === r.id,
        notAfterDeadline: true,
        hardDeadline: deadlines.get(r.id),
        receivedAt: new Date(),
        rule: 'client_needs_time',
        reopenReason: 'The client asked for more time again',
      });
    else done.push(moreTimeKey(r.id));

    const officeDeadline = deadlines.get(r.id) ?? null;
    if (live && clientDateTooLate({ ...r, officeDeadline }))
      await openForSource(tx, {
        type: 'client_request',
        dedupeKey: lateDateKey(r.id),
        source,
        claimId,
        title:
          'Client’s date is after the office deadline: set a new date and tell the client',
        detail: about,
        notAfterDeadline: true,
        hardDeadline: officeDeadline,
        receivedAt: new Date(),
        rule: 'client_date_too_late',
        reopenReason: 'The client’s date is after the office deadline again',
      });
    else done.push(lateDateKey(r.id));
  }
  if (done.length)
    await closeForSource(
      tx,
      { dedupeKeys: done },
      by,
      claim?.ended === 'withdrawn' ? 'cancelled' : 'done'
    );
  // Loaded on use: that folder imports this one. Its trouble (a table not
  // migrated yet) must not undo the tasks above.
  await guarded(tx, 'requests with a date', { claimId }, async (inner) => {
    const { officeRequestsChanged } =
      await import('../client-reminders/office-request-changed');
    await officeRequestsChanged(inner, claimId, by);
  });
}
