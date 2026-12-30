/**
 * Receiving a bank statement (handover v1.2 ch. 07 and 11): the file is
 * stored first, and that alone is what the uploader is told. Whatever goes
 * wrong when it is processed afterwards is for ATLAES.
 *
 * The same file (by its content, not its name) is one import for ever: it
 * keeps the date it came first. A file that could not be stored is no
 * receipt; its row only shows staff that somebody tried.
 */

import { createHash, randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { uploadFile } from '../../utils/s3';
import {
  statementImports,
  type StatementImportRow,
} from '../../drizzle/schema/payout-queue';

export type StatementUploadCode =
  | 'one_file'
  | 'wrong_format'
  | 'empty_file'
  | 'too_large'
  | 'not_stored';

export class StatementUploadError extends Error {
  constructor(
    readonly code: StatementUploadCode,
    message: string,
    readonly status: 400 | 503 = 400
  ) {
    super(message);
  }
}

/** Statements of a firm are stored and processed one after the other. */
export const lockStatements = (tx: any, firmId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`statement-import:${firmId}`}, 0))`
  );

/** By the name; what is inside is checked when the file is processed. */
export function statementFormat(fileName: string): 'xlsx' | 'csv' {
  const kind = /\.(xlsx|csv)$/i.exec(fileName)?.[1].toLowerCase();
  if (!kind)
    throw new StatementUploadError(
      'wrong_format',
      'Invalid file: choose an .xlsx or .csv file'
    );
  return kind as 'xlsx' | 'csv';
}

const safeName = (fileName: string) =>
  fileName.replace(/[^\w.\-]+/g, '_').slice(-200);

export const statementKey = (
  row: Pick<StatementImportRow, 'id' | 'lawFirmId' | 'fileName'>
) => `law-firm/${row.lawFirmId}/statements/${row.id}/${safeName(row.fileName)}`;

export async function receiveStatement(input: {
  firmId: string;
  userId: string;
  fileName: string;
  buf: Buffer;
  via: 'firm' | 'staff';
}): Promise<{ row: StatementImportRow; repeat: boolean }> {
  const fileKind = statementFormat(input.fileName);
  if (!input.buf.length)
    throw new StatementUploadError(
      'empty_file',
      'Invalid file: the file is empty'
    );
  const fileHash = createHash('sha256').update(input.buf).digest('hex');

  const received = await db.transaction(async (tx: any) => {
    await lockStatements(tx, input.firmId);
    const [known]: StatementImportRow[] = await tx
      .select()
      .from(statementImports)
      .where(
        and(
          eq(statementImports.lawFirmId, input.firmId),
          eq(statementImports.fileHash, fileHash)
        )
      )
      .limit(1);
    if (known && known.state !== 'not_stored')
      return { row: known, repeat: true };

    const id = known?.id ?? randomUUID();
    const fileName = input.fileName.slice(-255);
    const key = statementKey({ id, lawFirmId: input.firmId, fileName });
    let stored = true;
    try {
      await uploadFile(
        key,
        input.buf,
        fileKind === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'text/csv'
      );
    } catch (error) {
      logger.error('[Statement] file upload failed', toErrorMeta(error));
      stored = false;
    }
    const values = {
      uploadedBy: input.userId,
      uploadedVia: input.via,
      fileName,
      fileKind,
      s3Key: stored ? key : null,
      state: stored ? ('received' as const) : ('not_stored' as const),
      error: stored
        ? null
        : 'The file could not be stored. The uploader was asked to try again.',
      createdAt: new Date(),
    };
    const [row]: StatementImportRow[] = known
      ? await tx
          .update(statementImports)
          .set(values)
          .where(eq(statementImports.id, id))
          .returning()
      : await tx
          .insert(statementImports)
          .values({
            ...values,
            id,
            lawFirmId: input.firmId,
            fileHash,
            columnMap: {},
          })
          .returning();
    return { row, repeat: false };
  });
  if (received.row.state === 'not_stored')
    throw new StatementUploadError(
      'not_stored',
      'The file could not be stored. Please try again.',
      503
    );
  return received;
}
