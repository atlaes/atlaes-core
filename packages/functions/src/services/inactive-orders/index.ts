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
  mayOpenAgain,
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
import {
  basicsOf,
  factsOf,
  ongoingClaim,
  ongoingClaims,
  openPayouts,
  quietClaims,
  type Basics,
} from './facts';

export const inactiveOrderKey = (claimId: string) =>
  `inactive_order:${claimId}`;

interface Checked {
  claim: ClaimRow;
  owed: string[];
  check: InactiveCheck;
}

/** A decision that the order goes on starts another whole period. */
function withDecision(
  basics: Basics,
  review: InactiveOrderReviewRow | null
): Basics {
  const on = review?.decision === 'continue' ? review.effectiveOn : null;
  return on && on > (basics.restartsOn ?? '')
    ? { ...basics, restartsOn: on }
    : basics;
}

/** Holds only make a period longer: without them it is over or not. */
const mayBeOver = (basics: Basics, months: number, today: IsoDate): boolean =>
  checkInactive(
    { ...basics, stops: [], reminders: [], standsStill: null },
    months,
    today
  )?.state !== 'counting';

async function checkWith(
  claim: ClaimRow,
  basics: Basics,
  months: number,
  now: Date
): Promise<Checked | null> {
  const facts = await factsOf(claim, basics, now);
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

/** Null: the claim ended, or the client owes nothing. */
async function checkClaim(
  claimId: string,
  review: InactiveOrderReviewRow | null,
  months: number,
  now: Date
): Promise<Checked | null> {
  const claim = await ongoingClaim(claimId);
  const basics = claim && (await basicsOf([claim], now)).get(claimId);
  return basics
    ? checkWith(claim, withDecision(basics, review), months, now)
    : null;
}

/** Why "to be ended" cannot be recorded now; null: it can. */
const endingBlock = (
  standsStill: string | null,
  payoutOpen: boolean
): string | null =>
  standsStill ?? (payoutOpen ? 'A payout is not completed yet' : null);

const reviewsOf = async (
  claimIds: string[]
): Promise<Map<string, InactiveOrderReviewRow>> => {
  const rows: InactiveOrderReviewRow[] = claimIds.length
    ? await db
        .select()
        .from(inactiveOrderReviews)
        .where(inArray(inactiveOrderReviews.claimId, claimIds))
    : [];
  return new Map(rows.map((r) => [r.claimId, r]));
};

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
    `No answer recorded in the platform since ${formatLongDate(check.countedFrom)}: check the mailbox and calls too.`,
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

/** False: somebody else was faster, or a decision still stands. */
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
    // A second run finds the row. One that is over is used again and keeps
    // the earlier decision until there is a new one.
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
      if (!found || !mayOpenAgain(found, check)) return false;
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
  const claims = (await quietClaims(months, today)).filter(
    (c) => !only || only.includes(c.id)
  );
  result.checked = claims.length;
  const problem = (claimId: string, error: unknown) => {
    logger.error('Inactive order not checked', {
      claimId,
      ...toErrorMeta(error),
    });
    if (!result.problems.includes(claimId)) result.problems.push(claimId);
  };
  // The sequences read every claim; only these are looked at here.
  const known = new Set(claims.map((c) => c.id));
  const all = await basicsOf(claims, now, (claimId, error) => {
    if (known.has(claimId)) problem(claimId, error);
  });
  const reviews = await reviewsOf([...all.keys()]);
  for (const claim of claims) {
    const found = all.get(claim.id);
    if (!found || result.problems.includes(claim.id)) continue;
    try {
      const review = reviews.get(claim.id) ?? null;
      if (review?.state === 'open') continue;
      const basics = withDecision(found, review);
      if (!mayBeOver(basics, months, today)) continue;
      const checked = await checkWith(claim, basics, months, now);
      if (checked?.check.state !== 'due') continue;
      if (await open(checked, months, now, { actorId: null, note: null }))
        result.opened++;
    } catch (error) {
      problem(claim.id, error);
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
    const checked = await checkClaim(claimId, review, review.months, now);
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
  const checked = await checkClaim(
    claimId,
    await reviewOf(db, claimId),
    months,
    now
  );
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
  if (input.decision === 'end') {
    const review = await reviewOf(db, claimId);
    const checked =
      review && (await checkClaim(claimId, review, review.months, now));
    const block = endingBlock(
      checked?.check.standsStill ?? null,
      (await openPayouts([claimId])).has(claimId)
    );
    if (block)
      throw new StaffTaskError(
        `This order cannot be marked as to be ended now: ${block}.`,
        409,
        'ending_blocked'
      );
  }
  await db.transaction(async (tx: any) => {
    const [review]: InactiveOrderReviewRow[] = await tx
      .select()
      .from(inactiveOrderReviews)
      .where(eq(inactiveOrderReviews.claimId, claimId))
      .for('update');
    if (!review) throw new StaffTaskError('There is no review', 404);
    if (review.state === 'decided')
      throw new StaffTaskError(
        'This review is decided already. A decision is not changed; the next one belongs to the next review.',
        409
      );
    if (review.state !== 'open')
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
        // Of an earlier review; the row holds the latest one only.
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
  /**
   * 'no_reminder' and 'stopped' have no open review; 'due' gets one next.
   * `review` is then the one before, if any.
   */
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
    /** Why it cannot be marked as to be ended today; open reviews only. */
    blocksEnding: string | null;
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
  const decided = new Map(reviews.map((r) => [r.review.claimId, r]));
  const today = berlinDay(now);
  const claims = new Map(
    (await quietClaims(months, today)).map((c) => [c.id, c])
  );
  // With a review, but not quiet any more or ended.
  const others = [...decided.keys()].filter((id) => !claims.has(id));
  for (const c of await ongoingClaims(others)) claims.set(c.id, c);
  const orders: InactiveOrderView[] = [];
  const unreadable = new Set<string>();
  const problem = (claimId: string, error: unknown) => {
    logger.error('Inactive order not listed', {
      claimId,
      ...toErrorMeta(error),
    });
    unreadable.add(claimId);
  };
  const all = await basicsOf([...claims.values()], now, (claimId, error) => {
    if (claims.has(claimId)) problem(claimId, error);
  });
  const ids = [...new Set([...decided.keys(), ...all.keys()])];
  const names = await namesOf(ids);
  const payouts = await openPayouts(
    reviews.flatMap((r) =>
      r.review.state === 'open' ? [r.review.claimId] : []
    )
  );
  for (const claimId of ids)
    try {
      if (unreadable.has(claimId)) continue;
      const found = decided.get(claimId);
      const r = found?.review;
      const claim = claims.get(claimId);
      const own = all.get(claimId);
      const basics = own && withDecision(own, r ?? null);
      const checked =
        claim && basics && (r || mayBeOver(basics, months, today))
          ? await checkWith(claim, basics, months, now)
          : null;
      const check = checked?.check;
      // The next period after a decision is over: that comes first.
      const again =
        !!r && !!check && check.state !== 'counting' && mayOpenAgain(r, check);
      const state = again ? check.state : (r?.state ?? check?.state);
      if (!state || state === 'counting') continue;
      const mine = again ? undefined : r;
      const who = names.get(claimId);
      orders.push({
        claimId,
        name: who?.name ?? null,
        orderedOn: who?.orderedOn ?? null,
        state: state as InactiveOrderView['state'],
        owedSince: mine?.owedSince ?? check!.owedSince,
        countedFrom: mine?.countedFrom ?? check!.countedFrom,
        owed: mine?.owed ?? checked!.owed,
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
              blocksEnding:
                r.state === 'open'
                  ? endingBlock(
                      check?.standsStill ?? null,
                      payouts.has(claimId)
                    )
                  : null,
              answeredSince:
                !!r.decidedAt &&
                ((who?.activityAt ?? 0) > r.decidedAt ||
                  (own?.lastAnswerOn ?? '') > berlinDay(r.decidedAt)),
              ended: !claim,
            }
          : null,
      });
    } catch (error) {
      problem(claimId, error);
    }
  orders.sort(
    (a, b) =>
      ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
      a.countedFrom.localeCompare(b.countedFrom)
  );
  return { startsOn, months, orders, unreadable: [...unreadable] };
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
