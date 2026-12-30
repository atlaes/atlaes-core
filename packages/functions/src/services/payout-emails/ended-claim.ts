/**
 * GPR: funds and decision are matched, but the claim is rejected or the
 * client withdrew. Nobody is invited to sign on its own; staff get a task
 * and ops one internal mail a day until someone decides. A manager can
 * invite the client anyway (PayoutFlowService.inviteAnyway).
 *
 * That decision is kept as a marker in the payout e-mail log, for this
 * release and this cause: a withdrawal after an override asks again.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { hasExistingWithdrawal } from '../contract-withdrawal';
import { sendOpsClaimAttentionEmail } from '../email';
import { mailBrandForClaim } from '../mail-brand';
import { todayBerlin } from '../payout-flow/deadlines';
import { readinessGated } from '../payout-flow/readiness';
import type { EndedCause } from './planner';

type ClaimRow = typeof claimsTable.$inferSelect;

const ALERT = 'payout_ended_claim_alert';

export const inviteAnywayKey = (releaseId: string, cause: EndedCause) =>
  `INVITE_ANYWAY:${releaseId}:${cause}`;

/** Why the client is not invited, as long as no manager decided on it. */
export async function endedCauses(
  claim: ClaimRow,
  releaseId: string
): Promise<EndedCause[]> {
  if (!readinessGated(claim)) return [];
  const causes: EndedCause[] = [];
  if (claim.status === 'rejected') causes.push('rejected');
  if (await hasExistingWithdrawal(claim.id)) causes.push('withdrawn');
  if (!causes.length) return [];
  const decided = await db
    .select({ key: payoutEmailLog.eventKey })
    .from(payoutEmailLog)
    .where(
      inArray(
        payoutEmailLog.eventKey,
        causes.map((c) => inviteAnywayKey(releaseId, c))
      )
    );
  const keys = new Set(decided.map((d) => d.key));
  return causes.filter((c) => !keys.has(inviteAnywayKey(releaseId, c)));
}

/**
 * Internal notice, at most one per case and day, whatever happens to the
 * invoice. Never throws.
 */
export async function alertEndedPayout(
  claim: ClaimRow,
  detail: string,
  now: Date
): Promise<void> {
  const day = todayBerlin(now);
  try {
    const mine: string | null = await db.transaction(async (tx: any) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`ended-claim-alert:${claim.id}`}, 0))`
      );
      const [sent] = await tx
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.resourceId, claim.id),
            eq(auditLogs.action, ALERT),
            sql`${auditLogs.details}->>'day' = ${day}`,
            sql`${auditLogs.details}->>'sent' is distinct from 'false'`
          )
        )
        .limit(1);
      if (sent) return null;
      const [log] = await tx
        .insert(auditLogs)
        .values({
          action: ALERT,
          resource: 'claim',
          resourceId: claim.id,
          details: { day },
        })
        .returning({ id: auditLogs.id });
      return log.id;
    });
    if (!mine) return;
    const name =
      [claim.firstName, claim.lastName].filter(Boolean).join(' ') || claim.id;
    const { adminCaseUrl } = await import('../client-updates');
    const sent = await sendOpsClaimAttentionEmail({
      brand: mailBrandForClaim(claim),
      subject: `Payout needs a decision: ${name}`,
      summary: `A payout is matched for ${name}, but the case has ended. The client is not invited.`,
      detailLines: [detail],
      claimUrl: adminCaseUrl(claim.id),
    }).catch((error: unknown) => {
      logger.error('Payout: ended-claim notice failed', toErrorMeta(error));
      return false;
    });
    // Not sent: the next run of the day may try again.
    if (!sent)
      await db
        .update(auditLogs)
        .set({ details: { day, sent: false } })
        .where(eq(auditLogs.id, mine));
  } catch (error) {
    logger.error('Payout: ended-claim notice failed', {
      claimId: claim.id,
      ...toErrorMeta(error),
    });
  }
}
