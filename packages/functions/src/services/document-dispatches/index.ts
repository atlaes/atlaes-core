/**
 * "Forwarded to the pension office" (handover v1.2 ch. 05, "Forwarding to
 * DRV"): staff submitted documents themselves, in the portal or by post, and
 * record it here with the proof and exactly what was sent. The platform
 * sends nothing, neither to the office nor to the law firm.
 *
 * One dispatch is one record, one `documents_forwarded` contact and one E3
 * draft, saved together or not at all. The draft goes to whoever writes to
 * the client and is sent by a person. Only what was sent gets the date;
 * other requests, deadlines and the dates of the case stay as they are.
 */

import { createHash, randomUUID } from 'crypto';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { getPresignedUrl, uploadFile } from '../../utils/s3';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import {
  clientContactLog,
  clientTaskDocuments,
  clientUpdateTasks,
  type NextOfficeAction,
} from '../../drizzle/schema/client-updates';
import {
  documentDispatches,
  documentDispatchFiles,
  documentDispatchItems,
  type DispatchUndo,
  type DocumentDispatchRow,
} from '../../drizzle/schema/document-dispatches';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { LETTER_TYPE_LABELS } from '../law-firm-letters/extract';
import { withClarifications } from '../clarifications/forwarding';
import { ClientFilesService } from '../client-files';
import {
  acceptRequest,
  addEvent,
  lockClaim,
  lockRequest,
} from '../client-requests/store';
import { ClientUpdatesService } from '../client-updates';
import {
  claimCase,
  heldByWithdrawal,
  noNextUpdate,
} from '../client-updates/case-columns';
import {
  NO_NEXT_UPDATE,
  SENT_FROM_FILE,
} from '../client-updates/emails/forwarded';
import {
  CORRESPONDENCE_ALLOWED_TYPES,
  CORRESPONDENCE_MAX_BYTES,
} from '../law-firm';
import { syncCallTasks } from '../office-calls/link';
import { isIsoDate, todayBerlin } from '../payout-flow/deadlines';
import { StaffRolesService } from '../staff-roles';
import {
  accessCodeDayProblem,
  allFromClient,
  CHANNEL_LABELS,
  contactChannelOf,
  documentsPhrase,
  labelProblem,
  ROLE_WORDS,
  type DispatchChannel,
  type FilePurpose,
  type ItemSource,
} from './rules';
import {
  ANSWERS_LABEL,
  fileLabels,
  offerOf,
  versionAccepted,
} from '../child-raising/forwarding';
import { reopenWork, SETTLED_NOTE, uncheckedOf, type Reopened } from './undo';

export class DispatchError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
    readonly code?: string
  ) {
    super(message);
    this.name = 'DispatchError';
  }
}

export interface DispatchActor {
  id: string;
  email: string;
}

export interface DispatchInput {
  /** Made once per form, so that a repeated call is the same dispatch. */
  key: string;
  forwardedOn: string;
  channel: DispatchChannel;
  pensionOffice: string;
  officeReference: string | null;
  letterId: string | null;
  /** Who sent it. */
  submittedBy: string;
  notes: string | null;
  items: { source: ItemSource; id: string; label: string }[];
  /** Uploaded here with the purpose "proof" (documents.id). */
  proofIds: string[];
  /** The open action "send the requested information" this settles. */
  officeActionId: string | null;
  /** Never the reply deadline: see the column. */
  accessCodeExpiresOn: string | null;
  /** Something of it went out before, and was sent once more. */
  sentAgain: boolean;
}

/** What can be chosen, where it comes from and when it was sent. */
export interface DispatchCandidate {
  source: ItemSource;
  id: string;
  documentId: string | null;
  requestId: string | null;
  /** The request it answers, for staff. */
  requestText: string | null;
  fileName: string | null;
  fileType: string | null;
  answer: string | null;
  /** For the client. Empty when nothing says what it is: staff name it. */
  label: string;
  /** Of a child-raising form or its answers. */
  version: number | null;
  receivedOn: string | null;
  sentOn: string[];
}

export interface DispatchView {
  /** Until when the office's portal access code works. */
  accessCodeExpiresOn: string | null;
  /** The reply deadline of the step with the office that it closed. */
  replyDue: string | null;
  id: string;
  forwardedOn: string;
  channelLabel: string;
  pensionOffice: string;
  officeReference: string | null;
  submittedBy: string;
  notes: string | null;
  recordedAt: string;
  recordedBy: string | null;
  items: {
    source: ItemSource;
    label: string;
    fileName: string | null;
    documentId: string | null;
    fileType: string | null;
    answer: string | null;
    version: number | null;
    requestId: string | null;
  }[];
  proofs: { documentId: string; fileName: string; fileType: string }[];
  /** Its e-mail to the client: open, sending, sent, cancelled, superseded. */
  draftStatus: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

type ClaimRow = typeof claimsTable.$inferSelect;

async function gprClaim(claimId: string): Promise<ClaimRow> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new DispatchError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw new DispatchError('This is for GPR claims only', 409, 'not_gpr');
  return claim;
}

async function runningClaim(claimId: string): Promise<ClaimRow> {
  const claim = await gprClaim(claimId);
  if ((claim.status ?? 'draft') === 'draft')
    throw new DispatchError('The claim is not submitted yet', 409, 'draft');
  return claim;
}

/** A name for the e-mail to start from; staff edit it. */
const words = (value: string | null | undefined): string =>
  (value ?? '')
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

const keyOf = (i: { source: ItemSource; id: string }) => `${i.source}:${i.id}`;
const docKey = (documentId: string) => `doc:${documentId}`;

/** What went out before, by document or by answer → the days. */
async function sentBefore(
  exec: any,
  claimId: string
): Promise<Map<string, string[]>> {
  const rows = await exec
    .select({ item: documentDispatchItems, on: documentDispatches.forwardedOn })
    .from(documentDispatchItems)
    .innerJoin(
      documentDispatches,
      eq(documentDispatches.id, documentDispatchItems.dispatchId)
    )
    .where(
      and(
        eq(documentDispatches.claimId, claimId),
        isNull(documentDispatches.voidedAt)
      )
    )
    .orderBy(asc(documentDispatches.forwardedOn));
  const out = new Map<string, string[]>();
  for (const { item, on } of rows) {
    const key = item.documentId
      ? docKey(item.documentId)
      : keyOf({ source: item.source, id: item.sourceId });
    out.set(key, [...new Set([...(out.get(key) ?? []), on])]);
  }
  return out;
}

/**
 * Files saved in one step have the same time. Then the forms come before the
 * certificates, in the order of their numbers and children: the client's
 * e-mail names the documents in the order of this list.
 */
const inSendingOrder =
  (labels: Map<string, { label: string; version: number | null }>) =>
  (a: any, b: any): number => {
    const key = ({ row, doc }: any) => {
      const l = labels.get(doc.id);
      return {
        l,
        at: row.createdAt?.getTime() ?? 0,
        name: doc.fileName,
        id: row.id,
      };
    };
    const [x, y] = [key(a), key(b)];
    const text = (s: string, t: string) => (s < t ? -1 : s > t ? 1 : 0);
    return (
      x.at - y.at ||
      Number(x.l?.version == null) - Number(y.l?.version == null) ||
      text(x.l?.label ?? '', y.l?.label ?? '') ||
      text(x.name, y.name) ||
      text(x.id, y.id)
    );
  };

/** Everything of the claim that can have been sent, newest files last. */
async function candidatesOf(
  exec: any,
  claimId: string
): Promise<DispatchCandidate[]> {
  const [{ clientId }] = await exec
    .select({ clientId: claimsTable.userId })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const requests: ClientRequestRow[] = await exec
    .select()
    .from(clientRequests)
    .where(
      and(
        eq(clientRequests.claimId, claimId),
        // Corrections of the ATLAES check are not the office's; the
        // corrected file is a document of the claim.
        ne(clientRequests.kind, 'correction')
      )
    );
  const byId = new Map(requests.map((r) => [r.id, r]));
  const ids = [...byId.keys()];
  const files = ids.length
    ? await exec
        .select({ row: clientTaskDocuments, doc: documents })
        .from(clientTaskDocuments)
        .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
        .where(
          and(
            inArray(clientTaskDocuments.customerTaskId, ids),
            isNull(clientTaskDocuments.removedAt)
          )
        )
        .orderBy(asc(clientTaskDocuments.createdAt))
    : [];
  const answers = ids.length
    ? await exec
        .select()
        .from(clientRequestEvents)
        .where(
          and(
            inArray(clientRequestEvents.requestId, ids),
            eq(clientRequestEvents.action, 'answered')
          )
        )
        .orderBy(
          asc(clientRequestEvents.createdAt),
          asc(clientRequestEvents.id)
        )
    : [];
  const current = await exec
    .select({ row: claimDocuments, doc: documents })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(eq(claimDocuments.claimId, claimId))
    .orderBy(asc(documents.createdAt), asc(documents.id));
  const sent = await sentBefore(exec, claimId);
  const labels = await fileLabels(
    exec,
    files
      .filter(
        (f: any) => byId.get(f.row.customerTaskId)!.accepts === 'children'
      )
      .map((f: any) => f.doc.id)
  );
  const offer = await offerOf(exec, requests, answers);
  const ready = files
    .filter((f: any) => offer.mayForwardFile(byId.get(f.row.customerTaskId)!))
    .sort(inSendingOrder(labels));

  const fromClient: DispatchCandidate[] = ready.map(({ row, doc }: any) => {
    const request = byId.get(row.customerTaskId)!;
    return {
      source: 'client_file' as const,
      id: row.id,
      documentId: doc.id,
      requestId: request.id,
      requestText: request.text,
      fileName: doc.fileName,
      fileType: doc.fileType,
      answer: null,
      label:
        labels.get(doc.id)?.label ||
        ROLE_WORDS[request.documentRole ?? ''] ||
        words(request.title),
      version: labels.get(doc.id)?.version ?? null,
      receivedOn: row.createdAt ? todayBerlin(row.createdAt) : null,
      sentOn: sent.get(docKey(doc.id)) ?? [],
    };
  });
  const known = new Set(fromClient.map((f) => f.documentId));
  const all = [
    ...fromClient,
    ...offer.answersToForward(answers).map((e): DispatchCandidate => {
      const request = byId.get(e.requestId)!;
      return {
        source: 'answer',
        id: e.id,
        documentId: null,
        requestId: request.id,
        requestText: request.text,
        fileName: null,
        fileType: null,
        answer: e.text,
        label:
          request.accepts === 'children'
            ? ANSWERS_LABEL
            : words(request.title) || 'your written answer',
        version: request.accepts === 'children' ? versionAccepted(e) : null,
        receivedOn: todayBerlin(e.createdAt),
        sentOn: sent.get(keyOf({ source: 'answer', id: e.id })) ?? [],
      };
    }),
    ...current
      .filter(({ doc }: any) => !known.has(doc.id))
      .map(
        ({ row, doc }: any): DispatchCandidate => ({
          source: 'claim_document',
          id: doc.id,
          documentId: doc.id,
          requestId: null,
          requestText: null,
          fileName: doc.fileName,
          fileType: doc.fileType,
          answer: null,
          label: ROLE_WORDS[row.documentRole] ?? '',
          version: null,
          // Forms made here belong to the client too, but have no such role.
          receivedOn:
            ROLE_WORDS[row.documentRole] && doc.userId === clientId
              ? todayBerlin(doc.createdAt)
              : null,
          sentOn: sent.get(docKey(doc.id)) ?? [],
        })
      ),
  ];
  return withClarifications(
    exec,
    claimId,
    all,
    (c) => sent.get(c.documentId ? docKey(c.documentId) : keyOf(c)) ?? []
  );
}

/** Nothing can have gone to the office for this claim before this day. */
export function firstDayOf(
  claim: Pick<ClaimRow, 'submittedAt' | 'createdAt'>,
  filedOn: string | null
): string {
  const submitted = claim.submittedAt ?? claim.createdAt;
  const days = [filedOn, submitted && todayBerlin(submitted)].filter(
    (d): d is string => !!d
  );
  return days.sort()[0] ?? todayBerlin();
}

const letterDay = (l: { receivedDate: string | null; createdAt: Date }) =>
  l.receivedDate ?? todayBerlin(l.createdAt);

/** Any real day: one that has passed is a warning on the screen only. */
function checkAccessCodeDay(day: string | null): void {
  if (day !== null && !isIsoDate(day))
    throw new DispatchError('Enter the day the access code expires as a date');
  const problem = day && accessCodeDayProblem(day, todayBerlin());
  if (problem) throw new DispatchError(problem);
}

const openResponse = (action: unknown): NextOfficeAction | null => {
  const a = action as NextOfficeAction | null;
  return a?.type === 'send_response' && a.status !== 'done' ? a : null;
};

export class DocumentDispatchesService {
  static async list(claimId: string): Promise<{
    applicable: boolean;
    dispatches: DispatchView[];
    candidates: DispatchCandidate[];
    pensionOffice: string | null;
    /** The open "send the requested information" of the case. */
    officeAction: { id: string; label: string; dueDate: string } | null;
    people: { id: string; name: string }[];
    /** The letters of the office on this claim, newest first. */
    letters: { id: string; label: string; receivedOn: string }[];
    /** No dispatch can be older. */
    firstDay: string | null;
  }> {
    const none = {
      applicable: false,
      dispatches: [],
      candidates: [],
      pensionOffice: null,
      officeAction: null,
      people: [],
      letters: [],
      firstDay: null,
    };
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim) throw new DispatchError('Claim not found', 404);
    if (resolveCaseType(claim) !== 'drv_refund' || claim.status === 'draft')
      return none;
    // In the minutes between a deploy and its migration: not there yet.
    return whenTableExists(async () => {
      const [row, rows, candidates, staff, letters] = await Promise.all([
        ClientUpdatesService.getCase(claimId),
        db
          .select({
            d: documentDispatches,
            draft: clientUpdateTasks.status,
            by: users.email,
          })
          .from(documentDispatches)
          .leftJoin(
            clientUpdateTasks,
            eq(clientUpdateTasks.id, documentDispatches.draftTaskId)
          )
          .leftJoin(users, eq(users.id, documentDispatches.recordedBy))
          .where(eq(documentDispatches.claimId, claimId))
          .orderBy(
            desc(documentDispatches.forwardedOn),
            desc(documentDispatches.createdAt)
          ),
        candidatesOf(db, claimId),
        StaffRolesService.list(),
        db
          .select()
          .from(lawFirmLetters)
          .where(eq(lawFirmLetters.claimId, claimId))
          .orderBy(desc(lawFirmLetters.createdAt)),
      ]);
      const ids = rows.map((r: any) => r.d.id as string);
      const [items, proofs] = ids.length
        ? await Promise.all([
            db
              .select({ i: documentDispatchItems, type: documents.fileType })
              .from(documentDispatchItems)
              .leftJoin(
                documents,
                eq(documents.id, documentDispatchItems.documentId)
              )
              .where(inArray(documentDispatchItems.dispatchId, ids))
              .orderBy(asc(documentDispatchItems.position)),
            db
              .select({
                dispatchId: documentDispatchFiles.dispatchId,
                documentId: documents.id,
                fileName: documents.fileName,
                fileType: documents.fileType,
              })
              .from(documentDispatchFiles)
              .innerJoin(
                documents,
                eq(documents.id, documentDispatchFiles.documentId)
              )
              .where(
                and(
                  inArray(documentDispatchFiles.dispatchId, ids),
                  eq(documentDispatchFiles.purpose, 'proof')
                )
              ),
          ])
        : [[], []];
      const action = openResponse(row?.nextOfficeAction);
      return {
        applicable: true as boolean,
        dispatches: rows.map(
          ({ d, draft, by }: any): DispatchView => ({
            id: d.id,
            forwardedOn: d.forwardedOn,
            channelLabel:
              CHANNEL_LABELS[d.channel as DispatchChannel] ?? d.channel,
            pensionOffice: d.pensionOffice,
            officeReference: d.officeReference,
            submittedBy: d.submittedByName,
            notes: d.notes,
            accessCodeExpiresOn: d.accessCodeExpiresOn,
            replyDue: d.undo?.officeAction?.dueDate ?? null,
            recordedAt: d.createdAt.toISOString(),
            recordedBy: by,
            items: items
              .filter(({ i }: any) => i.dispatchId === d.id)
              .map(({ i, type }: any) => ({
                source: i.source,
                label: i.label,
                fileName: i.fileName,
                documentId: i.documentId,
                fileType: type,
                answer: i.answerText,
                version: i.version,
                requestId: i.requestId,
              })),
            proofs: proofs
              .filter((p: any) => p.dispatchId === d.id)
              .map(({ documentId, fileName, fileType }: any) => ({
                documentId,
                fileName,
                fileType,
              })),
            draftStatus: draft,
            voidedAt: d.voidedAt?.toISOString() ?? null,
            voidReason: d.voidReason,
          })
        ),
        candidates,
        pensionOffice: row?.pensionOffice || row?.drvOffice || null,
        officeAction: action && {
          id: action.id,
          label: action.label,
          dueDate: action.dueDate,
        },
        people: staff
          .filter((s) => s.role !== 'caller')
          .map((s) => ({ id: s.id, name: s.name ?? s.email })),
        letters: letters.map((l: typeof lawFirmLetters.$inferSelect) => ({
          id: l.id,
          label: `${LETTER_TYPE_LABELS[l.letterType]}: ${l.fileName}`,
          receivedOn: letterDay(l),
        })),
        firstDay: firstDayOf(claim, row?.submissionDate ?? null) as
          | string
          | null,
      };
    }, none);
  }

  /**
   * A receipt, or a document that was sent and is not on the claim. The same
   * file again is the same upload; a receipt that is on a record already is
   * refused, as that dispatch is recorded.
   */
  static async upload(
    claimId: string,
    file: File,
    purpose: FilePurpose,
    actor: DispatchActor
  ): Promise<{ documentId: string; fileName: string }> {
    await runningClaim(claimId);
    if (!file.size) throw new DispatchError('The file is empty');
    if (file.size > CORRESPONDENCE_MAX_BYTES)
      throw new DispatchError('The file is larger than 10 MB');
    if (!CORRESPONDENCE_ALLOWED_TYPES.has(file.type))
      throw new DispatchError('Allowed: PDF, JPG, PNG');
    const bytes = Buffer.from(await file.arrayBuffer());
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (purpose === 'proof') await this.proofUnused(db, claimId, [sha256]);
    const [same] = await db
      .select({ documentId: documents.id, fileName: documents.fileName })
      .from(documentDispatchFiles)
      .innerJoin(documents, eq(documents.id, documentDispatchFiles.documentId))
      .where(
        and(
          eq(documentDispatchFiles.claimId, claimId),
          eq(documentDispatchFiles.purpose, purpose),
          eq(documentDispatchFiles.sha256, sha256),
          // A receipt of a record that was taken back is uploaded anew.
          purpose === 'proof'
            ? isNull(documentDispatchFiles.dispatchId)
            : undefined
        )
      )
      .limit(1);
    if (same) return same;
    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `claims/${claimId}/forwarded/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, bytes, file.type);
    return db.transaction(async (tx: any) => {
      const [doc] = await tx
        .insert(documents)
        .values({
          // The uploader's, so that it is not in the client's own list.
          userId: actor.id,
          fileName: (file.name || 'file').slice(0, 255),
          fileType: file.type,
          fileSize: file.size,
          s3Key,
          documentType:
            purpose === 'proof' ? 'forwarding_proof' : 'forwarded_document',
          status: 'completed',
        })
        .returning({ documentId: documents.id, fileName: documents.fileName });
      await tx.insert(documentDispatchFiles).values({
        claimId,
        purpose,
        documentId: doc.documentId,
        sha256,
        uploadedBy: actor.id,
      });
      return doc;
    });
  }

  private static async proofUnused(
    exec: any,
    claimId: string,
    hashes: string[]
  ): Promise<void> {
    const [used] = await exec
      .select({ on: documentDispatches.forwardedOn })
      .from(documentDispatchFiles)
      .innerJoin(
        documentDispatches,
        eq(documentDispatches.id, documentDispatchFiles.dispatchId)
      )
      .where(
        and(
          eq(documentDispatchFiles.claimId, claimId),
          eq(documentDispatchFiles.purpose, 'proof'),
          inArray(documentDispatchFiles.sha256, hashes),
          isNull(documentDispatches.voidedAt)
        )
      )
      .limit(1);
    if (used)
      throw new DispatchError(
        `This confirmation is on the record of ${used.on} already: that dispatch is recorded`,
        409,
        'proof_used'
      );
  }

  /** "Mark as forwarded". The same key again changes nothing. */
  static async record(
    claimId: string,
    input: DispatchInput,
    actor: DispatchActor
  ): Promise<{ dispatchId: string; repeated: boolean }> {
    const claim = await runningClaim(claimId);
    const today = todayBerlin();
    if (!isIsoDate(input.forwardedOn))
      throw new DispatchError('Enter the day the documents were sent');
    if (input.forwardedOn > today)
      throw new DispatchError(
        'The day is in the future. Record it once the documents were sent.'
      );
    checkAccessCodeDay(input.accessCodeExpiresOn);
    if (!input.items.length)
      throw new DispatchError('Choose what was sent to the office');
    if (!input.proofIds.length)
      throw new DispatchError(
        'Add the submission confirmation, such as S8003, or the proof of posting',
        400,
        'proof_missing'
      );
    for (const i of input.items) {
      const problem = labelProblem(i.label);
      if (problem) throw new DispatchError(problem);
    }
    const pensionOffice = input.pensionOffice.trim();
    if (!pensionOffice)
      throw new DispatchError('Enter the office the documents were sent to');
    if (/[[\]{}\n]/.test(pensionOffice))
      throw new DispatchError('Leave brackets out of the name of the office');
    const submitter = (await StaffRolesService.list()).find(
      (s) => s.id === input.submittedBy && s.role !== 'caller'
    );
    if (!submitter) throw new DispatchError('Choose who sent the documents');
    const row = await ClientUpdatesService.getCase(claimId);
    if (!row) throw new DispatchError('Claim not found', 404);
    const firstDay = firstDayOf(claim, row.submissionDate);
    if (input.forwardedOn < firstDay)
      throw new DispatchError(
        `The day is before the application was submitted (${firstDay}). Check the date.`
      );

    const labels = input.items.map((i) => i.label.trim());
    const phrase = documentsPhrase(labels);
    const details: Record<string, string | null> = {
      date: input.forwardedOn,
      documents: phrase,
      pensionOffice,
      ...(allFromClient(input.items) ? {} : { [SENT_FROM_FILE]: 'true' }),
      ...(noNextUpdate(row) ? { [NO_NEXT_UPDATE]: 'true' } : {}),
    };
    // No update is prepared while a contract withdrawal is undecided.
    const draft = heldByWithdrawal(row)
      ? null
      : await ClientUpdatesService.forwardingDraft(row, {
          contactDate: input.forwardedOn,
          details,
        });

    const saved = await db.transaction(async (tx: any) => {
      // One after the other per claim: a repeated call finds the first one.
      await lockClaim(tx, claimId);
      const [before]: DocumentDispatchRow[] = await tx
        .select()
        .from(documentDispatches)
        .where(eq(documentDispatches.dispatchKey, input.key))
        .limit(1);
      if (before) {
        if (before.claimId !== claimId || before.voidedAt)
          throw new DispatchError(
            'This form was used for another record. Reload the page and enter it again.',
            409,
            'key_used'
          );
        return { dispatchId: before.id, taskId: null, repeated: true };
      }

      const chosen = await this.chosen(tx, claimId, input);
      const proofs = await this.proofs(tx, claimId, input.proofIds);
      if (input.letterId) {
        const [letter] = await tx
          .select()
          .from(lawFirmLetters)
          .where(eq(lawFirmLetters.id, input.letterId))
          .limit(1);
        if (letter?.claimId !== claimId)
          throw new DispatchError('The letter belongs to another claim');
        if (letterDay(letter) > input.forwardedOn)
          throw new DispatchError(
            `The letter arrived on ${letterDay(letter)}, after the day you entered`
          );
      }

      const [contact] = await tx
        .insert(clientContactLog)
        .values({
          claimId,
          contactDate: input.forwardedOn,
          loggedBy: actor.id,
          loggedByName: actor.email.slice(0, 100),
          channel: contactChannelOf(input.channel),
          type: 'documents_forwarded',
          outcome: `Sent to ${pensionOffice} (${CHANNEL_LABELS[input.channel]}): ${phrase}`,
          updateWarranted: true,
          details,
          templateKey: 'E3',
        })
        .returning({ id: clientContactLog.id });
      const [task] = draft
        ? await tx
            .insert(clientUpdateTasks)
            .values({ ...draft, contactLogId: contact.id })
            .returning({ id: clientUpdateTasks.id })
        : [];
      const taskId: string | null = task?.id ?? null;
      if (taskId)
        await tx
          .update(clientContactLog)
          .set({ draftTaskId: taskId })
          .where(eq(clientContactLog.id, contact.id));
      const [dispatch] = await tx
        .insert(documentDispatches)
        .values({
          claimId,
          dispatchKey: input.key,
          forwardedOn: input.forwardedOn,
          channel: input.channel,
          pensionOffice,
          officeReference: input.officeReference?.trim() || null,
          letterId: input.letterId,
          submittedBy: submitter.id,
          submittedByName: submitter.name ?? submitter.email,
          notes: input.notes?.trim() || null,
          accessCodeExpiresOn: input.accessCodeExpiresOn,
          contactLogId: contact.id,
          draftTaskId: taskId,
          recordedBy: actor.id,
        })
        .returning({ id: documentDispatches.id });
      await tx.insert(documentDispatchItems).values(
        chosen.map((c, position) => ({
          dispatchId: dispatch.id,
          position,
          source: c.source,
          sourceId: c.id,
          documentId: c.documentId,
          requestId: c.requestId,
          label: labels[position],
          fileName: c.fileName,
          answerText: c.answer,
          version: c.version,
        }))
      );
      await tx
        .update(documentDispatchFiles)
        .set({ dispatchId: dispatch.id })
        .where(inArray(documentDispatchFiles.id, proofs));
      const settledWith = await this.requestsForwarded(
        tx,
        chosen,
        { dispatchId: dispatch.id, forwardedOn: input.forwardedOn },
        actor
      );
      const officeAction = input.officeActionId
        ? await this.responseSent(
            tx,
            claimId,
            input.officeActionId,
            contact.id,
            actor
          )
        : null;
      await tx
        .update(documentDispatches)
        .set({ undo: { ...settledWith, officeAction } })
        .where(eq(documentDispatches.id, dispatch.id));
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'documents_forwarded',
        resource: 'claim',
        resourceId: claimId,
        details: {
          dispatchId: dispatch.id,
          contactId: contact.id,
          taskId,
          items: chosen.length,
        },
      });
      return { dispatchId: dispatch.id, taskId, repeated: false };
    });
    if (saved.taskId)
      await ClientUpdatesService.forwardingDraftReady(saved.taskId);
    return { dispatchId: saved.dispatchId, repeated: saved.repeated };
  }

  /** The chosen things as they are on file now, in the order given. */
  private static async chosen(
    tx: any,
    claimId: string,
    input: DispatchInput
  ): Promise<DispatchCandidate[]> {
    const known = new Map(
      (await candidatesOf(tx, claimId)).map((c) => [keyOf(c), c])
    );
    const uploaded = input.items.filter((i) => i.source === 'upload');
    if (uploaded.length) {
      const sent = await sentBefore(tx, claimId);
      const rows = await tx
        .select({ doc: documents })
        .from(documentDispatchFiles)
        .innerJoin(
          documents,
          eq(documents.id, documentDispatchFiles.documentId)
        )
        .where(
          and(
            eq(documentDispatchFiles.claimId, claimId),
            eq(documentDispatchFiles.purpose, 'sent'),
            inArray(
              documentDispatchFiles.documentId,
              uploaded.map((i) => i.id)
            )
          )
        );
      for (const { doc } of rows)
        known.set(keyOf({ source: 'upload', id: doc.id }), {
          source: 'upload',
          id: doc.id,
          documentId: doc.id,
          requestId: null,
          requestText: null,
          fileName: doc.fileName,
          fileType: doc.fileType,
          answer: null,
          label: '',
          version: null,
          receivedOn: null,
          sentOn: sent.get(docKey(doc.id)) ?? [],
        });
    }
    const chosen = input.items.map((i) => {
      const found = known.get(keyOf(i));
      if (!found)
        throw new DispatchError(
          'One of the documents is not on this claim any more. Reload the page.',
          409,
          'changed'
        );
      return found;
    });
    const unique = new Set(
      chosen.map((c) => (c.documentId ? docKey(c.documentId) : keyOf(c)))
    );
    if (unique.size !== chosen.length)
      throw new DispatchError('A document is chosen twice');
    const later = chosen.find(
      (c) => c.receivedOn && c.receivedOn > input.forwardedOn
    );
    if (later)
      throw new DispatchError(
        `The client sent ${later.fileName ?? 'the answer'} on ${later.receivedOn}, after the day you entered`
      );
    const again = chosen.filter((c) => c.sentOn.length);
    if (again.length && !input.sentAgain)
      throw new DispatchError(
        `Recorded as sent before: ${again
          .map(
            (c) => `${c.fileName ?? 'written answer'} (${c.sentOn.join(', ')})`
          )
          .join(', ')}. Confirm that it was sent once more.`,
        409,
        'sent_before'
      );
    return chosen;
  }

  private static async proofs(
    tx: any,
    claimId: string,
    documentIds: string[]
  ): Promise<string[]> {
    const wanted = [...new Set(documentIds)];
    const rows = await tx
      .select()
      .from(documentDispatchFiles)
      .where(
        and(
          eq(documentDispatchFiles.claimId, claimId),
          eq(documentDispatchFiles.purpose, 'proof'),
          inArray(documentDispatchFiles.documentId, wanted)
        )
      );
    if (rows.length !== wanted.length)
      throw new DispatchError('Upload the confirmation here first');
    await this.proofUnused(
      tx,
      claimId,
      rows.map((r: any) => r.sha256)
    );
    if (rows.some((r: any) => r.dispatchId))
      throw new DispatchError(
        'This confirmation belongs to a record that was taken back. Upload it again.',
        409,
        'proof_used'
      );
    return rows.map((r: any) => r.id);
  }

  /**
   * The history of each request says what went out. A request is settled
   * when all of what came back last was sent or checked; one that is with
   * the client stays with the client.
   */
  private static async requestsForwarded(
    tx: any,
    chosen: DispatchCandidate[],
    record: { dispatchId: string; forwardedOn: string },
    actor: DispatchActor
  ): Promise<Pick<DispatchUndo, 'files' | 'help'>> {
    const by = { actorId: actor.id };
    const undo: Pick<DispatchUndo, 'files' | 'help'> = { files: [], help: {} };
    const ids = [...new Set(chosen.flatMap((c) => c.requestId ?? []))].sort();
    for (const id of ids) {
      const mine = chosen.filter((c) => c.requestId === id);
      const request = await lockRequest(tx, id);
      const fileIds = mine.flatMap((c) =>
        c.source === 'client_file' ? c.id : []
      );
      undo.files.push(...(await uncheckedOf(tx, fileIds)));
      const allChecked = await ClientFilesService.requestForwarded(
        tx,
        request,
        fileIds,
        actor.id
      );
      await addEvent(tx, request, 'forwarded', by, null, record);
      if (request.state !== 'received' || !allChecked) continue;
      const round = await tx
        .select({ id: clientTaskDocuments.id })
        .from(clientTaskDocuments)
        .where(
          and(
            eq(clientTaskDocuments.customerTaskId, id),
            eq(clientTaskDocuments.round, request.round),
            isNull(clientTaskDocuments.removedAt)
          )
        );
      const answers = await tx
        .select({ id: clientRequestEvents.id })
        .from(clientRequestEvents)
        .where(
          and(
            eq(clientRequestEvents.requestId, id),
            eq(clientRequestEvents.round, request.round),
            eq(clientRequestEvents.action, 'answered')
          )
        );
      const sent = new Set(mine.map((c) => c.id));
      const isSent = (x: { id: string }) => sent.has(x.id);
      // The approved German reply stands for what the client wrote.
      const reply = mine.some((c) => c.source === 'clarification');
      if (
        reply ||
        ([...round, ...answers].some(isSent) && answers.every(isSent))
      ) {
        if (request.helpAskedAt)
          undo.help[id] = request.helpAskedAt.toISOString();
        await acceptRequest(tx, id, by, SETTLED_NOTE);
      }
    }
    return undo;
  }

  /** The case's own "send the requested information"; as it was before. */
  private static async responseSent(
    tx: any,
    claimId: string,
    actionId: string,
    contactLogId: string,
    actor: DispatchActor
  ): Promise<NextOfficeAction> {
    const [now] = await tx
      .select({ action: claimCase.nextOfficeAction })
      .from(claimCase)
      .where(eq(claimCase.id, claimId));
    const action = openResponse(now?.action);
    if (action?.id !== actionId)
      throw new DispatchError(
        'The next step with the office has changed. Reload the page.',
        409,
        'changed'
      );
    await tx
      .update(claimCase)
      .set({
        nextOfficeAction: {
          ...action,
          status: 'done',
          completedAt: new Date().toISOString(),
          contactLogId,
        },
        updatedAt: new Date(),
      })
      .where(eq(claimCase.id, claimId));
    await syncCallTasks(tx, claimId, { actorId: actor.id });
    return action;
  }

  /**
   * Recorded in error. The record stays and says so, its contact no longer
   * counts, and an unsent draft goes. What it had settled is open again
   * (./undo.ts), so that the reply to the office is not forgotten.
   */
  static async takeBack(
    claimId: string,
    dispatchId: string,
    reason: string,
    actor: DispatchActor
  ): Promise<{ clientWasTold: boolean; reopened: Reopened }> {
    await gprClaim(claimId);
    return db.transaction(async (tx: any) => {
      await lockClaim(tx, claimId);
      const [row]: DocumentDispatchRow[] = await tx
        .select()
        .from(documentDispatches)
        .where(
          and(
            eq(documentDispatches.id, dispatchId),
            eq(documentDispatches.claimId, claimId)
          )
        )
        .for('update')
        .limit(1);
      if (!row) throw new DispatchError('Record not found', 404);
      if (row.voidedAt)
        throw new DispatchError('This record was taken back already', 409);
      const [draft] = row.draftTaskId
        ? await tx
            .select({ status: clientUpdateTasks.status })
            .from(clientUpdateTasks)
            .where(eq(clientUpdateTasks.id, row.draftTaskId))
        : [];
      // Only a draft nobody sends at this moment.
      const [cancelled] =
        draft?.status === 'open'
          ? await tx
              .update(clientUpdateTasks)
              .set({ status: 'cancelled', updatedAt: new Date() })
              .where(
                and(
                  eq(clientUpdateTasks.id, row.draftTaskId!),
                  eq(clientUpdateTasks.status, 'open')
                )
              )
              .returning({ id: clientUpdateTasks.id })
          : [];
      if (
        draft?.status === 'sending' ||
        (draft?.status === 'open' && !cancelled)
      )
        throw new DispatchError(
          'The e-mail to the client is being sent. Try again in a minute.',
          409,
          'sending'
        );
      await tx
        .update(documentDispatches)
        .set({
          voidedAt: new Date(),
          voidedBy: actor.id,
          voidReason: reason,
        })
        .where(eq(documentDispatches.id, row.id));
      if (row.contactLogId) {
        const [contact] = await tx
          .select({ outcome: clientContactLog.outcome })
          .from(clientContactLog)
          .where(eq(clientContactLog.id, row.contactLogId));
        // No e-mail may rest on it any more.
        await tx
          .update(clientContactLog)
          .set({
            uncertain: true,
            outcome: `Recorded in error (${reason}). ${contact.outcome}`,
            updatedAt: new Date(),
          })
          .where(eq(clientContactLog.id, row.contactLogId));
      }
      const sent = await sentBefore(tx, claimId);
      const reopened = await reopenWork(
        tx,
        row,
        (i) =>
          sent.has(
            i.documentId
              ? docKey(i.documentId)
              : keyOf({ source: i.source, id: i.sourceId })
          ),
        actor.id
      );
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'documents_forwarded_taken_back',
        resource: 'claim',
        resourceId: claimId,
        details: { dispatchId, reason, draft: draft?.status ?? null, reopened },
      });
      return { clientWasTold: draft?.status === 'sent', reopened };
    });
  }

  /** Sets, corrects or clears it. Nothing else changes with it. */
  static async setAccessCode(
    claimId: string,
    dispatchId: string,
    expiresOn: string | null,
    actor: DispatchActor
  ): Promise<{ accessCodeExpiresOn: string | null }> {
    await gprClaim(claimId);
    checkAccessCodeDay(expiresOn);
    return db.transaction(async (tx: any) => {
      const [row]: DocumentDispatchRow[] = await tx
        .select()
        .from(documentDispatches)
        .where(
          and(
            eq(documentDispatches.id, dispatchId),
            eq(documentDispatches.claimId, claimId)
          )
        )
        .for('update')
        .limit(1);
      if (!row) throw new DispatchError('Record not found', 404);
      if (row.voidedAt)
        throw new DispatchError('This record was taken back already', 409);
      if (row.accessCodeExpiresOn !== expiresOn) {
        await tx
          .update(documentDispatches)
          .set({ accessCodeExpiresOn: expiresOn })
          .where(eq(documentDispatches.id, row.id));
        await tx.insert(auditLogs).values({
          userId: actor.id,
          action: 'documents_forwarded_access_code',
          resource: 'claim',
          resourceId: claimId,
          details: { dispatchId, from: row.accessCodeExpiresOn, to: expiresOn },
        });
      }
      return { accessCodeExpiresOn: expiresOn };
    });
  }

  /**
   * A file added here. Everything else opens with the claim's own documents
   * (routes/admin.ts), which has its own rule for the payment instruction.
   */
  static async open(
    claimId: string,
    documentId: string,
    actor: DispatchActor
  ): Promise<{ downloadUrl: string | null }> {
    await gprClaim(claimId);
    const [file] = await db
      .select({ key: documents.s3Key })
      .from(documentDispatchFiles)
      .innerJoin(documents, eq(documents.id, documentDispatchFiles.documentId))
      .where(
        and(
          eq(documentDispatchFiles.claimId, claimId),
          eq(documentDispatchFiles.documentId, documentId)
        )
      )
      .limit(1);
    if (!file) throw new DispatchError('File not found', 404);
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'forwarded_file_viewed',
      resource: 'claim',
      resourceId: claimId,
      details: { documentId },
    });
    return { downloadUrl: await getPresignedUrl(file.key, 300) };
  }
}
