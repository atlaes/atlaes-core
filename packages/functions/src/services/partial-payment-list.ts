/**
 * Refunds of which less arrived than the decision pays out, and that no
 * follow-up task covers: mostly payments matched before that task existed
 * (partial-payment.ts). Only reading; a person decides case by case whether
 * to follow up. GPR only.
 */
import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { payableCents, restKey, syncMissingRest } from './partial-payment';
import { caseReference } from './payout-flow/refund-documents';

export interface PartialPayment {
  claimId: string;
  /** The latest credit of the decision; a task is opened for it. */
  releaseId: string;
  client: string;
  reference: string;
  payableEur: string;
  receivedEur: string;
  missingEur: string;
  /** How many credits arrived, and the day of the latest. */
  credits: number;
  lastOn: string;
}

const eur = (c: number) => (c / 100).toFixed(2);

export async function partialPayments(
  only?: string
): Promise<PartialPayment[]> {
  const rows: {
    release: typeof payoutReleases.$inferSelect;
    decision: typeof payoutDecisions.$inferSelect;
    claim: typeof claimsTable.$inferSelect;
  }[] = await db
    .select({
      release: payoutReleases,
      decision: payoutDecisions,
      claim: claimsTable,
    })
    .from(payoutReleases)
    .innerJoin(
      payoutDecisions,
      eq(payoutDecisions.id, payoutReleases.decisionId)
    )
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(
      and(
        ne(payoutReleases.status, 'cancelled'),
        isNotNull(payoutReleases.matchedAt),
        only ? eq(payoutReleases.claimId, only) : undefined
      )
    )
    .orderBy(payoutReleases.matchedAt);
  const byDecision = new Map<string, typeof rows>();
  for (const r of rows)
    if (resolveCaseType(r.claim) === 'drv_refund')
      byDecision.set(r.decision.id, [
        ...(byDecision.get(r.decision.id) ?? []),
        r,
      ]);
  const short = [...byDecision.values()].flatMap((credits) => {
    const payable = payableCents(credits[0].decision);
    const received = credits.reduce(
      (sum, r) => sum + Math.round(Number(r.release.amountReceivedEur) * 100),
      0
    );
    return payable !== null && received < payable
      ? [{ credits, payable, received }]
      : [];
  });
  if (!short.length) return [];
  // Open or completed: somebody has it, or has dealt with it.
  const known: { key: string | null }[] = await db
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      inArray(
        staffTasks.dedupeKey,
        short.flatMap((s) => s.credits.map((r) => restKey(r.release.id)))
      )
    );
  const keys = new Set(known.map((t) => t.key));
  return short
    .filter((s) => !s.credits.some((r) => keys.has(restKey(r.release.id))))
    .map(({ credits, payable, received }) => {
      const { claim, release } = credits[credits.length - 1];
      return {
        claimId: claim.id,
        releaseId: release.id,
        client:
          [claim.firstName, claim.lastName].filter(Boolean).join(' ') ||
          'Unnamed',
        reference: caseReference(claim),
        payableEur: eur(payable),
        receivedEur: eur(received),
        missingEur: eur(payable - received),
        credits: credits.length,
        lastOn: credits
          .map((r) => r.release.valueDate)
          .sort()
          .pop()!,
      };
    })
    .sort((a, b) => a.lastOn.localeCompare(b.lastOn));
}

/** Staff want it followed up: the usual task. false: nothing to open. */
export async function followUpPartial(
  claimId: string,
  releaseId: string,
  actorId: string
): Promise<boolean> {
  const found = (await partialPayments(claimId)).some(
    (p) => p.releaseId === releaseId
  );
  if (found) await syncMissingRest(db, claimId, actorId, releaseId);
  return found;
}
