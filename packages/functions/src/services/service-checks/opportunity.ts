/**
 * Who may have another German pension ("Other refunds from Germany",
 * handover v1.2 ch. 10), and the event that says so.
 */
import { and, eq, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { logger, toErrorMeta } from '../../utils/logger';
import { recordServiceEvent } from '../service-events';
import type { Exec } from './facts';

/** A refund of the client's own pension, ordered with us. */
export const ownRefund = (
  claim: Pick<
    typeof claimsTable.$inferSelect,
    'caseType' | 'pensionType' | 'applicationId' | 'claimType' | 'payoutOnly'
  >
): boolean =>
  resolveCaseType(claim) === 'drv_refund' &&
  // The employers on it are those of the late spouse.
  claim.claimType !== 'surviving_spouse' &&
  !claim.payoutOnly;

/** A client with a company pension claim of their own is not invited. */
export async function hasOtherService(
  userId: string,
  claimId: string,
  exec: Exec = db
): Promise<boolean> {
  const others = await exec
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.userId, userId),
        ne(claimsTable.id, claimId),
        ne(claimsTable.status, 'draft')
      )
    );
  return others.some(
    (o: (typeof others)[number]) => resolveCaseType(o) !== 'drv_refund'
  );
}

type Tx = Exclude<Parameters<typeof recordServiceEvent>[1], undefined>;

/**
 * The order of a refund: this client may have another pension, whether or
 * not we ever offer the check. Same key as the offer (`service_offered`), so
 * a report can set one against the other. Orders from before this was added
 * have none. Runs on the order's transaction in a savepoint of its own and
 * never throws: the order goes through without the event.
 */
export async function recordOpportunity(
  claim: Parameters<typeof ownRefund>[0] & { id: string; userId: string },
  occurredAt: Date,
  tx: Tx & Exec
): Promise<void> {
  if (!ownRefund(claim)) return;
  try {
    await tx.transaction(async (within: Tx & Exec) => {
      if (await hasOtherService(claim.userId, claim.id, within)) return;
      await recordServiceEvent(
        {
          event: 'service_opportunity',
          key: `other_refunds:${claim.id}`,
          occurredAt,
          userId: claim.userId,
          service: 'company_pension',
          originService: 'gpr',
          originClaimId: claim.id,
          source: 'claim_submission',
        },
        within
      );
    });
  } catch (error) {
    logger.error('Opportunity of another pension not recorded', {
      claimId: claim.id,
      ...toErrorMeta(error),
    });
  }
}
