/**
 * What staff do with the actions of a DRV letter (handover v1.2 ch. 05):
 * add, change, settle and open them again, finish the first review while
 * they go on, record a change of office, and link a reminder or a later
 * found original. Rows, tasks and the closing rule: ./state.ts.
 *
 * Requests to the client are opened under services/client-requests with the
 * letter's id; their action follows by itself. A rejection is recorded in
 * services/drv-rejections only.
 */

import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimCase } from '../client-updates/case-columns';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  letterActionEvents,
  letterActionLinks,
  letterActions,
  letterReviews,
  type LetterActionRow,
} from '../../drizzle/schema/letter-actions';
import { letterFacts } from '../../drizzle/schema/letter-texts';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import {
  LETTER_ACTION_KINDS,
  countingDeadline,
  deadlineOutcome,
  type DeadlineOutcome,
  type LetterActionKind,
  type LetterDeadline,
  type LetterLinkRole,
} from '../../utils/letter-actions';
import type { TaskViewer } from '../../utils/staff-tasks';
import { isActive } from '../client-requests/rules';
import { lockClaim } from '../client-requests/store';
import { holdsAction, startWith } from '../clarifications/store';
import { ClientUpdatesService } from '../client-updates';
import { DRV_OFFICES } from '../drv-refund-decision-extraction';
import { gprClaims, receivedOn, type LetterRow } from '../drv-letters/filing';
import { originalBlock } from '../drv-letters/original-check';
import {
  LawFirmLettersService,
  LetterError,
  assertWorkable,
  clientLetterReviewed,
  loadLetter,
  refusePossible,
  type Actor,
} from '../law-firm-letters';
import { officeKey } from '../office-calls/offices';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTasksService, people, type TaskPerson } from '../staff-tasks';
import { loadCover } from '../staff-tasks/cover';
import { guarded } from '../staff-tasks/guarded';
import { StaffTaskSources } from '../staff-tasks/sources';
import {
  closeForSource,
  eligibleOwner,
  updateFacts,
  type Executor,
} from '../staff-tasks/store';
import { deadlineOf, letterDatesOf, lettersAbout } from './deadline';
import {
  actionTaskKey,
  actionsExist,
  addAction,
  addEvent,
  correctDeadline,
  countsOfLetter,
  deadlineChanged,
  finishIfSettled,
  lockLetter,
  letterDated,
  markReviewed,
  refreshTask,
  reopenWithAction,
  setStatus,
  taskOf,
  type ActionCounts,
  type By,
} from './state';

export interface ActionView {
  id: string;
  letterId: string;
  letterFileName: string;
  kind: LetterActionKind;
  kindLabel: string;
  required: boolean;
  title: string;
  person: string | null;
  period: string | null;
  instructions: string | null;
  /** The date of the action's own letter. */
  officeDeadline: IsoDate | null;
  /** The date that counts now, worked out from all letters about it. */
  currentDeadline: IsoDate | null;
  /** What each letter says, the action's own one first. */
  deadlines: (Pick<
    LetterDeadline,
    'letterId' | 'role' | 'letterDate' | 'deadline'
  > & { fileName: string; counts: boolean })[];
  /** Why the earlier of several deadlines counts; null: the order is clear. */
  deadlineUnsure: DeadlineOutcome['unsure'];
  /** A letter gives this one, which had passed already: to be decided. */
  passedDeadline: IsoDate | null;
  status: LetterActionRow['status'];
  outcome: string | null;
  evidence: string | null;
  request: { id: string; state: string; dueDate: IsoDate | null } | null;
  /** Null: settled when it was added. */
  task: { id: string; dueDate: IsoDate; owner: TaskPerson | null } | null;
  links: {
    letterId: string;
    fileName: string;
    role: LetterLinkRole;
    deadline: IsoDate | null;
    note: string | null;
  }[];
  createdAt: string;
  createdBy: string | null;
  settledAt: string | null;
  settledBy: string | null;
  history: {
    event: string;
    by: string | null;
    text: string | null;
    details: Record<string, unknown> | null;
    at: string;
  }[];
}

export interface LetterActionsView {
  /** GPR letters on a claim; others keep the single next step. */
  applicable: boolean;
  actions: ActionView[];
  /** Of other letters of the claim, newest first: to link to. */
  others: ActionView[];
  counts: ActionCounts;
  review: { at: string; by: string | null; note: string } | null;
  claimOffice: string | null;
  /** On the paper, confirmed or read: what orders the deadlines. */
  letterDate: IsoDate | null;
  offices: readonly string[];
}

export interface ActionInput {
  /** From the screen, so that a repeated call adds nothing twice. */
  id?: string;
  kind: LetterActionKind;
  title?: string | null;
  required?: boolean;
  person?: string | null;
  period?: string | null;
  instructions?: string | null;
  officeDeadline?: IsoDate | null;
  dueDate?: IsoDate | null;
  ownerId?: string | null;
  /** Kinds that are settled at once: why nothing has to be done. */
  outcome?: string | null;
  evidence?: string | null;
}

export type ActionChanges = Partial<
  Pick<
    ActionInput,
    | 'title'
    | 'required'
    | 'person'
    | 'period'
    | 'instructions'
    | 'officeDeadline'
    | 'dueDate'
    | 'ownerId'
  >
> & {
  /** Which letter `officeDeadline` corrects; default: the one that counts. */
  deadlineLetterId?: string | null;
  reason?: string | null;
};

const text = (v: string | null | undefined) => v?.trim() || null;
const actorBy = (actor: { id: string }, reason: string): By => ({
  actorId: actor.id,
  reason,
});

const day = (v: string | null | undefined, label: string): IsoDate | null => {
  if (!v) return null;
  if (!isIsoDate(v)) throw new LetterError(`${label}: use a real date`);
  return v;
};
const comingDay = (v: string | null | undefined, label: string) => {
  const d = day(v, label);
  if (d && d < todayBerlin())
    throw new LetterError(`${label}: choose today or later`);
  return d;
};

/** A letter whose work goes on: filed to a GPR claim, not finished. */
function mustBeOpen(letter: LetterRow | null): LetterRow & { claimId: string } {
  if (!letter) throw new LetterError('Letter not found', 404);
  assertWorkable(letter);
  if (!letter.claimId)
    throw new LetterError('File the letter to a case first', 409);
  if (letter.nextStepStatus !== 'pending')
    throw new LetterError(
      'This letter is finished. Please reload.',
      409,
      'letter_finished'
    );
  return letter as LetterRow & { claimId: string };
}

async function mustBeGpr(claimId: string): Promise<void> {
  if (!(await gprClaims([claimId])).has(claimId))
    throw new LetterError(
      'Several actions are for pension refund claims only. Use the next step of the letter.',
      409,
      'not_gpr'
    );
}

const audit = (
  tx: any,
  actor: { id: string },
  action: string,
  letterId: string,
  details: Record<string, unknown>
) =>
  tx.insert(auditLogs).values({
    userId: actor.id,
    action,
    resource: 'law_firm_letter',
    resourceId: letterId,
    details,
  });

/** Locks letter and action, in that order everywhere. */
async function lockAction(
  tx: Executor,
  letterId: string,
  actionId: string
): Promise<{ letter: LetterRow; action: LetterActionRow }> {
  const letter = await lockLetter(tx, letterId);
  const [action]: LetterActionRow[] = await tx
    .select()
    .from(letterActions)
    .where(
      and(eq(letterActions.id, actionId), eq(letterActions.letterId, letterId))
    )
    .for('update');
  if (!letter || !action) throw new LetterError('Action not found', 404);
  return { letter, action };
}

export class LetterActionsService {
  // ------------------------------------------------------------- reading

  static async list(letterId: string): Promise<LetterActionsView> {
    const letter = await loadLetter(letterId);
    const { claimId } = letter;
    const applicable =
      !!claimId &&
      letter.channel !== 'client_decision' &&
      letter.status !== 'outside' &&
      (await actionsExist(db)) &&
      (await gprClaims([claimId])).has(claimId);
    const empty = {
      applicable,
      actions: [],
      others: [],
      counts: await countsOfLetter(db, letterId),
      review: null,
      claimOffice: null,
      letterDate: null,
      offices: DRV_OFFICES,
    };
    if (!applicable) return empty;
    const rows: LetterActionRow[] = await db
      .select()
      .from(letterActions)
      .where(eq(letterActions.claimId, claimId))
      .orderBy(desc(letterActions.createdAt));
    const [all, reviews, [claim]] = await Promise.all([
      this.views(rows),
      db
        .select()
        .from(letterReviews)
        .where(eq(letterReviews.letterId, letterId)),
      db
        .select({ office: claimCase.pensionOffice, drv: claimCase.drvOffice })
        .from(claimCase)
        .where(eq(claimCase.id, claimId)),
    ]);
    const review = reviews[0];
    const who = await people([review?.reviewedBy ?? null]);
    const reviewer = who.get(review?.reviewedBy ?? '');
    return {
      ...empty,
      actions: all.filter((a) => a.letterId === letterId).reverse(),
      others: all.filter((a) => a.letterId !== letterId),
      review: review
        ? {
            at: review.reviewedAt.toISOString(),
            by: reviewer ? (reviewer.name ?? reviewer.email) : null,
            note: review.note,
          }
        : null,
      claimOffice: claim?.office || claim?.drv || null,
      letterDate: (await letterDatesOf(db, [letter])).get(letterId) ?? null,
    };
  }

  private static async views(rows: LetterActionRow[]): Promise<ActionView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const requestIds = rows.flatMap((r) => r.clientRequestId ?? []);
    const [about, tasks, links, events, requests] = await Promise.all([
      lettersAbout(db, rows),
      db
        .select()
        .from(staffTasks)
        .where(inArray(staffTasks.dedupeKey, ids.map(actionTaskKey))),
      db
        .select({ link: letterActionLinks, fileName: lawFirmLetters.fileName })
        .from(letterActionLinks)
        .innerJoin(
          lawFirmLetters,
          eq(lawFirmLetters.id, letterActionLinks.letterId)
        )
        .where(inArray(letterActionLinks.actionId, ids))
        .orderBy(asc(letterActionLinks.createdAt)),
      db
        .select()
        .from(letterActionEvents)
        .where(inArray(letterActionEvents.actionId, ids))
        .orderBy(asc(letterActionEvents.createdAt)),
      requestIds.length
        ? db
            .select({
              id: clientRequests.id,
              state: clientRequests.state,
              dueDate: clientRequests.dueDate,
            })
            .from(clientRequests)
            .where(inArray(clientRequests.id, requestIds))
        : [],
    ]);
    const files: { id: string; fileName: string }[] = await db
      .select({ id: lawFirmLetters.id, fileName: lawFirmLetters.fileName })
      .from(lawFirmLetters)
      .where(
        inArray(lawFirmLetters.id, [...new Set(rows.map((r) => r.letterId))])
      );
    const who = await people([
      ...rows.flatMap((r) => [r.createdBy, r.settledBy]),
      ...tasks.map((t: StaffTaskRow) => t.ownerId),
      ...events.map((e: { actorId: string | null }) => e.actorId),
    ]);
    const name = (id: string | null) => {
      const p = id ? who.get(id) : undefined;
      return p ? (p.name ?? p.email) : null;
    };
    return rows.map((r): ActionView => {
      const task = tasks.find(
        (t: StaffTaskRow) => t.dedupeKey === actionTaskKey(r.id)
      );
      const says = about.get(r.id) ?? [];
      const { counts, unsure, passed } = deadlineOutcome(says);
      const own = links.filter(
        (l: (typeof links)[number]) => l.link.actionId === r.id
      );
      return {
        id: r.id,
        letterId: r.letterId,
        letterFileName: files.find((f) => f.id === r.letterId)?.fileName ?? '',
        kind: r.kind,
        kindLabel: LETTER_ACTION_KINDS[r.kind].label,
        required: r.required,
        title: r.title,
        person: r.person,
        period: r.period,
        instructions: r.instructions,
        officeDeadline: says[0]?.deadline ?? null,
        currentDeadline: counts?.deadline ?? null,
        deadlines: says.map(({ letterId, role, letterDate, deadline }) => ({
          letterId,
          fileName:
            (role === 'own'
              ? files.find((f) => f.id === letterId)
              : own.find(
                  (l: (typeof links)[number]) => l.link.letterId === letterId
                )
            )?.fileName ?? '',
          role,
          letterDate,
          deadline,
          counts: letterId === counts?.letterId,
        })),
        deadlineUnsure: unsure,
        passedDeadline: passed?.deadline ?? null,
        status: r.status,
        outcome: r.outcome,
        evidence: r.evidence,
        request:
          requests.find((q: { id: string }) => q.id === r.clientRequestId) ??
          null,
        task: task
          ? {
              id: task.id,
              dueDate: task.dueDate,
              owner: (task.ownerId && who.get(task.ownerId)) || null,
            }
          : null,
        links: own.map((l: (typeof links)[number]) => ({
          letterId: l.link.letterId,
          fileName: l.fileName,
          role: l.link.role,
          deadline: l.link.deadline,
          note: l.link.note,
        })),
        createdAt: r.createdAt.toISOString(),
        createdBy: name(r.createdBy),
        settledAt: r.settledAt?.toISOString() ?? null,
        settledBy: name(r.settledBy),
        history: events
          .filter((e: { actionId: string }) => e.actionId === r.id)
          .map((e: (typeof events)[number]) => ({
            event: e.event,
            by: name(e.actorId),
            text: e.text,
            details: e.details,
            at: e.createdAt.toISOString(),
          })),
      };
    });
  }

  // ------------------------------------------------------------- changes

  static async add(
    letterId: string,
    input: ActionInput,
    actor: Actor
  ): Promise<void> {
    const { label, way } = LETTER_ACTION_KINDS[input.kind];
    if (way !== 'staff' && way !== 'record')
      throw new LetterError(
        way === 'request'
          ? 'Ask the client with a request: the action is added with it.'
          : 'This action has its own form.'
      );
    const outcome = text(input.outcome);
    if (way === 'record' && !outcome)
      throw new LetterError('Say why nothing has to be done');
    const dueDate = comingDay(input.dueDate, 'Due date');
    if (input.kind === 'follow_up' && !dueDate)
      throw new LetterError('Choose the follow-up date');
    const officeDeadline = day(input.officeDeadline, 'Date of the office');
    if (
      input.ownerId &&
      !(await eligibleOwner(db, 'letter_action', input.ownerId))
    )
      throw new LetterError('This person cannot take this task');
    const { claimId } = mustBeOpen(await loadLetter(letterId));
    await mustBeGpr(claimId);
    await db.transaction(async (tx: any) => {
      const letter = mustBeOpen(await lockLetter(tx, letterId));
      const a = await addAction(
        tx,
        letter,
        {
          ...(input.id ? { id: input.id } : {}),
          kind: input.kind,
          title: text(input.title) ?? label,
          required: input.required ?? true,
          person: text(input.person),
          period: text(input.period),
          instructions: text(input.instructions),
          officeDeadline,
          evidence: text(input.evidence),
          ...(way === 'record' ? { status: 'done', outcome } : {}),
          dueDate,
          ownerId: input.ownerId,
        },
        actor.id
      );
      if (a) await startWith(tx, a, actor.id);
      if (a)
        await audit(tx, actor, 'letter_action_added', letterId, {
          actionId: a.id,
          kind: a.kind,
          required: a.required,
        });
    });
  }

  static async change(
    letterId: string,
    actionId: string,
    input: ActionChanges,
    actor: TaskViewer
  ): Promise<void> {
    const reason = text(input.reason);
    const dueDate = comingDay(input.dueDate, 'Due date');
    if (input.dueDate === null)
      throw new LetterError('An open action needs a due date');
    const deadline =
      input.officeDeadline === undefined
        ? undefined
        : day(input.officeDeadline, 'Date of the office');
    const cover = await loadCover();
    const [of] = await db
      .select({ claimId: letterActions.claimId })
      .from(letterActions)
      .where(eq(letterActions.id, actionId));
    await db.transaction(async (tx: any) => {
      // The claim first, as where a request to the client changes.
      if (of?.claimId) await lockClaim(tx, of.claimId);
      const { letter, action } = await lockAction(tx, letterId, actionId);
      mustBeOpen(letter);
      if (action.status !== 'open')
        throw new LetterError(
          'This action is settled. Open it again first.',
          409
        );
      const set: Partial<typeof letterActions.$inferInsert> = {};
      if (input.title !== undefined) {
        const title = text(input.title);
        if (!title) throw new LetterError('Say what has to be done');
        set.title = title;
      }
      for (const key of ['person', 'period', 'instructions'] as const)
        if (input[key] !== undefined) set[key] = text(input[key]);
      if (input.required !== undefined) set.required = input.required;
      const changed = Object.fromEntries(
        Object.entries(set).filter(
          ([k, v]) => v !== action[k as keyof LetterActionRow]
        )
      );
      const says = (await lettersAbout(tx, [action])).get(actionId)!;
      const wrong = input.deadlineLetterId
        ? says.find((l) => l.letterId === input.deadlineLetterId)
        : (countingDeadline(says) ?? says[0]);
      if (!wrong)
        throw new LetterError('This letter is not linked to the action', 404);
      const corrected = deadline !== undefined && deadline !== wrong.deadline;
      if (('required' in changed || corrected) && !reason)
        throw new LetterError('Give the reason for the change');
      // Owner and date are the task's, with its rules and its history. First,
      // as a refusal undoes everything; the date before the owner, who may
      // be the only one to change it afterwards.
      const task = await taskOf(tx, actionId);
      if (task && dueDate)
        await StaffTasksService.setDueDateIn(
          tx,
          task.id,
          { dueDate, reason: reason ?? '' },
          actor,
          cover
        );
      if (task && input.ownerId !== undefined)
        await StaffTasksService.assignIn(
          tx,
          task.id,
          { ownerId: input.ownerId, reason },
          actor,
          cover
        );
      if (!Object.keys(changed).length && !corrected) return;
      const by = actorBy(actor, reason ?? 'Action changed');
      let next = action;
      if (Object.keys(changed).length) {
        [next] = await tx
          .update(letterActions)
          .set({ ...changed, updatedAt: new Date() })
          .where(eq(letterActions.id, actionId))
          .returning();
        await addEvent(tx, actionId, 'changed', actor.id, reason, changed);
        await refreshTask(tx, next, by);
      }
      if (corrected)
        await correctDeadline(tx, next, wrong, deadline, by, {
          keepDue: !!dueDate,
        });
      await audit(tx, actor, 'letter_action_changed', letterId, {
        actionId,
        ...changed,
        ...(corrected
          ? { officeDeadline: deadline, deadlineLetterId: wrong.letterId }
          : {}),
        reason,
      });
      // Not required any more: it may have been the last one.
      await finishIfSettled(tx, letterId, by);
    });
  }

  /**
   * The result, or the reason why nothing has to be done. Also for other
   * services that finish an action, e.g. when documents were forwarded.
   */
  static async settle(
    letterId: string,
    actionId: string,
    input: {
      result: 'done' | 'not_needed';
      outcome: string;
      evidence?: string | null;
    },
    actor: { id: string }
  ): Promise<void> {
    const outcome = text(input.outcome);
    if (!outcome) throw new LetterError('Say what was done, or why not');
    await db.transaction(async (tx: any) => {
      const { letter, action } = await lockAction(tx, letterId, actionId);
      mustBeOpen(letter);
      if (action.status !== 'open')
        throw new LetterError('This action is settled already', 409);
      if (action.clientRequestId) {
        const [r] = await tx
          .select({ state: clientRequests.state })
          .from(clientRequests)
          .where(eq(clientRequests.id, action.clientRequestId));
        if (r && isActive(r.state))
          throw new LetterError(
            'Accept or close the request to the client on the claim: the action is settled with it.',
            409,
            'request_open'
          );
      }
      const open = await holdsAction(tx, [actionId]);
      if (open) throw new LetterError(open, 409, 'clarification_open');
      const by = actorBy(actor, outcome);
      await setStatus(tx, action, input.result, by, text(input.evidence));
      await audit(tx, actor, 'letter_action_settled', letterId, {
        actionId,
        kind: action.kind,
        result: input.result,
        outcome,
      });
      await finishIfSettled(tx, letterId, by);
    });
  }

  /** Settled by mistake, or there is more to do: the letter opens with it. */
  static async reopen(
    letterId: string,
    actionId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      const { letter, action } = await lockAction(tx, letterId, actionId);
      assertWorkable(letter);
      if (action.status === 'open')
        throw new LetterError('This action is open already', 409);
      if (LETTER_ACTION_KINDS[action.kind].way === 'own')
        throw new LetterError(
          'This was recorded on the claim: correct it there.',
          409
        );
      if (action.clientRequestId)
        throw new LetterError(
          'Ask the client again on the claim: the action opens with the request.',
          409
        );
      const by = actorBy(actor, reason);
      await setStatus(tx, action, 'open', by);
      await audit(tx, actor, 'letter_action_reopened', letterId, {
        actionId,
        reason,
      });
      if (action.required) await reopenWithAction(tx, letterId, by);
    });
  }

  /**
   * The first review is finished. Without open required actions the letter
   * is; with some it stays open, each of them with its own task and date,
   * and closes with the last one.
   */
  static async reviewed(
    letterId: string,
    input: { note: string; blankPages?: number[] },
    actor: Actor
  ): Promise<{ finished: boolean }> {
    const letter = mustBeOpen(await loadLetter(letterId));
    const { required } = await countsOfLetter(db, letterId);
    if (!required) {
      await LawFirmLettersService.complete(
        letterId,
        { action: 'mark_handled', ...input },
        actor
      );
      return { finished: true };
    }
    const block = await originalBlock(letter, 'mark_handled', input.blankPages);
    if (block) throw new LetterError(block.message, 409, block.code);
    await refusePossible(letterId);
    return db.transaction(async (tx: any) => {
      const now = mustBeOpen(await lockLetter(tx, letterId));
      await markReviewed(tx, letterId, input.note, actor.id);
      await audit(tx, actor, 'drv_letter_reviewed', letterId, {
        note: input.note,
        openActions: required,
        ...(input.blankPages?.length ? { blankPages: input.blankPages } : {}),
      });
      await StaffTaskSources.letterChanged(tx, letterId, {
        actorId: actor.id,
        reason: `Review finished: ${input.note}`,
      });
      await clientLetterReviewed(tx, now, actor.id);
      // The last one may have been settled meanwhile.
      const finished = await finishIfSettled(
        tx,
        letterId,
        actorBy(actor, input.note)
      );
      return { finished };
    });
  }

  // ---------------------------------------------------- change of office

  /**
   * A transfer notice (Abgabemitteilung). In the order of the letters'
   * dates, not of the scans: an older one is kept on record and changes
   * nothing. The filing date, planned calls and promised dates stay, and no
   * e-mail is drafted.
   */
  static async changeOffice(
    letterId: string,
    input: { office: string; eventDate: IsoDate; note?: string | null },
    actor: Actor
  ): Promise<{ current: boolean; office: string }> {
    const office = DRV_OFFICES.find(
      (o) => officeKey(o) === officeKey(input.office)
    );
    if (!office) throw new LetterError('Choose the office from the list');
    const eventDate = day(input.eventDate, 'Date of the letter');
    if (!eventDate || eventDate > todayBerlin())
      throw new LetterError('The date of the letter cannot be in the future');
    const { claimId } = mustBeOpen(await loadLetter(letterId));
    await mustBeGpr(claimId);
    const officeOf = async (tx: Executor) => {
      const [c] = await tx
        .select({ office: claimCase.pensionOffice, drv: claimCase.drvOffice })
        .from(claimCase)
        .where(eq(claimCase.id, claimId));
      return c?.office || c?.drv || null;
    };
    return db.transaction(async (tx: any) => {
      // The claim first, as where a request to the client is settled.
      await lockClaim(tx, claimId);
      const letter = mustBeOpen(await lockLetter(tx, letterId));
      if (letter.claimId !== claimId)
        throw new LetterError('The letter was moved. Please reload.', 409);
      const [before] = await tx
        .select({ id: letterActions.id })
        .from(letterActions)
        .where(
          and(
            eq(letterActions.letterId, letterId),
            eq(letterActions.kind, 'change_office')
          )
        )
        .limit(1);
      if (before)
        throw new LetterError(
          'The change of office is recorded for this letter already',
          409,
          'office_recorded'
        );
      const from = await officeOf(tx);
      const { contactId } = await ClientUpdatesService.logContact(
        claimId,
        {
          contactDate: receivedOn(letter),
          channel: 'written',
          type: 'transfer',
          outcome: `The case moved to ${office} (letter of ${eventDate}, ${letter.fileName}).`,
          newOffice: office,
          updateWarranted: false,
          keepOfficeAction: true,
          details: { date: eventDate, previousOffice: from },
        },
        actor,
        tx
      );
      const now = await officeOf(tx);
      const current = officeKey(now) === officeKey(office);
      const outcome = !current
        ? `On record. A later transfer is known, so the case stays with ${now ?? 'its office'}.`
        : officeKey(from) === officeKey(office)
          ? `The case was with ${office} already; the date of the transfer is on record.`
          : `Office changed from ${from ?? 'none'} to ${office}.`;
      const a = await addAction(
        tx,
        letter,
        {
          kind: 'change_office',
          title: office,
          status: 'done',
          outcome: [outcome, text(input.note)].filter(Boolean).join(' '),
          contactLogId: contactId,
        },
        actor.id
      );
      await audit(tx, actor, 'letter_office_recorded', letterId, {
        actionId: a?.id,
        claimId,
        from,
        to: office,
        eventDate,
        current,
      });
      return { current, office: now ?? office };
    });
  }

  // ------------------------------------------- reminders and originals

  /**
   * This letter is about an action of another letter of the claim. A
   * reminder gives the open task its new date; the first deadline stays on
   * the action. An original found later adds its date and nothing else. No
   * second action or task comes of either.
   */
  static async link(
    letterId: string,
    input: {
      actionId: string;
      role: LetterLinkRole;
      deadline?: IsoDate | null;
      /** On the paper, where it was not read or read wrongly. */
      letterDate?: IsoDate | null;
      urgent?: boolean;
      note?: string | null;
    },
    actor: Actor
  ): Promise<void> {
    const deadline = day(input.deadline, 'Date of the letter’s deadline');
    const letterDate = day(input.letterDate, 'Date on the letter');
    if (letterDate && letterDate > todayBerlin())
      throw new LetterError('The date on the letter cannot be in the future');
    // A finished original can still be linked: nothing on it changes.
    const letter = await loadLetter(letterId);
    if (input.role === 'reminder') mustBeOpen(letter);
    const [found] = await db
      .select({
        letterId: letterActions.letterId,
        claimId: letterActions.claimId,
      })
      .from(letterActions)
      .where(eq(letterActions.id, input.actionId));
    if (!found || !letter.claimId || found.claimId !== letter.claimId)
      throw new LetterError('This action belongs to another claim', 404);
    if (found.letterId === letterId)
      throw new LetterError('The action belongs to this letter already', 409);
    const { claimId } = letter;
    await db.transaction(async (tx: any) => {
      await lockClaim(tx, claimId);
      const { action } = await lockAction(tx, found.letterId, input.actionId);
      const [link] = await tx
        .insert(letterActionLinks)
        .values({
          actionId: action.id,
          letterId,
          role: input.role,
          deadline,
          note: text(input.note),
          createdBy: actor.id,
        })
        .onConflictDoNothing()
        .returning();
      if (!link)
        throw new LetterError(
          'This letter is linked already. Correct its date with “Change” on the action.',
          409,
          'linked'
        );
      // Moved to another claim while this waited.
      const [now] = await tx
        .select({ claimId: lawFirmLetters.claimId })
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, letterId));
      if (now?.claimId !== action.claimId)
        throw new LetterError('This action belongs to another claim', 404);
      const read = (await letterDatesOf(tx, [letter])).get(letterId) ?? null;
      if (letterDate && letterDate !== read) {
        await tx.insert(letterFacts).values({
          letterId,
          field: 'issue_date',
          suggested: read,
          value: letterDate,
          corrected: true,
          note: 'Entered when the letter was linked',
          decidedBy: actor.id,
        });
        await letterDated(tx, letterId, actorBy(actor, 'Date on the letter'));
      }
      const details = { letterId, deadline, letterDate: letterDate ?? read };
      await addEvent(
        tx,
        action.id,
        input.role,
        actor.id,
        text(input.note),
        details
      );
      await audit(tx, actor, 'letter_action_linked', letterId, {
        actionId: action.id,
        role: input.role,
        ...details,
      });
      const reason =
        input.role === 'reminder'
          ? 'Reminder of the pension office'
          : 'First letter found';
      await deadlineChanged(tx, action, actorBy(actor, reason));
      if (input.role !== 'reminder' || action.status !== 'open') return;
      const task = await taskOf(tx, action.id);
      if (input.urgent && task?.status === 'open')
        await updateFacts(tx, task, actor.id, { priority: 'urgent' }, reason);
    });
  }
}

/** The daily check: a task whose action is settled or gone is closed. */
export function refreshActionTask(
  exec: Executor,
  task: StaffTaskRow,
  by: By
): Promise<void> {
  // Its own task, or the question about its deadline.
  const id = task.dedupeKey?.split(':')[1] ?? '';
  return guarded(exec, 'letter action', { id }, async (tx) => {
    const [open]: LetterActionRow[] = await tx
      .select()
      .from(letterActions)
      .where(and(eq(letterActions.id, id), eq(letterActions.status, 'open')))
      .limit(1);
    if (!open) await closeForSource(tx, { dedupeKeys: [task.dedupeKey!] }, by);
    // The date of a letter may have been read since.
    else
      await deadlineChanged(
        tx,
        open,
        { actorId: null, reason: 'As the letters say now' },
        { keepDue: task.hardDeadline === (await deadlineOf(tx, open)) }
      );
  });
}
