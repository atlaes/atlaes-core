/**
 * Funds about to be booked to a case that are already known elsewhere: a
 * statement line that came back from a cancelled release, or money recorded
 * on another case. Booking them again moves money between cases, which only
 * a manager may do (handover v1.2 ch. 07). The duplicate check of
 * PayoutFlowService only looks at the same case.
 *
 * The amount always has to agree. On top of that either the reference is
 * the same or the value date is. Two different references on the same day
 * are two credits, however equal they look, but only while the other
 * booking stands: money that was returned or cancelled is looking for its
 * case, and a reference typed by hand does not make it another credit.
 */

import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs } from '../../drizzle/schema/shared';
import { payoutReleases } from '../../drizzle/schema/payout';
import { statementLines } from '../../drizzle/schema/payout-queue';

export interface BookedElsewhere {
  kind: 'returned_line' | 'other_case';
  /** The case the money was booked to. */
  claimId: string;
  /** Its release: cancelled for a returned line. */
  releaseId: string | null;
  statementLineId: string | null;
}

export async function bookedElsewhere(input: {
  claimId: string;
  amountEur: number;
  valueDate: string;
  reference?: string | null;
}): Promise<BookedElsewhere | null> {
  const amount = input.amountEur.toFixed(2);
  const reference = (input.reference ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const sameCredit = (
    valueDate: unknown,
    column: unknown,
    undone: ReturnType<typeof sql>
  ) => {
    const known = sql`lower(regexp_replace(trim(coalesce(${column}, '')), '\\s+', ' ', 'g'))`;
    return reference
      ? sql`(${known} = ${reference} or (${valueDate} = ${input.valueDate} and (${known} = '' or ${undone})))`
      : sql`${valueDate} = ${input.valueDate}`;
  };

  const [line] = await db
    .select({
      id: statementLines.id,
      claimId: auditLogs.resourceId,
      releaseId: sql<string | null>`${auditLogs.details}->>'releaseId'`,
    })
    .from(statementLines)
    .innerJoin(
      auditLogs,
      and(
        eq(auditLogs.action, 'payout_release_cancelled'),
        sql`${auditLogs.details}->'statementLinesReopened' @> to_jsonb(array[${statementLines.id}::text])`
      )
    )
    .where(
      and(
        eq(statementLines.amount, amount),
        sameCredit(
          statementLines.valueDate,
          statementLines.reference,
          sql`true`
        ),
        // Assigned again meanwhile: that case's release is found below.
        isNull(statementLines.claimId)
      )
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  if (line?.claimId)
    return {
      kind: 'returned_line',
      claimId: line.claimId,
      releaseId: line.releaseId,
      statementLineId: line.id,
    };

  // Cancelled releases count too: that money was booked to the other case.
  const [release] = await db
    .select({ id: payoutReleases.id, claimId: payoutReleases.claimId })
    .from(payoutReleases)
    .where(
      and(
        ne(payoutReleases.claimId, input.claimId),
        eq(payoutReleases.amountReceivedEur, amount),
        sameCredit(
          payoutReleases.valueDate,
          payoutReleases.statementReference,
          sql`${payoutReleases.status} = 'cancelled'`
        )
      )
    )
    .orderBy(desc(payoutReleases.createdAt))
    .limit(1);
  return release
    ? {
        kind: 'other_case',
        claimId: release.claimId,
        releaseId: release.id,
        statementLineId: null,
      }
    : null;
}

/** On both cases: who moved which credit from where to where, and why. */
export async function auditReassignment(input: {
  from: BookedElsewhere;
  toClaimId: string;
  toReleaseId: string | null;
  amountEur: number;
  valueDate: string;
  reference?: string | null;
  reason: string;
  actorId: string;
}): Promise<void> {
  const { from, toClaimId, toReleaseId, actorId, ...rest } = input;
  const details = {
    ...rest,
    fromClaimId: from.claimId,
    fromReleaseId: from.releaseId,
    statementLineId: from.statementLineId,
    toClaimId,
    toReleaseId,
  };
  const sides = [{ resourceId: toClaimId, otherClaimId: from.claimId }];
  // A returned line can go back to its own case.
  if (from.claimId !== toClaimId)
    sides.push({ resourceId: from.claimId, otherClaimId: toClaimId });
  await db.insert(auditLogs).values(
    sides.map(({ resourceId, otherClaimId }) => ({
      userId: actorId,
      action: 'payout_funds_reassigned',
      resource: 'claim',
      resourceId,
      details: { ...details, otherClaimId },
    }))
  );
}
