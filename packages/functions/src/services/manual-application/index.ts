/**
 * A manager records what became of an application that needs another form
 * than the V0901 (./state.ts): the finished form, or that the V0901 is right
 * after all, which can be taken back until the application is posted. Always
 * with a reason. Nobody outside ATLAES is written to.
 */

import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { isMissingTable } from '../../utils/missing-table';
import { deleteFile, uploadFile } from '../../utils/s3';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { manualApplications } from '../../drizzle/schema/manual-applications';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { endedState, type EndedState } from '../claim-ended';
import { allPagesA4 } from '../claim-pdf/normalize-a4';
import { withdrawOutdated } from '../document-signing/outdated';
import { isPosted } from '../document-signing/pack-current';
import { OWN_FORM_WARNING } from '../drv-pack/pack';
import { syncSignatureTask } from '../identity-signature-task';
import { formNameProblem, needsOtherForm, type ManualOutcome } from './rules';
import {
  formContent,
  formStateOf,
  held,
  latestRecord,
  routeOf,
  stillFits,
  syncManualTask,
  type ClaimRow,
} from './state';

export const MANUAL_APPLICATION = 'manual_application';
const MAX_BYTES = 10 * 1024 * 1024;

export class ManualApplicationError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400
  ) {
    super(message);
  }
}

export interface ManualApplicationView {
  /** False: the V0901 is the form for this client; nothing to show. */
  needed: boolean;
  /** Open: no pack is built. Off: the setting is off, no form recorded. */
  state: 'open' | 'by_hand' | 'ordinary_form' | 'off';
  /** Release and pack are stopped right now. */
  held: boolean;
  route: string;
  survivor: boolean;
  /** Why nothing can be recorded now, or null. */
  locked: string | null;
  /** Only for "the V0901 is right": why it cannot be taken back, or null. */
  takeBack: { locked: string | null } | null;
  /** What nobody but staff can check on the recorded form. */
  warning: string | null;
  record: {
    outcome: ManualOutcome;
    formName: string | null;
    reason: string;
    fileName: string | null;
    at: string;
    by: string | null;
    /** False: the claim's details or the route changed since. */
    counts: boolean;
  } | null;
}

async function claimRow(claimId: string, exec: any = db, lock = false) {
  const query = exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const [claim]: ClaimRow[] = await (lock ? query.for('update') : query);
  if (!claim) throw new ManualApplicationError('Claim not found', 404);
  return claim;
}

/** What was built or sent with one form does not get another one. */
async function lockedReason(
  claim: ClaimRow,
  exec: any = db
): Promise<string | null> {
  if (claim.status === 'draft')
    return 'The client has not submitted the application yet.';
  const [end]: { state: EndedState | null }[] = await exec
    .select({ state: sql<EndedState | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.id, claim.id));
  if (end?.state) return 'The claim has ended.';
  if (claim.directPackReleasedAt && !claim.submissionDispatchedAt)
    return 'The direct pack is released for dispatch. Withdraw that release first.';
  if (
    routeOf(claim) !== 'direct' &&
    claim.submissionPackS3Key &&
    !(await isPosted(claim, exec))
  )
    return 'The submission pack was already built. Discard it in the ATLAES check first.';
  return null;
}

/** A built pack is no obstacle: it is put aside with it. */
async function takeBackLocked(
  claim: ClaimRow,
  exec: any = db
): Promise<string | null> {
  if (await isPosted(claim, exec))
    return 'The application was posted. The decision cannot be taken back.';
  return lockedReason({ ...claim, submissionPackS3Key: null }, exec);
}

export async function getManualApplication(
  claimId: string
): Promise<ManualApplicationView> {
  const claim = await claimRow(claimId);
  const needed =
    resolveCaseType(claim) === 'drv_refund' && needsOtherForm(claim);
  const record = needed ? await latestRecord(claimId) : null;
  const counts = !!record && (await stillFits(record, claim));
  const form = await formStateOf(claim);
  const ordinary = counts && record!.outcome === 'ordinary_form';
  const [extra] = record
    ? await db
        .select({ by: users.email, fileName: documents.fileName })
        .from(manualApplications)
        .leftJoin(users, eq(users.id, manualApplications.recordedBy))
        .leftJoin(documents, eq(documents.id, manualApplications.documentId))
        .where(eq(manualApplications.id, record.id))
    : [];
  return {
    needed,
    state:
      form.kind !== 'ordinary' ? form.kind : ordinary ? 'ordinary_form' : 'off',
    held: needed && (await held(claim)),
    route: routeOf(claim),
    survivor: claim.claimType === 'surviving_spouse',
    locked: needed ? await lockedReason(claim) : null,
    takeBack: ordinary ? { locked: await takeBackLocked(claim) } : null,
    warning:
      form.kind !== 'by_hand'
        ? null
        : routeOf(claim) === 'direct'
          ? 'The client has to have signed the form by hand: the platform adds no signature to it.'
          : claim.lawFirmRef
            ? `${OWN_FORM_WARNING} The law firm’s Aktenzeichen is ${claim.lawFirmRef}.`
            : `${OWN_FORM_WARNING} The law firm has not entered its Aktenzeichen yet; once it does, the form has to carry it.`,
    record: record && {
      outcome: record.outcome,
      formName: record.formName,
      reason: record.reason,
      fileName: extra?.fileName ?? null,
      at: record.recordedAt.toISOString(),
      by: extra?.by ?? null,
      counts,
    },
  };
}

async function readForm(file: File | null): Promise<Buffer> {
  if (!file || !file.size)
    throw new ManualApplicationError('Add the finished form as a PDF.');
  if (file.size > MAX_BYTES)
    throw new ManualApplicationError('The file is larger than 10 MB.');
  const bytes = Buffer.from(await file.arrayBuffer());
  try {
    const pdf = await PDFDocument.load(new Uint8Array(bytes));
    if (pdf.getPageCount() > 0) {
      if (pdf.getForm().getFields().length && !allPagesA4(pdf))
        throw new ManualApplicationError(
          'The PDF still has form fields and its pages are not A4: what was typed in would be missing in the pack. Print it to a PDF in A4 and add that file.'
        );
      return bytes;
    }
  } catch (error) {
    if (error instanceof ManualApplicationError) throw error;
    // Not a PDF, damaged, or protected with a password.
  }
  throw new ManualApplicationError(
    'The file cannot be read as a PDF. Save it as a PDF without a password and try again.'
  );
}

export async function recordManualApplication(
  claimId: string,
  actorId: string,
  input: {
    outcome: ManualOutcome;
    reason: string;
    /** by_hand: what the cover letter calls the form. */
    formName?: string | null;
    file?: File | null;
  }
): Promise<void> {
  const reason = input.reason.trim();
  if (!reason) throw new ManualApplicationError('Write down the reason.');
  if (input.outcome === 'taken_back') return takeBack(claimId, actorId, reason);
  const byHand = input.outcome === 'by_hand';
  const formName = byHand ? (input.formName ?? '').trim() : null;
  const wrongName = byHand && formNameProblem(formName!);
  if (wrongName) throw new ManualApplicationError(wrongName);
  const bytes = byHand ? await readForm(input.file ?? null) : null;
  const s3Key = `claims/${claimId}/manual-application/${randomUUID()}.pdf`;
  // Before anything is stored; asked again under the lock.
  await mayRecord(await claimRow(claimId));
  if (bytes) await uploadFile(s3Key, bytes, 'application/pdf');
  try {
    await db.transaction(async (tx: any) => {
      const claim = await claimRow(claimId, tx, true);
      await mayRecord(claim, tx);
      let documentId: string | null = null;
      if (bytes) {
        const [doc] = await tx
          .insert(documents)
          .values({
            // The client's, so that it goes with their data; it is not in
            // their own list (services/own-documents.ts).
            userId: claim.userId,
            fileName: input.file!.name.slice(-255) || 'application.pdf',
            fileType: 'application/pdf',
            fileSize: bytes.length,
            s3Key,
            documentType: MANUAL_APPLICATION,
            status: 'completed',
          })
          .returning({ id: documents.id });
        documentId = doc.id;
      }
      await save(tx, claim, actorId, {
        outcome: byHand ? 'by_hand' : 'ordinary_form',
        reason,
        documentId,
        formName,
        closes: byHand
          ? 'The form prepared by hand is on the claim'
          : 'The V0901 is the right form',
      });
    });
  } catch (error) {
    if (bytes)
      await deleteFile(s3Key).catch((e) =>
        logger.warn('Unused application form not deleted', toErrorMeta(e))
      );
    if (isMissingTable(error))
      throw new ManualApplicationError(
        'The platform is being updated. Please try again in a few minutes.',
        503
      );
    throw error;
  }
}

/** The record, the case history, and the tasks that depend on it. */
async function save(
  tx: any,
  claim: ClaimRow,
  actorId: string,
  r: {
    outcome: ManualOutcome;
    reason: string;
    documentId: string | null;
    formName: string | null;
    /** Why the task "Prepare the application by hand" closes. */
    closes: string;
  }
): Promise<void> {
  const claimId = claim.id;
  const now = new Date();
  const all = await formContent(claim);
  const [row] = await tx
    .insert(manualApplications)
    .values({
      claimId,
      outcome: r.outcome,
      formName: r.formName,
      reason: r.reason,
      documentId: r.documentId,
      route: routeOf(claim),
      // That the V0901 is right depends on these only.
      content:
        r.outcome === 'by_hand'
          ? all
          : {
              nationality: all.nationality,
              currentCountry: all.currentCountry,
              ...(all.lateSpouseNationality
                ? { lateSpouseNationality: all.lateSpouseNationality }
                : {}),
            },
      recordedBy: actorId,
      recordedAt: now,
    })
    .returning({ id: manualApplications.id });
  // A direct pack generated before has to be generated again.
  await tx
    .update(claimsTable)
    .set({ updatedAt: now })
    .where(eq(claimsTable.id, claimId));
  const details = {
    recordId: row.id,
    outcome: r.outcome,
    reason: r.reason,
    documentId: r.documentId,
    ...(r.formName ? { formName: r.formName } : {}),
  };
  const state = claim.workflowState ?? claim.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId,
    state,
    previousState: state,
    triggeredBy: 'admin',
    metadata: {
      action: 'manual_application_recorded',
      adminUserId: actorId,
      ...details,
    },
  });
  await tx.insert(auditLogs).values({
    userId: actorId,
    action: 'manual_application_recorded',
    resource: 'claim',
    resourceId: claimId,
    details,
  });
  await syncManualTask(tx, claimId, { actorId, reason: r.closes });
  if (routeOf(claim) === 'direct') {
    // What the client was asked to sign names another form than the pack.
    await withdrawOutdated(tx, claimId, [], actorId, false);
    await syncSignatureTask(tx, claimId, actorId);
  }
}

/**
 * "The V0901 is right" was wrong: the claim waits for the form again. A pack
 * the law firm could still fetch goes with it, as when staff discard it.
 */
async function takeBack(
  claimId: string,
  actorId: string,
  reason: string
): Promise<void> {
  const claim = await claimRow(claimId);
  const packToo = routeOf(claim) !== 'direct' && !!claim.submissionPackS3Key;
  const write = async (tx: any) => {
    const now = await claimRow(claimId, tx, true);
    const record = await latestRecord(claimId, tx);
    if (record?.outcome !== 'ordinary_form' || !(await stillFits(record, now)))
      throw new ManualApplicationError(
        'There is no decision for the V0901 to take back. Reload the page.',
        409
      );
    const locked = await takeBackLocked(now, tx);
    if (locked) throw new ManualApplicationError(locked, 409);
    // Built at the same moment.
    if (routeOf(now) !== 'direct' && now.submissionPackS3Key)
      throw new ManualApplicationError(
        'The claim was changed in the meantime. Reload the page.',
        409
      );
    await save(tx, now, actorId, {
      outcome: 'taken_back',
      reason,
      documentId: null,
      formName: null,
      closes: 'Nothing to prepare by hand any more',
    });
  };
  // Before the pack is touched, for a readable answer; asked again above.
  const locked = await takeBackLocked(claim);
  if (locked) throw new ManualApplicationError(locked, 409);
  if (!packToo) return db.transaction(write);
  // Loaded on use: that file imports this folder.
  const { LawFirmService } = await import('../law-firm');
  const { reset } = await LawFirmService.resetSubmissionPack(
    claimId,
    actorId,
    `The V0901 is not the right form: ${reason}`,
    write
  );
  // Put aside by somebody else at the same moment: nothing was recorded.
  if (!reset)
    throw new ManualApplicationError(
      'The claim was changed in the meantime. Reload the page.',
      409
    );
}

async function mayRecord(claim: ClaimRow, exec: any = db): Promise<void> {
  if (resolveCaseType(claim) !== 'drv_refund' || !needsOtherForm(claim))
    throw new ManualApplicationError(
      'This claim uses the V0901. Nothing has to be prepared by hand.',
      409
    );
  const locked = await lockedReason(claim, exec);
  if (locked) throw new ManualApplicationError(locked, 409);
}
