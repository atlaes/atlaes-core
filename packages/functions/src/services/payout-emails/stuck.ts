/**
 * E-mails to clients that are still "sending" long after they were started:
 * the server stopped in between. Nobody knows whether the client got them,
 * so they are never sent again by themselves; staff get one task for each.
 */

import { and, eq, lt, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { todayBerlin } from '../payout-flow/deadlines';

/** Sending takes seconds; after this nothing is on its way any more. */
export const STUCK_EMAIL_MS = 60 * 60_000;

export interface StuckEmail {
  claim: typeof claimsTable.$inferSelect;
  key: string;
  releaseId: string | null;
  detail: string;
}

export async function stuckEmails(now: Date): Promise<StuckEmail[]> {
  const rows: {
    log: typeof payoutEmailLog.$inferSelect;
    claim: typeof claimsTable.$inferSelect;
  }[] = await db
    .select({ log: payoutEmailLog, claim: claimsTable })
    .from(payoutEmailLog)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutEmailLog.claimId))
    .where(
      and(
        eq(payoutEmailLog.status, 'sending'),
        ne(payoutEmailLog.template, 'mark'),
        lt(payoutEmailLog.createdAt, new Date(now.getTime() - STUCK_EMAIL_MS))
      )
    )
    .orderBy(payoutEmailLog.createdAt);
  return rows.map(({ log, claim }) => ({
    claim,
    key: `email_stuck:${log.id}`,
    releaseId: log.releaseId,
    detail: `The payout e-mail ${log.template} of ${todayBerlin(log.createdAt)} was started but never confirmed as sent. The client may not have it, and the platform does not send it again. Check whether the client knows, write to the client yourself if needed, then close this task.`,
  }));
}
