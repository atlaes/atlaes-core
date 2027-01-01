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
  'A manager decided the earliest filing date (“Eligible later”), so only a manager can change it. Please ask a manager.';

/**
 * The date on the claim comes from a manager's decision. Until a manager
 * finds the claim eligible or takes the date off; closing the claim and
 * opening it again changes nothing about the date.
 */
export async function filingDateDecided(
  claim: { id: string; fileFrom: string | null },
  exec: any = db
): Promise<boolean> {
  if (!claim.fileFrom) return false;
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
