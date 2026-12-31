/**
 * Files staff put into the client's account or take out of it again
 * (services/account-files). Mounted at /api/admin/account-files. GPR claims
 * only. Closed to the caller role and the law firm; on a restricted closed
 * case only reading (middleware/closed-case-guard.ts).
 *
 *   GET  /claims/:claimId   { applicable, destination, blocked, files }
 *   POST /claims/:claimId   multipart: file, title, requestKey,
 *                           confirmedEmail, confirmedSha256,
 *                           confirmedOrdinary ("true"), replaces?,
 *                           replaceReason?
 *   POST /claims/:claimId/:documentId/withdraw   { reason }
 *
 * Staff open a file, withdrawn ones included, with the ordinary
 * GET /api/admin/claims/:id/documents/:docId/download.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  AccountFileError,
  accountFilesState,
  publishAccountFile,
  withdrawAccountFile,
  type StaffActor,
} from '../services/account-files';
import { ACCOUNT_FILE_LIMITS } from '../services/account-files/rules';
import { portalClientIp } from '../services/totp/portal-guard';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));
const mayWrite = requireCapability('customer.contact');

const param = (c: Context, name: string) => c.req.param(name) as string;
const actorOf = (c: Context): StaffActor => ({
  id: c.get('user').id,
  ipAddress: portalClientIp(c)?.slice(0, 45) ?? null,
});

async function answer(c: Context, run: () => Promise<object>) {
  try {
    return c.json({ success: true, ...(await run()) });
  } catch (error) {
    if (error instanceof AccountFileError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Account file request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const invalid = (c: Context, error: z.ZodError) =>
  c.json(
    { success: false, error: error.issues[0]?.message ?? 'Validation failed' },
    400
  );

const required = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);

const publishBody = z
  .object({
    title: required('Give the name the client sees', ACCOUNT_FILE_LIMITS.title),
    requestKey: z.string().uuid('Reload the page and try again'),
    confirmedEmail: required('Confirm the client’s account', 255),
    confirmedSha256: z
      .string({ required_error: 'Look at the preview first' })
      .regex(/^[0-9a-f]{64}$/i, 'Look at the preview first'),
    confirmedOrdinary: z.string().optional(),
    replaces: z.string().uuid().optional(),
    replaceReason: z.string().max(ACCOUNT_FILE_LIMITS.reason).optional(),
  })
  .refine((b) => !b.replaces || b.replaceReason?.trim(), {
    message: 'Say why the earlier file is replaced',
  });

router.get('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, () => accountFilesState(param(c, 'claimId')))
);

router.post(
  '/claims/:claimId',
  validateUuidParams('claimId'),
  mayWrite,
  async (c) => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get('file');
    if (!form || !(file instanceof File))
      return c.json({ success: false, error: 'Choose a file' }, 400);
    if (file.size > ACCOUNT_FILE_LIMITS.bytes)
      return c.json(
        { success: false, error: 'The file is larger than 10 MB' },
        400
      );
    const parsed = publishBody.safeParse(
      Object.fromEntries(
        [...form.entries()].filter(([, v]) => typeof v === 'string' && v !== '')
      )
    );
    if (!parsed.success) return invalid(c, parsed.error);
    const b = parsed.data;
    return answer(c, async () =>
      publishAccountFile(param(c, 'claimId'), actorOf(c), {
        file: { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) },
        title: b.title,
        requestKey: b.requestKey.toLowerCase(),
        confirmed: {
          email: b.confirmedEmail,
          sha256: b.confirmedSha256,
          ordinary: b.confirmedOrdinary === 'true',
        },
        replaces: b.replaces
          ? { documentId: b.replaces, reason: b.replaceReason ?? '' }
          : null,
      })
    );
  }
);

router.post(
  '/claims/:claimId/:documentId/withdraw',
  validateUuidParams('claimId', 'documentId'),
  mayWrite,
  async (c) => {
    const parsed = z
      .object({
        reason: required('Give the reason', ACCOUNT_FILE_LIMITS.reason),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return invalid(c, parsed.error);
    return answer(c, () =>
      withdrawAccountFile(
        param(c, 'claimId'),
        param(c, 'documentId'),
        actorOf(c),
        parsed.data.reason
      )
    );
  }
);

export default router;
