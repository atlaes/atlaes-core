/**
 * Where a SummitFX payout stands for the operator of the payment portal
 * (launch task 114), from what is recorded: the signed instruction, the law
 * firm's transfers and the operator's own records. Reads only.
 *
 * The operator works on "cleared" payouts: GPR, signed, SummitFX, the bank
 * details reviewed, nothing on hold, the claim neither withdrawn nor
 * rejected, and not dispatched yet. A replaced
 * instruction starts again with the recipient; a funding transfer that
 * changed after the booking makes that booking void.
 */

import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import {
  payoutLines,
  type PayoutLineRow,
} from '../../drizzle/schema/payout-queue';
import {
  summitfxAllocations,
  summitfxBookings,
  summitfxQuestions,
  summitfxSetups,
  type SummitfxAllocation,
  type SummitfxBooking,
  type SummitfxQuestion,
  type SummitfxSetup,
} from '../../drizzle/schema/summitfx';
import { db } from '../../utils/db';
import { endedCauses } from '../payout-emails/ended-claim';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { clientDueCents } from '../payout-flow/due';
import { readinessGated } from '../payout-flow/readiness';
import {
  openTransferReports,
  replacedSent,
} from '../payout-flow/release-holds';
import { clientTransfer, type ClientTransfer } from '../payout-queue/lines';

type Reader = Pick<typeof db, 'select'>;
type ReleaseRow = typeof payoutReleases.$inferSelect;
type ClaimRow = typeof claimsTable.$inferSelect;

export type PortalStep = 'setup' | 'funding' | 'booking' | 'dispatch';

export const STEP_LABELS: Record<PortalStep, string> = {
  setup: 'recipient not set up',
  funding: 'waiting for the funding',
  booking: 'payment not booked',
  dispatch: 'dispatch not confirmed',
};

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

export interface PortalState {
  release: ReleaseRow;
  claim: ClaimRow;
  lines: PayoutLineRow[];
  transfer: ClientTransfer | null;
  dueCents: number;
  /** Of the instruction in force. */
  setup: SummitfxSetup | null;
  /** The recipient of an earlier instruction had been set up. */
  replacedSetup: boolean;
  /** In force and still backed by its funding transfers. */
  booking: SummitfxBooking | null;
  /** On record, but the instruction or the funding has changed since. */
  staleBooking: SummitfxBooking | null;
  /** Open and about the instruction in force. */
  question: SummitfxQuestion | null;
  questions: SummitfxQuestion[];
  /** SummitFX pays again after a return: not before this day. */
  retryFrom: IsoDate | null;
}

/** Every step still to do, the one in turn first. */
export function openSteps(
  s: Pick<PortalState, 'setup' | 'booking' | 'transfer'>
): PortalStep[] {
  const steps: PortalStep[] = [];
  if (!s.setup) steps.push('setup');
  if (!s.transfer?.completedOn) steps.push('funding');
  if (!s.booking) steps.push('booking');
  steps.push('dispatch');
  return steps;
}

/** The lists the payout is on; both of the first two at once is normal. */
export function queuesOf(
  s: Pick<PortalState, 'setup' | 'booking' | 'transfer'>
): ('setup' | 'booking' | 'dispatch')[] {
  if (s.setup && s.booking) return ['dispatch'];
  return [
    ...(s.setup ? [] : (['setup'] as const)),
    // From the first funding transfer on.
    ...(!s.booking && (s.transfer?.sent ?? 0) > 0
      ? (['booking'] as const)
      : []),
  ];
}

/** The same transfers, each paid as it was when it was booked. */
export function bookingHolds(
  allocations: Pick<
    SummitfxAllocation,
    'payoutLineId' | 'amount' | 'paidOn' | 'paidAt'
  >[],
  lines: Pick<
    PayoutLineRow,
    'id' | 'kind' | 'status' | 'amount' | 'paidOn' | 'paidAt'
  >[]
): boolean {
  const client = lines.filter((l) => l.kind === 'client');
  return (
    client.length > 0 &&
    client.length === allocations.length &&
    client.every((l) => {
      const a = allocations.find((x) => x.payoutLineId === l.id);
      return (
        !!a &&
        l.status === 'paid' &&
        l.paidOn === a.paidOn &&
        cents(l.amount) === cents(a.amount) &&
        (l.paidAt?.getTime() ?? 0) === (a.paidAt?.getTime() ?? 0)
      );
    })
  );
}

/** First day the payment can have left; null before the booking. */
export function earliestDispatch(
  s: Pick<PortalState, 'booking' | 'retryFrom'>
): IsoDate | null {
  if (!s.booking) return null;
  return s.retryFrom && s.retryFrom > s.booking.bookedOn
    ? s.retryFrom
    : s.booking.bookedOn;
}

const CLEARED = and(
  eq(payoutReleases.status, 'signed'),
  eq(payoutReleases.route, 'B'),
  isNull(payoutReleases.onwardTransferDate),
  isNull(payoutReleases.heldAt),
  isNull(payoutReleases.assignmentStoppedAt),
  isNull(claimsTable.payoutHoldAt),
  eq(claimsTable.payoutDetailsReviewRequired, false),
  ne(claimsTable.status, 'deleted')
);

/** All cleared payouts, or this one if it is; oldest signature first. */
export async function clearedStates(
  exec: Reader = db,
  releaseId?: string
): Promise<PortalState[]> {
  const pairs: { release: ReleaseRow; claim: ClaimRow }[] = await exec
    .select({ release: payoutReleases, claim: claimsTable })
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(
      and(CLEARED, releaseId ? eq(payoutReleases.id, releaseId) : undefined)
    )
    .orderBy(asc(payoutReleases.signedAt), asc(payoutReleases.id));
  const open = pairs.filter(
    ({ release: r, claim }) =>
      readinessGated(claim) &&
      !!r.account &&
      (!r.reviewRequired || !!r.reviewClearedAt)
  );
  const ids = open.map((p) => p.release.id);
  const [replaced, reports] = [
    await replacedSent(ids, exec),
    new Set((await openTransferReports(ids, exec)).map((r) => r.releaseId)),
  ];
  const cleared: typeof open = [];
  for (const p of open)
    if (
      !replaced.has(p.release.id) &&
      !reports.has(p.release.id) &&
      // Withdrawn or rejected, unless a manager decided on it.
      !(await endedCauses(p.claim, p.release.id, exec)).length
    )
      cleared.push(p);
  return statesOf(cleared, exec);
}

/** Whatever their state; for staff. */
export async function statesOf(
  pairs: { release: ReleaseRow; claim: ClaimRow }[],
  exec: Reader = db
): Promise<PortalState[]> {
  const ids = pairs.map((p) => p.release.id);
  if (!ids.length) return [];
  const lines: PayoutLineRow[] = await exec
    .select()
    .from(payoutLines)
    .where(
      and(
        inArray(payoutLines.payoutReleaseId, ids),
        eq(payoutLines.kind, 'client')
      )
    )
    .orderBy(asc(payoutLines.part));
  const setups: SummitfxSetup[] = await exec
    .select()
    .from(summitfxSetups)
    .where(inArray(summitfxSetups.releaseId, ids));
  const bookings: SummitfxBooking[] = await exec
    .select()
    .from(summitfxBookings)
    .where(
      and(
        inArray(summitfxBookings.releaseId, ids),
        isNull(summitfxBookings.voidedAt)
      )
    );
  const allocations: SummitfxAllocation[] = bookings.length
    ? await exec
        .select()
        .from(summitfxAllocations)
        .where(
          inArray(
            summitfxAllocations.bookingId,
            bookings.map((b) => b.id)
          )
        )
    : [];
  const questions: SummitfxQuestion[] = await exec
    .select()
    .from(summitfxQuestions)
    .where(inArray(summitfxQuestions.releaseId, ids))
    .orderBy(asc(summitfxQuestions.askedAt));
  const retries: { releaseId: string; closedAt: Date | null }[] = await exec
    .select({
      releaseId: payoutReturns.releaseId,
      closedAt: payoutReturns.closedAt,
    })
    .from(payoutReturns)
    .where(
      and(
        inArray(payoutReturns.releaseId, ids),
        eq(payoutReturns.leg, 'onward'),
        eq(payoutReturns.outcome, 'retry')
      )
    );
  return pairs.map(({ release, claim }) => {
    const version = release.instructionVersion;
    const mine = lines.filter((l) => l.payoutReleaseId === release.id);
    const booking = bookings.find((b) => b.releaseId === release.id) ?? null;
    const valid =
      !!booking &&
      booking.instructionVersion === version &&
      bookingHolds(
        allocations.filter((a) => a.bookingId === booking.id),
        mine
      );
    const asked = questions.filter((q) => q.releaseId === release.id);
    const own = setups.filter((s) => s.releaseId === release.id);
    return {
      release,
      claim,
      lines: mine,
      transfer: clientTransfer(mine),
      dueCents: clientDueCents(release),
      setup: own.find((s) => s.instructionVersion === version) ?? null,
      replacedSetup: own.some((s) => s.instructionVersion < version),
      booking: valid ? booking : null,
      staleBooking: valid ? null : booking,
      question:
        asked.find((q) => !q.resolvedAt && q.instructionVersion === version) ??
        null,
      questions: asked,
      retryFrom:
        retries
          .filter((r) => r.releaseId === release.id && r.closedAt)
          .map((r) => todayBerlin(r.closedAt!))
          .sort()
          .pop() ?? null,
    };
  });
}

export const accountOf = (s: Pick<PortalState, 'release'>) =>
  s.release.account as PayoutAccount;
