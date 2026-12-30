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
 *
 * For an entry typed by hand (`typed`) neither the reference nor the day
 * separates two credits: the same amount at the same firm around the same
 * time is one, whatever was typed. Two lines of a statement stay two.
 *
 * A credit someone outside the platform handles (outside-handoffs) counts as
 * known too.
 *
 * Called in the transaction that books, under the lock of firm and amount
 * (FundsService), so two people cannot book one credit on two cases.
 */

import { and, desc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { statementLines } from '../../drizzle/schema/payout-queue';
import { outsidePayments } from '../outside-handoffs/view';

/** How far apart the dates of a hand record and its statement line may be. */
export const HAND_RECORD_DAYS = 60;

export interface BookedElsewhere {
  kind: 'returned_line' | 'other_case' | 'outside';
  /** The case the money was booked to; null: handled outside. */
  claimId: string | null;
  /** Its release: cancelled for a returned line. */
  releaseId: string | null;
  statementLineId: string | null;
}

/** For staff, when a credit is handled outside the platform. */
export const OUTSIDE_CREDIT =
  'A credit like this one is marked as handled outside the platform. If it is the same money, take it back under Payments first.';

/**
 * Bookings and "Handled outside platform" of one amount at one firm wait
 * for each other. Taken before any statement line is locked.
 */
export const lockCredit = (
  tx: any,
  lawFirmId: string | null,
  amountEur: number
) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`funds:${lawFirmId ?? ''}:${amountEur.toFixed(2)}`}, 0))`
  );

export async function bookedElsewhere(
  tx: any,
  input: {
    claimId: string;
    amountEur: number;
    valueDate: string;
    reference?: string | null;
    /** Entered by staff, not a line of a statement. */
    typed?: boolean;
  }
): Promise<BookedElsewhere | null> {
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

  const [firm] = input.typed
    ? await tx
        .select({ id: claimsTable.lawFirmId })
        .from(claimsTable)
        .where(eq(claimsTable.id, input.claimId))
        .limit(1)
    : [];
  const near = (valueDate: unknown, firmId: unknown) =>
    input.typed
      ? sql`(${firmId} is not distinct from ${firm?.id ?? null}::uuid and abs(${valueDate} - ${input.valueDate}::date) <= ${HAND_RECORD_DAYS})`
      : undefined;

  const [line] = await tx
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
        or(
          sameCredit(
            statementLines.valueDate,
            statementLines.reference,
            sql`true`
          ),
          near(statementLines.valueDate, statementLines.lawFirmId)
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
  const [release] = await tx
    .select({ id: payoutReleases.id, claimId: payoutReleases.claimId })
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(
      and(
        ne(payoutReleases.claimId, input.claimId),
        eq(payoutReleases.amountReceivedEur, amount),
        or(
          sameCredit(
            payoutReleases.valueDate,
            payoutReleases.statementReference,
            sql`${payoutReleases.status} = 'cancelled'`
          ),
          near(payoutReleases.valueDate, claimsTable.lawFirmId)
        )
      )
    )
    .orderBy(desc(payoutReleases.createdAt))
    .limit(1);
  if (release)
    return {
      kind: 'other_case',
      claimId: release.claimId,
      releaseId: release.id,
      statementLineId: null,
    };

  const [outside] = await outsidePayments(
    and(
      eq(statementLines.amount, amount),
      or(
        sameCredit(
          statementLines.valueDate,
          statementLines.reference,
          sql`false`
        ),
        near(statementLines.valueDate, statementLines.lawFirmId)
      )
    ),
    tx
  );
  return outside
    ? {
        kind: 'outside',
        claimId: null,
        releaseId: null,
        statementLineId: outside.statementLineId,
      }
    : null;
}

/**
 * On both cases: who moved which credit from where to where, and why.
 * Written in the transaction of the booking.
 */
export async function auditReassignment(
  tx: any,
  input: {
    from: BookedElsewhere;
    toClaimId: string;
    toReleaseId: string | null;
    amountEur: number;
    valueDate: string;
    reference?: string | null;
    reason: string;
    actorId: string;
  }
): Promise<void> {
  const { from, toClaimId, toReleaseId, actorId, ...rest } = input;
  const details = {
    ...rest,
    fromClaimId: from.claimId,
    fromReleaseId: from.releaseId,
    statementLineId: from.statementLineId,
    toClaimId,
    toReleaseId,
  };
  const sides: { resourceId: string; otherClaimId: string | null }[] = [
    { resourceId: toClaimId, otherClaimId: from.claimId },
  ];
  // A returned line can go back to its own case.
  if (from.claimId && from.claimId !== toClaimId)
    sides.push({ resourceId: from.claimId, otherClaimId: toClaimId });
  await tx.insert(auditLogs).values(
    sides.map(({ resourceId, otherClaimId }) => ({
      userId: actorId,
      action: 'payout_funds_reassigned',
      resource: 'claim',
      resourceId,
      details: { ...details, otherClaimId },
    }))
  );
}
