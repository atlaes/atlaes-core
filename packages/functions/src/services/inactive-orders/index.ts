/**
 * Review of orders the client left unanswered for 24 months (launch
 * handover ch. 03 "Inactive orders", task 144). A list and one staff task
 * per order for a manager, who decides whether it goes on or ends and
 * records why. Nothing here ends an order, changes a claim or writes to
 * anybody: how an order may be ended is a question for the lawyer.
 *
 *   ./facts.ts                      what is owed, answers, stops, reminders
 *   utils/inactive-order-rules.ts   when the period is over
 *
 * The daily job opens nothing until a manager sets a start date.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  inactiveOrderReviews,
  type InactiveOrderReviewRow,
} from '../../drizzle/schema/inactive-orders';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import { berlinDay } from '../../utils/identity-window-rules';
import {
  checkInactive,
  decisionProblem,
  hasMoved,
  type DecisionInput,
  type InactiveCheck,
  type InactiveDecision,
} from '../../utils/inactive-order-rules';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import type { ClaimRow } from '../client-reminders/types';
import { formatLongDate } from '../client-updates/schedule';
import { OpsSettingsService } from '../ops-settings';
import type { IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError } from '../staff-tasks';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { factsOf, ongoingClaim, quietClaims } from './facts';

export const inactiveOrderKey = (claimId: string) =>
  `inactive_order:${claimId}`;

interface Checked {
  claim: ClaimRow;
  owed: string[];
  check: InactiveCheck;
}

/** Null: the claim ended, or the client owes nothing. */
async function checkClaim(
  claimId: string,
  months: number,
  now: Date
): Promise<Checked | null> {
  const claim = await ongoingClaim(claimId);
  if (!claim) return null;
  const facts = await factsOf(claim, now);
  const check = checkInactive(facts, months, berlinDay(now));
  return (
    check && {
      claim,
      check,
      owed: facts.owed.map(
        (o) => `${o.label} (since ${formatLongDate(o.since)})`
      ),
    }
  );
}

const reviewOf = async (
  exec: Pick<Executor, 'select'>,
  claimId: string
): Promise<InactiveOrderReviewRow | null> => {
  const [row] = await exec
    .select()
    .from(inactiveOrderReviews)
    .where(eq(inactiveOrderReviews.claimId, claimId))
    .limit(1);
  return row ?? null;
};

/** Without personal data, as every task. */
function detailOf({ check, owed }: Checked, note: string | null): string {
  return [
    `The client owes: ${owed.join(', ')}.`,
    `No answer since ${formatLongDate(check.countedFrom)}.`,
    check.stoppedDays
      ? `${check.stoppedDays} days of holds and pauses are not counted.`
      : null,
    check.reminders.length
      ? `Reminders sent: ${check.reminders.map(formatLongDate).join(', ')}.`
      : 'No reminder e-mail is on record.',
    note ? `Opened by a manager: ${note}` : null,
    'Decide whether the order goes on or ends. Nothing has been ended.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** False: somebody else was faster, or it was decided already. */
async function open(
  checked: Checked,
  months: number,
  now: Date,
  by: { actorId: string | null; note: string | null }
): Promise<boolean> {
  const { claim, check, owed } = checked;
  return db.transaction(async (tx: any) => {
    const facts = {
      state: 'open' as const,
      owedSince: check.owedSince,
      countedFrom: check.countedFrom,
      months,
      owed,
      openedAt: now,
      openedBy: by.actorId,
      openedNote: by.note,
      closedAt: null,
    };
    // A second run finds the row; only one the client's answer closed is
    // used again.
    let [mine] = await tx
      .insert(inactiveOrderReviews)
      .values({ claimId: claim.id, ...facts })
      .onConflictDoNothing()
      .returning();
    if (!mine) {
      const [found] = await tx
        .select()
        .from(inactiveOrderReviews)
        .where(eq(inactiveOrderReviews.claimId, claim.id))
        .for('update');
      if (!found || !['answered', 'ended'].includes(found.state)) return false;
      [mine] = await tx
        .update(inactiveOrderReviews)
        .set({ ...facts, version: found.version + 1 })
        .where(eq(inactiveOrderReviews.id, found.id))
        .returning();
    }
    await openForSource(tx, {
      type: 'inactive_order',
      dedupeKey: inactiveOrderKey(claim.id),
      source: { type: 'inactive_order', id: claim.id },
      claimId: claim.id,
      detail: detailOf(checked, by.note),
      receivedAt: now,
      rule: 'inactive_order',
      actorId: by.actorId,
      reopenReason: 'No answer again for the whole period',
    });
    await tx.insert(auditLogs).values({
      userId: by.actorId,
      action: 'inactive_order_review_opened',
      resource: 'claim',
      resourceId: claim.id,
      details: { countedFrom: check.countedFrom, months, note: by.note },
    });
    return true;
  });
}

export interface InactiveRun {
  /** Orders without a sign of life for the whole period. */
  checked: number;
  /** Reviews opened, each with its staff task. */
  opened: number;
  /** Claims that could not be checked. */
  problems: string[];
}

/** Once a day; a second run opens nothing more. */
export async function runInactiveOrders(
  now = new Date(),
  /** For tests: only these claims. */
  only?: readonly string[]
): Promise<InactiveRun> {
  const result: InactiveRun = { checked: 0, opened: 0, problems: [] };
  const { startsOn, months } = await OpsSettingsService.inactiveOrders();
  const today = berlinDay(now);
  if (!startsOn || today < startsOn) return result;
  for (const claimId of await quietClaims(months, today)) {
    if (only && !only.includes(claimId)) continue;
    result.checked++;
    try {
      const review = await reviewOf(db, claimId);
      if (review?.state === 'open' || review?.state === 'decided') continue;
      const checked = await checkClaim(claimId, months, now);
      if (checked?.check.state !== 'due') continue;
      if (await open(checked, months, now, { actorId: null, note: null }))
        result.opened++;
    } catch (error) {
      logger.error('Inactive order not checked', {
        claimId,
        ...toErrorMeta(error),
      });
      result.problems.push(claimId);
    }
  }
  return result;
}

const NAMED = 10;
/** For the list of scheduled runs: claim ids only. */
export function problemText({ problems }: InactiveRun): string | null {
  if (!problems.length) return null;
  const more = problems.length - NAMED;
  return `Claim ${problems.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''} could not be checked`;
}

/**
 * Closes an open review, and its task, once the client moved or the claim
 * ended. A pause or a longer period in the settings leaves it open: a
 * manager has it.
 */
async function closeIfMoved(
  exec: Executor,
  claimId: string,
  now: Date
): Promise<void> {
  const dedupeKeys = [inactiveOrderKey(claimId)];
  const review = await reviewOf(exec, claimId);
  if (review?.state !== 'open') {
    await closeForSource(
      exec,
      { dedupeKeys },
      { actorId: null, reason: 'No review is open' },
      'cancelled'
    );
    return;
  }
  const ended = !(await ongoingClaim(claimId));
  if (!ended) {
    const checked = await checkClaim(claimId, review.months, now);
    if (!hasMoved(review, checked?.check ?? null)) return;
  }
  await exec.transaction(async (tx: any) => {
    const [mine] = await tx
      .update(inactiveOrderReviews)
      .set({
        state: ended ? 'ended' : 'answered',
        closedAt: now,
        version: review.version + 1,
      })
      .where(
        and(
          eq(inactiveOrderReviews.id, review.id),
          eq(inactiveOrderReviews.state, 'open'),
          eq(inactiveOrderReviews.version, review.version)
        )
      )
      .returning({ id: inactiveOrderReviews.id });
    if (!mine) return;
    await closeForSource(
      tx,
      { dedupeKeys },
      {
        actorId: null,
        reason: ended
          ? 'The claim has ended'
          : 'The client has answered, or does not owe this any more',
      },
      ended ? 'cancelled' : 'done'
    );
  });
}

/** For the daily check of the tasks: a problem never stops the others. */
export async function syncInactiveOrder(
  exec: Executor,
  claimId: string,
  now = new Date()
): Promise<void> {
  try {
    await closeIfMoved(exec, claimId, now);
  } catch (error) {
    logger.error('Inactive order review not checked', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}

/**
 * A manager opens the review of an order without a reminder on record, e.g.
 * one from before the reminders, and says how the client was reminded.
 */
export async function openReviewByHand(
  claimId: string,
  note: string,
  actorId: string,
  now = new Date()
): Promise<void> {
  const { months } = await OpsSettingsService.inactiveOrders();
  const checked = await checkClaim(claimId, months, now);
  const state = checked?.check.state;
  if (!checked || state === 'counting')
    throw new StaffTaskError(
      'This order is not inactive any more. Please reload the page.',
      409
    );
  if (state === 'stopped')
    throw new StaffTaskError(`Not now: ${checked.check.standsStill}.`, 409);
  if (!(await open(checked, months, now, { actorId, note })))
    throw new StaffTaskError(
      'There is a review of this order already. Please reload the page.',
      409
    );
}

/** The decision is a record and closes the task; it does nothing else. */
export async function decideInactiveOrder(
  claimId: string,
  input: DecisionInput & { version: number },
  actorId: string,
  now = new Date()
): Promise<void> {
  const problem = decisionProblem(input, berlinDay(now));
  if (problem) throw new StaffTaskError(problem, 400);
  // The client may have answered since the last daily check.
  await closeIfMoved(db, claimId, now);
  if (!(await ongoingClaim(claimId)))
    throw new StaffTaskError('This claim has ended already.', 409);
  await db.transaction(async (tx: any) => {
    const [review]: InactiveOrderReviewRow[] = await tx
      .select()
      .from(inactiveOrderReviews)
      .where(eq(inactiveOrderReviews.claimId, claimId))
      .for('update');
    if (!review) throw new StaffTaskError('There is no review', 404);
    if (review.state === 'answered' || review.state === 'ended')
      throw new StaffTaskError(
        'The client has answered or owes nothing any more: the review is closed.',
        409
      );
    if (review.version !== input.version)
      throw new StaffTaskError(
        'Someone changed this review meanwhile. Please reload the page.',
        409
      );
    const end = input.decision === 'end';
    const decided = {
      decision: input.decision,
      reason: input.reason.trim(),
      termsBasis: end ? input.termsBasis!.trim() : null,
      effectiveOn: input.effectiveOn ?? berlinDay(now),
    };
    await tx
      .update(inactiveOrderReviews)
      .set({
        ...decided,
        state: 'decided',
        version: review.version + 1,
        decidedBy: actorId,
        decidedAt: now,
        closedAt: now,
      })
      .where(eq(inactiveOrderReviews.id, review.id));
    await closeForSource(
      tx,
      { dedupeKeys: [inactiveOrderKey(claimId)] },
      {
        actorId,
        reason: `${end ? 'To be ended' : 'Goes on'} from ${formatLongDate(decided.effectiveOn)}: ${decided.reason}`,
      }
    );
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'inactive_order_decided',
      resource: 'claim',
      resourceId: claimId,
      details: {
        ...decided,
        // A decision can be replaced; the earlier one stays readable here.
        before: review.decision && {
          decision: review.decision,
          reason: review.reason,
          termsBasis: review.termsBasis,
          effectiveOn: review.effectiveOn,
          decidedBy: review.decidedBy,
          decidedAt: review.decidedAt,
        },
      },
    });
  });
}

export interface InactiveOrderView {
  claimId: string;
  name: string | null;
  orderedOn: IsoDate | null;
  /** 'no_reminder' and 'stopped' have no review; 'due' gets one next. */
  state: 'open' | 'decided' | 'due' | 'no_reminder' | 'stopped';
  owedSince: IsoDate;
  countedFrom: IsoDate;
  owed: string[];
  reminders: IsoDate[];
  stoppedDays: number;
  standsStill: string | null;
  review: {
    version: number;
    openedOn: IsoDate;
    openedNote: string | null;
    decision: InactiveDecision | null;
    reason: string | null;
    termsBasis: string | null;
    effectiveOn: IsoDate | null;
    decidedAt: string | null;
    decidedBy: string | null;
    /** Decided, and the client did something afterwards. */
    answeredSince: boolean;
    /** Decided, and the claim has ended meanwhile. */
    ended: boolean;
  } | null;
}

export interface InactiveOrdersView {
  startsOn: IsoDate | null;
  months: number;
  orders: InactiveOrderView[];
  /** Claims that could not be read; never left out in silence. */
  unreadable: string[];
}

const ORDER = ['open', 'due', 'no_reminder', 'stopped', 'decided'];

/** For managers. Works before the start date too, so they can look first. */
export async function listInactiveOrders(
  now = new Date()
): Promise<InactiveOrdersView> {
  const { startsOn, months } = await OpsSettingsService.inactiveOrders();
  const reviews: { review: InactiveOrderReviewRow; by: string | null }[] =
    await whenTableExists(
      () =>
        db
          .select({ review: inactiveOrderReviews, by: users.email })
          .from(inactiveOrderReviews)
          .leftJoin(users, eq(users.id, inactiveOrderReviews.decidedBy))
          .where(inArray(inactiveOrderReviews.state, ['open', 'decided']))
          .orderBy(desc(inactiveOrderReviews.openedAt)),
      []
    );
  const known = new Map(reviews.map((r) => [r.review.claimId, r]));
  const ids = [
    ...new Set([
      ...known.keys(),
      ...(await quietClaims(months, berlinDay(now))),
    ]),
  ];
  const orders: InactiveOrderView[] = [];
  const unreadable: string[] = [];
  const names = await namesOf(ids);
  for (const claimId of ids)
    try {
      const found = known.get(claimId);
      const checked = await checkClaim(claimId, months, now);
      const check = checked?.check;
      const state = found?.review.state ?? check?.state;
      if (!state || state === 'counting') continue;
      const who = names.get(claimId);
      const r = found?.review;
      orders.push({
        claimId,
        name: who?.name ?? null,
        orderedOn: who?.orderedOn ?? null,
        state: state as InactiveOrderView['state'],
        owedSince: r?.owedSince ?? check!.owedSince,
        countedFrom: r?.countedFrom ?? check!.countedFrom,
        owed: r?.owed ?? checked!.owed,
        reminders: check?.reminders ?? [],
        stoppedDays: check?.stoppedDays ?? 0,
        standsStill: check?.standsStill ?? null,
        review: r
          ? {
              version: r.version,
              openedOn: berlinDay(r.openedAt),
              openedNote: r.openedNote,
              decision: r.decision,
              reason: r.reason,
              termsBasis: r.termsBasis,
              effectiveOn: r.effectiveOn,
              decidedAt: r.decidedAt?.toISOString() ?? null,
              decidedBy: found!.by,
              answeredSince:
                !!r.decidedAt &&
                !!who?.activityAt &&
                who.activityAt > r.decidedAt,
              ended: !checked && !(await ongoingClaim(claimId)),
            }
          : null,
      });
    } catch (error) {
      logger.error('Inactive order not listed', {
        claimId,
        ...toErrorMeta(error),
      });
      unreadable.push(claimId);
    }
  orders.sort(
    (a, b) =>
      ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
      a.countedFrom.localeCompare(b.countedFrom)
  );
  return { startsOn, months, orders, unreadable };
}

async function namesOf(ids: string[]) {
  const rows: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    activityAt: Date | null;
    submittedAt: Date | null;
    placedAt: Date | null;
  }[] = ids.length
    ? await db
        .select({
          id: claimsTable.id,
          firstName: claimsTable.firstName,
          lastName: claimsTable.lastName,
          activityAt: claimsTable.lastCustomerActivityAt,
          submittedAt: claimsTable.submittedAt,
          placedAt: refundOrders.placedAt,
        })
        .from(claimsTable)
        .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
        .where(inArray(claimsTable.id, ids))
    : [];
  return new Map(
    rows.map((r) => {
      const ordered = r.placedAt ?? r.submittedAt;
      return [
        r.id,
        {
          name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
          orderedOn: ordered && berlinDay(ordered),
          activityAt: r.activityAt,
        },
      ];
    })
  );
}
