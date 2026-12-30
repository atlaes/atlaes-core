/**
 * Internal advice (handover v1.2 ch. 02): someone who works on cases asks a
 * manager a question about a GPR claim, or records advice obtained outside
 * the platform as an internal decision.
 *
 *  - One request = one staff task of the type `internal_review`, owned by
 *    the reviewer. It closes with the answer and cannot be closed by hand.
 *  - Nothing else moves: no other task, date, hold, status or communication
 *    owner, and nothing is sent to anyone.
 *  - Answers are only added. A correction is a further answer; the earlier
 *    text stays.
 *  - The person who asked gets an ordinary task to read the answer.
 *
 * Not the free eligibility review for prospects and not the six-month
 * review in services/client-updates.
 */

import { asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  internalReviewAnswers,
  internalReviews,
  type InternalReviewAnswerRow,
  type InternalReviewRow,
} from '../../drizzle/schema/internal-reviews';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import { can, forbiddenMessage } from '../../utils/staff-roles';
import { mayOwn, taskDueDate, type TaskViewer } from '../../utils/staff-tasks';
import { formatLongDate } from '../client-updates/schedule';
import { OpsSettingsService } from '../ops-settings';
import {
  addDaysIso,
  isIsoDate,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';
import { StaffRolesService } from '../staff-roles';
import {
  StaffTaskError,
  StaffTasksService,
  people,
  type TaskPerson,
} from './index';
import { guarded } from './sources';
import {
  addEvents,
  closeForSource,
  eligibleOwner,
  insertTask,
  lockTask,
  setReopened,
  updateFacts,
  type Executor,
} from './store';

export const ADVICE_CHANNELS = [
  'phone',
  'email',
  'meeting',
  'chat',
  'letter',
  'other',
] as const;
export type AdviceChannel = (typeof ADVICE_CHANNELS)[number];

export interface InternalReviewView {
  id: string;
  /** Also what the closed-case guard masks account data by. */
  claimId: string;
  state: InternalReviewRow['state'];
  question: string | null;
  passage: string | null;
  letter: { id: string; fileName: string } | null;
  /** Who asked, or who recorded the decision. */
  requestedBy: TaskPerson | null;
  createdAt: string;
  /** Open: who has the task now. Answered: who was chosen. */
  reviewer: TaskPerson | null;
  dueDate: IsoDate | null;
  overdue: boolean;
  /** Decisions: where the advice came from. */
  advice: { from: string; on: IsoDate; channel: AdviceChannel } | null;
  /** The answer (or the decision), then its corrections. */
  answers: {
    id: string;
    text: string;
    by: TaskPerson | null;
    at: string;
  }[];
  allowed: { answer: boolean; correct: boolean };
}

interface Asked {
  question: string;
  passage?: string | null;
  letterId?: string | null;
  /** Empty: the reviewer from Settings. */
  reviewerId?: string | null;
  requestId?: string | null;
}

interface Decided {
  decision: string;
  adviceFrom: string;
  adviceOn: IsoDate;
  adviceChannel: AdviceChannel;
  question?: string | null;
  passage?: string | null;
  requestId?: string | null;
}

const TASK_TITLE = 'Answer internal review';
const FOLLOW_UP_TITLE = 'Read the answer to your internal review';
/** Length of the column. */
const TITLE_MAX = 200;
const taskKey = (reviewId: string) => `internal_review:${reviewId}`;
const followUpKey = (reviewId: string) => `internal_review_answer:${reviewId}`;

const text = (v: string | null | undefined) => v?.trim() || null;
const invalid = (message: string) => new StaffTaskError(message, 400);
const forbidden = (message: string) =>
  new StaffTaskError(message, 403, 'role_forbidden');

const mayAnswer = (viewer: TaskViewer) =>
  can(viewer.role, 'internal_reviews.answer');
const mayCorrect = (viewer: TaskViewer, r: InternalReviewRow) =>
  mayAnswer(viewer) ||
  (r.state === 'recorded' &&
    r.requestedBy === viewer.id &&
    can(viewer.role, 'cases.work'));

function mustWorkCases(actor: TaskViewer): void {
  if (!can(actor.role, 'cases.work'))
    throw forbidden(forbiddenMessage('cases.work'));
}

async function mustBeGprClaim(tx: Executor, claimId: string): Promise<void> {
  const [claim] = await tx
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw new StaffTaskError(
      'Internal reviews are for GPR claims only',
      400,
      'not_gpr'
    );
}

/**
 * The letter must be filed to this claim. Locked, so that it is not moved
 * before the question is saved; a later move takes the question along.
 */
async function checkLetter(
  tx: Executor,
  letterId: string,
  claimId: string
): Promise<void> {
  const [letter] = await tx
    .select({ claimId: lawFirmLetters.claimId })
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, letterId))
    .for('update');
  if (!letter) throw new StaffTaskError('Letter not found', 404);
  if (!letter.claimId)
    throw new StaffTaskError(
      'File the letter to a case first.',
      409,
      'letter_without_claim'
    );
  if (letter.claimId !== claimId)
    throw new StaffTaskError(
      'This letter is filed to another case. Reload and check again.',
      409,
      'letter_moved'
    );
}

/** The person chosen, else the one from Settings; always a manager. */
async function reviewerFor(
  tx: Executor,
  chosen: string | null,
  configured: string | null,
  actor: TaskViewer
): Promise<string> {
  if (!chosen) {
    const fallback = await eligibleOwner(tx, 'internal_review', configured);
    if (!fallback || fallback === actor.id)
      throw invalid('Choose who should answer');
    return fallback;
  }
  if (chosen === actor.id)
    throw invalid(
      'Choose someone else. Record your own decision with “Record internal decision”.'
    );
  const role = await StaffRolesService.staffRole(chosen, tx);
  if (!role || !mayOwn(role, 'internal_review'))
    throw invalid('Choose a manager to answer');
  return chosen;
}

/** Saves one; null when this form was already saved. */
async function insertReview(
  tx: Executor,
  row: typeof internalReviews.$inferInsert
): Promise<InternalReviewRow | null> {
  const [saved] = await tx
    .insert(internalReviews)
    .values(row)
    .onConflictDoNothing({ target: internalReviews.requestKey })
    .returning();
  return saved ?? null;
}

async function idOfRequest(tx: Executor, key: string): Promise<string> {
  const [row] = await tx
    .select({ id: internalReviews.id })
    .from(internalReviews)
    .where(eq(internalReviews.requestKey, key))
    .limit(1);
  return row.id;
}

const keyOf = (actor: TaskViewer, requestId?: string | null) =>
  requestId ? `${actor.id}:${requestId}` : null;

/** Who did what; the texts stay in their own tables. */
async function audit(
  tx: Executor,
  action: string,
  review: { id: string; claimId: string; letterId: string | null },
  actor: TaskViewer
): Promise<void> {
  await tx.insert(auditLogs).values({
    userId: actor.id,
    action,
    resource: 'claim',
    resourceId: review.claimId,
    details: { reviewId: review.id, letterId: review.letterId },
  });
}

async function lockReview(
  tx: Executor,
  reviewId: string
): Promise<InternalReviewRow> {
  const [row] = await tx
    .select()
    .from(internalReviews)
    .where(eq(internalReviews.id, reviewId))
    .for('update')
    .limit(1);
  if (!row) throw new StaffTaskError('Internal review not found', 404);
  return row;
}

async function tasksByKey(
  tx: Executor,
  keys: string[]
): Promise<StaffTaskRow[]> {
  if (!keys.length) return [];
  const found: { id: string }[] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(inArray(staffTasks.dedupeKey, keys))
    .orderBy(asc(staffTasks.id));
  const rows: StaffTaskRow[] = [];
  for (const { id } of found) {
    const row = await lockTask(tx, id);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Puts the answer into the work of the person who asked, due the next
 * working day. Unassigned when they no longer work on cases. A correction
 * opens the same task again.
 */
async function tellAsker(
  tx: Executor,
  review: InternalReviewRow,
  actor: TaskViewer,
  corrected: boolean
): Promise<void> {
  if (review.requestedBy === actor.id) return;
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  const dueDate = taskDueDate(
    'general',
    addDaysIso(todayBerlin(), 1),
    closures
  );
  const created = await insertTask(tx, {
    claimId: review.claimId,
    type: 'general',
    title: FOLLOW_UP_TITLE,
    detail: review.question,
    ownerId: await eligibleOwner(tx, 'general', review.requestedBy),
    dueDate,
    dedupeKey: followUpKey(review.id),
    createdBy: actor.id,
    rule: 'internal_review_answered',
  });
  if (created || !corrected) return;
  const [task] = await tasksByKey(tx, [followUpKey(review.id)]);
  if (!task) return;
  if (task.status === 'open')
    await addEvents(tx, task.id, actor.id, [{ action: 'answer_corrected' }]);
  else
    await setReopened(tx, task, actor.id, 'The answer was corrected', {
      dueDate,
      receivedAt: new Date(),
    });
  await updateFacts(tx, task, actor.id, { title: correctedTitle(task.title) });
}

const CORRECTED = / \(corrected on [^()]*\)$/;

/** Every list shows the title; a title the owner changed is kept. */
function correctedTitle(title: string): string {
  const note = ` (corrected on ${formatLongDate(todayBerlin())})`;
  const own = title.replace(CORRECTED, '');
  return own.slice(0, TITLE_MAX - note.length) + note;
}

export class InternalReviewsService {
  /** Newest first. */
  static async list(
    claimId: string,
    viewer: TaskViewer
  ): Promise<InternalReviewView[]> {
    mustWorkCases(viewer);
    const rows: InternalReviewRow[] = await db
      .select()
      .from(internalReviews)
      .where(eq(internalReviews.claimId, claimId))
      .orderBy(desc(internalReviews.createdAt), asc(internalReviews.id));
    return this.views(rows, viewer);
  }

  /** Who can be asked, and who is preselected. */
  static async options(viewer: TaskViewer): Promise<{
    reviewers: TaskPerson[];
    defaultReviewerId: string | null;
  }> {
    mustWorkCases(viewer);
    const { owners } = await OpsSettingsService.forStaffTasks(db);
    const reviewers = (
      await StaffTasksService.assignees('internal_review')
    ).filter((p) => p.id !== viewer.id);
    return {
      reviewers,
      defaultReviewerId:
        reviewers.find((p) => p.id === owners.internal_review)?.id ?? null,
    };
  }

  static async ask(
    claimId: string,
    input: Asked,
    actor: TaskViewer
  ): Promise<InternalReviewView> {
    mustWorkCases(actor);
    const question = text(input.question);
    if (!question) throw invalid('Write your question');
    const requestKey = keyOf(actor, input.requestId);
    const id = await db.transaction(async (tx: any) => {
      await mustBeGprClaim(tx, claimId);
      if (input.letterId) await checkLetter(tx, input.letterId, claimId);
      const { owners, targets, closures } =
        await OpsSettingsService.forStaffTasks(tx);
      const reviewerId = await reviewerFor(
        tx,
        input.reviewerId ?? null,
        owners.internal_review,
        actor
      );
      const review = await insertReview(tx, {
        claimId,
        letterId: input.letterId ?? null,
        state: 'open',
        question,
        passage: text(input.passage),
        requestedBy: actor.id,
        reviewerId,
        requestKey,
      });
      if (!review) return idOfRequest(tx, requestKey!);
      await insertTask(tx, {
        claimId,
        type: 'internal_review',
        title: TASK_TITLE,
        detail: question,
        ownerId: reviewerId,
        dueDate: taskDueDate(
          'internal_review',
          todayBerlin(),
          closures,
          targets.internal_review
        ),
        source: { type: 'internal_review', id: review.id },
        dedupeKey: taskKey(review.id),
        createdBy: actor.id,
        rule: 'internal_review_requested',
      });
      await audit(tx, 'internal_review_requested', review, actor);
      return review.id;
    });
    return this.one(id, actor);
  }

  /** The first answer; it closes the task. */
  static async answer(
    reviewId: string,
    input: { answer: string },
    actor: TaskViewer
  ): Promise<InternalReviewView> {
    if (!mayAnswer(actor))
      throw forbidden(forbiddenMessage('internal_reviews.answer'));
    const answer = text(input.answer);
    if (!answer) throw invalid('Write the answer');
    await db.transaction(async (tx: any) => {
      const review = await lockReview(tx, reviewId);
      if (review.state !== 'open')
        throw new StaffTaskError(
          'This question already has an answer. Add a correction instead.',
          409,
          'answered'
        );
      if (review.requestedBy === actor.id)
        throw new StaffTaskError(
          'You asked this question, so another manager has to answer it. If you already have advice, use “Record internal decision”.',
          403,
          'own_question'
        );
      await this.settle(tx, reviewId, answer, actor);
    });
    return this.one(reviewId, actor);
  }

  /**
   * Saves the first answer of an open question and closes its task. Also for
   * a decision taken elsewhere that answers it; the caller has checked who
   * may decide. Does nothing when it was answered meanwhile.
   */
  static async settle(
    tx: Executor,
    reviewId: string,
    answer: string,
    actor: TaskViewer
  ): Promise<void> {
    const review = await lockReview(tx, reviewId);
    if (review.state !== 'open') return;
    await tx
      .insert(internalReviewAnswers)
      .values({ reviewId, answer, answeredBy: actor.id });
    await tx
      .update(internalReviews)
      .set({ state: 'answered' })
      .where(eq(internalReviews.id, reviewId));
    await closeForSource(
      tx,
      { dedupeKeys: [taskKey(reviewId)] },
      { actorId: actor.id, reason: 'Answered under “Internal reviews”' }
    );
    await tellAsker(tx, review, actor, false);
    await audit(tx, 'internal_review_answered', review, actor);
  }

  /** A further entry; what was written before stays. */
  static async correct(
    reviewId: string,
    input: { answer: string },
    actor: TaskViewer
  ): Promise<InternalReviewView> {
    const answer = text(input.answer);
    if (!answer) throw invalid('Write the correction');
    await db.transaction(async (tx: any) => {
      const review = await lockReview(tx, reviewId);
      if (!mayCorrect(actor, review))
        throw forbidden(
          review.state === 'recorded'
            ? 'Only the person who recorded this decision or a manager can correct it.'
            : forbiddenMessage('internal_reviews.answer')
        );
      if (review.state === 'open')
        throw new StaffTaskError(
          'This question has no answer yet.',
          409,
          'not_answered'
        );
      await tx
        .insert(internalReviewAnswers)
        .values({ reviewId, answer, answeredBy: actor.id });
      if (review.state === 'answered') await tellAsker(tx, review, actor, true);
      await audit(tx, 'internal_review_corrected', review, actor);
    });
    return this.one(reviewId, actor);
  }

  /** Advice obtained outside the platform; no task. */
  static async record(
    claimId: string,
    input: Decided,
    actor: TaskViewer
  ): Promise<InternalReviewView> {
    mustWorkCases(actor);
    const decision = text(input.decision);
    if (!decision) throw invalid('Write what was decided');
    const adviceFrom = text(input.adviceFrom);
    if (!adviceFrom) throw invalid('Say who gave the advice');
    if (!isIsoDate(input.adviceOn))
      throw invalid('Date of the advice: use YYYY-MM-DD');
    if (input.adviceOn > todayBerlin())
      throw invalid('The date of the advice cannot be in the future');
    const requestKey = keyOf(actor, input.requestId);
    const id = await db.transaction(async (tx: any) => {
      await mustBeGprClaim(tx, claimId);
      const review = await insertReview(tx, {
        claimId,
        state: 'recorded',
        question: text(input.question),
        passage: text(input.passage),
        requestedBy: actor.id,
        adviceFrom,
        adviceOn: input.adviceOn,
        adviceChannel: input.adviceChannel,
        requestKey,
      });
      if (!review) return idOfRequest(tx, requestKey!);
      await tx.insert(internalReviewAnswers).values({
        reviewId: review.id,
        answer: decision,
        answeredBy: actor.id,
      });
      await audit(tx, 'internal_decision_recorded', review, actor);
      return review.id;
    });
    return this.one(id, actor);
  }

  /**
   * A letter filed to the wrong claim was moved: what was asked from it
   * belongs to the same client. Stays where it is when the new claim is not
   * a GPR claim. Never stops the move (cf. StaffTaskSources).
   */
  static letterMoved(
    exec: Executor,
    letterId: string,
    claimId: string,
    actorId: string
  ): Promise<void> {
    return guarded(exec, 'internal reviews', { letterId }, async (tx) => {
      const rows: { id: string }[] = await tx
        .select({ id: internalReviews.id })
        .from(internalReviews)
        .where(eq(internalReviews.letterId, letterId))
        .orderBy(asc(internalReviews.id))
        .for('update');
      if (!rows.length) return;
      const [claim] = await tx
        .select({
          caseType: claimsTable.caseType,
          pensionType: claimsTable.pensionType,
          applicationId: claimsTable.applicationId,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .limit(1);
      if (!claim || resolveCaseType(claim) !== 'drv_refund') return;
      const ids = rows.map((r) => r.id);
      await tx
        .update(internalReviews)
        .set({ claimId })
        .where(inArray(internalReviews.id, ids));
      const keys = ids.flatMap((id) => [taskKey(id), followUpKey(id)]);
      for (const task of await tasksByKey(tx, keys))
        await updateFacts(
          tx,
          task,
          actorId,
          { claimId },
          'The letter was moved to another case'
        );
    });
  }

  private static async one(
    id: string,
    viewer: TaskViewer
  ): Promise<InternalReviewView> {
    const rows: InternalReviewRow[] = await db
      .select()
      .from(internalReviews)
      .where(eq(internalReviews.id, id));
    return (await this.views(rows, viewer))[0];
  }

  private static async views(
    rows: InternalReviewRow[],
    viewer: TaskViewer
  ): Promise<InternalReviewView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const letterIds = rows.flatMap((r) => (r.letterId ? [r.letterId] : []));
    const [answers, tasks, letters] = await Promise.all([
      db
        .select()
        .from(internalReviewAnswers)
        .where(inArray(internalReviewAnswers.reviewId, ids))
        .orderBy(
          asc(internalReviewAnswers.createdAt),
          asc(internalReviewAnswers.id)
        ) as Promise<InternalReviewAnswerRow[]>,
      db
        .select({
          reviewId: staffTasks.sourceId,
          ownerId: staffTasks.ownerId,
          dueDate: staffTasks.dueDate,
        })
        .from(staffTasks)
        .where(inArray(staffTasks.dedupeKey, ids.map(taskKey))) as Promise<
        { reviewId: string; ownerId: string | null; dueDate: IsoDate }[]
      >,
      letterIds.length
        ? (db
            .select({
              id: lawFirmLetters.id,
              fileName: lawFirmLetters.fileName,
            })
            .from(lawFirmLetters)
            .where(inArray(lawFirmLetters.id, letterIds)) as Promise<
            { id: string; fileName: string }[]
          >)
        : [],
    ]);
    const who = await people([
      ...rows.flatMap((r) => [r.requestedBy, r.reviewerId]),
      ...answers.map((a) => a.answeredBy),
      ...tasks.map((t) => t.ownerId),
    ]);
    const person = (id: string | null | undefined) =>
      (id && who.get(id)) || null;
    const today = todayBerlin();
    return rows.map((r) => {
      const task =
        r.state === 'open' ? tasks.find((t) => t.reviewId === r.id) : undefined;
      return {
        id: r.id,
        claimId: r.claimId,
        state: r.state,
        question: r.question,
        passage: r.passage,
        letter: letters.find((l) => l.id === r.letterId) ?? null,
        requestedBy: person(r.requestedBy),
        createdAt: r.createdAt.toISOString(),
        reviewer: person(task ? task.ownerId : r.reviewerId),
        dueDate: task?.dueDate ?? null,
        overdue: !!task && task.dueDate < today,
        advice:
          r.state === 'recorded'
            ? {
                from: r.adviceFrom ?? '',
                on: r.adviceOn ?? '',
                channel: (r.adviceChannel ?? 'other') as AdviceChannel,
              }
            : null,
        answers: answers
          .filter((a) => a.reviewId === r.id)
          .map((a) => ({
            id: a.id,
            text: a.answer,
            by: person(a.answeredBy),
            at: a.createdAt.toISOString(),
          })),
        allowed: {
          answer:
            r.state === 'open' &&
            mayAnswer(viewer) &&
            r.requestedBy !== viewer.id,
          correct: r.state !== 'open' && mayCorrect(viewer, r),
        },
      };
    });
  }
}
