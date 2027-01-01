/**
 * Objections against a rejection by the pension office (launch handover
 * v1.2 ch. 06, task 98). That one was filed is said on the rejection
 * ("Objection submitted", with the day and the proof) and nowhere else.
 * From there on:
 *
 *   W1  the draft "Your objection has been submitted", at once
 *   W2  a draft every `updateDays` (28) while it is pending, ready one
 *       working day before the date the client was promised
 *   review  one task `reviewMonths` (6) after the filing; a manager decides
 *       to enquire or to wait. No message to the client moves it, and it
 *       never comes a second time.
 *   outcome  recorded by a manager: drafts and the review end, everything
 *       else on the claim (deadlines, requests, the promised date) stays.
 *
 * A person sends every message. Nothing here writes to the pension office
 * or the law firm, and nothing starts for objections from before.
 */

import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import {
  drvObjections,
  type DrvObjectionRow,
  type ObjectionState,
} from '../../drizzle/schema/drv-objections';
import {
  drvRejectionMessages,
  drvRejections,
  type DrvRejectionMessageRow,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  OUTCOME_LABELS,
  nextPromise,
  reviewDay,
  updateDueOn,
  type ObjectionOutcome,
  type ReviewDecision,
} from '../../utils/objections';
import { can } from '../../utils/staff-roles';
import { taskDueDate, type TaskViewer } from '../../utils/staff-tasks';
import { claimCase, isClosedCase } from '../client-updates/case-columns';
import { formatLongDate, isDraftDue } from '../client-updates/schedule';
import { conflict, invalid, mustBeAble } from '../drv-rejections';
import { syncHeldMessages } from '../drv-rejections/held-message';
import { RejectionMessagesService } from '../drv-rejections/messages';
import {
  lockRejection,
  logEvent,
  syncRejectionTasks,
} from '../drv-rejections/tasks';
import { clientServiceOwner } from '../office-calls/client-proposal';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { WATCHED } from './withdrawn';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import { eligibleOwner, insertTask } from '../staff-tasks/store';
import {
  UPDATE_KINDS,
  closeOutcomeTasks,
  dropDrafts,
  outcomePrefix,
  startObjection,
} from './changes';
import {
  isObjectionKind,
  isPending,
  objectionOf,
  staleReason,
  takenBackAt,
  untrueReason,
} from './state';
import { lockObjection, refreshObjection, syncObjectionTasks } from './tasks';

export interface ObjectionView {
  /** Null: no agreement and no filing recorded with this feature. */
  objection: {
    state: ObjectionState;
    version: number;
    filedOn: IsoDate | null;
    agreement: {
      on: IsoDate;
      scope: string;
      costs: string;
      by: TaskPerson | null;
    } | null;
    review: {
      /** The day the review is due. */
      on: IsoDate | null;
      opened: boolean;
      decision: ReviewDecision | null;
      note: string | null;
      by: TaskPerson | null;
      at: string | null;
    };
    outcome: {
      value: ObjectionOutcome;
      on: IsoDate;
      note: string | null;
      by: TaskPerson | null;
    } | null;
  } | null;
  /** Filed before this feature: the updates start when a manager says so. */
  canStart: boolean;
  updates: {
    everyDays: number;
    /** The day the next update is due; null: none, or a draft waits. */
    nextOn: IsoDate | null;
    draftWaits: boolean;
    /** Why none is prepared. */
    onHold: string | null;
  };
  allowed: { decide: boolean; review: boolean };
}

const CLOSED =
  'The claim is closed, so no updates are prepared. Write to the client yourself if they were promised one.';

async function rejection(id: string): Promise<DrvRejectionRow> {
  const [row] = await db
    .select()
    .from(drvRejections)
    .where(eq(drvRejections.id, id));
  if (!row) throw new StaffTaskError('Rejection not found', 404);
  return row;
}

const messagesOf = (rejectionId: string): Promise<DrvRejectionMessageRow[]> =>
  db
    .select()
    .from(drvRejectionMessages)
    .where(
      and(
        eq(drvRejectionMessages.rejectionId, rejectionId),
        inArray(drvRejectionMessages.status, ['draft', 'sending', 'sent'])
      )
    )
    .orderBy(desc(drvRejectionMessages.sentAt));

const caseOf = async (claimId: string) =>
  (await db.select().from(claimCase).where(eq(claimCase.id, claimId)))[0];

/** Where the updates of a pending objection stand today. */
async function updatesOf(r: DrvRejectionRow, updateDays: number) {
  const messages = await messagesOf(r.id);
  const draft = messages.some((m) => m.status !== 'sent');
  // Told about a filing that was taken back: this one starts with W1 again.
  const since = await takenBackAt(r.id);
  const last = messages.find(
    (m) =>
      m.status === 'sent' &&
      isObjectionKind(m.kind) &&
      (!since || m.sentAt! > since)
  );
  const row = await caseOf(r.claimId!);
  const today = todayBerlin();
  return {
    draft,
    first: !last,
    closed: !row || isClosedCase(row),
    due: last
      ? updateDueOn(
          row?.nextClientUpdateDue ?? null,
          todayBerlin(last.sentAt!),
          updateDays
        )
      : today,
    today,
  };
}

async function audit(
  tx: any,
  r: DrvRejectionRow,
  action: string,
  actor: TaskViewer,
  details: Record<string, unknown>
): Promise<void> {
  await logEvent(tx, r.id, action, actor.id, details);
  await tx.insert(auditLogs).values({
    userId: actor.id,
    action: `drv_${action}`,
    resource: r.claimId ? 'claim' : 'law_firm_letter',
    resourceId: r.claimId ?? r.letterId,
    details: { rejectionId: r.id, ...details },
  });
}

/** One change by a person of an objection that is there. */
async function change(
  rejectionId: string,
  version: number,
  actor: TaskViewer,
  action: string,
  decide: (
    o: DrvObjectionRow,
    r: DrvRejectionRow,
    tx: any
  ) => Promise<Partial<DrvObjectionRow>>
): Promise<void> {
  let claimId = null as string | null;
  await db.transaction(async (tx: any) => {
    const found = await lockObjection(tx, { rejectionId });
    if (!found) throw new StaffTaskError('No objection is recorded', 404);
    const { o, r } = found;
    if (o.version !== version) throw changed();
    const values = await decide(o, r, tx);
    const [next] = await tx
      .update(drvObjections)
      .set({ ...values, version: version + 1, updatedAt: new Date() })
      .where(eq(drvObjections.id, o.id))
      .returning();
    const { state, reviewDecision, reviewNote, outcome, outcomeOn } = next;
    await audit(tx, r, action, actor, {
      state,
      ...(action === 'objection_reviewed' && { reviewDecision, reviewNote }),
      ...(action === 'objection_outcome' && {
        outcome,
        outcomeOn,
        note: next.outcomeNote,
        ...(outcome === 'withdrawn' && WATCHED),
      }),
      ...(action === 'objection_reopened' && { taken: o.outcome }),
    });
    await syncObjectionTasks(tx, next, r, {
      actorId: actor.id,
      reason: REASONS[action],
    });
    // Withdrawn: the original deadline counts again.
    if (action !== 'objection_reviewed')
      await syncRejectionTasks(tx, r, {
        actorId: actor.id,
        reason:
          next.outcome === 'withdrawn'
            ? 'The objection was withdrawn'
            : REASONS[action],
      });
    claimId = r.claimId;
  });
  if (claimId) await syncHeldMessages(claimId, actor.id);
}

const changed = () =>
  conflict(
    'Somebody changed this in the meantime. Reload the page and check again.',
    'changed'
  );
const REASONS: Record<string, string> = {
  objection_reviewed: 'Decided at the six-month review',
  objection_outcome: 'The outcome of the objection is recorded',
  objection_reopened: 'The objection is pending again',
};

export class ObjectionsService {
  static async view(
    rejectionId: string,
    viewer: TaskViewer
  ): Promise<ObjectionView> {
    const r = await rejection(rejectionId);
    const o = await objectionOf(rejectionId);
    const { updateDays, reviewMonths } = await OpsSettingsService.objections();
    const pending = isPending(o, r) && !!r.claimId;
    const u = pending ? await updatesOf(r, updateDays) : null;
    const who = await people(
      o ? [o.agreementBy, o.reviewedBy, o.outcomeBy] : []
    );
    const person = (id: string | null) => (id ? (who.get(id) ?? null) : null);
    return {
      objection: o && {
        state: o.state,
        version: o.version,
        filedOn: o.filedOn,
        agreement: o.agreedOn
          ? {
              on: o.agreedOn,
              scope: o.agreementScope ?? '',
              costs: o.agreementCosts ?? '',
              by: person(o.agreementBy),
            }
          : null,
        review: {
          on:
            o.state === 'pending' && o.filedOn
              ? reviewDay(o.filedOn, reviewMonths)
              : null,
          opened: !!o.reviewOpenedAt,
          decision: o.reviewDecision,
          note: o.reviewNote,
          by: person(o.reviewedBy),
          at: o.reviewedAt?.toISOString() ?? null,
        },
        outcome:
          o.outcome && (o.state === 'resolved' || o.state === 'cancelled')
            ? {
                value: o.outcome,
                on: o.outcomeOn!,
                note: o.outcomeNote,
                by: person(o.outcomeBy),
              }
            : null,
      },
      canStart:
        r.state === 'recorded' &&
        r.disposition === 'objection_submitted' &&
        !!r.claimId &&
        (!o || o.state === 'preparing' || o.state === 'cancelled'),
      updates: {
        everyDays: updateDays,
        nextOn: u && !u.draft && !u.closed ? u.due : null,
        draftWaits: !!u?.draft,
        onHold: !u ? null : u.closed ? CLOSED : await staleReason(r),
      },
      allowed: {
        decide: can(viewer.role, 'rejections.decide'),
        review: can(viewer.role, 'internal_reviews.answer'),
      },
    };
  }

  /**
   * The client agreed to an objection, knowing scope, options and costs.
   * Says nothing about the filing: that needs the real day and the proof.
   */
  static async agreement(
    rejectionId: string,
    input: {
      /** Null: nothing is recorded yet. */
      version: number | null;
      agreedOn: IsoDate;
      scope: string;
      costs: string;
    },
    actor: TaskViewer
  ): Promise<void> {
    mustBeAble(actor, 'rejections.decide');
    if (input.agreedOn > todayBerlin())
      throw invalid('The client must have agreed already');
    await db.transaction(async (tx: any) => {
      const r = await lockRejection(tx, { id: rejectionId });
      if (!r) throw new StaffTaskError('Rejection not found', 404);
      if (r.state !== 'recorded')
        throw conflict('Record the rejection first', 'not_recorded');
      const o = await objectionOf(rejectionId, tx);
      if ((o?.version ?? null) !== input.version) throw changed();
      const values = {
        agreedOn: input.agreedOn,
        agreementScope: input.scope,
        agreementCosts: input.costs,
        agreementBy: actor.id,
        agreementAt: new Date(),
      };
      if (o)
        await tx
          .update(drvObjections)
          .set({ ...values, version: o.version + 1, updatedAt: new Date() })
          .where(eq(drvObjections.id, o.id));
      else
        await tx
          .insert(drvObjections)
          .values({ rejectionId, state: 'preparing', ...values });
      await audit(tx, r, 'objection_agreed', actor, {
        agreedOn: input.agreedOn,
        scope: input.scope,
        costs: input.costs,
      });
    });
  }

  /** For an objection that was recorded as filed before this feature. */
  static async start(rejectionId: string, actor: TaskViewer): Promise<void> {
    mustBeAble(actor, 'rejections.decide');
    await db.transaction(async (tx: any) => {
      const r = await lockRejection(tx, { id: rejectionId });
      if (!r) throw new StaffTaskError('Rejection not found', 404);
      if (
        r.state !== 'recorded' ||
        r.disposition !== 'objection_submitted' ||
        !r.claimId
      )
        throw conflict(
          'First record on the rejection that the objection was submitted',
          'not_filed'
        );
      const o = await objectionOf(rejectionId, tx);
      if (o?.state === 'pending' || o?.state === 'resolved') throw changed();
      await startObjection(tx, r, {
        actorId: actor.id,
        reason: 'Updates started',
      });
    });
    await this.prepareUpdate(rejectionId, actor.id);
  }

  /** The one review: ask the pension office, or go on waiting. */
  static async review(
    rejectionId: string,
    input: { version: number; decision: ReviewDecision; note: string },
    actor: TaskViewer
  ): Promise<void> {
    mustBeAble(actor, 'internal_reviews.answer');
    await change(
      rejectionId,
      input.version,
      actor,
      'objection_reviewed',
      async (o, r) => {
        if (!isPending(o, r)) throw conflict('The objection is not pending.');
        if (!o.reviewOpenedAt) throw conflict('The review is not due yet.');
        if (o.reviewDecision) throw conflict('The review is decided already.');
        return {
          reviewDecision: input.decision,
          reviewNote: input.note,
          reviewedBy: actor.id,
          reviewedAt: new Date(),
        };
      }
    );
  }

  /**
   * The new decision came. Ends the updates and the review; the decision
   * itself is recorded from its letter, as any other.
   */
  static async outcome(
    rejectionId: string,
    input: {
      version: number;
      outcome: ObjectionOutcome;
      decidedOn: IsoDate;
      note: string | null;
    },
    actor: TaskViewer
  ): Promise<void> {
    mustBeAble(actor, 'rejections.decide');
    if (input.decidedOn > todayBerlin())
      throw invalid('The day of the outcome is in the future');
    if (input.outcome === 'other' && !input.note)
      throw invalid('Describe the outcome');
    await change(
      rejectionId,
      input.version,
      actor,
      'objection_outcome',
      async (o, r, tx) => {
        if (!isPending(o, r)) throw conflict('The objection is not pending.');
        if (o.filedOn && input.decidedOn < o.filedOn)
          throw invalid('The outcome came after the objection was filed');
        const [sending] = await tx
          .select({ id: drvRejectionMessages.id })
          .from(drvRejectionMessages)
          .where(
            and(
              eq(drvRejectionMessages.rejectionId, r.id),
              eq(drvRejectionMessages.status, 'sending')
            )
          );
        if (sending)
          throw conflict(
            'A message to the client is being sent. Finish that first.',
            'being_sent'
          );
        await dropDrafts(tx, r.id, UPDATE_KINDS);
        const [row] = await tx
          .select()
          .from(claimCase)
          .where(eq(claimCase.id, r.claimId!));
        const { closures } = await OpsSettingsService.forStaffTasks(tx);
        const promised = row?.nextClientUpdateDue;
        await insertTask(tx, {
          claimId: r.claimId,
          type: 'general',
          title: 'Objection decided: start what follows and tell the client',
          detail: [
            `Outcome: ${OUTCOME_LABELS[input.outcome]} (${formatLongDate(input.decidedOn)}).`,
            input.note,
            input.outcome === 'withdrawn'
              ? 'The rejection stands. The account shows “Objection withdrawn” if the client was told of the objection. Check the next step of the rejection, then write to the client under “DRV rejection”.'
              : input.outcome === 'other'
                ? 'The account shows “Update on your objection” if the client was told of the objection. If a new decision came, record it from its letter. If not, check the next step of the rejection and write to the client under “DRV rejection”.'
                : 'Record the new decision from its letter: as a refund decision or as a new rejection, with its own deadline. Then write to the client.',
            promised
              ? `The client was promised news by ${formatLongDate(promised)}.`
              : null,
          ]
            .filter(Boolean)
            .join('\n'),
          ownerId:
            (await eligibleOwner(tx, 'general', r.ownerId)) ??
            (row ? await clientServiceOwner(tx, row, actor.id) : null),
          dueDate: taskDueDate('general', todayBerlin(), closures, 1),
          dedupeKey: `${outcomePrefix(o.id)}${o.version}`,
          createdBy: actor.id,
          rule: 'drv_objection',
        });
        return {
          state: 'resolved',
          outcome: input.outcome,
          outcomeOn: input.decidedOn,
          outcomeNote: input.note,
          outcomeBy: actor.id,
          outcomeAt: new Date(),
        };
      }
    );
  }

  /** The outcome was entered by mistake: the objection is pending again. */
  static async reopen(
    rejectionId: string,
    input: { version: number; reason: string },
    actor: TaskViewer
  ): Promise<void> {
    mustBeAble(actor, 'rejections.decide');
    await change(
      rejectionId,
      input.version,
      actor,
      'objection_reopened',
      async (o, _r, tx) => {
        if (o.state !== 'resolved') throw conflict('No outcome is recorded.');
        await closeOutcomeTasks(tx, o, {
          actorId: actor.id,
          reason: `Outcome taken back: ${input.reason}`,
        });
        // Written for the withdrawal: it does not fit a pending objection.
        await dropDrafts(tx, o.rejectionId);
        return {
          state: 'pending',
          outcome: null,
          outcomeOn: null,
          outcomeNote: null,
          outcomeBy: null,
          outcomeAt: null,
        };
      }
    );
    await this.prepareUpdate(rejectionId, actor.id);
  }

  /**
   * The update a pending objection is due for now: W1 while none was sent,
   * then W2. Null: none, or a draft is there.
   */
  static async dueUpdate(
    r: DrvRejectionRow
  ): Promise<'objection_submitted' | 'objection_pending' | null> {
    if (!r.claimId || !isPending(await objectionOf(r.id), r)) return null;
    const { updateDays } = await OpsSettingsService.objections();
    const u = await updatesOf(r, updateDays);
    if (u.draft || u.closed) return null;
    // An unread letter does not make the filing (W1) untrue; a new decision
    // does.
    if (u.first)
      return (await untrueReason(r, 'objection_submitted'))
        ? null
        : 'objection_submitted';
    return !isDraftDue(u.due, u.today) || (await staleReason(r))
      ? null
      : 'objection_pending';
  }

  /**
   * Writes the draft that is due now: W1 while none was sent, then W2. Safe
   * to repeat: with a draft there, or nothing due, it does nothing.
   */
  static async prepareUpdate(
    rejectionId: string,
    actorId: string | null
  ): Promise<boolean> {
    const r = await rejection(rejectionId);
    const kind = await this.dueUpdate(r);
    if (!kind) return false;
    const { updateDays } = await OpsSettingsService.objections();
    return RejectionMessagesService.prepare(
      r.id,
      {
        kind,
        promisedDate: nextPromise(todayBerlin(), updateDays),
      },
      actorId
    );
  }

  /**
   * The contract withdrawal of the claim was not effective: the updates that
   * waited go on. An untouched draft whose promised day has passed is written
   * again; one staff changed stays and is named in the answer.
   */
  static async afterWithdrawal(
    claimId: string,
    actorId: string
  ): Promise<string[]> {
    const kept: string[] = [];
    const rows: DrvRejectionRow[] = await db
      .select()
      .from(drvRejections)
      .where(
        and(
          eq(drvRejections.claimId, claimId),
          eq(drvRejections.state, 'recorded')
        )
      );
    for (const r of rows) {
      const open = (await messagesOf(r.id)).find((m) => m.status === 'draft');
      const today = todayBerlin();
      if (open?.promisedDate && open.promisedDate < today) {
        if (open.version === 1 && isObjectionKind(open.kind)) {
          const { updateDays } = await OpsSettingsService.objections();
          if (isPending(await objectionOf(r.id), r))
            await RejectionMessagesService.prepare(
              r.id,
              {
                kind: open.kind as 'objection_submitted' | 'objection_pending',
                promisedDate: nextPromise(today, updateDays),
              },
              actorId,
              true
            );
        } else
          kept.push(
            `${open.subject}: the day it promises (${formatLongDate(open.promisedDate)}) has passed. It is under "DRV rejection" on the claim page`
          );
      }
      if (await this.prepareUpdate(r.id, actorId))
        await refreshObjection(db, { rejectionId: r.id });
    }
    return kept;
  }

  /**
   * Daily, with the staff-task check: the drafts and tasks that are due.
   * One objection that fails does not stop the others. Returns the number
   * of drafts written.
   */
  static async daily(): Promise<number> {
    const rows = await whenTableExists<{ rejectionId: string }[]>(
      () =>
        db
          .select({ rejectionId: drvObjections.rejectionId })
          .from(drvObjections)
          .where(eq(drvObjections.state, 'pending')),
      []
    );
    let written = 0;
    let failed: unknown = null;
    for (const { rejectionId } of rows)
      try {
        if (await this.prepareUpdate(rejectionId, null)) written += 1;
        await refreshObjection(db, { rejectionId });
      } catch (error) {
        logger.error('Objection update not prepared', {
          rejectionId,
          ...toErrorMeta(error),
        });
        failed = error;
      }
    if (failed) throw failed;
    return written;
  }
}
