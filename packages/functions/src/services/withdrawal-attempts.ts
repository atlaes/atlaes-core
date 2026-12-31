/**
 * A withdrawal from the contract, tried on the site of the other service and
 * refused there. Only noted, once per claim and day: whether the attempt
 * counts as a withdrawal is for the lawyer, and can then be read from here.
 */
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import type { SiteService } from '../utils/site-service';
import { auditLogs } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';

export const WITHDRAWAL_ATTEMPT_OTHER_SITE =
  'contract_withdrawal_attempt_other_site';

/** After the contract was identified. Never stops the answer to the client. */
export async function noteOtherSiteAttempt(attempt: {
  claimId: string;
  /** The site it was tried on. */
  site: SiteService;
  step: 'identify' | 'confirm';
  signedIn: boolean;
}): Promise<void> {
  const { claimId, ...details } = attempt;
  try {
    await db.transaction(async (tx: any) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`withdrawal-attempt:${claimId}`}, 0))`
      );
      const [today] = await tx
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.action, WITHDRAWAL_ATTEMPT_OTHER_SITE),
            eq(auditLogs.resourceId, claimId),
            sql`(${auditLogs.createdAt} at time zone 'Europe/Berlin')::date = (now() at time zone 'Europe/Berlin')::date`
          )
        )
        .limit(1);
      if (today) return;
      const [claim] = await tx
        .select({ userId: claimsTable.userId })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .limit(1);
      await tx.insert(auditLogs).values({
        userId: claim?.userId ?? null,
        action: WITHDRAWAL_ATTEMPT_OTHER_SITE,
        resource: 'claim',
        resourceId: claimId,
        details,
      });
    });
  } catch (error) {
    logger.error('Withdrawal attempt on the other site not noted', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}
