/**
 * A second (third …) filing on the same claim, and the clock that starts
 * again with it (launch handover v1.2 ch. 06): "Record a separate filing on
 * the original case only on actual dispatch, with evidence and the true
 * posting or confirmed sending date. A schedule, draft or firm release
 * cannot start processing."
 *
 * Kept: the first filing with its dates and pack, everything logged, every
 * date the client was promised, office actions staff entered, and the
 * objection deadline, which has its own tasks.
 */

import { randomUUID } from 'crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimFilings,
  type ClaimFilingRow,
} from '../../drizzle/schema/claim-filings';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  clientUpdateTasks,
  type NextOfficeAction,
} from '../../drizzle/schema/client-updates';
import {
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { auditLogs } from '../../drizzle/schema/shared';
import { ClientUpdatesService } from '../client-updates';
import {
  caseWithWithdrawal,
  claimCase,
  DEFAULT_COMMUNICATION_OWNER,
  heldByWithdrawal,
  OFFICE_REJECTION_STOP,
  updatesOff,
  type ClaimCaseRow,
} from '../client-updates/case-columns';
import {
  initialNextUpdateDue,
  isRoutineOfficeAction,
  nextScheduledOfficeAction,
  todayIso,
} from '../client-updates/schedule';
import { nextUpdateSettled } from '../next-update-task';
import { syncCallTasks } from '../office-calls/link';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError } from '../staff-tasks';
import { closeForSource } from '../staff-tasks/store';
import {
  answeredRejections,
  filingsOf,
  laterFiling,
  saveFirstFiling,
} from './index';
import { stopsOf } from '../refilings/blocked';
import { blockingObjection, filingOf } from './rejections';

const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);

export interface LaterFilingInput {
  /**
   * The rejection it was prepared for. It answers every rejection of the
   * applications before it that was decided before it went out, but not one
   * an objection keeps open.
   */
  rejectionId: string;
  /**
   * Why it should not have gone out. It did, so it is recorded; the client
   * updates wait until a manager lets them go on.
   */
  stoppedBy: string[];
  /** The day it was really posted or sent. */
  filedOn: IsoDate;
  route: 'law_firm' | 'direct';
  channel: string;
  reference: string | null;
  packS3Key: string | null;
  releasedAt: Date | null;
  downloadedAt: Date | null;
  /** One of the two is required. */
  evidenceDocumentId: string | null;
  evidenceNote: string | null;
}

export interface PreparedFiling {
  row: ClaimCaseRow;
  filedOn: IsoDate;
  /** The updates run again from this filing. */
  starts: boolean;
  /** Rejections stay open after it. */
  leavesOpen: boolean;
  nextClientUpdateDue: IsoDate | null;
  draft: typeof clientUpdateTasks.$inferInsert | null;
}

const nextSteps = (ids: string[]) => ids.map((id) => `rejection_next:${id}`);

const loadCase = async (claimId: string): Promise<ClaimCaseRow> => {
  const [row] = await db
    .select(caseWithWithdrawal)
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  if (!row) throw new StaffTaskError('Claim not found', 404);
  return row;
};

/** Recorded rejections that no filing answered yet. */
async function openRejections(
  claimId: string,
  exec: any
): Promise<DrvRejectionRow[]> {
  const over = await answeredRejections([claimId], exec);
  const rows: DrvRejectionRow[] = await exec
    .select()
    .from(drvRejections)
    .where(
      and(
        eq(drvRejections.claimId, claimId),
        eq(drvRejections.state, 'recorded')
      )
    );
  return rows.filter((r) => !over.has(r.id));
}

/** The open rejections a filing answers, and those it leaves open. */
async function sortedOut(
  claimId: string,
  f: { filedOn: IsoDate; rejectionId: string; stoppedBy: string[] },
  exec: any
): Promise<{ answered: DrvRejectionRow[]; left: DrvRejectionRow[] }> {
  const open = await openRejections(claimId, exec);
  const before = await filingsOf(claimId, exec);
  const number = (before.at(-1)?.number ?? 0) + 1;
  const all = [...before, { number, filedOn: f.filedOn }];
  const answered: DrvRejectionRow[] = [];
  const left: DrvRejectionRow[] = [];
  for (const r of open) {
    // Decided on that day or later it may be about the new application,
    // whose date was not on record yet when somebody typed in the first one.
    const earlier =
      r.id === f.rejectionId ||
      (filingOf(r, all) !== number &&
        !!r.decisionDate &&
        r.decisionDate < f.filedOn);
    const objection =
      f.stoppedBy.length > 0 && (await blockingObjection(r, exec));
    (earlier && !objection ? answered : left).push(r);
  }
  return { answered, left };
}

/**
 * What the filing does to the schedule. Before the transaction, which must
 * not wait for a second connection (as ClientUpdatesService.onSubmitted).
 */
export async function prepareLaterFiling(
  claimId: string,
  filedOn: IsoDate,
  rejectionId: string,
  stoppedBy: string[] = []
): Promise<PreparedFiling> {
  if (!isIsoDate(filedOn))
    throw invalid('Enter the day the application was sent');
  if (filedOn > todayBerlin())
    throw invalid('The day the application was sent cannot be in the future');
  const row = await loadCase(claimId);
  // Ended, paid or stopped by the client: the filing is a fact, but nobody
  // is written to because of it. The same while a rejection stays open, and
  // when it went out although something stopped it.
  const { left } = await sortedOut(
    claimId,
    { filedOn, rejectionId, stoppedBy },
    db
  );
  return schedule(row, filedOn, left.length > 0, !stoppedBy.length);
}

async function schedule(
  row: ClaimCaseRow,
  filedOn: IsoDate,
  leavesOpen: boolean,
  allowed: boolean
): Promise<PreparedFiling> {
  const starts =
    allowed &&
    !leavesOpen &&
    !updatesOff(row) &&
    (!row.clientUpdateStoppedAt ||
      row.clientUpdateStopReason === OFFICE_REJECTION_STOP);
  if (!starts)
    return {
      row,
      filedOn,
      starts,
      leavesOpen,
      nextClientUpdateDue: row.nextClientUpdateDue,
      draft: null,
    };
  // A date the client was given stands until the next update is sent.
  const nextClientUpdateDue = (await ClientUpdatesService.promiseWasSent(
    db,
    row
  ))
    ? row.nextClientUpdateDue
    : initialNextUpdateDue(filedOn);
  return {
    row,
    filedOn,
    starts,
    leavesOpen,
    nextClientUpdateDue,
    draft: heldByWithdrawal(row)
      ? null
      : await ClientUpdatesService.refiledDraft(
          { ...row, submissionDate: filedOn, nextClientUpdateDue },
          filedOn
        ),
  };
}

/** Of the first application's schedule nothing is left; the rest stays. */
function officeActionAfter(
  row: ClaimCaseRow,
  p: PreparedFiling
): NextOfficeAction | null {
  const old = row.nextOfficeAction ?? null;
  if (old && old.status !== 'done' && !isRoutineOfficeAction(old)) return old;
  const call = old?.plannedCall;
  const plannedCall =
    call && call.status !== 'done' && !isRoutineOfficeAction(call)
      ? call
      : null;
  const next = p.starts
    ? nextScheduledOfficeAction(p.filedOn, todayIso())
    : null;
  if (next)
    return {
      id: randomUUID(),
      type: next.type,
      label: next.label,
      dueDate: next.dueDate,
      owner: row.communicationOwner || DEFAULT_COMMUNICATION_OWNER,
      status: 'open',
      plannedCall,
    };
  return plannedCall ? { ...plannedCall, plannedCall: null } : null;
}

const stale = (now: ClaimCaseRow | undefined, p: PreparedFiling): boolean =>
  !now ||
  now.submissionDate !== p.row.submissionDate ||
  now.status !== p.row.status ||
  now.nextClientUpdateDue !== p.row.nextClientUpdateDue ||
  now.clientUpdateStopReason !== p.row.clientUpdateStopReason;
const changed = () =>
  conflict(
    'The case changed at the same moment. Reload and try again.',
    'changed'
  );

/** The clock and the updates of the filing, on the locked case. */
async function applySchedule(
  tx: any,
  locked: ClaimCaseRow,
  p: PreparedFiling,
  actorId: string
): Promise<void> {
  const claimId = locked.id;
  await tx
    .update(claimCase)
    .set({
      submissionDate: p.filedOn,
      nextClientUpdateDue: p.nextClientUpdateDue,
      nextOfficeAction: officeActionAfter(locked, p),
      // The six-month review of this application is still to come.
      seniorReviewTaskCreatedAt: null,
      ...(p.starts
        ? { clientUpdateStoppedAt: null, clientUpdateStopReason: null }
        : !locked.clientUpdateStoppedAt && !updatesOff(locked)
          ? {
              clientUpdateStoppedAt: new Date(),
              clientUpdateStopReason: OFFICE_REJECTION_STOP,
            }
          : {}),
      updatedAt: new Date(),
    })
    .where(eq(claimCase.id, claimId));
  // Drafts about the first application; one for a contact stays.
  await tx
    .update(clientUpdateTasks)
    .set({ status: 'superseded', updatedAt: new Date() })
    .where(
      and(
        eq(clientUpdateTasks.claimId, claimId),
        eq(clientUpdateTasks.kind, 'client_update_draft'),
        eq(clientUpdateTasks.status, 'open'),
        inArray(clientUpdateTasks.trigger, ['submitted', 'scheduled'])
      )
    );
  if (p.draft) await tx.insert(clientUpdateTasks).values(p.draft);
  await syncCallTasks(tx, claimId, { actorId });
  if (p.starts)
    await nextUpdateSettled(tx, claimId, {
      actorId,
      reason: 'The new filing set the next update date',
    });
}

/**
 * Saves the filing and starts the clock, all or nothing, in the caller's
 * transaction. The number is unique per claim, so two people recording the
 * same dispatch cannot make two filings.
 */
export async function saveLaterFiling(
  tx: any,
  p: PreparedFiling,
  input: LaterFilingInput,
  by: { actorId: string; triggeredBy: 'admin' | 'law_firm' }
): Promise<ClaimFilingRow> {
  const claimId = p.row.id;
  if (!input.evidenceDocumentId && !input.evidenceNote?.trim())
    throw invalid('Add the proof that the application was sent');
  const [locked]: ClaimCaseRow[] = await tx
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .for('update');
  if (stale(locked, p)) throw changed();
  if (resolveCaseType(locked) !== 'drv_refund')
    throw invalid('Only a GPR claim can be filed again', 'not_gpr');
  await saveFirstFiling(claimId, tx);
  const [last]: ClaimFilingRow[] = await tx
    .select()
    .from(claimFilings)
    .where(eq(claimFilings.claimId, claimId))
    .orderBy(desc(claimFilings.number))
    .limit(1);
  if (!last)
    throw conflict('No first application was posted on this claim', 'no_first');
  const { rejectionId, stoppedBy, ...facts } = input;
  const { answered, left } = await sortedOut(claimId, input, tx);
  const own = [...answered, ...left].find((r) => r.id === rejectionId);
  // It may have turned out to be none after the file went out.
  if (!own && !stoppedBy.length)
    throw conflict(
      'No rejection is recorded on this claim, so it cannot be filed again',
      'no_rejection'
    );
  if (left.length > 0 !== p.leavesOpen) throw changed();
  if (
    input.filedOn <= last.filedOn ||
    input.filedOn < (own?.decisionDate ?? '')
  )
    throw invalid(
      'The new application was sent after the last one and after its rejection: check the date'
    );

  const [saved]: ClaimFilingRow[] = await tx
    .insert(claimFilings)
    .values({
      ...facts,
      evidenceNote: input.evidenceNote?.trim() || null,
      claimId,
      number: last.number + 1,
      answeredRejections: answered.map((r) => r.id),
      recordedBy: by.actorId,
    })
    .onConflictDoNothing()
    .returning();
  if (!saved) throw conflict('The filing was just recorded.', 'changed');

  await applySchedule(tx, locked, p, by.actorId);
  await closeForSource(
    tx,
    { dedupeKeys: nextSteps([rejectionId, ...saved.answeredRejections]) },
    { actorId: by.actorId, reason: `Filed again on ${input.filedOn}` }
  );
  const details = {
    filing: saved.number,
    date: input.filedOn,
    previousDate: last.filedOn,
    channel: input.channel,
    clockStarted: p.starts,
    ...(stoppedBy.length ? { stoppedBy } : {}),
  };
  await tx.insert(claimWorkflowStates).values({
    claimId,
    state: locked.status!,
    previousState: locked.status,
    triggeredBy: by.triggeredBy,
    metadata: { type: 'filed_again', ...details, userId: by.actorId },
  });
  await tx.insert(auditLogs).values({
    userId: by.actorId,
    action: 'claim_filed_again',
    resource: 'claim',
    resourceId: claimId,
    createdAt: new Date(),
    details: {
      ...details,
      answeredRejections: saved.answeredRejections,
      evidenceDocumentId: input.evidenceDocumentId,
      evidenceNote: saved.evidenceNote,
      s3Key: input.packS3Key,
    },
  });
  return saved;
}

export interface HeldUpdates {
  filing: ClaimFilingRow;
  /** Rejections of earlier applications that end with it. */
  answers: DrvRejectionRow[];
  /** Why they cannot go on yet; null: a manager may let them. */
  waitsFor: string | null;
}

/**
 * The client updates of a claim that was filed again, stopped although the
 * new application is not rejected: it went out while something stopped it,
 * or a letter came that may be about an earlier one. Null: they are not held.
 */
export async function heldUpdates(
  claimId: string,
  exec: any = db
): Promise<HeldUpdates | null> {
  const filing = await laterFiling(claimId, exec);
  if (!filing) return null;
  const [row]: ClaimCaseRow[] = await exec
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  if (
    !row ||
    updatesOff(row) ||
    row.clientUpdateStopReason !== OFFICE_REJECTION_STOP
  )
    return null;
  const open = await openRejections(claimId, exec);
  const filings = await filingsOf(claimId, exec);
  if (open.some((r) => filingOf(r, filings) === filing.number)) return null;
  const stops = await stopsOf(claimId, exec);
  return {
    filing,
    answers: open,
    waitsFor: stops.length ? stops.join('. ') : null,
  };
}

/** A manager settled what stood in the way: the updates run from the filing. */
export async function resumeHeldUpdates(
  claimId: string,
  actorId: string,
  reason: string,
  /** The task that asked for it. */
  taskKey: (filingId: string) => string
): Promise<void> {
  const mustBeHeld = async (exec?: any) => {
    const held = await heldUpdates(claimId, exec);
    if (!held)
      throw conflict('The client updates of this claim are not held', 'none');
    if (held.waitsFor) throw conflict(held.waitsFor, 'waits');
    return held;
  };
  const before = await mustBeHeld();
  const p = await schedule(
    await loadCase(claimId),
    before.filing.filedOn,
    false,
    true
  );
  await db.transaction(async (tx: any) => {
    const [locked]: ClaimCaseRow[] = await tx
      .select()
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
      .for('update');
    if (stale(locked, p)) throw changed();
    const { filing, answers: open } = await mustBeHeld(tx);
    const answers = open.map((r) => r.id);
    if (filing.id !== before.filing.id) throw changed();
    await tx
      .update(claimFilings)
      .set({
        answeredRejections: [...filing.answeredRejections, ...answers],
        updatedAt: new Date(),
      })
      .where(eq(claimFilings.id, filing.id));
    await applySchedule(tx, locked, p, actorId);
    await closeForSource(
      tx,
      { dedupeKeys: [taskKey(filing.id), ...nextSteps(answers)] },
      { actorId, reason: `Client updates go on: ${reason}` }
    );
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'claim_filing_updates_resumed',
      resource: 'claim',
      resourceId: claimId,
      details: { filing: filing.number, answeredRejections: answers, reason },
    });
  });
}

/** The recorded date of the last filing was wrong. Moves its clock. */
export async function correctLaterFiling(
  claimId: string,
  input: { filedOn: IsoDate; reason: string },
  actorId: string
): Promise<void> {
  const { filedOn } = input;
  const reason = input.reason.trim();
  if (!reason) throw invalid('Write why the date is corrected');
  if (!isIsoDate(filedOn) || filedOn > todayBerlin())
    throw invalid('Enter a valid date that is not in the future');
  await db.transaction(async (tx: any) => {
    await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    const last = await laterFiling(claimId, tx);
    if (!last)
      throw conflict(
        'This claim was filed once: use “Correct posting date”.',
        'no_later'
      );
    if (last.filedOn === filedOn)
      throw invalid(`${filedOn} is already recorded`);
    const [before] = await tx
      .select({ filedOn: claimFilings.filedOn })
      .from(claimFilings)
      .where(
        and(
          eq(claimFilings.claimId, claimId),
          eq(claimFilings.number, last.number - 1)
        )
      );
    if (filedOn <= before.filedOn)
      throw invalid(
        `The filing before it was on ${before.filedOn}; this one was later`
      );
    const answered: { on: IsoDate | null }[] = last.answeredRejections.length
      ? await tx
          .select({ on: drvRejections.decisionDate })
          .from(drvRejections)
          .where(inArray(drvRejections.id, last.answeredRejections))
      : [];
    const decided = answered
      .map((r) => r.on ?? '')
      // A second letter about the same application may have come later.
      .filter((on) => on <= last.filedOn)
      .sort()
      .at(-1);
    if (decided && filedOn < decided)
      throw invalid(
        `The rejection it answers is from ${decided}; this filing was later`
      );
    if (last.releasedAt && filedOn < todayBerlin(last.releasedAt))
      throw invalid(
        `The file was released on ${todayBerlin(last.releasedAt)}: it was posted later`
      );
    await tx
      .update(claimFilings)
      .set({ filedOn, updatedAt: new Date() })
      .where(eq(claimFilings.id, last.id));
    const schedule = await ClientUpdatesService.moveSubmissionDate(
      tx,
      claimId,
      filedOn,
      { id: actorId }
    );
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'claim_filing_date_corrected',
      resource: 'claim',
      resourceId: claimId,
      createdAt: new Date(),
      details: {
        filing: last.number,
        previousDate: last.filedOn,
        correctedDate: filedOn,
        reason,
        clientUpdates: schedule,
      },
    });
  });
}
