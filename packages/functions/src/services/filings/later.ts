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
  claimCase,
  DEFAULT_COMMUNICATION_OWNER,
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
import { answeredRejections, laterFiling, saveFirstFiling } from './index';

const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);

export interface LaterFilingInput {
  /** The one rejection it answers. Others on the claim stay open. */
  rejectionId: string;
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
  nextClientUpdateDue: IsoDate | null;
  draft: typeof clientUpdateTasks.$inferInsert | null;
}

const loadCase = async (claimId: string): Promise<ClaimCaseRow> => {
  const [row] = await db
    .select()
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

/**
 * What the filing does to the schedule. Before the transaction, which must
 * not wait for a second connection (as ClientUpdatesService.onSubmitted).
 */
export async function prepareLaterFiling(
  claimId: string,
  filedOn: IsoDate,
  rejectionId: string
): Promise<PreparedFiling> {
  if (!isIsoDate(filedOn))
    throw invalid('Enter the day the application was sent');
  if (filedOn > todayBerlin())
    throw invalid('The day the application was sent cannot be in the future');
  const row = await loadCase(claimId);
  // Ended, paid or stopped by the client: the filing is a fact, but nobody
  // is written to because of it. The same while another rejection is open.
  const others = (await openRejections(claimId, db)).some(
    (r) => r.id !== rejectionId
  );
  const starts =
    !others &&
    !updatesOff(row) &&
    (!row.clientUpdateStoppedAt ||
      row.clientUpdateStopReason === OFFICE_REJECTION_STOP);
  if (!starts)
    return {
      row,
      filedOn,
      starts,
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
    nextClientUpdateDue,
    draft: await ClientUpdatesService.refiledDraft(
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
  if (
    !locked ||
    locked.submissionDate !== p.row.submissionDate ||
    locked.status !== p.row.status ||
    locked.nextClientUpdateDue !== p.row.nextClientUpdateDue ||
    locked.clientUpdateStopReason !== p.row.clientUpdateStopReason
  )
    throw conflict(
      'The case changed at the same moment. Reload and try again.',
      'changed'
    );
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
  const { rejectionId, ...facts } = input;
  const open = await openRejections(claimId, tx);
  const answered = open.find((r) => r.id === rejectionId);
  if (!answered)
    throw conflict(
      'No rejection is recorded on this claim, so it cannot be filed again',
      'no_rejection'
    );
  if (p.starts && open.length > 1)
    throw conflict('Another rejection was just recorded.', 'changed');
  const decided = answered.decisionDate!;
  if (input.filedOn <= last.filedOn || input.filedOn < decided)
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
      answeredRejections: [rejectionId],
      recordedBy: by.actorId,
    })
    .onConflictDoNothing()
    .returning();
  if (!saved) throw conflict('The filing was just recorded.', 'changed');

  const action = officeActionAfter(locked, p);
  await tx
    .update(claimCase)
    .set({
      submissionDate: input.filedOn,
      nextClientUpdateDue: p.nextClientUpdateDue,
      nextOfficeAction: action,
      // The six-month review of this application is still to come.
      seniorReviewTaskCreatedAt: null,
      ...(p.starts
        ? { clientUpdateStoppedAt: null, clientUpdateStopReason: null }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(claimCase.id, claimId));
  if (p.draft) {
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
    await tx.insert(clientUpdateTasks).values(p.draft);
  }
  await syncCallTasks(tx, claimId, { actorId: by.actorId });
  if (p.starts)
    await nextUpdateSettled(tx, claimId, {
      actorId: by.actorId,
      reason: 'The new filing set the next update date',
    });
  await closeForSource(
    tx,
    { dedupeKeys: [`rejection_next:${rejectionId}`] },
    { actorId: by.actorId, reason: `Filed again on ${input.filedOn}` }
  );
  const details = {
    filing: saved.number,
    date: input.filedOn,
    previousDate: last.filedOn,
    channel: input.channel,
    clockStarted: p.starts,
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
