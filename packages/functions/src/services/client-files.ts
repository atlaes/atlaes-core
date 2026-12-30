/**
 * What the client and staff handed in on a claim outside the application:
 * letters the client uploaded, documents for a request, and DRV letters
 * staff received by e-mail (handover v1.2 ch. 05). Staff open them here
 * (audited) and mark a returned document as checked. A letter in the DRV
 * letter queue is worked there, once.
 */

import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { getPresignedUrl } from '../utils/s3';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { claimWorkflowStates } from '../drizzle/schema/claims';
import {
  clientLetters,
  clientTaskDocuments,
} from '../drizzle/schema/client-updates';
import {
  lawFirmLetters,
  type LetterStatus,
} from '../drizzle/schema/law-firm-letters';
import {
  clientRequests,
  type ClientRequestRow,
} from '../drizzle/schema/client-requests';
import { whenTableExists } from '../utils/missing-table';
import { acceptRequest, lockRequest } from './client-requests/store';
import type { Executor } from './staff-tasks/store';

export type ClientFileKind = 'letter' | 'requested_document' | 'email_letter';

export interface ClientFile {
  id: string;
  kind: ClientFileKind;
  fileName: string;
  fileType: string;
  fileSize: number;
  createdAt: string | null;
  /** As the client or staff gave it. */
  receivedDate: string | null;
  note: string | null;
  /** Requested document: for a correction of the ATLAES check. */
  correction: boolean;
  reviewedAt: string | null;
  reviewedBy: string | null;
  /** Its letter in the DRV letter queue. */
  letter: { id: string; status: LetterStatus; open: boolean } | null;
}

export class ClientFileError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409
  ) {
    super(message);
  }
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** Requests of the ATLAES check: their uploads are checked there. */
async function corrections(claimId: string): Promise<Set<string>> {
  const rows: { id: string | null }[] = await db
    .select({
      id: sql<string | null>`${claimWorkflowStates.metadata}->>'taskId'`,
    })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, claimId),
        sql`${claimWorkflowStates.metadata}->>'action' = 'review_correction_received'`
      )
    );
  const requests: { id: string }[] = await whenTableExists(
    () =>
      db
        .select({ id: clientRequests.id })
        .from(clientRequests)
        .where(
          and(
            eq(clientRequests.claimId, claimId),
            eq(clientRequests.kind, 'correction')
          )
        ),
    []
  );
  return new Set([
    ...rows.flatMap((r) => r.id ?? []),
    ...requests.map((r) => r.id),
  ]);
}

/** Nothing the client sent in this round is left to check. */
async function filesChecked(
  tx: Executor,
  request: Pick<ClientRequestRow, 'id' | 'round'>
): Promise<boolean> {
  const [left] = await tx
    .select({ id: clientTaskDocuments.id })
    .from(clientTaskDocuments)
    .where(
      and(
        eq(clientTaskDocuments.customerTaskId, request.id),
        eq(clientTaskDocuments.round, request.round),
        isNull(clientTaskDocuments.removedAt),
        isNull(clientTaskDocuments.reviewedAt)
      )
    )
    .limit(1);
  return !left;
}

async function rowsOf(claimId: string) {
  const [letters, taskDocs, queue, checked] = await Promise.all([
    db
      .select({ row: clientLetters, doc: documents, by: users.email })
      .from(clientLetters)
      .innerJoin(documents, eq(documents.id, clientLetters.documentId))
      .leftJoin(users, eq(users.id, clientLetters.reviewedBy))
      .where(eq(clientLetters.claimId, claimId)),
    db
      .select({ row: clientTaskDocuments, doc: documents, by: users.email })
      .from(clientTaskDocuments)
      .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
      .leftJoin(users, eq(users.id, clientTaskDocuments.reviewedBy))
      .where(eq(clientTaskDocuments.claimId, claimId)),
    db
      .select()
      .from(lawFirmLetters)
      .where(
        and(
          inArray(lawFirmLetters.channel, ['client_letter', 'staff_email']),
          or(
            eq(lawFirmLetters.claimId, claimId),
            and(
              isNull(lawFirmLetters.claimId),
              eq(lawFirmLetters.knownClaimId, claimId)
            ),
            // Handed in here, filed to another claim since.
            sql`${lawFirmLetters.sourceId} in (select id from claims.client_letters where claim_id = ${claimId})`
          )
        )
      )
      .orderBy(desc(lawFirmLetters.createdAt)),
    corrections(claimId),
  ]);
  return { letters, taskDocs, queue, checked };
}

type Rows = Awaited<ReturnType<typeof rowsOf>>;
type Queued = Rows['queue'][number];

const letterState = (l: Queued | undefined): ClientFile['letter'] =>
  l
    ? {
        id: l.id,
        status: l.status,
        open: l.status === 'needs_review' || l.nextStepStatus === 'pending',
      }
    : null;

export class ClientFilesService {
  static async list(claimId: string): Promise<ClientFile[]> {
    const { letters, taskDocs, queue, checked } = await rowsOf(claimId);
    const files: ClientFile[] = [
      ...letters.map(({ row, doc, by }: Rows['letters'][number]) => ({
        id: row.id,
        kind: 'letter' as const,
        fileName: doc.fileName,
        fileType: doc.fileType,
        fileSize: doc.fileSize,
        createdAt: iso(row.createdAt),
        receivedDate: row.receivedDate,
        note: row.note,
        correction: false,
        reviewedAt: iso(row.reviewedAt),
        reviewedBy: by,
        letter: letterState(queue.find((l: Queued) => l.sourceId === row.id)),
      })),
      ...taskDocs.map(({ row, doc, by }: Rows['taskDocs'][number]) => ({
        id: row.id,
        kind: 'requested_document' as const,
        fileName: doc.fileName,
        fileType: doc.fileType,
        fileSize: doc.fileSize,
        createdAt: iso(row.createdAt),
        receivedDate: null,
        note: null,
        correction: checked.has(row.customerTaskId),
        // Taken out under the request: nothing left to check.
        reviewedAt: iso(row.reviewedAt ?? row.removedAt),
        reviewedBy: by,
        letter: null,
      })),
      // A letter of a client that was filed here from another claim is
      // listed like one that staff filed.
      ...queue
        .filter(
          (l: Queued) =>
            l.sourceType !== 'client_letter' ||
            (l.claimId === claimId &&
              !letters.some(
                (x: Rows['letters'][number]) => x.row.id === l.sourceId
              ))
        )
        .map((l: Queued) => ({
          id: l.id,
          kind:
            l.channel === 'staff_email'
              ? ('email_letter' as const)
              : ('letter' as const),
          fileName: l.fileName,
          fileType: l.fileType,
          fileSize: l.fileSize,
          createdAt: iso(l.createdAt),
          receivedDate: l.receivedDate,
          note: l.intakeNote,
          correction: false,
          reviewedAt: iso(l.handledAt),
          reviewedBy: null,
          letter: letterState(l),
        })),
    ];
    return files.sort((a, b) =>
      (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
    );
  }

  /** The key only of a file that belongs to this claim. */
  static async open(
    claimId: string,
    fileId: string,
    actorId: string
  ): Promise<{ url: string | null; fileName: string; fileType: string }> {
    const { letters, taskDocs, queue } = await rowsOf(claimId);
    const doc =
      [...letters, ...taskDocs].find((x) => x.row.id === fileId)?.doc ??
      queue.find((l: Queued) => l.id === fileId);
    if (!doc) throw new ClientFileError('File not found', 404);
    const url = await getPresignedUrl(doc.s3Key, 300);
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'client_file_viewed',
      resource: 'claim',
      resourceId: claimId,
      details: { fileId, fileName: doc.fileName },
    });
    return { url, fileName: doc.fileName, fileType: doc.fileType };
  }

  /**
   * Staff checked it. Repeating it changes nothing. With the last file of a
   * request the request is accepted, unless it asks for a document of the
   * claim: whether the file becomes that document is decided there.
   */
  static async markReviewed(
    claimId: string,
    fileId: string,
    actorId: string
  ): Promise<void> {
    const { letters, taskDocs, queue, checked } = await rowsOf(claimId);
    const letter = letters.find(
      (x: Rows['letters'][number]) => x.row.id === fileId
    );
    const task = taskDocs.find(
      (x: Rows['taskDocs'][number]) => x.row.id === fileId
    );
    if (!letter && !task) throw new ClientFileError('File not found', 404);
    if (letter && queue.some((l: Queued) => l.sourceId === fileId))
      throw new ClientFileError(
        'This letter is in the DRV letter queue. Handle it there.',
        409
      );
    if (task && checked.has(task.row.customerTaskId))
      throw new ClientFileError(
        'This is a correction for the ATLAES check. Check it there.',
        409
      );
    await db.transaction(async (tx: any) => {
      const [known] = task
        ? await tx
            .select({ id: clientRequests.id })
            .from(clientRequests)
            .where(eq(clientRequests.id, task.row.customerTaskId))
            .limit(1)
        : [];
      const request = known ? await lockRequest(tx, known.id) : null;
      const table = letter ? clientLetters : clientTaskDocuments;
      const [row] = await tx
        .update(table)
        .set({ reviewedAt: new Date(), reviewedBy: actorId })
        .where(and(eq(table.id, fileId), isNull(table.reviewedAt)))
        .returning({ id: table.id });
      if (!row) return;
      await tx.insert(auditLogs).values({
        userId: actorId,
        action: 'client_file_reviewed',
        resource: 'claim',
        resourceId: claimId,
        details: { fileId, kind: letter ? 'letter' : 'requested_document' },
      });
      if (
        request?.state === 'received' &&
        request.accepts === 'files' &&
        !request.documentRole &&
        (await filesChecked(tx, request))
      ) {
        await acceptRequest(tx, request.id, { actorId }, 'Files checked');
        await tx.insert(auditLogs).values({
          userId: actorId,
          action: 'client_request_accepted',
          resource: 'claim',
          resourceId: claimId,
          details: { requestId: request.id, replaced: false },
        });
      }
    });
  }

  /**
   * "Documents forwarded" was logged with the files it was about: those were
   * checked before. All others stay to be checked, with their task. True
   * when nothing of this request is left to check.
   */
  static async requestForwarded(
    tx: Executor,
    request: Pick<ClientRequestRow, 'id' | 'round'>,
    fileIds: string[],
    actorId: string | null
  ): Promise<boolean> {
    if (fileIds.length)
      await tx
        .update(clientTaskDocuments)
        .set({ reviewedAt: new Date(), reviewedBy: actorId })
        .where(
          and(
            eq(clientTaskDocuments.customerTaskId, request.id),
            inArray(clientTaskDocuments.id, fileIds),
            isNull(clientTaskDocuments.reviewedAt)
          )
        );
    return filesChecked(tx, request);
  }
}
