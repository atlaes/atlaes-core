/**
 * What customer service sees of the payment portal: how far the operator is,
 * the questions, and the line for "Needs attention" on Payouts.
 */

import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { summitfxBookings } from '../../drizzle/schema/summitfx';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import { OpsSettingsService } from '../ops-settings';
import { PayoutFlowError, PayoutFlowService, type Actor } from '../payout-flow';
import { lockRelease } from '../payout-flow/bank-change';
import { todayBerlin } from '../payout-flow/deadlines';
import { readinessGated } from '../payout-flow/readiness';
import { voidRow } from '.';
import { confirmedDispatches } from './confirmed';
import { STEP_LABELS, openSteps, statesOf } from './state';

export interface PortalProgress {
  /** The portal is the only place where a dispatch is recorded. */
  enabled: boolean;
  releases: {
    releaseId: string;
    setUpOn: string | null;
    bookedOn: string | null;
    sentOn: string | null;
    /** What SummitFX confirmed; a manager may have corrected it since. */
    confirmed: {
      amount: number;
      currency: string;
      sentOn: string;
      expectedArrival: string | null;
    } | null;
    /** What SummitFX still has to do, the first one in turn. */
    outstanding: string | null;
    question: { id: string; message: string; askedOn: string } | null;
    answered: { message: string; answer: string; answeredOn: string }[];
  }[];
}

export async function progressOf(claimId: string): Promise<PortalProgress> {
  const { enabled } = await OpsSettingsService.summitFxPortal({ fresh: true });
  const pairs = await db
    .select({ release: payoutReleases, claim: claimsTable })
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        eq(payoutReleases.route, 'B'),
        ne(payoutReleases.status, 'cancelled')
      )
    )
    .orderBy(asc(payoutReleases.createdAt));
  const states = await statesOf(pairs.filter((p) => readinessGated(p.claim)));
  const dispatches = await confirmedDispatches(
    db,
    states.map((s) => s.release.id)
  );
  return {
    enabled,
    releases: states.map((s) => {
      const sentOn = s.release.onwardTransferDate;
      const d = sentOn ? dispatches.get(s.release.id) : undefined;
      return {
        releaseId: s.release.id,
        setUpOn: s.setup ? todayBerlin(s.setup.setUpAt) : null,
        bookedOn: s.booking?.bookedOn ?? null,
        sentOn,
        confirmed: d
          ? {
              amount: Number(d.amount),
              currency: d.currency,
              sentOn: d.sentOn,
              expectedArrival: d.expectedArrival,
            }
          : null,
        outstanding: sentOn ? null : STEP_LABELS[openSteps(s)[0]],
        question:
          s.question && !sentOn
            ? {
                id: s.question.id,
                message: s.question.message,
                askedOn: todayBerlin(s.question.askedAt),
              }
            : null,
        answered: s.questions
          .filter((q) => q.resolvedAt && q.answer)
          .map((q) => ({
            message: q.message,
            answer: q.answer!,
            answeredOn: todayBerlin(q.resolvedAt!),
          })),
      };
    }),
  };
}

/**
 * A manager takes a wrong booking back before the dispatch, e.g. one with a
 * wrong date; the operator then records it again.
 */
export async function takeBookingBack(
  claimId: string,
  releaseId: string,
  reason: string,
  actor: Actor
): Promise<{ changed: boolean }> {
  const why = reason.trim();
  if (!why) throw new PayoutFlowError('Enter a reason');
  return db.transaction(async (tx: any) => {
    const { release } = await lockRelease(tx, claimId, releaseId);
    if (release.onwardTransferDate)
      throw new PayoutFlowError('The payment is already recorded as sent', 409);
    const [booking] = await tx
      .select()
      .from(summitfxBookings)
      .where(
        and(
          eq(summitfxBookings.releaseId, releaseId),
          isNull(summitfxBookings.voidedAt)
        )
      );
    if (!booking) return { changed: false };
    await voidRow(tx, booking.id, actor.id, why);
    await PayoutFlowService.audit(
      actor,
      'summitfx_booking_taken_back',
      claimId,
      { releaseId, bookingId: booking.id, reason: why },
      tx
    );
    return { changed: true };
  });
}

export interface PortalAlert {
  /** Said behind the alert about a late dispatch. */
  outstanding: string;
  detailsNeeded: boolean;
}

/** Payouts not dispatched yet; empty while the portal is off. */
export async function portalAlerts(
  pairs: {
    r: typeof payoutReleases.$inferSelect;
    c: typeof claimsTable.$inferSelect;
  }[]
): Promise<Map<string, PortalAlert>> {
  const out = new Map<string, PortalAlert>();
  try {
    if (!(await OpsSettingsService.summitFxPortal()).enabled) return out;
    const open = pairs.filter(
      ({ r }) =>
        r.route === 'B' && r.status === 'signed' && !r.onwardTransferDate
    );
    const states = await whenTableExists(
      () => statesOf(open.map(({ r, c }) => ({ release: r, claim: c }))),
      []
    );
    for (const s of states)
      out.set(s.release.id, {
        outstanding: STEP_LABELS[openSteps(s)[0]],
        detailsNeeded: !!s.question,
      });
  } catch (error) {
    // The list of payouts is more important than this line in it.
    logger.error('[SummitFX portal] alerts failed', toErrorMeta(error));
  }
  return out;
}
