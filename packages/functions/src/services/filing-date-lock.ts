/**
 * Who set the earliest filing date of a GPR claim (launch handover v1.2
 * ch. 03 "Eligibility after order": a manager decides, and the corrected
 * date is part of "Eligible later"). The decision itself is the record:
 * claims.eligibility_decisions, services/eligibility-decisions.ts.
 */

import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { eligibilityDecisions as decisions } from '../drizzle/schema/eligibility-decisions';

export const FILING_DATE_DECIDED =
  'A manager decided “Eligible later”, so only a manager can set, change or clear the earliest filing date. Please ask a manager.';

/**
 * The filing date is a manager's: the last decision is "Eligible later".
 * Also while the date is empty. Ends when a manager finds the claim eligible;
 * closing the claim and opening it again does not end it.
 */
export async function filingDateDecided(
  claim: { id: string },
  exec: any = db
): Promise<boolean> {
  return whenTableExists(
    () =>
      // A savepoint: a missing table must not end the caller's transaction.
      exec.transaction(async (tx: any) => {
        const [last] = await tx
          .select({ kind: decisions.kind })
          .from(decisions)
          .where(
            and(
              eq(decisions.claimId, claim.id),
              inArray(decisions.kind, ['eligible', 'eligible_later'])
            )
          )
          .orderBy(desc(decisions.createdAt))
          .limit(1);
        return last?.kind === 'eligible_later';
      }),
    false
  );
}
