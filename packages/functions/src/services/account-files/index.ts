/**
 * "Upload to customer account" and "Remove from customer account" on the
 * claim page (handover v1.2 ch. 02 "Manage customer documents"). GPR only.
 *
 * A published file is a claim document of its own role; a withdrawn or
 * replaced one becomes an earlier version (services/
 * claim-document-versions.ts) and stays for staff. Nothing here writes to
 * the claim, its requests or its reminders: a staff upload is not something
 * the client did.
 */

import { randomUUID } from 'crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { isMissingTable, whenTableExists } from '../../utils/missing-table';
import { deleteFile, uploadFile } from '../../utils/s3';
import {
  accountFiles,
  type AccountFileRow,
} from '../../drizzle/schema/account-files';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { claimDocumentVersions } from '../../drizzle/schema/client-requests';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { makeEarlier, putCurrentDocument } from '../claim-document-versions';
import { ACCOUNT_FILE_OPENED } from './client';
import { ownFlowOf, sha256Of } from './own-flow';
import {
  ACCOUNT_FILE_LIMITS,
  ACCOUNT_FILE_ROLE,
  OWN_FLOW,
  accountFileType,
} from './rules';

export class AccountFileError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400,
    readonly code = 'invalid'
  ) {
    super(message);
  }
}

export interface StaffActor {
  id: string;
  ipAddress?: string | null;
}

export interface AccountFileView {
  documentId: string;
  title: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  publishedAt: string;
  publishedBy: string | null;
  publishedTo: string;
  /** How often the client opened it, and when last. */
  opened: number;
  lastOpenedAt: string | null;
  /** Null while the client sees it. */
  withdrawn: {
    at: string;
    by: string | null;
    reason: string | null;
    /** The file that took its place. */
    replacedBy: string | null;
  } | null;
}

export interface AccountFilesState {
  /** GPR claims only. */
  applicable: boolean;
  destination: { name: string | null; email: string; claimRef: string };
  /** Why nothing can be published here now, else null. */
  blocked: string | null;
  /** Newest first; those the client sees, then the withdrawn ones. */
  files: AccountFileView[];
}

type Claim = {
  id: string;
  userId: string;
  status: string | null;
  workflowState: string | null;
  email: string;
  firstName: string | null;
  lastName: string | null;
  isGpr: boolean;
};

async function claimOf(claimId: string): Promise<Claim> {
  const [row] = await db
    .select({ claim: claimsTable, email: users.email })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!row) throw new AccountFileError('Claim not found', 404, 'not_found');
  const { claim } = row;
  return {
    id: claim.id,
    userId: claim.userId,
    status: claim.status,
    workflowState: claim.workflowState,
    email: row.email,
    firstName: claim.firstName,
    lastName: claim.lastName,
    isGpr: resolveCaseType(claim) === 'drv_refund',
  };
}

/** The client would not see a file here: why, else null. */
async function blockedFor(claim: Claim): Promise<string | null> {
  if ((claim.status ?? 'draft') === 'draft')
    return 'The client has not submitted this claim yet, so there is no document list to show a file in.';
  // Loaded on use: the service pulls in most of the claim code.
  const { ClientUpdatesService } = await import('../client-updates');
  const shown = await ClientUpdatesService.findCaseForUser(
    claim.userId,
    claim.id
  );
  return shown?.id === claim.id
    ? null
    : 'The client’s account shows another claim of this client, so a file on this one would not be seen. Upload it there.';
}

async function filesOf(claimId: string): Promise<AccountFileView[]> {
  type Row = {
    file: AccountFileRow;
    document: { fileName: string; fileType: string; fileSize: number };
    by: string | null;
    current: string | null;
  };
  const rows: Row[] = await whenTableExists(
    () =>
      db
        .select({
          file: accountFiles,
          document: {
            fileName: documents.fileName,
            fileType: documents.fileType,
            fileSize: documents.fileSize,
          },
          by: users.email,
          current: claimDocuments.id,
        })
        .from(accountFiles)
        .innerJoin(documents, eq(documents.id, accountFiles.documentId))
        .leftJoin(users, eq(users.id, accountFiles.publishedBy))
        .leftJoin(
          claimDocuments,
          and(
            eq(claimDocuments.claimId, accountFiles.claimId),
            eq(claimDocuments.documentId, accountFiles.documentId)
          )
        )
        .where(eq(accountFiles.claimId, claimId))
        .orderBy(desc(accountFiles.publishedAt)),
    []
  );
  if (!rows.length) return [];
  const [versions, opened] = await Promise.all([
    db
      .select({ row: claimDocumentVersions, by: users.email })
      .from(claimDocumentVersions)
      .leftJoin(users, eq(users.id, claimDocumentVersions.supersededBy))
      .where(
        and(
          eq(claimDocumentVersions.claimId, claimId),
          eq(claimDocumentVersions.documentRole, ACCOUNT_FILE_ROLE)
        )
      ),
    db
      .select({
        documentId: sql<string>`${auditLogs.details}->>'documentId'`,
        n: sql<number>`count(*)::int`,
        last: sql<string>`max(${auditLogs.createdAt})`,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, ACCOUNT_FILE_OPENED),
          eq(auditLogs.resourceId, claimId)
        )
      )
      .groupBy(sql`${auditLogs.details}->>'documentId'`),
  ]);
  const views = rows.map(({ file, document, by, current }): AccountFileView => {
    const gone = current
      ? undefined
      : versions.find(
          (v: (typeof versions)[number]) => v.row.documentId === file.documentId
        );
    const seen = opened.find(
      (o: (typeof opened)[number]) => o.documentId === file.documentId
    );
    return {
      documentId: file.documentId,
      title: file.title,
      ...document,
      publishedAt: file.publishedAt.toISOString(),
      publishedBy: by,
      publishedTo: file.publishedTo,
      opened: seen?.n ?? 0,
      lastOpenedAt: seen ? new Date(seen.last).toISOString() : null,
      withdrawn: gone
        ? {
            at: gone.row.supersededAt.toISOString(),
            by: gone.by,
            reason: gone.row.reason,
            replacedBy: gone.row.replacedByDocumentId,
          }
        : null,
    };
  });
  return [
    ...views.filter((v) => !v.withdrawn),
    ...views
      .filter((v) => v.withdrawn)
      .sort((a, b) => b.withdrawn!.at.localeCompare(a.withdrawn!.at)),
  ];
}

export async function accountFilesState(
  claimId: string
): Promise<AccountFilesState> {
  const claim = await claimOf(claimId);
  return {
    applicable: claim.isGpr,
    destination: {
      name: [claim.firstName, claim.lastName].filter(Boolean).join(' ') || null,
      email: claim.email,
      claimRef: claim.id.slice(0, 8),
    },
    blocked: claim.isGpr
      ? await blockedFor(claim)
      : 'Files can be uploaded to the account of GPR clients only.',
    files: claim.isGpr ? await filesOf(claimId) : [],
  };
}

/** Two uploads or removals on a claim run one after the other. */
const lock = (tx: any, claimId: string) =>
  tx
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');

/** A line in the history of the claim, and the audit entry. */
async function record(
  tx: any,
  claim: Claim,
  actor: StaffActor,
  action: 'account_file_published' | 'account_file_withdrawn',
  details: {
    documentId: string;
    title: string;
    fileName: string;
    reason?: string;
    replaces?: string;
  }
) {
  const state = claim.workflowState ?? claim.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId: claim.id,
    state,
    previousState: state,
    triggeredBy: 'admin',
    metadata: {
      action,
      title: details.title,
      note: details.reason ?? null,
      adminUserId: actor.id,
    },
  });
  await tx.insert(auditLogs).values({
    userId: actor.id,
    action,
    resource: 'claim',
    resourceId: claim.id,
    details,
    ipAddress: actor.ipAddress ?? null,
  });
}

export interface PublishInput {
  file: { name: string; bytes: Buffer };
  title: string;
  /** Made once per form by the browser. */
  requestKey: string;
  /** What staff saw when they confirmed. */
  confirmed: {
    /** Address of the account it goes to. */
    email: string;
    /** Of the file in the preview. */
    sha256: string;
    /** No decision, payment file or pack. */
    ordinary: boolean;
  };
  replaces?: { documentId: string; reason: string } | null;
}

export interface PublishResult {
  documentId: string;
  /** This request was carried out before; nothing happened now. */
  repeated: boolean;
}

/**
 * The publication this request made before, if any. Refused when it now
 * asks for something else: staff would believe the change was made.
 */
async function madeBefore(
  exec: Pick<typeof db, 'select'>,
  claimId: string,
  input: PublishInput,
  sha256: string
): Promise<PublishResult | null> {
  const [made] = await exec
    .select({
      documentId: accountFiles.documentId,
      title: accountFiles.title,
      sha256: accountFiles.sha256,
      replaced: claimDocumentVersions.documentId,
      reason: claimDocumentVersions.reason,
    })
    .from(accountFiles)
    .leftJoin(
      claimDocumentVersions,
      and(
        eq(claimDocumentVersions.claimId, accountFiles.claimId),
        eq(claimDocumentVersions.replacedByDocumentId, accountFiles.documentId)
      )
    )
    .where(
      and(
        eq(accountFiles.claimId, claimId),
        eq(accountFiles.requestKey, input.requestKey)
      )
    )
    .limit(1);
  if (!made) return null;
  if (made.sha256 !== sha256)
    throw new AccountFileError(
      'This form was already sent with another file. Reload the page and start again.',
      409,
      'request_used'
    );
  const same =
    made.title === input.title.trim() &&
    made.replaced === (input.replaces?.documentId.toLowerCase() ?? null) &&
    (made.reason ?? '') === (input.replaces?.reason.trim() ?? '');
  if (!same)
    throw new AccountFileError(
      `This file was already uploaded as “${made.title}”. What you changed in the form since then was not saved. Reload the page and check the list.`,
      409,
      'request_changed'
    );
  return { documentId: made.documentId, repeated: true };
}

export async function publishAccountFile(
  claimId: string,
  actor: StaffActor,
  input: PublishInput
): Promise<PublishResult> {
  const { bytes } = input.file;
  if (!bytes.length) throw new AccountFileError('The file is empty');
  if (bytes.length > ACCOUNT_FILE_LIMITS.bytes)
    throw new AccountFileError('The file is larger than 10 MB');
  const kind = accountFileType(bytes);
  if (!kind) throw new AccountFileError('Use a PDF, JPG or PNG file');
  const title = input.title.trim();
  if (!title || title.length > ACCOUNT_FILE_LIMITS.title)
    throw new AccountFileError('Give the name the client sees');
  const reason = input.replaces?.reason.trim() ?? '';
  if (input.replaces && !reason)
    throw new AccountFileError('Say why the earlier file is replaced');

  const claim = await claimOf(claimId);
  if (!claim.isGpr)
    throw new AccountFileError(
      'Files can be uploaded to the account of GPR clients only.',
      409,
      'not_gpr'
    );
  const sha256 = sha256Of(bytes);
  // The answer to a request already carried out does not depend on what
  // changed since: the file may even have been withdrawn.
  const before = await notMigrated(() =>
    madeBefore(db, claimId, input, sha256)
  );
  if (before) return before;

  if (input.confirmed.sha256.toLowerCase() !== sha256)
    throw new AccountFileError(
      'This is not the file you saw in the preview. Choose it again.',
      409,
      'preview_mismatch'
    );
  if (input.confirmed.email.trim().toLowerCase() !== claim.email.toLowerCase())
    throw new AccountFileError(
      'The account of this claim is not the one you confirmed. Reload the page and check it again.',
      409,
      'destination_changed'
    );
  if (!input.confirmed.ordinary)
    throw new AccountFileError(
      'Confirm that this is not a decision, a payment file or a pack'
    );
  const blocked = await blockedFor(claim);
  if (blocked) throw new AccountFileError(blocked, 409, 'not_shown');

  let own;
  try {
    own = await ownFlowOf(claimId, { size: bytes.length, sha256 });
  } catch (error) {
    logger.error('Account file: comparison failed', toErrorMeta(error));
    throw new AccountFileError(
      'The file could not be compared with the decisions and payment files of this claim. Nothing was uploaded; please try again.',
      503,
      'not_compared'
    );
  }
  if (own)
    throw new AccountFileError(`This is ${OWN_FLOW[own]}.`, 409, 'own_flow');

  const s3Key = `claims/${claimId}/account-files/${randomUUID()}.${kind.ext}`;
  await uploadFile(s3Key, bytes, kind.type);
  let result: PublishResult | null = null;
  try {
    result = await db.transaction(async (tx: any) => {
      await lock(tx, claimId);
      const made = await madeBefore(tx, claimId, input, sha256);
      if (made) return made;
      const current: { documentId: string; sha256: string | null }[] = await tx
        .select({
          documentId: claimDocuments.documentId,
          sha256: accountFiles.sha256,
        })
        .from(claimDocuments)
        .leftJoin(
          accountFiles,
          eq(accountFiles.documentId, claimDocuments.documentId)
        )
        .where(
          and(
            eq(claimDocuments.claimId, claimId),
            eq(claimDocuments.documentRole, ACCOUNT_FILE_ROLE)
          )
        )
        .orderBy(asc(claimDocuments.createdAt));
      if (current.some((c) => c.sha256 === sha256))
        throw new AccountFileError(
          'This file is in the client’s account already.',
          409,
          'already_published'
        );
      const replaces = input.replaces?.documentId.toLowerCase();
      if (replaces && !current.some((c) => c.documentId === replaces))
        throw new AccountFileError(
          'The file you want to replace is no longer in the client’s account. Reload the page.',
          409,
          'not_current'
        );
      const [doc] = await tx
        .insert(documents)
        .values({
          // Not the client's: they could otherwise use it as an upload of
          // their own, and it would stay in their list when withdrawn.
          userId: actor.id,
          fileName: input.file.name.slice(-255),
          fileType: kind.type,
          fileSize: bytes.length,
          s3Key,
          documentType: ACCOUNT_FILE_ROLE,
          status: 'completed',
        })
        .returning({ id: documents.id });
      await putCurrentDocument(tx, {
        claimId,
        role: ACCOUNT_FILE_ROLE,
        documentId: doc.id,
        by: actor.id,
        reason,
        keep: current.map((c) => c.documentId).filter((id) => id !== replaces),
      });
      await tx.insert(accountFiles).values({
        claimId,
        documentId: doc.id,
        title,
        sha256,
        requestKey: input.requestKey,
        publishedTo: claim.email,
        publishedBy: actor.id,
      });
      await record(tx, claim, actor, 'account_file_published', {
        documentId: doc.id,
        title,
        fileName: input.file.name,
        ...(replaces ? { replaces, reason } : {}),
      });
      return { documentId: doc.id as string, repeated: false };
    });
    return result!;
  } finally {
    // Only what this call stored and nothing refers to.
    if (!result || result.repeated)
      await deleteFile(s3Key).catch((error) =>
        logger.warn('Unused account file not deleted', toErrorMeta(error))
      );
  }
}

/** Between a deploy and its migration. */
async function notMigrated<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    throw new AccountFileError(
      'The platform is being updated. Please try again in a few minutes.',
      503,
      'updating'
    );
  }
}

/**
 * Takes a file staff published out of the client's account at once. What
 * the client sent, decisions and payout files are not touched here. A
 * repeated call leaves the first reason and time as they are.
 */
export async function withdrawAccountFile(
  claimId: string,
  documentId: string,
  actor: StaffActor,
  why: string
): Promise<{ repeated: boolean }> {
  const reason = why.trim();
  if (!reason) throw new AccountFileError('Give the reason');
  const claim = await claimOf(claimId);
  return notMigrated(() =>
    db.transaction(async (tx: any) => {
      await lock(tx, claimId);
      const [file] = await tx
        .select({
          title: accountFiles.title,
          fileName: documents.fileName,
          current: claimDocuments.id,
        })
        .from(accountFiles)
        .innerJoin(documents, eq(documents.id, accountFiles.documentId))
        .leftJoin(
          claimDocuments,
          and(
            eq(claimDocuments.claimId, accountFiles.claimId),
            eq(claimDocuments.documentId, accountFiles.documentId)
          )
        )
        .where(
          and(
            eq(accountFiles.claimId, claimId),
            eq(accountFiles.documentId, documentId)
          )
        )
        .limit(1);
      if (!file)
        throw new AccountFileError(
          'Only a file staff uploaded to the client’s account can be removed here.',
          404,
          'not_found'
        );
      if (!file.current) return { repeated: true };
      await makeEarlier(tx, { claimId, documentId, by: actor.id, reason });
      await record(tx, claim, actor, 'account_file_withdrawn', {
        documentId,
        title: file.title,
        fileName: file.fileName,
        reason,
      });
      return { repeated: false };
    })
  );
}
