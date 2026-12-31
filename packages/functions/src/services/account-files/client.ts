/**
 * The client's side of the files staff put into the account: the entry in
 * the document list and its link. The link is one of our own
 * (utils/file-link.ts), not a presigned storage URL: those cannot be taken
 * back, and a withdrawn file has to stop at once.
 */

import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  currentFileAudience,
  fileLinkUrl,
  type FileAudience,
} from '../../utils/file-link';
import { whenTableExists } from '../../utils/missing-table';
import { getPresignedUrl } from '../../utils/s3';
import { accountFiles } from '../../drizzle/schema/account-files';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import { auditLogs } from '../../drizzle/schema/shared';
import { ACCOUNT_FILE_LINK_SECONDS, ACCOUNT_FILE_ROLE } from './rules';

type ClientLink = Extract<FileAudience, { kind: 'client' }>;

/** Names by document, as staff gave them. */
export async function accountFileTitles(
  claimId: string
): Promise<Map<string, string>> {
  const rows = await whenTableExists<{ documentId: string; title: string }[]>(
    () =>
      db
        .select({
          documentId: accountFiles.documentId,
          title: accountFiles.title,
        })
        .from(accountFiles)
        .where(eq(accountFiles.claimId, claimId)),
    []
  );
  return new Map(rows.map((r) => [r.documentId, r.title]));
}

/** The entry in the client's document list. */
export async function accountFileEntry(
  claim: { id: string; userId: string },
  d: {
    cd: { createdAt: Date | null };
    document: {
      id: string;
      fileName: string;
      fileType: string;
      fileSize: number;
      s3Key: string;
    };
  },
  titles: ReadonlyMap<string, string>
) {
  const { s3Key, ...file } = d.document;
  return {
    id: file.id,
    fileName: file.fileName,
    fileType: file.fileType,
    fileSize: file.fileSize,
    kind: 'claim' as const,
    role: ACCOUNT_FILE_ROLE,
    title: titles.get(file.id) ?? file.fileName,
    createdAt: d.cd.createdAt,
    // Staff looking at the account get a staff link: it is checked by their
    // own rights and is not the client opening it.
    url: currentFileAudience()
      ? await getPresignedUrl(s3Key, ACCOUNT_FILE_LINK_SECONDS)
      : fileLinkUrl(
          {
            kind: 'client',
            userId: claim.userId,
            claimId: claim.id,
            documentId: file.id,
          },
          s3Key,
          ACCOUNT_FILE_LINK_SECONDS
        ),
  };
}

/** Still published, on a claim that is still this client's. */
export async function accountFileOpenToClient(a: ClientLink): Promise<boolean> {
  const [row] = await db
    .select({ id: claimDocuments.id })
    .from(claimDocuments)
    .innerJoin(claimsTable, eq(claimsTable.id, claimDocuments.claimId))
    .where(
      and(
        eq(claimDocuments.claimId, a.claimId),
        eq(claimDocuments.documentId, a.documentId),
        eq(claimDocuments.documentRole, ACCOUNT_FILE_ROLE),
        eq(claimsTable.userId, a.userId)
      )
    )
    .limit(1);
  return !!row;
}

export const ACCOUNT_FILE_OPENED = 'account_file_opened';

/** Who saw what, for a file that should not have been there. */
export async function recordAccountFileOpened(
  a: ClientLink,
  ip: string | null | undefined
): Promise<void> {
  await db.insert(auditLogs).values({
    userId: a.userId,
    action: ACCOUNT_FILE_OPENED,
    resource: 'claim',
    resourceId: a.claimId,
    details: { documentId: a.documentId },
    ipAddress: ip?.slice(0, 45) ?? null,
  });
}
