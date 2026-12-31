/**
 * Deletes the stored files of rows that are gone (shared.retention_files,
 * written in the transaction that deleted the rows). A file that could not
 * be deleted stays on the list and is tried again when a manager asks.
 */

import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { retentionFiles } from '../../drizzle/schema/retention-deletion';
import { logger } from '../../utils/logger';
import { eraseStoredFile } from '../../utils/s3-erase';
import { liveDeletionOn } from './deletion-settings';
import type { Tx } from './erase';

/** Kept small: it runs within one request. */
export const FILES_PER_REQUEST = 100;

export const errorName = (error: unknown): string => {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  const code = (error as { code?: unknown } | null)?.code ?? cause?.code;
  // Never the message: it can contain a file name or a value.
  return `${error instanceof Error ? error.name : 'Error'}${typeof code === 'string' ? ` ${code}` : ''}`.slice(
    0,
    100
  );
};

export async function filesWaiting(deletionIds?: string[]): Promise<number> {
  if (deletionIds && !deletionIds.length) return 0;
  const [row] = await db
    .select({ n: count() })
    .from(retentionFiles)
    .where(
      and(
        isNull(retentionFiles.deletedAt),
        deletionIds
          ? inArray(retentionFiles.deletionId, deletionIds)
          : undefined
      )
    );
  return row?.n ?? 0;
}

export async function eraseWaitingFiles(
  deletionIds?: string[]
): Promise<{ deleted: number; failed: number; off: boolean }> {
  const result = { deleted: 0, failed: 0, off: false };
  if (deletionIds && !deletionIds.length) return result;
  const waiting: { id: string }[] = await db
    .select({ id: retentionFiles.id })
    .from(retentionFiles)
    .where(
      and(
        isNull(retentionFiles.deletedAt),
        deletionIds
          ? inArray(retentionFiles.deletionId, deletionIds)
          : undefined
      )
    )
    .orderBy(asc(retentionFiles.attempts), asc(retentionFiles.createdAt))
    .limit(FILES_PER_REQUEST);
  for (const { id } of waiting) {
    const state = await db.transaction(async (tx: Tx) => {
      if (!(await liveDeletionOn(tx))) return 'off';
      const [file] = await tx
        .select()
        .from(retentionFiles)
        .where(and(eq(retentionFiles.id, id), isNull(retentionFiles.deletedAt)))
        .for('update', { skipLocked: true });
      if (!file) return 'taken';
      const attempts = sql`${retentionFiles.attempts} + 1`;
      try {
        await eraseStoredFile(file.objectKey);
      } catch (error) {
        const lastError = errorName(error);
        logger.error('Stored file not deleted', { fileId: id, lastError });
        await tx
          .update(retentionFiles)
          .set({ attempts, lastError })
          .where(eq(retentionFiles.id, id));
        return 'failed';
      }
      await tx
        .update(retentionFiles)
        .set({
          attempts,
          lastError: null,
          objectKey: null,
          deletedAt: new Date(),
        })
        .where(eq(retentionFiles.id, id));
      return 'deleted';
    });
    if (state === 'off') return { ...result, off: true };
    if (state === 'deleted') result.deleted += 1;
    if (state === 'failed') result.failed += 1;
  }
  return result;
}
