/**
 * Saving answers, for the client and for staff who were told on the phone
 * or by e-mail. Each save names the version it changes, keeps the answer
 * from before in the history, and makes a form that says something else out
 * of date.
 */

import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger } from '../../utils/logger';
import { deleteFile, uploadFile } from '../../utils/s3';
import {
  clarificationEvidence,
  clarificationIntervals,
  clarificationPeriods,
  type ClarificationRow,
  type IntervalRow,
  type PeriodRow,
} from '../../drizzle/schema/clarifications';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientTaskDocuments } from '../../drizzle/schema/client-updates';
import { documents } from '../../drizzle/schema/shared';
import { accountFileType } from '../account-files/rules';
import { lockRequest } from '../client-requests/store';
import { ClientRequestError } from '../client-requests/store';
import { todayBerlin } from '../payout-flow/deadlines';
import type { A0111Answers } from './a0111';
import {
  activityProblem,
  LIMITS,
  periodProblem,
  type Activity,
  type PeriodAnswer,
} from './rules';
import {
  changed,
  claimGoesOn,
  formsAfterChange,
  lockActive,
  note,
  patch,
  refuse,
  type By,
  type Exec,
} from './store';

/** Staff say where an answer came from; the client's own needs no word. */
export type Via = 'phone' | 'email' | 'correction';
export interface Who extends By {
  /** Set for the client: only their own open request counts. */
  requestId?: string;
  via?: Via;
  note?: string;
}

const text = (v: string | null | undefined) => v?.trim() || null;
const notOpen = () =>
  refuse(
    'We have this answer already and are checking it. Ask for help if something is wrong.',
    'not_open'
  );

/** The Kontenklärung, when this person may change an answer in it now. */
async function open(
  tx: Exec,
  claimId: string,
  who: Who
): Promise<ClarificationRow> {
  const c = await lockActive(tx, claimId);
  await claimGoesOn(claimId, !!who.byClient, tx);
  if (!who.byClient) {
    if (!who.via || !who.note?.trim())
      throw new ClientRequestError(
        'Say how the client told you, and add a note'
      );
    return c;
  }
  if (c.requestId !== who.requestId || c.state !== 'with_customer')
    throw notOpen();
  if ((await lockRequest(tx, who.requestId!)).state !== 'open') throw notOpen();
  return c;
}

const history = (who: Who, before: unknown, after: unknown) => ({
  ...(who.via ? { via: who.via } : {}),
  before,
  after,
});
const reviewed = { germanText: null, returnReason: null } as const;

/** What an item is after a change by staff: they look at the text again. */
const statusAfter = (who: Who, status: IntervalRow['status']) =>
  who.byClient || status !== 'accepted' ? status : ('answered' as const);

async function finish(tx: Exec, c: ClarificationRow, who: Who): Promise<void> {
  await formsAfterChange(tx, c);
  if (who.byClient)
    await tx
      .update(claimsTable)
      .set({ lastCustomerActivityAt: new Date() })
      .where(eq(claimsTable.id, c.claimId));
}

export interface IntervalInput {
  version: number;
  activities: Activity[];
  explanation: string | null;
  noEvidence: boolean;
}

const clean = (a: Activity): Activity => ({
  id: a.id,
  kind: a.kind,
  from: a.from,
  to: a.to || null,
  approximate: a.approximate,
  country: a.country,
  institution: text(a.institution),
  address: text(a.address),
  notes: text(a.notes),
});

async function filesOf(tx: Exec, intervalId: string) {
  return tx
    .select()
    .from(clarificationEvidence)
    .where(eq(clarificationEvidence.intervalId, intervalId))
    .then((rows: (typeof clarificationEvidence.$inferSelect)[]) =>
      rows.filter((r) => !r.removedAt)
    );
}

async function intervalOf(
  tx: Exec,
  c: ClarificationRow,
  id: string
): Promise<IntervalRow> {
  const [row] = await tx
    .select()
    .from(clarificationIntervals)
    .where(
      and(
        eq(clarificationIntervals.id, id),
        eq(clarificationIntervals.clarificationId, c.id)
      )
    );
  if (!row) throw new ClientRequestError('Period not found', 404);
  return row;
}

export async function saveInterval(
  claimId: string,
  id: string,
  input: IntervalInput,
  who: Who
): Promise<void> {
  const activities = input.activities.map(clean);
  const problem = activities
    .map((a) => activityProblem(a, todayBerlin()))
    .find(Boolean);
  if (problem) throw new ClientRequestError(problem);
  if (new Set(activities.map((a) => a.id)).size !== activities.length)
    throw new ClientRequestError('An entry is there twice');
  await db.transaction(async (tx: Exec) => {
    const c = await open(tx, claimId, who);
    const row = await intervalOf(tx, c, id);
    if (row.version !== input.version) throw changed();
    const before = {
      activities: row.activities,
      explanation: row.explanation,
      noEvidence: row.noEvidence,
    };
    const after = {
      activities,
      explanation: text(input.explanation),
      noEvidence: input.noEvidence,
    };
    if (who.byClient) {
      if (row.status !== 'open' && row.status !== 'evidence') throw notOpen();
      const answer = ({ noEvidence: _, ...rest }: typeof before) =>
        JSON.stringify({ ...rest, activities: rest.activities.map(clean) });
      if (row.status === 'evidence' && answer(before) !== answer(after))
        throw refuse(
          'We only need documents for this period. Your answer stays as it is.',
          'evidence_only'
        );
    }
    const files = await filesOf(tx, id);
    if (after.noEvidence && files.length)
      throw new ClientRequestError(
        'There is a document for this period. Remove it first, or untick that there are none.'
      );
    await tx
      .update(clarificationIntervals)
      .set({
        ...after,
        // The day of the statement, not of the last save.
        ...(after.noEvidence === before.noEvidence
          ? {}
          : {
              noEvidenceAt: after.noEvidence ? new Date() : null,
              noEvidenceBy: after.noEvidence ? who.actorId : null,
            }),
        ...(who.byClient ? {} : reviewed),
        status: statusAfter(who, row.status),
        version: row.version + 1,
      })
      .where(eq(clarificationIntervals.id, id));
    // A file of an entry that is gone stays with its period.
    const gone = files.filter(
      (f: { activityId: string | null }) =>
        f.activityId && !activities.some((a) => a.id === f.activityId)
    );
    if (gone.length)
      await tx
        .update(clarificationEvidence)
        .set({ activityId: null })
        .where(
          inArray(
            clarificationEvidence.id,
            gone.map((f: { id: string }) => f.id)
          )
        );
    await note(tx, c.id, 'interval_answered', who, text(who.note), {
      intervalId: id,
      ...history(who, before, after),
    });
    await finish(tx, c, who);
  });
}

export interface PeriodInput {
  version: number;
  answer: PeriodAnswer;
  correctedFrom: string | null;
  correctedTo: string | null;
  comment: string | null;
}

export async function savePeriod(
  claimId: string,
  id: string,
  input: PeriodInput,
  who: Who
): Promise<void> {
  const problem = periodProblem(input);
  if (problem) throw new ClientRequestError(problem);
  await db.transaction(async (tx: Exec) => {
    const c = await open(tx, claimId, who);
    const [row]: PeriodRow[] = await tx
      .select()
      .from(clarificationPeriods)
      .where(
        and(
          eq(clarificationPeriods.id, id),
          eq(clarificationPeriods.clarificationId, c.id)
        )
      );
    if (!row) throw new ClientRequestError('Period not found', 404);
    if (row.version !== input.version) throw changed();
    if (who.byClient && row.status !== 'open') throw notOpen();
    const corrected = input.answer === 'corrected';
    const after = {
      answer: input.answer,
      correctedFrom: corrected ? input.correctedFrom : null,
      correctedTo: corrected ? input.correctedTo : null,
      comment: text(input.comment),
    };
    await tx
      .update(clarificationPeriods)
      .set({
        ...after,
        ...(who.byClient ? {} : reviewed),
        status: statusAfter(who, row.status),
        version: row.version + 1,
      })
      .where(eq(clarificationPeriods.id, id));
    await note(tx, c.id, 'period_answered', who, text(who.note), {
      periodId: id,
      ...history(
        who,
        {
          answer: row.answer,
          correctedFrom: row.correctedFrom,
          correctedTo: row.correctedTo,
          comment: row.comment,
        },
        after
      ),
    });
    await finish(tx, c, who);
  });
}

export async function saveQuestions(
  claimId: string,
  input: { version: number; answers: A0111Answers },
  who: Who
): Promise<void> {
  await db.transaction(async (tx: Exec) => {
    const c = await open(tx, claimId, who);
    if (!c.useA0111) throw refuse('The form A0111 is not used here');
    if (c.version !== input.version) throw changed();
    if (who.byClient && c.questionsStatus !== 'open') throw notOpen();
    const next = await patch(tx, c, {
      a0111Answers: input.answers,
      version: c.version + 1,
    });
    await note(
      tx,
      c.id,
      'questions_answered',
      who,
      text(who.note),
      history(who, c.a0111Answers, input.answers)
    );
    await finish(tx, next, who);
  });
}

// ------------------------------------------------------------------- files

export interface NewFile {
  name: string;
  bytes: Uint8Array;
}

/** By its content; PDF, JPEG or PNG as everywhere in the account. */
export function checkFile(file: NewFile): { type: string; ext: string } {
  if (file.bytes.length > 10 * 1024 * 1024)
    throw new ClientRequestError('The file is larger than 10 MB');
  const kind = accountFileType(file.bytes);
  if (!kind) throw new ClientRequestError('Please use a PDF, JPG or PNG file');
  return kind;
}

/** Stored first, and removed again when saving fails. */
export async function stored<T>(
  key: string,
  bytes: Uint8Array,
  type: string,
  run: () => Promise<T>
): Promise<T> {
  await uploadFile(key, Buffer.from(bytes), type);
  try {
    return await run();
  } catch (error) {
    await deleteFile(key).catch(() =>
      logger.warn('Unused file of a Kontenklärung not deleted', { key })
    );
    throw error;
  }
}

export async function insertDocument(
  tx: Exec,
  /** Kept with the client's other files. */
  userId: string,
  file: { name: string; type: string; size: number; s3Key: string },
  documentType: string
): Promise<string> {
  const [doc] = await tx
    .insert(documents)
    .values({
      userId,
      fileName: file.name.slice(0, 255),
      fileType: file.type,
      fileSize: file.size,
      s3Key: file.s3Key,
      documentType,
      status: 'completed',
    })
    .returning({ id: documents.id });
  return doc.id;
}

export async function addFile(
  claim: { id: string; userId: string },
  intervalId: string,
  activityId: string | null,
  file: NewFile,
  who: Who
): Promise<{ evidenceId: string }> {
  const { type, ext } = checkFile(file);
  const s3Key = `claims/${claim.id}/clarification/${randomUUID()}.${ext}`;
  return stored(s3Key, file.bytes, type, () =>
    db.transaction(async (tx: Exec) => {
      const c = await open(tx, claim.id, who);
      const row = await intervalOf(tx, c, intervalId);
      if (who.byClient && row.status !== 'open' && row.status !== 'evidence')
        throw notOpen();
      if (activityId && !row.activities.some((a) => a.id === activityId))
        throw new ClientRequestError('Save the entry first, then add the file');
      if ((await filesOf(tx, intervalId)).length >= LIMITS.files)
        throw new ClientRequestError(
          `At most ${LIMITS.files} files for one period`
        );
      const documentId = await insertDocument(
        tx,
        claim.userId,
        { name: file.name, type, size: file.bytes.length, s3Key },
        'task_document'
      );
      if (c.requestId) {
        const request = await lockRequest(tx, c.requestId);
        await tx.insert(clientTaskDocuments).values({
          claimId: claim.id,
          customerTaskId: request.id,
          documentId,
          uploadedBy: who.actorId,
          round: request.round,
        });
      }
      const [e] = await tx
        .insert(clarificationEvidence)
        .values({
          intervalId,
          activityId,
          documentId,
          byClient: !!who.byClient,
        })
        .returning({ id: clarificationEvidence.id });
      await tx
        .update(clarificationIntervals)
        .set({
          // A document is there now: the statement is not true any more.
          noEvidence: false,
          noEvidenceAt: null,
          noEvidenceBy: null,
          ...(who.byClient ? {} : reviewed),
          status: statusAfter(who, row.status),
          version: row.version + 1,
        })
        .where(eq(clarificationIntervals.id, intervalId));
      await note(tx, c.id, 'file_added', who, text(who.note), {
        intervalId,
        documentId,
        ...(who.via ? { via: who.via } : {}),
        ...(row.noEvidence ? { withdrawn: 'no_evidence' } : {}),
      });
      await finish(tx, c, who);
      return { evidenceId: e.id as string };
    })
  );
}

/** Taken out of the answer; the file itself is kept. */
export async function removeFile(
  claimId: string,
  evidenceId: string,
  who: Who
): Promise<void> {
  await db.transaction(async (tx: Exec) => {
    const c = await open(tx, claimId, who);
    const [found] = await tx
      .select({ e: clarificationEvidence, i: clarificationIntervals })
      .from(clarificationEvidence)
      .innerJoin(
        clarificationIntervals,
        eq(clarificationIntervals.id, clarificationEvidence.intervalId)
      )
      .where(
        and(
          eq(clarificationEvidence.id, evidenceId),
          eq(clarificationIntervals.clarificationId, c.id)
        )
      );
    if (!found || found.e.removedAt)
      throw new ClientRequestError('File not found', 404);
    const { e, i } = found;
    if (who.byClient && i.status !== 'open' && i.status !== 'evidence')
      throw notOpen();
    if (who.byClient && c.requestId) {
      // What came in an earlier round was checked, and may have been sent.
      const request = await lockRequest(tx, c.requestId);
      const [doc] = await tx
        .select({ round: clientTaskDocuments.round })
        .from(clientTaskDocuments)
        .where(eq(clientTaskDocuments.documentId, e.documentId));
      if (doc?.round !== request.round)
        throw refuse('We have this document already. It stays on file.');
    }
    const now = new Date();
    await tx
      .update(clarificationEvidence)
      .set({ removedAt: now, selected: false })
      .where(eq(clarificationEvidence.id, evidenceId));
    await tx
      .update(clientTaskDocuments)
      .set({ removedAt: now })
      .where(eq(clientTaskDocuments.documentId, e.documentId));
    await tx
      .update(clarificationIntervals)
      .set({
        version: i.version + 1,
        ...(who.byClient ? {} : reviewed),
        status: statusAfter(who, i.status),
      })
      .where(eq(clarificationIntervals.id, i.id));
    await note(tx, c.id, 'file_removed', who, text(who.note), {
      intervalId: i.id,
      documentId: e.documentId,
    });
    await finish(tx, c, who);
  });
}
