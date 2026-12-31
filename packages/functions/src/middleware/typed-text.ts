/**
 * Reasons and notes staff type about money are kept in the audit log. An
 * account number in one is blanked before the route sees it, and the answer
 * says so (`accountNumberRemoved`), so that the page can tell the person.
 * Only these fields: bank details have fields of their own.
 */

import type { Context, Next } from 'hono';
import { blankBankDetails } from '../services/old-process/bank-details';

const TYPED = new Set([
  'reason',
  'note',
  'evidence',
  'reassignmentReason',
  'notSenderReason',
  'separateReason',
  'duplicateEvidence',
  'externalReference',
  'responsiblePerson',
  'noDeadlineReason',
  'handoffNote',
]);

export async function blankTypedText(c: Context, next: Next): Promise<void> {
  const json =
    c.req.method !== 'GET' &&
    c.req.header('content-type')?.includes('application/json')
      ? await c.req.json().catch(() => null)
      : null;
  let removed = false;
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const clean = Object.fromEntries(
      Object.entries(json as Record<string, unknown>).map(([k, v]) => {
        if (!TYPED.has(k) || typeof v !== 'string') return [k, v];
        const text = blankBankDetails(v);
        removed ||= text !== v;
        return [k, text];
      })
    );
    if (removed) c.req.json = async () => clean as never;
  }
  await next();
  if (
    !removed ||
    !c.res.headers.get('content-type')?.includes('application/json')
  )
    return;
  const { status, headers } = c.res;
  const body = (await c.res.json()) as Record<string, unknown>;
  headers.delete('content-length');
  c.res = new Response(
    JSON.stringify({ ...body, accountNumberRemoved: true }),
    {
      status,
      headers,
    }
  );
}
