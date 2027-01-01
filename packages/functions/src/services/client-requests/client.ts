/**
 * What a client does with a request in their GPR account: send files,
 * answer in writing, get the form, ask for help, ask for more time. Every
 * function takes the client's user id and finds only requests of their own
 * claims; anything else is "Task not found".
 */

import { randomUUID } from 'crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { onlyViewedClaim } from '../../utils/customer-view-context';
import { clientDateOf } from '../../utils/client-due-date-rules';
import { whenTableExists } from '../../utils/missing-table';
import { getPresignedUrl, uploadFile } from '../../utils/s3';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import {
  clientTaskDocumentColumns,
  clientTaskDocuments,
} from '../../drizzle/schema/client-updates';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { adminClaimUrl } from '../claim-holds';
import { sendOpsLawFirmActivityEmail } from '../email';
import { OpsSettingsService } from '../ops-settings';
import { requestDatesChanged } from '../letter-actions/state';
import { StaffTaskSources } from '../staff-tasks/sources';
import type { Executor } from '../staff-tasks/store';
import { todayBerlin } from '../payout-flow/deadlines';
import { requestsBeforeMigration } from './before-migration';
import {
  HELP_MESSAGES_MAX,
  clientOrder,
  isActive,
  moreTimeProblem,
  moreTimeUntil,
  type RequestAccepts,
  type RequestKind,
} from './rules';
import {
  ClientRequestError,
  activeRequests,
  addEvent,
  lockRequest,
  notMigratedYet,
  patchRequest,
  returnRequest,
} from './store';

type ClaimRow = typeof claimsTable.$inferSelect;

const notFound = () => new ClientRequestError('Task not found', 404);
const signOnly = () =>
  new ClientRequestError('Please sign the documents in your account.');
const questionsOnly = () =>
  new ClientRequestError('Please answer the questions in your account.');
const claimant = (c: Pick<ClaimRow, 'firstName' | 'lastName'>) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ').trim() || 'A claimant';

/** A request of this client's own, submitted claim. */
export async function ownRequest(
  userId: string,
  requestId: string
): Promise<{ request: ClientRequestRow; claim: ClaimRow }> {
  const rows = await whenTableExists(
    () =>
      db
        .select({ request: clientRequests, claim: claimsTable })
        .from(clientRequests)
        .innerJoin(claimsTable, eq(claimsTable.id, clientRequests.claimId))
        .where(
          and(
            eq(clientRequests.id, requestId),
            eq(claimsTable.userId, userId),
            onlyViewedClaim(claimsTable.id)
          )
        )
        .limit(1),
    null
  );
  // Nothing is stored yet, and the client keeps the file and is told so.
  if (!rows && (await requestsBeforeMigration({ requestId, userId })).length)
    throw notMigratedYet();
  const [row] = rows ?? [];
  if (!row || (row.claim.status ?? 'draft') === 'draft') throw notFound();
  return row;
}

/** Still wanted from the client. */
export async function activeOwnRequest(userId: string, requestId: string) {
  const own = await ownRequest(userId, requestId);
  // A correction asked in the check ends with a rejected claim.
  if (!isActive(own.request.state) || hidden(own.claim, own.request))
    throw notFound();
  return own;
}

const hidden = (
  claim: Pick<ClaimRow, 'status'>,
  r: Pick<ClientRequestRow, 'kind'>
) => claim.status === 'rejected' && r.kind === 'correction';

const audit = (
  tx: Executor,
  userId: string,
  action: string,
  claimId: string,
  details: Record<string, unknown>
) =>
  tx.insert(auditLogs).values({
    userId,
    action,
    resource: 'claim',
    resourceId: claimId,
    details,
  });

const touch = (tx: Executor, claimId: string) =>
  tx
    .update(claimsTable)
    .set({ lastCustomerActivityAt: new Date() })
    .where(eq(claimsTable.id, claimId));

type NewFile = { name: string; type: string; size: number; s3Key: string };
/** `documentId`: the client's file is stored already. */
type Answer =
  | { answer: string }
  | { file: NewFile | { name: string; documentId: string } };

/** Everything an answer changes, inside the caller's transaction. */
async function recordAnswer(
  tx: any,
  userId: string,
  request: ClientRequestRow,
  what: Answer
) {
  const by = { actorId: userId, byClient: true };
  // Loaded on use: the check imports this folder.
  const { ClaimReviewService } = await import('../claim-review');
  let documentId: string | null = null;
  const file = 'file' in what ? what.file : null;
  if (file && 'documentId' in file) documentId = file.documentId;
  else if (file) {
    const [doc] = await tx
      .insert(documents)
      .values({
        userId,
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
        s3Key: file.s3Key,
        documentType: 'task_document',
        status: 'completed',
      })
      .returning({ id: documents.id });
    documentId = doc.id as string;
  }
  const saved = await returnRequest(
    tx,
    request.id,
    by,
    'file' in what
      ? { documentId: documentId!, fileName: what.file.name }
      : { answer: what.answer }
  );
  let sameRound: string[] = [];
  if (documentId) {
    const before: { id: string }[] = await tx
      .select({ id: clientTaskDocuments.documentId })
      .from(clientTaskDocuments)
      .where(
        and(
          eq(clientTaskDocuments.customerTaskId, saved.id),
          eq(clientTaskDocuments.round, saved.round),
          isNull(clientTaskDocuments.removedAt)
        )
      );
    sameRound = before.map((d) => d.id);
    await tx.insert(clientTaskDocuments).values({
      claimId: request.claimId,
      customerTaskId: saved.id,
      documentId,
      uploadedBy: userId,
      round: saved.round,
    });
  }
  const correction =
    saved.kind === 'correction'
      ? await ClaimReviewService.onCorrectionReturned(
          tx,
          saved,
          userId,
          'file' in what
            ? {
                documentId: documentId!,
                fileName: what.file.name,
                sameRound,
              }
            : null
        )
      : null;
  await touch(tx, request.claimId);
  await audit(
    tx,
    userId,
    documentId ? 'client_task_document_uploaded' : 'client_task_answered',
    request.claimId,
    { customerTaskId: saved.id, documentId }
  );
  return { documentId, saved, correction };
}
type Recorded = Awaited<ReturnType<typeof recordAnswer>>;

/** Tells the team, once it is saved. */
async function answerSaved(
  { saved, correction }: Recorded,
  claim: ClaimRow,
  what: Answer
): Promise<void> {
  const { ClaimReviewService } = await import('../claim-review');
  const fileName = 'file' in what ? what.file.name : null;
  if (correction)
    await ClaimReviewService.notifyCorrectionReturned(
      correction.claim,
      saved,
      fileName,
      correction.replaced
    );
  else
    await sendOpsLawFirmActivityEmail({
      brand: 'gpr',
      subject: `Client ${fileName ? 'uploaded requested documents' : 'answered a request'}: ${claimant(claim)}`,
      summary: fileName
        ? `${claimant(claim)} uploaded ${fileName} for "${saved.text}".`
        : `${claimant(claim)} wrote an answer for "${saved.text}".`,
      detailLines: [
        saved.kind === 'drv_request'
          ? 'Send it to the office, then use "Mark as forwarded" on the claim page.'
          : 'Check it on the claim page and accept it or ask again.',
      ],
      claimUrl: adminClaimUrl(claim.id),
    }).catch(() => false);
}

async function answered(
  userId: string,
  request: ClientRequestRow,
  claim: ClaimRow,
  what: Answer
): Promise<string | null> {
  const done = await db.transaction((tx: any) =>
    recordAnswer(tx, userId, request, what)
  );
  await answerSaved(done, claim, what);
  return done.documentId;
}

/**
 * The client uploaded this document on the order page instead of on the
 * request: every open request for the same document is answered with it.
 * Returns what tells the team, to call once the transaction is saved.
 */
export async function answerWithOrderPaper(
  tx: any,
  claimId: string,
  role: string,
  by: { userId: string; documentId: string; fileName: string }
): Promise<() => Promise<void>> {
  // A savepoint: a missing table must not end the caller's transaction.
  const open: { request: ClientRequestRow; claim: ClaimRow }[] =
    await whenTableExists(
      () =>
        tx.transaction((sp: any) =>
          sp
            .select({ request: clientRequests, claim: claimsTable })
            .from(clientRequests)
            .innerJoin(claimsTable, eq(claimsTable.id, clientRequests.claimId))
            .where(
              and(
                eq(clientRequests.claimId, claimId),
                eq(clientRequests.documentRole, role),
                eq(clientRequests.state, 'open'),
                // A written answer or a signature is wanted: a file is none.
                inArray(clientRequests.accepts, ['files', 'both'])
              )
            )
            .orderBy(asc(clientRequests.createdAt))
        ),
      []
    );
  const what = { file: { name: by.fileName, documentId: by.documentId } };
  const done: { recorded: Recorded; claim: ClaimRow }[] = [];
  for (const { request, claim } of open)
    done.push({
      recorded: await recordAnswer(tx, by.userId, request, what),
      claim,
    });
  return async () => {
    for (const d of done) await answerSaved(d.recorded, d.claim, what);
  };
}

/** One file; the account sends several one after the other. */
export async function uploadForRequest(
  userId: string,
  requestId: string,
  file: File
): Promise<{ documentId: string; taskId: string }> {
  const { request, claim } = await activeOwnRequest(userId, requestId);
  if (request.accepts === 'signature') throw signOnly();
  if (request.accepts === 'questions' || request.accepts === 'children')
    throw questionsOnly();
  if (request.accepts === 'text')
    throw new ClientRequestError('Please answer this request in writing.');
  const ext = file.name.split('.').pop() || 'bin';
  const s3Key = `claims/${claim.id}/tasks/${request.id}/${randomUUID()}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());
  await uploadFile(s3Key, buffer, file.type);
  const documentId = await answered(userId, request, claim, {
    file: { name: file.name, type: file.type, size: file.size, s3Key },
  });
  if (
    request.kind === 'correction' &&
    request.documentRole === 'passport' &&
    !request.part
  ) {
    // Loaded on use, as the check above; the client does not wait for it.
    const { readReplacedPassport } = await import('../intake-checks');
    void readReplacedPassport(claim.id, documentId!, {
      buffer,
      name: file.name,
      type: file.type,
    });
  }
  return { documentId: documentId!, taskId: request.id };
}

export async function answerRequest(
  userId: string,
  requestId: string,
  answer: string
): Promise<{ taskId: string }> {
  const { request, claim } = await activeOwnRequest(userId, requestId);
  if (request.accepts === 'signature') throw signOnly();
  if (request.accepts === 'questions' || request.accepts === 'children')
    throw questionsOnly();
  if (request.accepts === 'files')
    throw new ClientRequestError('Please upload the documents asked for.');
  await answered(userId, request, claim, { answer });
  return { taskId: request.id };
}

/**
 * "I need help": opens the staff task at once. Asked again while it is
 * open, the message is added and the same task stays.
 */
export async function askForHelp(
  userId: string,
  requestId: string,
  message: string | null
): Promise<{ taskId: string }> {
  const { request, claim } = await activeOwnRequest(userId, requestId);
  await db.transaction(async (tx: any) => {
    const now = await lockRequest(tx, request.id);
    if (!isActive(now.state)) throw notFound();
    if (now.helpAskedAt) {
      // Asked before: only a new message says something new.
      if (!message) return;
      const before: { text: string | null; at: Date }[] = await tx
        .select({
          text: clientRequestEvents.text,
          at: clientRequestEvents.createdAt,
        })
        .from(clientRequestEvents)
        .where(
          and(
            eq(clientRequestEvents.requestId, now.id),
            eq(clientRequestEvents.action, 'help_asked')
          )
        );
      const sinceThen = before.filter((e) => e.at >= now.helpAskedAt!);
      if (sinceThen.some((e) => e.text === message)) return;
      if (sinceThen.length >= HELP_MESSAGES_MAX)
        throw new ClientRequestError(
          'We have your messages and will get back to you.',
          409,
          'help_asked'
        );
    }
    const row = now.helpAskedAt
      ? now
      : await patchRequest(tx, now.id, { helpAskedAt: new Date() });
    await addEvent(
      tx,
      row,
      'help_asked',
      { actorId: userId, byClient: true },
      message
    );
    await touch(tx, claim.id);
    await audit(tx, userId, 'client_request_help_asked', claim.id, {
      requestId: row.id,
    });
    await StaffTaskSources.requestsChanged(tx, claim.id, {
      actorId: null,
      reason: 'The client asked for help',
    });
  });
  return { taskId: request.id };
}

/**
 * "I need more time": the date the client expects to be done. Reminders for
 * this request pause until then, and staff get a task for that day. Nothing
 * else on the claim moves, and nobody asks the office for a longer period.
 */
export async function askForMoreTime(
  userId: string,
  requestId: string,
  expectedDate: string
): Promise<{ taskId: string; expectedDate: string }> {
  const { request, claim } = await activeOwnRequest(userId, requestId);
  const { maxDays } = await OpsSettingsService.clientMoreTime();
  await db.transaction(async (tx: any) => {
    const now = await lockRequest(tx, request.id);
    if (now.state !== 'open')
      throw new ClientRequestError(
        'We already have your answer and are checking it.',
        409,
        'received'
      );
    const asked: { round: number; createdAt: Date }[] = await tx
      .select({
        round: clientRequestEvents.round,
        createdAt: clientRequestEvents.createdAt,
      })
      .from(clientRequestEvents)
      .where(
        and(
          eq(clientRequestEvents.requestId, now.id),
          eq(clientRequestEvents.action, 'more_time')
        )
      )
      .orderBy(asc(clientRequestEvents.createdAt));
    const today = todayBerlin();
    const problem = moreTimeProblem(
      expectedDate,
      today,
      moreTimeUntil(firstDay(asked, now.round), today, maxDays)
    );
    if (problem) throw new ClientRequestError(problem, 400, 'date');
    const row = await patchRequest(tx, now.id, { expectedDate });
    await addEvent(
      tx,
      row,
      'more_time',
      { actorId: userId, byClient: true },
      null,
      { expectedDate, previous: now.expectedDate }
    );
    await touch(tx, claim.id);
    await audit(tx, userId, 'client_request_more_time', claim.id, {
      requestId: row.id,
      expectedDate,
    });
    const by = { actorId: null, reason: 'The client asked for more time' };
    await requestDatesChanged(tx, now, row, by);
    await StaffTaskSources.requestsChanged(tx, claim.id, by, {
      movedDate: row.id,
    });
  });
  return { taskId: request.id, expectedDate };
}

/** The day the client first asked for more time in this round. */
const firstDay = (
  events: { round: number; createdAt: Date }[],
  round: number
): string | null => {
  const first = events.find((e) => e.round === round);
  return first ? todayBerlin(first.createdAt) : null;
};

/** One request as the account shows it. No staff-only date or note. */
export interface AccountRequest {
  id: string;
  kind: RequestKind;
  title: string | null;
  text: string;
  /** What was not right with the last answer; then shown first. */
  reopenReason: string | null;
  part: string | null;
  accepts: RequestAccepts;
  dueDate: string | null;
  button: string;
  contactLogId: string | null;
  createdAt: string;
  /** Set: staff are checking it, nothing to do. */
  documentsReceivedAt: string | null;
  source?: 'review';
  documentRole: string | null;
  helpAskedAt: string | null;
  expectedDate: string | null;
  /** The last day the client can choose; null: no more time to give. */
  moreTimeUntil: string | null;
  /** The form to fill in, to download. */
  form: { fileName: string; url: string | null } | null;
  /** The client's written answers in this round. */
  answers: { text: string; at: string }[];
  /** Files sent in this round. */
  files: string[];
  uploadUrl: string;
}

/** The client's open requests, what they still have to do first. */
export async function accountRequests(
  claim: Pick<ClaimRow, 'id' | 'status'>
): Promise<AccountRequest[]> {
  const rows = clientOrder(await activeRequests(claim.id)).filter(
    (r) => !hidden(claim, r)
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const formIds = rows.flatMap((r) =>
    r.formDocumentId ? [r.formDocumentId] : []
  );
  const [events, files, forms, { maxDays }] = await Promise.all([
    whenTableExists(
      () =>
        db
          .select()
          .from(clientRequestEvents)
          .where(
            and(
              inArray(clientRequestEvents.requestId, ids),
              inArray(clientRequestEvents.action, ['answered', 'more_time'])
            )
          )
          .orderBy(asc(clientRequestEvents.createdAt)),
      []
    ),
    db
      .select({
        requestId: clientTaskDocuments.customerTaskId,
        round: clientTaskDocumentColumns.round,
        removed: clientTaskDocumentColumns.removed,
        fileName: documents.fileName,
      })
      .from(clientTaskDocuments)
      .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
      .where(inArray(clientTaskDocuments.customerTaskId, ids))
      .orderBy(asc(clientTaskDocuments.createdAt)),
    formIds.length
      ? db.select().from(documents).where(inArray(documents.id, formIds))
      : [],
    OpsSettingsService.clientMoreTime(),
  ]);
  const today = todayBerlin();
  return Promise.all(
    rows.map(async (r) => {
      const form = forms.find(
        (d: typeof documents.$inferSelect) => d.id === r.formDocumentId
      );
      const thisRound = (x: { requestId: string; round: number }) =>
        x.requestId === r.id && x.round === r.round;
      const mine = events.filter(thisRound);
      const of = (action: string) =>
        mine.filter((e: (typeof events)[number]) => e.action === action);
      const until = moreTimeUntil(
        firstDay(of('more_time'), r.round),
        today,
        maxDays
      );
      return {
        id: r.id,
        kind: r.kind,
        title: r.title,
        text: r.text,
        reopenReason: r.reopenReason,
        part: r.part,
        accepts: r.accepts,
        // Never later than the office's own deadline.
        dueDate: clientDateOf(r),
        button: r.button,
        contactLogId: r.contactLogId,
        createdAt: r.createdAt.toISOString(),
        documentsReceivedAt: r.receivedAt?.toISOString() ?? null,
        ...(r.kind === 'correction' ? { source: 'review' as const } : {}),
        documentRole: r.documentRole,
        helpAskedAt: r.helpAskedAt?.toISOString() ?? null,
        expectedDate: r.expectedDate,
        moreTimeUntil: until > today ? until : null,
        form: form
          ? {
              fileName: form.fileName,
              url: await getPresignedUrl(form.s3Key, 900).catch(() => null),
            }
          : null,
        answers: of('answered').map((e: (typeof events)[number]) => ({
          text: e.text ?? '',
          at: e.createdAt.toISOString(),
        })),
        files: files
          .filter((f: (typeof files)[number]) => thisRound(f) && !f.removed)
          .map((f: (typeof files)[number]) => f.fileName),
        uploadUrl: `/api/account/tasks/${r.id}/documents`,
      };
    })
  );
}
