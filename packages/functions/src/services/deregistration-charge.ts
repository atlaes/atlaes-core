/**
 * Paid deregistration without its charge (handover v1.2 ch. 05 "Proof of
 * deregistration", ch. 07 "Deregistration"). The service, the fee and the
 * proof are separate facts; this only compares them and says so. It never
 * adds the fee: staff do that on the claim, once the client agreed.
 */

import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';

export type DeregistrationCharge =
  /** No paid service known, or it is charged. */
  | 'ok'
  /** Ordered and not charged; no proof that the work is done yet. */
  | 'ordered_not_charged'
  /** Done and not charged: staff can still add it. */
  | 'done_not_charged'
  /** Found after the fee lock: ATLAES absorbs it, nothing to do. */
  | 'absorbed';

export interface DeregistrationFacts {
  /** The client ordered the service in the application. */
  ordered: boolean;
  /** Staff attached a certificate ATLAES obtained as the paid service. */
  done: boolean;
  /** The surcharge is switched on. */
  charged: boolean;
  /** Fixed on the live release; null while no funds are recorded. */
  appliedEur: number | null;
}

export function deregistrationCharge(
  f: DeregistrationFacts
): DeregistrationCharge {
  if (!f.ordered && !f.done) return 'ok';
  if (f.appliedEur !== null) return f.appliedEur > 0 ? 'ok' : 'absorbed';
  if (f.charged) return 'ok';
  return f.done ? 'done_not_charged' : 'ordered_not_charged';
}

/** `exec`: a transaction, to see what it wrote. GPR claims only. */
export async function deregistrationChargeOf(
  claimId: string,
  exec: Pick<typeof db, 'select'> = db
): Promise<DeregistrationCharge> {
  const [claim] = await exec
    .select({
      ordered: claimsTable.deregistrationServiceRequested,
      charged: claimsTable.deregistrationSurcharge,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim || resolveCaseType(claim) !== 'drv_refund') return 'ok';
  const [done] = await exec
    .select({ id: claimWorkflowStates.id })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, claimId),
        sql`${claimWorkflowStates.metadata}->>'action' = 'abmeldung_attached'`,
        sql`${claimWorkflowStates.metadata}->>'paidService' = 'true'`
      )
    )
    .limit(1);
  const [live] = await exec
    .select({ applied: payoutReleases.deregistrationSurchargeEur })
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        ne(payoutReleases.status, 'cancelled')
      )
    )
    // Any release that carries the fee settles it.
    .orderBy(sql`${payoutReleases.deregistrationSurchargeEur} desc nulls last`)
    .limit(1);
  return deregistrationCharge({
    ordered: claim.ordered ?? false,
    done: !!done,
    charged: claim.charged,
    appliedEur: live ? Number(live.applied ?? 0) : null,
  });
}
