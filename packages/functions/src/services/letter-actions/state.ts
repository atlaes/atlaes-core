/**
 * Actions of a DRV letter (handover v1.2 ch. 05): one row and one staff task
 * each. A letter is finished only when every required action is settled; a
 * letter without actions keeps its single next step. What staff do with them
 * is in ./index.ts; other services use the hooks here:
 *  - the letter queue, when a next step is taken or a letter is moved;
 *  - requests to the client, whose result settles the action behind them.
 */

import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  letterActionEvents,
  letterActionLinks,
  letterActions,
  letterReviews,
  type LetterActionRow,
} from '../../drizzle/schema/letter-actions';
import { auditLogs } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  LETTER_ACTION_KINDS,
  REQUEST_FOLLOW_UP_DAYS,
  deadlineOutcome,
  kindOfRequest,
  statusOfRequest,
  type LetterActionKind,
  type LetterActionStatus,
  type LetterDeadline,
} from '../../utils/letter-actions';
import type { LetterRow } from '../drv-letters/filing';
import { holdsAction } from '../clarifications/store';
import { deadlineOf, lettersAbout } from './deadline';
import {
  addDaysIso,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';
import {
  addEvents,
  closeForSource,
  eligibleOwner,
  lockTask,
  openForSource,
  updateFacts,
  type Executor,
} from '../staff-tasks/store';

export const actionTaskKey = (id: string) => `letter_action:${id}`;
/** One letter gives a deadline that has passed: which one counts? */
export const passedDateKey = (id: string) => `letter_deadline:${id}`;

export interface By {
  actorId: string | null;
  reason: string;
}

let migrated = false;
/** False between a deploy and migration 0115; safe inside a transaction. */
export async function actionsExist(exec: Executor): Promise<boolean> {
  if (migrated) return true;
  const [row] = await exec
    .select({
      ready: sql<boolean>`to_regclass('claims.letter_reviews') is not null`,
    })
    .from(sql`(select 1) one`);
  return (migrated = !!row?.ready);
}

export interface ActionCounts {
  total: number;
  /** Open actions, by whether they keep the letter open. */
  required: number;
  optional: number;
  /** The first review is finished; the letter waits for its actions. */
  reviewed: boolean;
  /** Next steps taken: not offered a second time. */
  steps: LetterActionKind[];
}

const NONE: ActionCounts = {
  total: 0,
  required: 0,
  optional: 0,
  reviewed: false,
  steps: [],
};

/** Letters without actions are not in the map. */
export async function countsOf(
  exec: Executor,
  letterIds: string[]
): Promise<Map<string, ActionCounts>> {
  const out = new Map<string, ActionCounts>();
  if (!letterIds.length || !(await actionsExist(exec))) return out;
  const rows: Pick<
    LetterActionRow,
    'letterId' | 'kind' | 'required' | 'status'
  >[] = await exec
    .select({
      letterId: letterActions.letterId,
      kind: letterActions.kind,
      required: letterActions.required,
      status: letterActions.status,
    })
    .from(letterActions)
    .where(inArray(letterActions.letterId, letterIds));
  if (!rows.length) return out;
  const reviews: { id: string }[] = await exec
    .select({ id: letterReviews.letterId })
    .from(letterReviews)
    .where(inArray(letterReviews.letterId, letterIds));
  const reviewed = new Set(reviews.map((r) => r.id));
  for (const r of rows) {
    const c = out.get(r.letterId) ?? {
      ...NONE,
      steps: [],
      reviewed: reviewed.has(r.letterId),
    };
    c.total += 1;
    if (r.status === 'open') c[r.required ? 'required' : 'optional'] += 1;
    // The client's answer may still be missing.
    if (
      (r.status === 'done' && r.kind === 'record_decision') ||
      (r.status !== 'not_needed' && r.kind === 'notify_client')
    )
      c.steps.push(r.kind);
    out.set(r.letterId, c);
  }
  return out;
}

export const countsOfLetter = async (
  exec: Executor,
  letterId: string
): Promise<ActionCounts> =>
  (await countsOf(exec, [letterId])).get(letterId) ?? NONE;

/** Reviewed, and only its actions are left: they have their own tasks. */
export async function waitsForActions(
  exec: Executor,
  letterId: string
): Promise<boolean> {
  const c = await countsOfLetter(exec, letterId);
  return c.reviewed && c.required > 0;
}

export const openActionsText = (n: number) =>
  `${n} required action${n === 1 ? ' is' : 's are'} still open on this letter`;

export async function lockLetter(
  tx: Executor,
  letterId: string
): Promise<LetterRow | null> {
  const [row] = await tx
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, letterId))
    .for('update');
  return row ?? null;
}

export async function addEvent(
  tx: Executor,
  actionId: string,
  event: string,
  actorId: string | null,
  text: string | null = null,
  details: Record<string, unknown> | null = null
): Promise<void> {
  await tx
    .insert(letterActionEvents)
    .values({ actionId, event, actorId, text, details });
}

/** On its staff task; the claim's client is added by the lists. */
const taskTexts = (a: LetterActionRow) => ({
  title: `${LETTER_ACTION_KINDS[a.kind].label}: ${a.title}`.slice(0, 200),
  detail:
    [a.period && `Period: ${a.period}`, a.instructions]
      .filter(Boolean)
      .join('\n') || null,
});

/** Its task: created, or open again with the dates it had. */
export async function openTask(
  tx: Executor,
  a: LetterActionRow,
  by: By,
  opts: { dueDate?: IsoDate | null; ownerId?: string | null } = {}
): Promise<void> {
  const key = actionTaskKey(a.id);
  const hardDeadline = await deadlineOf(tx, a);
  await openForSource(tx, {
    type: 'letter_action',
    dedupeKey: key,
    // The letter, where the action is worked.
    source: { type: 'letter_action', id: a.letterId },
    claimId: a.claimId,
    ...taskTexts(a),
    receivedAt: a.createdAt,
    rule: 'letter_action',
    actorId: by.actorId,
    onClosed: 'old_clock',
    reopenReason: by.reason,
    hardDeadline,
    notAfterDeadline: true,
    ...(opts.dueDate ? { dueDate: opts.dueDate, exactDueDate: true } : {}),
  });
  if (!opts.ownerId) return;
  const task = await taskOf(tx, a.id);
  const ownerId = await eligibleOwner(tx, 'letter_action', opts.ownerId);
  if (!task || !ownerId || task.ownerId === ownerId) return;
  await tx
    .update(staffTasks)
    .set({ ownerId, updatedAt: new Date() })
    .where(eq(staffTasks.id, task.id));
  await addEvents(tx, task.id, by.actorId, [
    {
      action: task.ownerId ? 'reassigned' : 'assigned',
      from: task.ownerId,
      to: ownerId,
      reason: by.reason,
    },
  ]);
}

export async function taskOf(tx: Executor, actionId: string) {
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, actionTaskKey(actionId)))
    .limit(1);
  return found ? lockTask(tx, found.id) : null;
}

/** Texts, claim and deadline of the open task follow the action. */
export async function refreshTask(
  tx: Executor,
  a: LetterActionRow,
  by: By
): Promise<void> {
  const task = await taskOf(tx, a.id);
  if (!task || task.status !== 'open') return;
  await updateFacts(
    tx,
    task,
    by.actorId,
    {
      ...taskTexts(a),
      claimId: a.claimId,
      hardDeadline: await deadlineOf(tx, a),
    },
    by.reason
  );
}

/** The day the open task is due. */
export async function moveTask(
  tx: Executor,
  actionId: string,
  by: By,
  dueDate: (now: IsoDate) => IsoDate
): Promise<void> {
  const task = await taskOf(tx, actionId);
  if (!task || task.status !== 'open') return;
  const to = dueDate(task.dueDate);
  if (to === task.dueDate) return;
  await tx
    .update(staffTasks)
    .set({ dueDate: to, updatedAt: new Date() })
    .where(eq(staffTasks.id, task.id));
  await addEvents(tx, task.id, by.actorId, [
    {
      action: 'due_date_changed',
      from: task.dueDate,
      to,
      reason: by.reason,
    },
  ]);
}

/** Not due after the office's date; an earlier day is a person's to move. */
export const dueBy = (deadline: IsoDate) => (now: IsoDate) =>
  now > deadline ? deadline : now;

/** Open while the letters give a passed deadline beside one still ahead. */
async function syncPassedDate(
  tx: Executor,
  a: LetterActionRow,
  by: By
): Promise<void> {
  const says = (await lettersAbout(tx, [a])).get(a.id) ?? [];
  const { counts, passed } = deadlineOutcome(says);
  const dedupeKey = passedDateKey(a.id);
  if (a.status !== 'open' || !counts || !passed) {
    await closeForSource(tx, { dedupeKeys: [dedupeKey] }, by);
    return;
  }
  await openForSource(tx, {
    type: 'letter_action',
    dedupeKey,
    source: { type: 'letter_action', id: a.letterId },
    claimId: a.claimId,
    title:
      'A letter gives an office deadline that has already passed: check which one counts',
    detail: `${a.title}\nPassed: ${passed.deadline}. Worked to until then: ${counts.deadline}.`,
    dueDate: todayBerlin(),
    hardDeadline: counts.deadline,
    receivedAt: new Date(),
    rule: 'letter_deadline_passed',
    reopenReason: by.reason,
  });
}

/**
 * A date behind the deadline changed: the tasks of the action, and of the
 * request to the client, go by the deadline as it is now.
 */
export async function deadlineChanged(
  tx: Executor,
  a: LetterActionRow,
  by: By,
  opts: { keepDue?: boolean } = {}
): Promise<void> {
  if (a.status !== 'open') return;
  const before = (await taskOf(tx, a.id))?.hardDeadline ?? null;
  await refreshTask(tx, a, by);
  await syncPassedDate(tx, a, by);
  const deadline = await deadlineOf(tx, a);
  if (deadline && !opts.keepDue) await moveTask(tx, a.id, by, dueBy(deadline));
  if (!a.clientRequestId || !a.claimId) return;
  const { StaffTaskSources } = await import('../staff-tasks/sources');
  await StaffTaskSources.requestsChanged(
    tx,
    a.claimId,
    by,
    deadline === before ? {} : { movedDate: a.clientRequestId }
  );
}

/**
 * The date one letter gives was wrong: corrected on that letter only. Which
 * letter counts is worked out again; a newer one stays as it is.
 */
export async function correctDeadline(
  tx: Executor,
  a: LetterActionRow,
  letter: LetterDeadline,
  deadline: IsoDate | null,
  by: By,
  opts: { keepDue?: boolean } = {}
): Promise<void> {
  if (letter.deadline === deadline) return;
  if (letter.role !== 'own')
    await tx
      .update(letterActionLinks)
      .set({ deadline })
      .where(
        and(
          eq(letterActionLinks.actionId, a.id),
          eq(letterActionLinks.letterId, letter.letterId)
        )
      );
  else if (a.clientRequestId) {
    // Loaded on use: that file imports this one.
    const store = await import('../client-requests/store');
    const dates = { officeDeadline: deadline };
    const r = await store.patchRequest(tx, a.clientRequestId, dates);
    await store.addEvent(
      tx,
      r,
      'dates_changed',
      { actorId: by.actorId },
      by.reason,
      dates
    );
  } else
    await tx
      .update(letterActions)
      .set({ officeDeadline: deadline, updatedAt: new Date() })
      .where(eq(letterActions.id, a.id));
  await addEvent(tx, a.id, 'corrected', by.actorId, by.reason, {
    letterId: letter.letterId,
    from: letter.deadline,
    to: deadline,
  });
  const [now] = await tx
    .select()
    .from(letterActions)
    .where(eq(letterActions.id, a.id));
  await deadlineChanged(tx, now, by, opts);
}

/** Actions this letter was added on or is linked to. */
async function actionsAbout(
  tx: Executor,
  letterId: string
): Promise<LetterActionRow[]> {
  if (!(await actionsExist(tx))) return [];
  return tx
    .select()
    .from(letterActions)
    .where(
      or(
        eq(letterActions.letterId, letterId),
        sql`exists (select 1 from ${letterActionLinks} where ${letterActionLinks.actionId} = ${letterActions.id} and ${letterActionLinks.letterId} = ${letterId})`
      )
    );
}

/** The date on the paper was confirmed or corrected: the order may change. */
export async function letterDated(
  tx: Executor,
  letterId: string,
  by: By
): Promise<void> {
  for (const a of await actionsAbout(tx, letterId))
    await deadlineChanged(tx, a, by);
}

/**
 * The deadline of the letter was corrected in its review: also where that
 * date was taken over. Another date was entered on purpose and stays.
 */
export async function letterDeadlineCorrected(
  tx: Executor,
  letterId: string,
  was: IsoDate | null,
  deadline: IsoDate | null,
  by: By
): Promise<void> {
  if (!was || was === deadline) return;
  const actions = await actionsAbout(tx, letterId);
  const says = await lettersAbout(tx, actions);
  for (const a of actions) {
    const letter = says.get(a.id)?.find((l) => l.letterId === letterId);
    if (a.status === 'open' && letter?.deadline === was)
      await correctDeadline(tx, a, letter, deadline, by);
  }
}

export type NewAction = Pick<typeof letterActions.$inferInsert, 'kind'> &
  Partial<typeof letterActions.$inferInsert> & {
    title: string;
    dueDate?: IsoDate | null;
    ownerId?: string | null;
  };

/**
 * Adds an action to a locked letter; an open one gets its staff task. Null:
 * it is there already (the same id, or the same request to the client).
 */
export async function addAction(
  tx: Executor,
  letter: Pick<LetterRow, 'id' | 'claimId'>,
  { dueDate, ownerId, ...values }: NewAction,
  actorId: string | null
): Promise<LetterActionRow | null> {
  const settled = !!values.status && values.status !== 'open';
  const [a]: LetterActionRow[] = await tx
    .insert(letterActions)
    .values({
      ...values,
      title: values.title.slice(0, 160),
      letterId: letter.id,
      claimId: letter.claimId,
      createdBy: actorId,
      ...(settled ? { settledBy: actorId, settledAt: new Date() } : {}),
    })
    .onConflictDoNothing()
    .returning();
  if (!a) return null;
  await addEvent(tx, a.id, 'added', actorId, a.outcome, {
    kind: a.kind,
    required: a.required,
    officeDeadline: a.officeDeadline,
  });
  if (!settled)
    await openTask(
      tx,
      a,
      { actorId, reason: 'Action of a DRV letter' },
      { dueDate, ownerId }
    );
  return a;
}

/** Settles, or opens again, one action and its task. */
export async function setStatus(
  tx: Executor,
  a: LetterActionRow,
  status: LetterActionStatus,
  by: By,
  evidence?: string | null
): Promise<LetterActionRow> {
  const open = status === 'open';
  const [next]: LetterActionRow[] = await tx
    .update(letterActions)
    .set({
      status,
      // An action opened again keeps what was recorded: see its history.
      outcome: open ? a.outcome : by.reason,
      ...(evidence !== undefined ? { evidence } : {}),
      settledBy: open ? null : by.actorId,
      settledAt: open ? null : new Date(),
      updatedAt: new Date(),
    })
    .where(eq(letterActions.id, a.id))
    .returning();
  await addEvent(
    tx,
    a.id,
    open ? 'reopened' : status,
    by.actorId,
    by.reason,
    evidence ? { evidence } : null
  );
  if (open) {
    await openTask(tx, next, by);
    await syncPassedDate(tx, next, by);
  } else
    await closeForSource(
      tx,
      { dedupeKeys: [actionTaskKey(a.id), passedDateKey(a.id)] },
      by,
      status === 'done' ? 'done' : 'cancelled'
    );
  return next;
}

async function openRows(
  tx: Executor,
  letterId: string
): Promise<LetterActionRow[]> {
  return tx
    .select()
    .from(letterActions)
    .where(
      and(
        eq(letterActions.letterId, letterId),
        eq(letterActions.status, 'open')
      )
    );
}

export async function markReviewed(
  tx: Executor,
  letterId: string,
  note: string,
  actorId: string | null
): Promise<void> {
  await tx
    .insert(letterReviews)
    .values({ letterId, note, reviewedBy: actorId })
    .onConflictDoUpdate({
      target: letterReviews.letterId,
      set: { note, reviewedBy: actorId, reviewedAt: new Date() },
    });
}

/**
 * The letter is finished: optional actions still open go with it, with that
 * reason on record. A request to the client goes on by itself.
 */
export async function settleOptional(
  tx: Executor,
  letterId: string,
  actorId: string | null
): Promise<void> {
  for (const a of await openRows(tx, letterId))
    if (!a.required)
      await setStatus(tx, a, 'not_needed', {
        actorId,
        reason: 'Optional; the letter was finished without it',
      });
}

/** What a finished letter shows: the decision, else "handled". */
export const closingStep = (
  steps: LetterActionKind[]
): 'record_decision' | 'mark_handled' =>
  steps.includes('record_decision') ? 'record_decision' : 'mark_handled';

/**
 * After an action was settled: a reviewed letter without open required
 * actions is finished. One that may be a rejection comes back for review.
 */
export async function finishIfSettled(
  tx: Executor,
  letterId: string,
  by: By
): Promise<boolean> {
  const c = await countsOfLetter(tx, letterId);
  if (!c.reviewed || c.required) return false;
  const letter = await lockLetter(tx, letterId);
  if (letter?.nextStepStatus !== 'pending' || letter.status === 'outside')
    return false;
  // Loaded on use: these files import this one.
  const [{ StaffTaskSources }, { openPossible }, { clientLetterReviewed }] =
    await Promise.all([
      import('../staff-tasks/sources'),
      import('../drv-rejections/lookup'),
      import('../law-firm-letters'),
    ]);
  if (await openPossible(letterId)) {
    await reviewUndone(tx, letterId);
    await StaffTaskSources.letterChanged(tx, letterId, {
      actorId: by.actorId,
      reason: 'May be a rejection: a manager decides first',
    });
    return false;
  }
  const [review] = await tx
    .select({ note: letterReviews.note })
    .from(letterReviews)
    .where(eq(letterReviews.letterId, letterId));
  await settleOptional(tx, letterId, by.actorId);
  const action = closingStep(c.steps);
  await tx
    .update(lawFirmLetters)
    .set({
      nextStepStatus: 'done',
      nextStepAction: action,
      handledBy: by.actorId,
      handledAt: new Date(),
      handledNote: review?.note ?? null,
      updatedAt: new Date(),
    })
    .where(eq(lawFirmLetters.id, letterId));
  await tx.insert(auditLogs).values({
    userId: by.actorId,
    action: 'drv_letter_next_step',
    resource: 'claim',
    resourceId: letter.claimId,
    details: { letterId, action, allActionsSettled: true },
  });
  await StaffTaskSources.letterChanged(tx, letterId, {
    actorId: by.actorId,
    reason: 'Every required action is settled',
  });
  if (by.actorId) await clientLetterReviewed(tx, letter, by.actorId);
  return true;
}

/**
 * An action is open again: so is the letter that was finished with it. The
 * review stays done, so no second review task.
 */
export async function reopenWithAction(
  tx: Executor,
  letterId: string,
  by: By
): Promise<void> {
  const letter = await lockLetter(tx, letterId);
  if (letter?.nextStepStatus !== 'done' || letter.status === 'outside') return;
  await tx
    .update(lawFirmLetters)
    .set({
      nextStepStatus: 'pending',
      nextStepAction: null,
      handledBy: null,
      handledAt: null,
      updatedAt: new Date(),
    })
    .where(eq(lawFirmLetters.id, letterId));
  const { StaffTaskSources } = await import('../staff-tasks/sources');
  await StaffTaskSources.letterChanged(tx, letterId, by);
}

// ---------------------------------------------------- requests to the client

type RequestRow = typeof clientRequests.$inferSelect;

/** The action that is settled with this request, which keeps its dates. */
export const actionOfRequest = (
  r: RequestRow,
  kind: LetterActionKind | null
): NewAction => ({
  kind: kind ?? kindOfRequest(r.accepts),
  title: r.title ?? r.text,
  instructions: r.text,
  clientRequestId: r.id,
  dueDate:
    r.dueDate ??
    r.officeDeadline ??
    addDaysIso(todayBerlin(), REQUEST_FOLLOW_UP_DAYS),
});

/**
 * What staff asked the client for a letter becomes one action per request,
 * while the letter is open. Requests from before this feature have none.
 */
export async function actionsForRequests(
  tx: Executor,
  letterId: string,
  requestIds: string[],
  kind: LetterActionKind | null,
  actorId: string
): Promise<void> {
  if (!requestIds.length || !(await actionsExist(tx))) return;
  const letter = await lockLetter(tx, letterId);
  if (
    !letter?.claimId ||
    letter.nextStepStatus !== 'pending' ||
    letter.status === 'outside' ||
    letter.channel === 'client_decision'
  )
    return;
  const requests: RequestRow[] = await tx
    .select()
    .from(clientRequests)
    .where(inArray(clientRequests.id, requestIds));
  for (const r of requests)
    await addAction(tx, letter, actionOfRequest(r, kind), actorId);
}

/** After every event of a request: the action behind it follows. */
export async function requestChanged(
  tx: Executor,
  requestId: string,
  by: By
): Promise<void> {
  if (!(await actionsExist(tx))) return;
  const [found]: { a: LetterActionRow; state: string }[] = await tx
    .select({ a: letterActions, state: clientRequests.state })
    .from(letterActions)
    .innerJoin(
      clientRequests,
      eq(clientRequests.id, letterActions.clientRequestId)
    )
    .where(eq(letterActions.clientRequestId, requestId))
    .limit(1);
  if (!found) return;
  const { a } = found;
  const status = statusOfRequest(found.state);
  if (status === a.status) return;
  await lockLetter(tx, a.letterId);
  await setStatus(tx, a, status, by);
  if (status === 'open') {
    if (a.required) await reopenWithAction(tx, a.letterId, by);
  } else await finishIfSettled(tx, a.letterId, by);
}

/**
 * The dates of a request changed, by staff or because the client needs more
 * time: the open action and its task go by the new ones.
 */
export async function requestDatesChanged(
  tx: Executor,
  before: RequestRow,
  now: RequestRow,
  by: By
): Promise<void> {
  if (!(await actionsExist(tx))) return;
  const [a]: LetterActionRow[] = await tx
    .select()
    .from(letterActions)
    .where(
      and(
        eq(letterActions.clientRequestId, now.id),
        eq(letterActions.status, 'open')
      )
    )
    .limit(1);
  if (!a) return;
  await lockLetter(tx, a.letterId);
  if (now.officeDeadline !== before.officeDeadline) {
    await addEvent(tx, a.id, 'corrected', by.actorId, by.reason, {
      letterId: a.letterId,
      from: before.officeDeadline,
      to: now.officeDeadline,
    });
    await deadlineChanged(tx, a, by);
  }
  const day =
    now.expectedDate && now.expectedDate !== before.expectedDate
      ? now.expectedDate
      : now.dueDate !== before.dueDate
        ? now.dueDate
        : null;
  if (!day) return;
  const deadline = await deadlineOf(tx, a);
  const due = deadline ? dueBy(deadline)(day) : day;
  // Nobody extends the office's date; one that has passed moves nothing.
  if (due >= todayBerlin()) await moveTask(tx, a.id, by, () => due);
}

// ------------------------------------------------------------------- letter

/**
 * A letter says nothing about an action of another claim. Links that would
 * reach across claims go, and with them the date they gave.
 */
async function unlinkFromClaim(
  tx: Executor,
  letterId: string,
  claimId: string,
  by: By
): Promise<void> {
  const across: {
    link: typeof letterActionLinks.$inferSelect;
    a: LetterActionRow;
  }[] = await tx
    .select({ link: letterActionLinks, a: letterActions })
    .from(letterActionLinks)
    .innerJoin(letterActions, eq(letterActions.id, letterActionLinks.actionId))
    .innerJoin(
      lawFirmLetters,
      eq(lawFirmLetters.id, letterActionLinks.letterId)
    )
    .where(
      or(
        and(
          eq(letterActionLinks.letterId, letterId),
          ne(letterActions.claimId, claimId)
        ),
        and(
          eq(letterActions.letterId, letterId),
          ne(lawFirmLetters.claimId, claimId)
        )
      )
    );
  for (const { link, a } of across) {
    await tx.delete(letterActionLinks).where(eq(letterActionLinks.id, link.id));
    await addEvent(tx, a.id, 'unlinked', by.actorId, by.reason, {
      letterId: link.letterId,
      role: link.role,
      deadline: link.deadline,
    });
    await deadlineChanged(tx, a, by);
  }
}

/** The letter goes to another claim, and its actions with it. */
export async function actionsMoved(
  tx: Executor,
  letterId: string,
  claimId: string,
  by: By
): Promise<{ blocked: boolean }> {
  if (!(await actionsExist(tx))) return { blocked: false };
  const rows: LetterActionRow[] = await tx
    .select()
    .from(letterActions)
    .where(eq(letterActions.letterId, letterId));
  // The client of the other claim was asked: that is settled there first.
  if (rows.some((a) => a.clientRequestId && a.status === 'open'))
    return { blocked: true };
  if (
    await holdsAction(
      tx,
      rows.map((a) => a.id)
    )
  )
    return { blocked: true };
  await unlinkFromClaim(tx, letterId, claimId, by);
  for (const a of rows) {
    if (a.claimId === claimId) continue;
    const [next] = await tx
      .update(letterActions)
      .set({ claimId, updatedAt: new Date() })
      .where(eq(letterActions.id, a.id))
      .returning();
    await addEvent(tx, a.id, 'moved', by.actorId, by.reason, {
      from: a.claimId,
      to: claimId,
    });
    await deadlineChanged(tx, next, by, { keepDue: true });
  }
  return { blocked: false };
}

/** What finished the review was undone: the letter is to review again. */
export async function reviewUndone(
  exec: Executor,
  letterId: string
): Promise<void> {
  if (!(await actionsExist(exec))) return;
  await exec.transaction((tx: any) =>
    tx.delete(letterReviews).where(eq(letterReviews.letterId, letterId))
  );
}

/**
 * The recorded decision was taken back: it can be recorded again. Returns
 * the letters that need a review now; the caller brings their task back.
 */
export async function decisionTakenBack(
  tx: Executor,
  documentId: string,
  actorId: string
): Promise<string[]> {
  if (!(await actionsExist(tx))) return [];
  const rows: { a: LetterActionRow }[] = await tx
    .select({ a: letterActions })
    .from(letterActions)
    .innerJoin(lawFirmLetters, eq(lawFirmLetters.id, letterActions.letterId))
    .where(
      and(
        eq(lawFirmLetters.documentId, documentId),
        eq(letterActions.kind, 'record_decision'),
        eq(letterActions.status, 'done')
      )
    );
  for (const { a } of rows) {
    await setStatus(tx, a, 'not_needed', {
      actorId,
      reason: 'Not the refund decision: taken back',
    });
    // The letter needs another next step, so it is not reviewed any more.
    await reviewUndone(tx, a.letterId);
  }
  return rows.map(({ a }) => a.letterId);
}

/**
 * Letters with actions that are open but not reviewed, or have nothing left
 * to wait for, and have no open task. Letters without actions are not looked
 * at: nothing changes for those there were before.
 */
export async function lettersWithoutTask(exec: Executor): Promise<string[]> {
  if (!(await actionsExist(exec))) return [];
  const rows: { id: string }[] = await exec
    .selectDistinct({ id: lawFirmLetters.id })
    .from(lawFirmLetters)
    .innerJoin(letterActions, eq(letterActions.letterId, lawFirmLetters.id))
    .where(
      and(
        eq(lawFirmLetters.nextStepStatus, 'pending'),
        sql`not exists (select 1 from ${staffTasks} where ${staffTasks.dedupeKey} = 'drv_letter:' || ${lawFirmLetters.id}::text and ${staffTasks.status} = 'open')`
      )
    );
  const counts = await countsOf(
    exec,
    rows.map((r) => r.id)
  );
  return rows
    .map((r) => r.id)
    .filter((id) => {
      const c = counts.get(id);
      return !(c?.reviewed && c.required);
    });
}
