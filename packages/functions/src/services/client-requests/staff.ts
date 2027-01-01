/**
 * Requests to the client on the claim page: list with history, ask, accept,
 * close, send back, dates, and settling "I need help" / "I need more time".
 * GPR claims only; the routes check the role (customer.contact).
 */

import { randomUUID } from 'crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  defaultClientDate,
  needsStaffFirst,
} from '../../utils/client-due-date-rules';
import { whenTableExists } from '../../utils/missing-table';
import { uploadFile } from '../../utils/s3';
import {
  claimDocuments,
  claimWorkflowStates,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import {
  clientTaskDocumentColumns,
  clientTaskDocuments,
} from '../../drizzle/schema/client-updates';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { endedState, type EndedState } from '../claim-ended';
import { filesChanged } from '../claim-checks';
import { closeParentRequests } from '../child-raising/closing';
import type { ClientMessageInput } from '../client-messages';
import {
  earlierVersions,
  makeEarlier,
  putCurrentDocument,
  type EarlierVersion,
} from '../claim-document-versions';
import {
  DOCUMENT_ROLE_LABELS,
  isReplaceableRole,
  replaceableRolesFor,
} from '../claim-review-rules';
import { OpsSettingsService } from '../ops-settings';
import { markOrderPaperStep, startCheckIfComplete } from '../order-papers';
import { todayBerlin } from '../payout-flow/deadlines';
import { StaffTaskSources } from '../staff-tasks/sources';
import { isSurvivorClaim } from '../survivor-claim';
import { syncUploadTask } from '../unchecked-uploads';
import { requestsBeforeMigration } from './before-migration';
import {
  REQUEST_KIND_LABELS,
  isActive,
  isRealDate,
  clientDateTooLate,
  lateForOffice,
  remindersPaused,
  type RequestAccepts,
  type RequestAction,
  type RequestKind,
  type RequestState,
} from './rules';
import type { LetterActionKind } from '../../utils/letter-actions';
import { officeDeadlinesOf } from '../letter-actions/deadline';
import {
  actionsForRequests,
  requestDatesChanged,
} from '../letter-actions/state';
import { checkClientDate, latestClientDates } from './office-date';
import {
  ClientRequestError,
  acceptRequest,
  activeRequests,
  addEvent,
  alreadyOpen,
  claimEmail,
  closeRequest,
  forgetEmail,
  lockClaim,
  lockRequest,
  onceMigrated,
  openRequest,
  patchRequest,
  reopenRequest,
} from './store';

type ClaimRow = typeof claimsTable.$inferSelect;
export interface StaffActor {
  id: string;
  email: string;
}

const FORM_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const FORM_MAX_BYTES = 10 * 1024 * 1024;
const TAKEN_OUT = 'A file of the client was taken out by ATLAES';

export interface RequestView {
  id: string;
  kind: RequestKind;
  kindLabel: string;
  title: string | null;
  text: string;
  accepts: RequestAccepts;
  documentRole: string | null;
  documentLabel: string | null;
  part: string | null;
  dueDate: string | null;
  /** That counts now: of the newest letter about it. */
  officeDeadline: string | null;
  /** As asked with this request; what `setDates` changes. */
  firstOfficeDeadline: string | null;
  expectedDate: string | null;
  /** The client's date is after the office's: amber. */
  lateForOffice: boolean;
  /** The client's date is after the office's deadline that counts now. */
  clientDateTooLate: boolean;
  remindersPaused: boolean;
  helpAskedAt: string | null;
  state: RequestState;
  round: number;
  reopenReason: string | null;
  letterId: string | null;
  formFileName: string | null;
  createdAt: string;
  receivedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  closeReason: string | null;
  /** What of the old task could not be read when it was taken over. */
  importNote: string | null;
  files: {
    documentId: string;
    fileName: string;
    fileType: string;
    round: number;
    at: string | null;
    /** Taken out by staff; kept to look at. */
    removed: boolean;
  }[];
  history: {
    action: RequestAction;
    round: number;
    by: string | null;
    byClient: boolean;
    text: string | null;
    details: Record<string, unknown> | null;
    at: string;
  }[];
}

async function claimOf(claimId: string): Promise<ClaimRow> {
  const [row] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!row) throw new ClientRequestError('Claim not found', 404);
  if (resolveCaseType(row) !== 'drv_refund')
    throw new ClientRequestError(
      'Requests in the client account are for GPR claims only',
      409,
      'not_gpr'
    );
  return row;
}

export async function goingOn(claimId: string): Promise<ClaimRow> {
  const claim = await claimOf(claimId);
  const [{ ended }] = await db
    .select({ ended: sql<EndedState | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (ended || (claim.status ?? 'draft') === 'draft')
    throw new ClientRequestError(
      ended
        ? 'The claim has ended: nothing can be asked of the client any more'
        : 'The claim is not submitted yet',
      409,
      'claim_state'
    );
  return claim;
}

async function requestOf(id: string): Promise<ClientRequestRow> {
  const [row] = await onceMigrated<ClientRequestRow[]>(() =>
    db.select().from(clientRequests).where(eq(clientRequests.id, id)).limit(1)
  );
  if (!row) throw new ClientRequestError('Request not found', 404);
  return row;
}

/** A Kontenklärung is worked on its own card, item by item. */
const notByHand = (r: Pick<ClientRequestRow, 'accepts'>) => {
  if (r.accepts === 'questions')
    throw new ClientRequestError(
      'These questions belong to the Kontenklärung. Work on them under “Kontenklärung” on the claim.',
      409,
      'clarification'
    );
};
const onItsCard = () =>
  new ClientRequestError(
    'Use the card “Raising children (V0800)”: the forms are checked there.',
    409,
    'child_raising'
  );

const realDate = (value: string | null | undefined, what: string) => {
  const v = value?.trim() || null;
  if (v && !isRealDate(v))
    throw new ClientRequestError(`${what}: use YYYY-MM-DD`);
  return v;
};

const audit = (
  tx: any,
  actor: StaffActor,
  action: string,
  r: Pick<ClientRequestRow, 'id' | 'claimId'>,
  details: Record<string, unknown> = {}
) =>
  tx.insert(auditLogs).values({
    userId: actor.id,
    action,
    resource: 'claim',
    resourceId: r.claimId,
    details: { requestId: r.id, ...details },
  });

/** A step of the ATLAES check: also a line in the history of the claim. */
const checkHistory = async (
  tx: any,
  claim: Pick<ClaimRow, 'workflowState' | 'status'>,
  r: Pick<ClientRequestRow, 'id' | 'claimId' | 'kind' | 'documentRole'>,
  action: string,
  note: string | null
) => {
  if (r.kind !== 'correction') return;
  const state = claim.workflowState ?? claim.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId: r.claimId,
    state,
    previousState: state,
    triggeredBy: 'admin',
    metadata: { action, taskId: r.id, documentRole: r.documentRole, note },
  });
};

/** Before anything is saved: the dates in the e-mail are accounted for. */
export async function checkDates(
  claimId: string,
  message: ClientMessageInput | null | undefined
) {
  if (!message) return;
  const { ClientMessagesService } = await import('../client-messages');
  const problem = await ClientMessagesService.datesProblem(claimId, message);
  if (problem) throw new ClientRequestError(problem, 409);
}

/**
 * A message staff wrote or checked; it goes out as they left it, once per
 * round of what it is about.
 */
export async function send(
  claimId: string,
  actor: StaffActor,
  requestIds: string[],
  message: ClientMessageInput | null | undefined
): Promise<MailResult> {
  if (!message) return { emailed: false, emailProblems: [] };
  const mine = await claimEmail(requestIds);
  if (!mine.length)
    return { emailed: false, emailProblems: [], emailedBefore: true };
  let sent = false;
  try {
    const { ClientMessagesService } = await import('../client-messages');
    const r = await ClientMessagesService.send(claimId, actor, message, {
      // Once per round; the next round may say the same.
      ownRepeatCheck: true,
    });
    sent = r.sent;
    return {
      emailed: r.sent,
      emailProblems: r.sent || r.repeated ? [] : r.problems,
    };
  } finally {
    if (!sent) await forgetEmail(mine);
  }
}

/**
 * The one way to change the dates of a request that was asked already: the
 * request card and the date in the drafted e-mail both come here.
 */
export async function changeDates(
  tx: any,
  id: string,
  dates: { dueDate?: string | null; officeDeadline?: string | null },
  reason: string,
  actor: StaffActor
): Promise<void> {
  const before = await lockRequest(tx, id);
  if (!isActive(before.state))
    throw new ClientRequestError(
      'This request is settled already',
      409,
      'wrong_state'
    );
  // Only what is really different counts as moved.
  const changed = Object.fromEntries(
    Object.entries(dates).filter(
      ([key, value]) => before[key as keyof typeof dates] !== value
    )
  ) as typeof dates;
  // An earlier office deadline alone is always taken: the client keeps the
  // date they were told until staff set another.
  const r = await patchRequest(tx, id, dates);
  // Against the deadline that counts after the change, of any letter.
  if (changed.dueDate !== undefined)
    checkClientDate(
      changed.dueDate,
      (await latestClientDates(tx, [r])).get(id) ?? null,
      todayBerlin()
    );
  await addEvent(
    tx,
    r,
    'dates_changed',
    { actorId: actor.id },
    reason,
    changed
  );
  await audit(tx, actor, 'client_request_dates_changed', r, dates);
  await requestDatesChanged(tx, before, r, { actorId: actor.id, reason });
  await StaffTaskSources.requestsChanged(
    tx,
    r.claimId,
    { actorId: actor.id, reason },
    // The look at it is never due after the office's date.
    r.officeDeadline !== before.officeDeadline ? { movedDate: r.id } : {}
  );
}

export interface MailResult {
  emailed: boolean;
  emailProblems: string[];
  /** The client has an e-mail about this round already; no second one. */
  emailedBefore?: boolean;
}

export interface AskInput {
  items: {
    title?: string | null;
    text: string;
    accepts: RequestAccepts;
    documentRole?: string | null;
    part?: string | null;
  }[];
  dueDate?: string | null;
  officeDeadline?: string | null;
  letterId?: string | null;
  /** The action on that letter, when it is not plain from the answer. */
  letterAction?: LetterActionKind | null;
  formDocumentId?: string | null;
  message?: ClientMessageInput | null;
}

export class StaffRequests {
  static async list(claimId: string): Promise<{
    applicable: boolean;
    requests: RequestView[];
    versions: (EarlierVersion & { documentLabel: string })[];
    documentRoles: { role: string; label: string }[];
  }> {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim) throw new ClientRequestError('Claim not found', 404);
    if (resolveCaseType(claim) !== 'drv_refund')
      return {
        applicable: false,
        requests: [],
        versions: [],
        documentRoles: [],
      };
    const survivor = isSurvivorClaim(claim);
    const label = (role: string | null) =>
      isReplaceableRole(role, survivor) ? DOCUMENT_ROLE_LABELS[role] : null;
    const stored: ClientRequestRow[] | null = await whenTableExists(
      () =>
        db
          .select()
          .from(clientRequests)
          .where(eq(clientRequests.claimId, claimId))
          .orderBy(desc(clientRequests.createdAt)),
      null
    );
    // Before the migration there is only the task itself to show.
    const rows =
      stored ?? (await requestsBeforeMigration({ claimIds: [claimId] }));
    const versions = (await earlierVersions(claimId)).map((v) => ({
      ...v,
      documentLabel: label(v.documentRole) ?? v.documentRole,
    }));
    const documentRoles = replaceableRolesFor(survivor).map((role) => ({
      role,
      label: DOCUMENT_ROLE_LABELS[role],
    }));
    if (!rows.length)
      return { applicable: true, requests: [], versions, documentRoles };
    const ids = rows.map((r) => r.id);
    const [events, files, forms, closers] = await Promise.all([
      !stored
        ? []
        : db
            .select({ e: clientRequestEvents, email: users.email })
            .from(clientRequestEvents)
            .leftJoin(users, eq(users.id, clientRequestEvents.actorId))
            .where(inArray(clientRequestEvents.requestId, ids))
            .orderBy(asc(clientRequestEvents.createdAt)),
      db
        .select({ d: clientTaskDocumentColumns, document: documents })
        .from(clientTaskDocuments)
        .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
        .where(inArray(clientTaskDocuments.customerTaskId, ids))
        .orderBy(asc(clientTaskDocuments.createdAt)),
      !stored
        ? []
        : db
            .select({ id: documents.id, fileName: documents.fileName })
            .from(documents)
            .innerJoin(
              clientRequests,
              eq(clientRequests.formDocumentId, documents.id)
            )
            .where(eq(clientRequests.claimId, claimId)),
      !stored
        ? []
        : db
            .select({ id: users.id, email: users.email })
            .from(users)
            .innerJoin(clientRequests, eq(clientRequests.closedBy, users.id))
            .where(eq(clientRequests.claimId, claimId)),
    ]);
    const today = todayBerlin();
    const deadlines = await officeDeadlinesOf(db, rows);
    const requests = rows.map(
      (r): RequestView => ({
        id: r.id,
        kind: r.kind,
        kindLabel: REQUEST_KIND_LABELS[r.kind] ?? r.kind,
        title: r.title,
        text: r.text,
        accepts: r.accepts,
        documentRole: r.documentRole,
        documentLabel: label(r.documentRole),
        part: r.part,
        dueDate: r.dueDate,
        officeDeadline: deadlines.get(r.id) ?? null,
        firstOfficeDeadline: r.officeDeadline,
        expectedDate: r.expectedDate,
        lateForOffice: lateForOffice({
          officeDeadline: deadlines.get(r.id) ?? null,
          expectedDate: r.expectedDate,
        }),
        clientDateTooLate: clientDateTooLate({
          ...r,
          officeDeadline: deadlines.get(r.id) ?? null,
        }),
        remindersPaused: remindersPaused(r, today),
        helpAskedAt: r.helpAskedAt?.toISOString() ?? null,
        state: r.state,
        round: r.round,
        reopenReason: r.reopenReason,
        letterId: r.letterId,
        formFileName:
          forms.find((f: { id: string }) => f.id === r.formDocumentId)
            ?.fileName ?? null,
        createdAt: r.createdAt.toISOString(),
        receivedAt: r.receivedAt?.toISOString() ?? null,
        closedAt: r.closedAt?.toISOString() ?? null,
        closedBy:
          closers.find((u: { id: string }) => u.id === r.closedBy)?.email ??
          null,
        closeReason: r.closeReason,
        importNote: r.importNote,
        files: files
          .filter((f: (typeof files)[number]) => f.d.customerTaskId === r.id)
          .map((f: (typeof files)[number]) => ({
            documentId: f.document.id,
            fileName: f.document.fileName,
            fileType: f.document.fileType,
            round: f.d.round,
            at: f.d.createdAt?.toISOString() ?? null,
            removed: f.d.removed,
          })),
        history: events
          .filter((x: (typeof events)[number]) => x.e.requestId === r.id)
          .map(({ e, email }: (typeof events)[number]) => ({
            action: e.action,
            round: e.round,
            by: e.byClient ? null : email,
            byClient: e.byClient,
            text: e.text,
            details: e.details,
            at: e.createdAt.toISOString(),
          })),
      })
    );
    return { applicable: true, requests, versions, documentRoles };
  }

  /** A blank form for the client; attach its id to the request. */
  static async uploadForm(
    claimId: string,
    file: File,
    actor: StaffActor
  ): Promise<{ documentId: string; fileName: string }> {
    await goingOn(claimId);
    if (file.size > FORM_MAX_BYTES)
      throw new ClientRequestError('The file is larger than 10 MB');
    if (!FORM_TYPES.includes(file.type))
      throw new ClientRequestError('Allowed: PDF, JPG, PNG');
    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `claims/${claimId}/request-forms/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, Buffer.from(await file.arrayBuffer()), file.type);
    const claim = await claimOf(claimId);
    const [doc] = await db
      .insert(documents)
      .values({
        userId: claim.userId,
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
        s3Key,
        documentType: 'request_form',
        status: 'completed',
      })
      .returning({ id: documents.id });
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'client_request_form_uploaded',
      resource: 'claim',
      resourceId: claimId,
      details: { documentId: doc.id },
    });
    return { documentId: doc.id, fileName: file.name };
  }

  /**
   * Information or documents, without a contact with the office or a letter
   * behind it if there is none. One request per item, each settled on its
   * own; the e-mail, if any, is one. What the client has in front of them
   * already is not asked a second time (a repeated call, two of the staff).
   */
  static async ask(
    claimId: string,
    input: AskInput,
    actor: StaffActor
  ): Promise<{ requestIds: string[] } & MailResult> {
    const claim = await goingOn(claimId);
    const survivor = isSurvivorClaim(claim);
    const dueDate = realDate(input.dueDate, 'Date for the client');
    const officeDeadline = realDate(input.officeDeadline, 'Office deadline');
    checkClientDate(dueDate, officeDeadline, todayBerlin());
    for (const i of input.items)
      if (i.documentRole && !isReplaceableRole(i.documentRole, survivor))
        throw new ClientRequestError('Unknown document type');
    if (input.letterId) {
      const [letter] = await db
        .select({ claimId: lawFirmLetters.claimId })
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, input.letterId))
        .limit(1);
      if (letter?.claimId !== claimId)
        throw new ClientRequestError('The letter belongs to another claim');
    }
    if (input.formDocumentId) {
      // Only a file uploaded as a form for this client: the scan of a
      // letter or an internal document must not reach the account.
      const [form] = await db
        .select({
          userId: documents.userId,
          documentType: documents.documentType,
          s3Key: documents.s3Key,
        })
        .from(documents)
        .where(eq(documents.id, input.formDocumentId))
        .limit(1);
      if (
        form?.userId !== claim.userId ||
        form.documentType !== 'request_form' ||
        !form.s3Key.startsWith(`claims/${claimId}/`)
      )
        throw new ClientRequestError('Upload the form here first');
    }
    await checkDates(claimId, input.message);
    const requestIds = await db.transaction(async (tx: any) => {
      const ids: string[] = [];
      await lockClaim(tx, claimId);
      const open = (await activeRequests(claimId, tx)).filter(
        (r) => r.kind === 'evidence' && r.state === 'open'
      );
      for (const i of input.items) {
        const same = open.find(
          (r) =>
            r.text === i.text.trim() &&
            r.accepts === i.accepts &&
            r.documentRole === (i.documentRole ?? null) &&
            r.part === (i.part?.trim() || null) &&
            r.dueDate === dueDate &&
            r.officeDeadline === officeDeadline &&
            r.letterId === (input.letterId ?? null) &&
            // The same form again is a second upload of it.
            !r.formDocumentId === !input.formDocumentId
        );
        if (same) {
          ids.push(same.id);
          continue;
        }
        const { request } = await openRequest(
          tx,
          {
            claimId,
            kind: 'evidence',
            title:
              i.title?.trim() ||
              (isReplaceableRole(i.documentRole, survivor)
                ? DOCUMENT_ROLE_LABELS[i.documentRole]
                : null),
            text: i.text,
            accepts: i.accepts,
            documentRole: i.documentRole ?? null,
            part: i.part ?? null,
            dueDate,
            officeDeadline,
            letterId: input.letterId ?? null,
            formDocumentId: input.formDocumentId ?? null,
          },
          { actorId: actor.id }
        );
        ids.push(request.id);
        await audit(tx, actor, 'client_request_opened', request, {
          kind: request.kind,
          dueDate,
          officeDeadline,
        });
      }
      if (input.letterId)
        await actionsForRequests(
          tx,
          input.letterId,
          ids,
          input.letterAction ?? null,
          actor.id
        );
      return ids;
    });
    return {
      requestIds,
      ...(await send(claimId, actor, requestIds, input.message)),
    };
  }

  /**
   * What came back is fine. `makeCurrent`: files of this round become the
   * claim's document (for a request about a part of it, or one asked
   * outside the check); without it they stay with the request.
   */
  static async accept(
    id: string,
    input: { note?: string | null; makeCurrent?: boolean },
    actor: StaffActor
  ): Promise<void> {
    const before = await requestOf(id);
    notByHand(before);
    if (before.accepts === 'children') throw onItsCard();
    const claim = await claimOf(before.claimId);
    const role = before.documentRole;
    if (input.makeCurrent) {
      if (!isReplaceableRole(role, isSurvivorClaim(claim)))
        throw new ClientRequestError(
          'This request is not about a document of the claim'
        );
      if (claim.lawFirmSubmittedAt)
        throw new ClientRequestError(
          'The firm already sent this case: its documents cannot change',
          409,
          'filed'
        );
    }
    const { CorrectionHoldsService } = await import('../correction-holds');
    const { replaced, held } = await db.transaction(async (tx: any) => {
      let held: ClaimRow | null = null;
      const r = await acceptRequest(
        tx,
        id,
        { actorId: actor.id },
        input.note?.trim() || null
      );
      let replaced = false;
      if (input.makeCurrent && role) {
        const files: { id: string }[] = await tx
          .select({ id: clientTaskDocuments.documentId })
          .from(clientTaskDocuments)
          .where(
            and(
              eq(clientTaskDocuments.customerTaskId, id),
              eq(clientTaskDocuments.round, r.round),
              isNull(clientTaskDocuments.removedAt)
            )
          )
          .orderBy(asc(clientTaskDocuments.createdAt));
        const all = files.map((f) => f.id);
        // The firm must not post the pack it has with the old file.
        if (all.length)
          held = await CorrectionHoldsService.holdForNewPack(
            tx,
            claim.id,
            `${DOCUMENT_ROLE_LABELS[role as keyof typeof DOCUMENT_ROLE_LABELS]} replaced by ATLAES`,
            actor.id
          );
        for (const documentId of all)
          await putCurrentDocument(tx, {
            claimId: r.claimId,
            role,
            documentId,
            by: actor.id,
            reason: r.reopenReason ?? r.text,
            requestId: r.id,
            keep: all,
          });
        replaced = all.length > 0;
        if (replaced) {
          await markOrderPaperStep(tx, claim, role);
          await syncUploadTask(tx, claim.id, {
            actorId: actor.id,
            reason: 'Replaced by ATLAES',
          });
          await filesChanged(tx, claim.id, {
            actorId: actor.id,
            reason: 'A file of a request was accepted',
          });
        }
      }
      await audit(tx, actor, 'client_request_accepted', r, { replaced });
      await checkHistory(
        tx,
        claim,
        r,
        'review_correction_accepted',
        r.closeReason
      );
      return { replaced, held };
    });
    if (replaced) {
      const { LawFirmService } = await import('../law-firm');
      await LawFirmService.resetSubmissionPack(
        claim.id,
        actor.id,
        `${DOCUMENT_ROLE_LABELS[role as keyof typeof DOCUMENT_ROLE_LABELS]} replaced by ATLAES`
      );
      if (held) await LawFirmService.notifyOpsOfCaseUpdate(held, 'stopped');
      await startCheckIfComplete(claim.id, 'admin', actor.id);
    }
  }

  /**
   * One file sent by mistake: out of its round, and out of the claim's
   * documents if it is there. It stays with the request to look at. The
   * last file of a round cannot go: that is asking again.
   */
  static async removeFile(
    id: string,
    documentId: string,
    input: { reason: string },
    actor: StaffActor
  ): Promise<void> {
    const claim = await claimOf((await requestOf(id)).claimId);
    const { CorrectionHoldsService } = await import('../correction-holds');
    const { wasCurrent, held } = await db.transaction(async (tx: any) => {
      let held: ClaimRow | null = null;
      const r = await lockRequest(tx, id);
      const files: { documentId: string; fileName: string }[] = await tx
        .select({
          documentId: clientTaskDocuments.documentId,
          fileName: documents.fileName,
        })
        .from(clientTaskDocuments)
        .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
        .where(
          and(
            eq(clientTaskDocuments.customerTaskId, id),
            eq(clientTaskDocuments.round, r.round),
            isNull(clientTaskDocuments.removedAt)
          )
        );
      const file = files.find((f) => f.documentId === documentId);
      if (!file || (r.state !== 'received' && r.state !== 'accepted'))
        throw new ClientRequestError('File not found', 404);
      if (files.length === 1)
        throw new ClientRequestError(
          'This is the only file. Ask the client again instead.',
          409,
          'only_file'
        );
      const [current] = await tx
        .select({ role: claimDocuments.documentRole })
        .from(claimDocuments)
        .where(
          and(
            eq(claimDocuments.claimId, r.claimId),
            eq(claimDocuments.documentId, documentId)
          )
        )
        .limit(1);
      if (current) {
        const [now] = await tx
          .select({ filed: claimsTable.lawFirmSubmittedAt })
          .from(claimsTable)
          .where(eq(claimsTable.id, r.claimId));
        if (now.filed)
          throw new ClientRequestError(
            'The firm already sent this case: its documents cannot change',
            409,
            'filed'
          );
        held = await CorrectionHoldsService.holdForNewPack(
          tx,
          r.claimId,
          TAKEN_OUT,
          actor.id
        );
        await makeEarlier(tx, {
          claimId: r.claimId,
          documentId,
          by: actor.id,
          reason: input.reason,
          requestId: r.id,
        });
        await syncUploadTask(tx, r.claimId, {
          actorId: actor.id,
          reason: 'Taken out by ATLAES',
        });
        await filesChanged(tx, r.claimId, {
          actorId: actor.id,
          reason: input.reason,
        });
      }
      await tx
        .update(clientTaskDocuments)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(clientTaskDocuments.customerTaskId, id),
            eq(clientTaskDocuments.documentId, documentId)
          )
        );
      await addEvent(
        tx,
        r,
        'file_removed',
        { actorId: actor.id },
        input.reason,
        { documentId, fileName: file.fileName }
      );
      await audit(tx, actor, 'client_request_file_removed', r, {
        documentId,
        reason: input.reason,
        wasCurrent: !!current,
      });
      return { wasCurrent: !!current, held };
    });
    if (wasCurrent) {
      const { LawFirmService } = await import('../law-firm');
      await LawFirmService.resetSubmissionPack(claim.id, actor.id, TAKEN_OUT);
      if (held) await LawFirmService.notifyOpsOfCaseUpdate(held, 'stopped');
    }
  }

  static async close(
    id: string,
    input: { reason: string },
    actor: StaffActor
  ): Promise<void> {
    const before = await requestOf(id);
    notByHand(before);
    const claim = await claimOf(before.claimId);
    await db.transaction(async (tx: any) => {
      const r = await closeRequest(tx, id, { actorId: actor.id }, input.reason);
      await audit(tx, actor, 'client_request_closed', r, {
        reason: input.reason,
      });
      if (r.accepts === 'children')
        for (const parent of await closeParentRequests(
          tx,
          id,
          actor.id,
          `The questionnaire was closed: ${input.reason}`
        ))
          await audit(tx, actor, 'client_request_closed', parent, {
            reason: input.reason,
            withRequestId: id,
          });
      if (r.accepts === 'signature') {
        const { syncSignatureTask } =
          await import('../identity-signature-task');
        await syncSignatureTask(tx, r.claimId, actor.id);
      }
      await checkHistory(
        tx,
        claim,
        r,
        'review_correction_closed',
        input.reason
      );
    });
  }

  /**
   * Back to the client: only this request, or only a part of its document.
   * A correction goes through the ATLAES check, which takes the case back
   * from the firm and sends its e-mail.
   */
  static async reopen(
    id: string,
    input: {
      reason: string;
      part?: string | null;
      accepts?: RequestAccepts;
      dueDate?: string | null;
      officeDeadline?: string | null;
      message?: ClientMessageInput | null;
    },
    actor: StaffActor
  ): Promise<MailResult> {
    const request = await requestOf(id);
    notByHand(request);
    if (request.state === 'open') throw alreadyOpen();
    if (request.accepts === 'signature')
      throw new ClientRequestError(
        'Ask for a signature under “Sign again”: it is always for the documents as they are now.',
        409,
        'sign_again'
      );
    if (request.accepts === 'children') throw onItsCard();
    await goingOn(request.claimId);
    const dueDate = realDate(input.dueDate, 'Date for the client');
    if (request.kind === 'correction') {
      const { ClaimReviewService } = await import('../claim-review');
      try {
        const { emailed } = await ClaimReviewService.reopenCorrection(
          request,
          actor.id,
          { ...input, dueDate }
        );
        return { emailed, emailProblems: [] };
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message.startsWith('Invalid review: '))
          throw new ClientRequestError(
            message.replace('Invalid review: ', ''),
            409
          );
        throw error;
      }
    }
    const officeDeadline =
      input.officeDeadline === undefined
        ? undefined
        : realDate(input.officeDeadline, 'Office deadline');
    checkClientDate(dueDate, null, todayBerlin());
    await checkDates(request.claimId, input.message);
    await db.transaction(async (tx: any) => {
      const r = await reopenRequest(
        tx,
        id,
        { actorId: actor.id },
        {
          reason: input.reason,
          part: input.part,
          accepts: input.accepts,
          dueDate,
          officeDeadline,
        }
      );
      checkClientDate(
        dueDate,
        (await latestClientDates(tx, [r])).get(id) ?? null,
        todayBerlin()
      );
      await audit(tx, actor, 'client_request_reopened', r, {
        reason: input.reason,
      });
    });
    return send(request.claimId, actor, [id], input.message);
  }

  /**
   * The usual date for the client of a request made today. Null: it would
   * be today or earlier, so staff look at it before anything is sent.
   */
  static async suggestedDate(
    claimId: string,
    officeDeadline: string | null
  ): Promise<{ suggestedDate: string | null; staffFirst: boolean }> {
    await claimOf(claimId);
    const today = todayBerlin();
    const date = defaultClientDate(
      today,
      realDate(officeDeadline, 'Office deadline'),
      await OpsSettingsService.dueDateReminders(db)
    );
    const staffFirst = needsStaffFirst(date, today);
    return { suggestedDate: staffFirst ? null : date, staffFirst };
  }

  /** Move the client's date, or correct the office's. */
  static async setDates(
    id: string,
    input: {
      dueDate?: string | null;
      officeDeadline?: string | null;
      reason: string;
    },
    actor: StaffActor
  ): Promise<void> {
    const dates = {
      ...(input.dueDate !== undefined
        ? { dueDate: realDate(input.dueDate, 'Date for the client') }
        : {}),
      ...(input.officeDeadline !== undefined
        ? {
            officeDeadline: realDate(input.officeDeadline, 'Office deadline'),
          }
        : {}),
    };
    await db.transaction((tx: any) =>
      changeDates(tx, id, dates, input.reason, actor)
    );
  }

  /**
   * "I need help" was answered, or the day the client named was looked at.
   * Without the client's date the request counts from its own date again.
   */
  static async settle(
    id: string,
    input: { what: 'help' | 'more_time'; note: string },
    actor: StaffActor
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      const before = await lockRequest(tx, id);
      const help = input.what === 'help';
      if (help ? !before.helpAskedAt : !before.expectedDate)
        throw new ClientRequestError(
          'This is settled already',
          409,
          'wrong_state'
        );
      const r = await patchRequest(
        tx,
        id,
        help ? { helpAskedAt: null } : { expectedDate: null }
      );
      await addEvent(
        tx,
        r,
        help ? 'help_done' : 'more_time_done',
        { actorId: actor.id },
        input.note
      );
      await audit(tx, actor, 'client_request_settled', r, { what: input.what });
      await StaffTaskSources.requestsChanged(tx, r.claimId, {
        actorId: actor.id,
        reason: input.note,
      });
    });
  }
}
