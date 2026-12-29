/**
 * Funds typed in by hand (POST /api/admin/payout/claims/:id/funds) that are
 * already known elsewhere: a statement line that came back from a cancelled
 * release, or money recorded on another case. Recording them again moves
 * money between cases, which only a manager may do (handover v1.2 ch. 07).
 * The duplicate check of PayoutFlowService only looks at the same case.
 */

import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { payoutReleases } from '../../drizzle/schema/payout';
import { statementLines } from '../../drizzle/schema/payout-queue';

export async function bookedElsewhere(input: {
  claimId: string;
  amountEur: number;
  valueDate: string;
  reference?: string | null;
}): Promise<'returned_line' | 'other_case' | null> {
  const amount = input.amountEur.toFixed(2);
  const reference = (input.reference ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const sameReference = (column: unknown) =>
    reference
      ? sql`lower(regexp_replace(trim(${column}), '\\s+', ' ', 'g')) = ${reference}`
      : undefined;

  const [line] = await db
    .select({ id: statementLines.id })
    .from(statementLines)
    .where(
      and(
        or(
          and(
            eq(statementLines.amount, amount),
            eq(statementLines.valueDate, input.valueDate)
          ),
          sameReference(statementLines.reference)
        ),
        // Assigned again meanwhile: that case's release is found below.
        isNull(statementLines.claimId),
        sql`exists (select 1 from shared.audit_logs a where a.action = 'payout_release_cancelled' and a.details->'statementLinesReopened' @> to_jsonb(array[${statementLines.id}::text]))`
      )
    )
    .limit(1);
  if (line) return 'returned_line';

  // Cancelled releases count too: that money was booked to the other case.
  const [release] = await db
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(
      and(
        ne(payoutReleases.claimId, input.claimId),
        or(
          and(
            eq(payoutReleases.amountReceivedEur, amount),
            eq(payoutReleases.valueDate, input.valueDate)
          ),
          sameReference(payoutReleases.statementReference)
        )
      )
    )
    .limit(1);
  return release ? 'other_case' : null;
}
