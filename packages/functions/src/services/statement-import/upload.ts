/** Reads an uploaded statement from the request, for the firm and staff. */

import type { Context } from 'hono';
import { STATEMENT_MAX_BYTES } from '../payout-queue/config';
import { statementFormat, StatementUploadError } from './receive';

export async function readStatementUpload(
  c: Context
): Promise<{ fileName: string; buf: Buffer; form: FormData }> {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    throw new StatementUploadError(
      'wrong_format',
      'Invalid upload: no file provided'
    );
  }
  const files = [...form.getAll('file'), ...form.getAll('files')].filter(
    (f) => typeof f !== 'string'
  ) as unknown as File[];
  if (files.length > 1)
    throw new StatementUploadError(
      'one_file',
      'Invalid upload: choose one statement at a time'
    );
  const [file] = files;
  if (!file)
    throw new StatementUploadError(
      'wrong_format',
      'Invalid upload: no file provided'
    );
  statementFormat(file.name);
  if (file.size > STATEMENT_MAX_BYTES)
    throw new StatementUploadError(
      'too_large',
      'Invalid upload: file larger than 5 MB'
    );
  return {
    fileName: file.name,
    buf: Buffer.from(await file.arrayBuffer()),
    form,
  };
}
