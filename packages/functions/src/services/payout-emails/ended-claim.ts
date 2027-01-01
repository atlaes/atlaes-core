/**
 * GPR: funds and decision are matched, but the claim is rejected or the
 * client withdrew. Nobody is invited to sign on its own; staff get a task
 * and ops one internal mail a day until someone decides. A manager can
 * invite the client anyway (PayoutFlowService.inviteAnyway).
 *
 * That decision is kept as a marker in the payout e-mail log, for this
 * release and this cause: a withdrawal after an override asks again.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { hasEffectiveWithdrawal } from '../contract-withdrawal';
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
  releaseId: string,
  exec: Pick<typeof db, 'select'> = db
): Promise<EndedCause[]> {
  if (!readinessGated(claim)) return [];
  const causes: EndedCause[] = [];
  if (claim.status === 'rejected') causes.push('rejected');
  if (await hasEffectiveWithdrawal(claim.id, exec)) causes.push('withdrawn');
  if (!causes.length) return [];
  const decided: { key: string }[] = await exec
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
 * The client withdrew and nobody decided that this payout goes on: the
 * payment to the client is neither listed nor recorded. Every case type;
 * over as soon as the withdrawal is settled.
 */
export async function withdrawalStops(
  claimId: string,
  releaseId: string,
  exec: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  if (!(await hasEffectiveWithdrawal(claimId, exec))) return false;
  const [decided] = await exec
    .select({ key: payoutEmailLog.eventKey })
    .from(payoutEmailLog)
    .where(eq(payoutEmailLog.eventKey, inviteAnywayKey(releaseId, 'withdrawn')))
    .limit(1);
  return !decided;
}

/** The same for several payouts: the ids of the stopped releases. */
export async function stoppedByWithdrawal(
  releases: { id: string; claimId: string }[]
): Promise<Set<string>> {
  if (!releases.length) return new Set();
  const rows: { claimId: string }[] = await db
    .select({ claimId: contractWithdrawals.claimId })
    .from(contractWithdrawals)
    .where(
      inArray(contractWithdrawals.claimId, [
        ...new Set(releases.map((r) => r.claimId)),
      ])
    );
  const claims = new Set(rows.map((r) => r.claimId));
  const out = new Set<string>();
  for (const r of releases)
    if (claims.has(r.claimId) && (await withdrawalStops(r.claimId, r.id)))
      out.add(r.id);
  return out;
}

/**
 * What a manager decides with "Invite anyway": why the client is not
 * invited (GPR) and an open withdrawal, which stops the payment to the
 * client of every case type.
 */
export async function causesToDecide(
  claim: ClaimRow,
  releaseId: string
): Promise<EndedCause[]> {
  const causes = await endedCauses(claim, releaseId);
  if (
    !causes.includes('withdrawn') &&
    (await withdrawalStops(claim.id, releaseId))
  )
    causes.push('withdrawn');
  return causes;
}

export interface InviteDecision {
  at: string | null;
  by: string | null;
  reason: string;
  causes: EndedCause[];
}

/** Managers' "Invite anyway" decisions per release, latest first. */
export async function inviteDecisions(
  claimId: string
): Promise<Map<string, InviteDecision[]>> {
  const rows = await db
    .select({
      at: auditLogs.createdAt,
      by: users.email,
      details: auditLogs.details,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.userId))
    .where(
      and(
        eq(auditLogs.resourceId, claimId),
        eq(auditLogs.action, 'payout_invite_anyway')
      )
    )
    .orderBy(desc(auditLogs.createdAt));
  const out = new Map<string, InviteDecision[]>();
  for (const { at, by, details } of rows) {
    const d = details as {
      releaseId: string;
      causes: EndedCause[];
      reason: string;
    };
    out.set(d.releaseId, [
      ...(out.get(d.releaseId) ?? []),
      {
        at: at?.toISOString() ?? null,
        by,
        reason: d.reason,
        causes: d.causes,
      },
    ]);
  }
  return out;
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
