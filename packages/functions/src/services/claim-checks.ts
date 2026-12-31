/**
 * The answers of the ATLAES check on a GPR claim (rules in
 * claim-check-rules.ts): reading them, saving one, what an approval was
 * given for, and the claim going back to the check when a file changes
 * after that. Other services keep their plain ticks (claim-review.ts).
 */

import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { reviewChecks } from '../drizzle/schema/review-checks';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { whenTableExists } from '../utils/missing-table';
import {
  a1002Age,
  APPROVAL,
  CERTIFIED_ON,
  checksStop,
  checkStates,
  INTAKE_ITEM,
  versionOf,
  type A1002Age,
  type CheckedDocument,
  type CheckState,
  type SavedAnswer,
} from './claim-check-rules';
import { ACCOUNT_FILE_ROLE } from './account-files/rules';
import { onceMigrated } from './client-requests/store';
import { isRealDate } from './client-requests/rules';
import { intakeNotes } from './intake-checks';
import { todayIso } from './client-updates/schedule';
import { isStopped } from './firm-stop';
import { OpsSettingsService } from './ops-settings';
import { closeReleaseTask } from './staff-tasks/release-ready';
import { StaffTaskSources } from './staff-tasks/sources';
import type { Executor } from './staff-tasks/store';
import { survivorPackNote } from './survivor-check';
import { isSurvivorClaim } from './survivor-claim';

type ClaimRow = typeof claimsTable.$inferSelect;

const CHANGED =
  'Invalid check: a file was replaced in the meantime. Reload and look at the new file first.';

async function documentsOf(
  claimId: string,
  exec: Executor
): Promise<CheckedDocument[]> {
  return exec
    .select({
      documentId: claimDocuments.documentId,
      role: claimDocuments.documentRole,
      addedAt: claimDocuments.createdAt,
      uploadedAt: documents.createdAt,
    })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(
      and(
        eq(claimDocuments.claimId, claimId),
        // What staff put into the client's account is not part of the check.
        ne(claimDocuments.documentRole, ACCOUNT_FILE_ROLE)
      )
    )
    .orderBy(asc(claimDocuments.createdAt));
}

/** The latest row per point. */
async function latestAnswers(
  claimId: string,
  exec: Executor
): Promise<Map<string, SavedAnswer>> {
  // Between a deploy and its migration the table is missing. A savepoint:
  // the error must not end the caller's transaction.
  const rows: SavedAnswer[] = await whenTableExists(
    () =>
      exec.transaction((tx: any) =>
        tx
          .selectDistinctOn([reviewChecks.item], {
            item: reviewChecks.item,
            answer: reviewChecks.answer,
            note: reviewChecks.note,
            certifiedOn: reviewChecks.certifiedOn,
            documentVersion: reviewChecks.documentVersion,
            answeredBy: users.email,
            answeredAt: reviewChecks.answeredAt,
          })
          .from(reviewChecks)
          .leftJoin(users, eq(users.id, reviewChecks.answeredBy))
          .where(eq(reviewChecks.claimId, claimId))
          .orderBy(reviewChecks.item, desc(reviewChecks.id))
      ),
    []
  );
  return new Map(rows.map((r) => [r.item, r]));
}

async function lastApprovalAt(
  claimId: string,
  exec: Executor
): Promise<Date | null> {
  const [row] = await exec
    .select({ at: claimWorkflowStates.createdAt })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, claimId),
        sql`${claimWorkflowStates.metadata} ->> 'action' = 'review_approved'`
      )
    )
    .orderBy(desc(claimWorkflowStates.createdAt))
    .limit(1);
  return row?.at ?? null;
}

export interface A1002View extends A1002Age {
  certifiedOn: string | null;
  /** The day the (last page of the) form reached us. */
  receivedOn: string | null;
  /** Send it back with the date. */
  version: string;
  months: number;
}

export interface ClaimChecks {
  states: CheckState[];
  a1002: A1002View;
  /** Every file on the claim. */
  documentVersion: string;
  /** Files changed since the approval, as far as it recorded them. */
  changedSinceApproval: boolean;
}

export async function checksOf(
  row: ClaimRow,
  exec: Executor = db,
  now = new Date()
): Promise<ClaimChecks> {
  const docs = await documentsOf(row.id, exec);
  const saved = await latestAnswers(row.id, exec);
  const ticks = row.reviewChecklist as Record<string, unknown> | null;
  // A passport that expires after the approval does not reopen the list.
  const answeredFor = saved.get(INTAKE_ITEM)?.documentVersion ?? '';
  const intake = (await intakeNotes(row, exec)).filter(
    (n) =>
      row.reviewStatus !== 'approved' ||
      n.key !== 'expired_passport' ||
      answeredFor.includes(n.key)
  );
  const states = checkStates({
    intake,
    survivor: isSurvivorClaim(row),
    survivorPack: await survivorPackNote(row, exec),
    docs,
    saved,
    earlier: {
      ticks,
      at:
        ticks && Object.keys(ticks).length
          ? await lastApprovalAt(row.id, exec)
          : null,
    },
  });
  const version = versionOf(docs, ['certified_id_form']);
  const written = saved.get(CERTIFIED_ON);
  const certifiedOn =
    written?.answer === 'ok' && written.documentVersion === version
      ? written.certifiedOn
      : null;
  const uploads = docs
    .filter((d) => d.role === 'certified_id_form' && d.uploadedAt)
    .map((d) => todayIso(d.uploadedAt!))
    .sort();
  const validity = await OpsSettingsService.a1002Validity(exec);
  const approval = saved.get(APPROVAL);
  const documentVersion = versionOf(docs, null);
  return {
    states,
    documentVersion,
    a1002: {
      ...a1002Age({
        certifiedOn,
        uploadedOn: uploads[0] ?? null,
        fileFrom: row.fileFrom ?? null,
        today: todayIso(now),
        validity,
      }),
      certifiedOn,
      receivedOn: uploads[uploads.length - 1] ?? null,
      version,
      months: validity.months,
    },
    // An approval from before the points were kept has no record of its
    // files: there a ticked point whose file is newer says it.
    changedSinceApproval: approval
      ? approval.documentVersion !== documentVersion
      : row.reviewStatus === 'approved' && states.some((s) => s.outdated),
  };
}

async function lockedClaim(tx: Executor, claimId: string): Promise<ClaimRow> {
  const [row] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (!row) throw new Error('Claim not found');
  if (resolveCaseType(row) !== 'drv_refund')
    throw new Error('Invalid check: only for German pension refunds');
  if (!['submitted', 'processing'].includes(row.status ?? ''))
    throw new Error('Invalid check: the claim is not open');
  return row;
}

const save = (
  tx: Executor,
  row: Omit<typeof reviewChecks.$inferInsert, 'answeredAt'>
) =>
  onceMigrated(() =>
    tx
      .insert(reviewChecks)
      .values({ ...row, answeredAt: sql`clock_timestamp()` as never })
  );

/** One point, saved at once; `null` takes the answer back. */
export async function answerCheck(
  claimId: string,
  staffId: string,
  input: {
    item: string;
    answer: 'ok' | 'not_ok' | null;
    note?: string | null;
    /** The version of the files on the screen. */
    seen: string;
  }
): Promise<void> {
  await db.transaction(async (tx: any) => {
    const row = await lockedClaim(tx, claimId);
    if (row.reviewStatus === 'approved')
      throw new Error('Invalid check: the claim is already approved');
    const state = (await checksOf(row, tx)).states.find(
      (s) => s.key === input.item
    );
    if (!state) throw new Error('Invalid check: unknown point');
    if (state.version !== input.seen) throw new Error(CHANGED);
    if (input.answer && state.noDocument)
      throw new Error('Invalid check: there is no certified A1002 yet');
    if (input.answer === 'ok' && state.incomplete)
      throw new Error(
        'Invalid check: complete the late spouse’s pack data first'
      );
    const note = (input.answer && input.note?.trim()) || null;
    if (input.answer === 'not_ok' && state.notePrompt && !note)
      throw new Error(`Invalid check: ${state.notePrompt}`);
    if (
      !state.fromEarlierApproval &&
      state.answer === input.answer &&
      state.note === note
    )
      return;
    await save(tx, {
      claimId,
      item: input.item,
      answer: input.answer ?? 'cleared',
      note,
      documentVersion: state.version,
      answeredBy: staffId,
    });
  });
}

/** The date the office wrote on the certified A1002. */
export async function recordCertificationDate(
  claimId: string,
  staffId: string,
  input: { certifiedOn: string | null; seen: string }
): Promise<void> {
  const date = input.certifiedOn;
  if (date && !isRealDate(date))
    throw new Error('Invalid date: use YYYY-MM-DD');
  if (date && date > todayIso())
    throw new Error('Invalid date: the certification cannot be in the future');
  await db.transaction(async (tx: any) => {
    const row = await lockedClaim(tx, claimId);
    if (row.lawFirmSubmittedAt)
      throw new Error('Invalid date: the firm already sent this case');
    const { a1002 } = await checksOf(row, tx);
    if (!a1002.version)
      throw new Error('Invalid date: there is no certified A1002 yet');
    if (a1002.version !== input.seen) throw new Error(CHANGED);
    if (date && a1002.receivedOn && date > a1002.receivedOn)
      throw new Error(
        `Invalid date: the form was uploaded on ${a1002.receivedOn}, so it cannot have been certified after that day`
      );
    if (a1002.certifiedOn === date) return;
    await save(tx, {
      claimId,
      item: CERTIFIED_ON,
      answer: date ? 'ok' : 'cleared',
      certifiedOn: date,
      documentVersion: a1002.version,
      answeredBy: staffId,
    });
    await tx.insert(auditLogs).values({
      userId: staffId,
      action: 'claim_a1002_date_recorded',
      resource: 'claim',
      resourceId: claimId,
      details: { certifiedOn: date, previous: a1002.certifiedOn },
    });
  });
}

/**
 * Inside the approval, after locking the claim: refuses it while a point is
 * open or not in order. Returns the ticks kept on the claim.
 */
export async function mustBeChecked(
  tx: Executor,
  row: ClaimRow
): Promise<Record<string, true>> {
  const { states } = await checksOf(row, tx);
  const stop = checksStop(states);
  if (stop) throw new Error(`Invalid review: ${stop}`);
  return Object.fromEntries(states.map((s) => [s.key, true as const]));
}

/** What the approval was given for: every file on the claim. */
export async function recordApproval(
  tx: Executor,
  claimId: string,
  staffId: string
): Promise<void> {
  await save(tx, {
    claimId,
    item: APPROVAL,
    answer: 'ok',
    documentVersion: versionOf(await documentsOf(claimId, tx), null),
    answeredBy: staffId,
  });
}

/**
 * A file of the claim was replaced, added or taken out: an approved GPR
 * claim that is not with the firm goes back to the check. One with the firm
 * stays there (its pack is rebuilt). In the caller's transaction, after the
 * change.
 */
export async function filesChanged(
  tx: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string }
): Promise<boolean> {
  const [row]: ClaimRow[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (
    !row ||
    resolveCaseType(row) !== 'drv_refund' ||
    row.reviewStatus !== 'approved' ||
    row.lawFirmSubmittedAt ||
    (row.lawFirmReleasedAt && !isStopped(row))
  )
    return false;
  const now = new Date();
  const changed = await tx
    .update(claimsTable)
    .set({
      reviewStatus: 'pending',
      reviewStatusAt: now,
      reviewApprovedBy: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(claimsTable.id, claimId),
        inArray(claimsTable.status, ['submitted', 'processing'])
      )
    )
    .returning({ id: claimsTable.id });
  if (!changed.length) return false;
  const state = row.workflowState ?? row.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId,
    state,
    previousState: state,
    triggeredBy: by.actorId ? 'admin' : 'system',
    metadata: { action: 'review_files_changed', note: by.reason },
  });
  await tx.insert(auditLogs).values({
    userId: by.actorId,
    action: 'claim_review_files_changed',
    resource: 'claim',
    resourceId: claimId,
    details: { reason: by.reason },
  });
  await StaffTaskSources.reviewStarted(tx, claimId, by.actorId);
  await closeReleaseTask(tx, claimId, by);
  return true;
}
