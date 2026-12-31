/**
 * What the checks read from the refund claim and the employer directory.
 *
 * Inside a transaction every read takes that transaction as `exec`. A read
 * on the pool there waits for a second connection while others wait for the
 * lock the first one holds: a few requests at once stop the whole server.
 */
import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { db } from '../../utils/db';
import { employerSchemeEvidence } from '../../drizzle/schema/employer-evidence';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { drvRejectionMessages } from '../../drizzle/schema/drv-rejections';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { employers } from '../../drizzle/schema/shared';
import type { EmployerKind, EmployerScheme } from '../../utils/employers';
import type { EmployerFacts, RefundFacts } from '../../utils/service-checks';
import { endedState, type EndedState } from '../claim-ended';
import { claimCase } from '../client-updates/case-columns';
import { newsTold } from '../client-updates/told';
import { fold } from '../employer-directory';
import { answeredRejections, laterFiling, sinceRecorded } from '../filings';
import { readinessGated } from '../payout-flow/readiness';

export type Exec = Pick<typeof db, 'select'>;
type ClaimRow = typeof claimsTable.$inferSelect;

export async function claimOf(
  claimId: string,
  exec: Exec = db
): Promise<{ claim: ClaimRow; ended: EndedState | null } | null> {
  const [row] = await exec
    .select({ claim: claimsTable, ended: endedState })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  return row
    ? { claim: row.claim, ended: row.ended as EndedState | null }
    : null;
}

/**
 * Did the client hear of this decision? Invited to its review or its payout,
 * told in an update or a message, or on a route where publishing it shows it
 * to them at once.
 */
async function decisionTold(
  claim: ClaimRow,
  decision: { id: string; reviewOutcome: string | null },
  exec: Exec
): Promise<boolean> {
  if (!readinessGated(claim) || decision.reviewOutcome) return true;
  const [[invited], [mailed]] = await Promise.all([
    exec
      .select({ id: payoutReleases.id })
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.claimId, claim.id),
          ne(payoutReleases.status, 'cancelled'),
          or(
            isNotNull(payoutReleases.invitedAt),
            isNotNull(payoutReleases.signedAt)
          )
        )
      )
      .limit(1),
    exec
      .select({ id: payoutEmailLog.id })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.eventKey, `RI:${decision.id}`))
      .limit(1),
  ]);
  if (invited || mailed) return true;
  const [row] = await exec
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, claim.id))
    .limit(1);
  const later = await laterFiling(claim.id, exec);
  const sent = await exec
    .select({
      createdAt: clientUpdateTasks.createdAt,
      templateKey: clientUpdateTasks.templateKey,
      variables: clientUpdateTasks.variables,
      sentAt: clientUpdateTasks.sentAt,
    })
    .from(clientUpdateTasks)
    .where(
      and(
        eq(clientUpdateTasks.claimId, claim.id),
        eq(clientUpdateTasks.status, 'sent')
      )
    );
  const told = await newsTold(row, sinceRecorded(sent, later), later, exec);
  return told.includes('decision');
}

export async function refundFacts(
  claimId: string,
  exec: Exec = db
): Promise<RefundFacts> {
  const found = await claimOf(claimId, exec);
  const [decision] = found
    ? await exec
        .select({
          id: payoutDecisions.id,
          reviewOutcome: payoutDecisions.reviewOutcome,
        })
        .from(payoutDecisions)
        .where(
          and(
            eq(payoutDecisions.claimId, claimId),
            isNotNull(payoutDecisions.publishedAt)
          )
        )
        .orderBy(desc(payoutDecisions.publishedAt))
        .limit(1)
    : [];
  if (found && decision)
    return {
      approved: true,
      told: await decisionTold(found.claim, decision, exec),
      rejected: false,
    };
  // Published to the client, and not filed again after it.
  const [latest] = await exec
    .select({ id: drvRejectionMessages.rejectionId })
    .from(drvRejectionMessages)
    .where(
      and(
        eq(drvRejectionMessages.claimId, claimId),
        eq(drvRejectionMessages.status, 'sent')
      )
    )
    .orderBy(desc(drvRejectionMessages.sentAt))
    .limit(1);
  return {
    approved: false,
    told: false,
    rejected:
      !!latest && !(await answeredRejections([claimId], exec)).has(latest.id),
  };
}

/**
 * The directory entry with exactly this name (or one of its other names),
 * when there is only one. A similar name is no evidence about an employer.
 */
export async function employerFacts(
  names: readonly string[],
  exec: Exec = db
): Promise<(EmployerFacts & { id: string | null })[]> {
  if (!names.length) return [];
  const all: {
    id: string;
    name: string;
    aliases: string[] | null;
    kind: string | null;
  }[] = await exec
    .select({
      id: employers.id,
      name: employers.name,
      aliases: employers.aliases,
      kind: employers.kind,
    })
    .from(employers)
    .where(eq(employers.isActive, true));
  const byKey = new Map<string, typeof all>();
  for (const e of all)
    for (const key of new Set([e.name, ...(e.aliases ?? [])].map(fold)))
      if (key) byKey.set(key, [...(byKey.get(key) ?? []), e]);
  const found = names.map((name) => {
    const hits = byKey.get(fold(name)) ?? [];
    return { name, entry: hits.length === 1 ? hits[0] : null };
  });
  const ids = found.flatMap((f) => (f.entry ? [f.entry.id] : []));
  const evidence: { employerId: string; scheme: EmployerScheme }[] = ids.length
    ? await exec
        .select({
          employerId: employerSchemeEvidence.employerId,
          scheme: employerSchemeEvidence.scheme,
        })
        .from(employerSchemeEvidence)
        .where(
          and(
            inArray(employerSchemeEvidence.employerId, ids),
            isNull(employerSchemeEvidence.withdrawnAt)
          )
        )
    : [];
  return found.map(({ name, entry }) => ({
    id: entry?.id ?? null,
    name: entry?.name ?? name,
    kind: (entry?.kind as EmployerKind | null) ?? null,
    schemes: evidence
      .filter((e) => e.employerId === entry?.id)
      .map((e) => e.scheme),
  }));
}
