/**
 * ATLAES check before the law firm (services/claim-review.ts).
 * Mounted at /api/admin/review; auth + admin like routes/admin.ts. Any
 * admin may approve (owner, 15 Dec 2026).
 *
 *   GET  /claims/:id                     review state (checklist, correction,
 *                                        filing date, release + blocker)
 *   PUT  /claims/:id/checks              GPR: { item, answer: ok | not_ok |
 *                                        null, note?, seen } — one point of
 *                                        the checklist, saved at once
 *   PUT  /claims/:id/a1002-date          GPR: { certifiedOn: YYYY-MM-DD |
 *                                        null, seen }
 *   POST /claims/:id/approve             { checklist? } → refused while a
 *                                        point is open and, for GPR, while a
 *                                        correction is with the client. GPR
 *                                        then waits for
 *                                        POST /api/admin/claims/:id/law-firm/
 *                                        release; others are released now or
 *                                        on the filing date
 *   POST /claims/:id/request-correction  { message, documentRole?, part?,
 *                                        accepts?, dueDate? }, or several:
 *                                        { items: [...], dueDate? }
 *                                        → client e-mail + account task; a
 *                                        released case is taken back (GPR:
 *                                        held in the firm's portal)
 *   POST /claims/:id/close-correction    close the client tasks (sorted
 *                                        another way); back to "to check"
 *   PUT  /claims/:id/file-from           { fileFrom: YYYY-MM-DD | null }; 403
 *                                        for a date a manager decided, without
 *                                        `claims.decide`
 *   GET  /claims/:id/preview-pack        the firm's pack, stamped PREVIEW,
 *                                        built on demand (application/pdf)
 *   POST /claims/:id/documents/replace   multipart: file, role — replaces a
 *                                        claim document; resets the pack
 *   POST /claims/:id/documents/:documentId/verify
 *                                        staff looked at a file the automatic
 *                                        check could not confirm
 *   POST /claims/:id/reset-pack          { reason? } — discard the firm pack
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { adminMiddleware } from '../middleware/admin';
import { staffRoleOf } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { logger, toErrorMeta } from '../utils/logger';
import { can } from '../utils/staff-roles';
import { ClaimReviewService } from '../services/claim-review';
import { recheckA1002 } from '../services/a1002-watch';
import { answerCheck, recordCertificationDate } from '../services/claim-checks';
import { ClientRequestError, LIMITS } from '../services/client-requests';
import { StaffTaskError } from '../services/staff-tasks';
import { verifyUpload } from '../services/unchecked-uploads';

const router = new Hono();
router.use('*', authMiddleware, adminMiddleware);

const userId = (c: Context) => (c.get('user') as { id: string }).id;
const id = (c: Context) => c.req.param('id') as string;

function fail(c: Context, error: unknown, label: string) {
  const message = error instanceof Error ? error.message : `${label} failed`;
  if (error instanceof ClientRequestError) {
    return c.json({ success: false, error: message }, error.status);
  }
  if (error instanceof StaffTaskError) {
    return c.json(
      { success: false, error: message, code: error.code },
      error.status
    );
  }
  if (message === 'Claim not found') {
    return c.json({ success: false, error: message }, 404);
  }
  if (message.startsWith('Invalid')) {
    return c.json({ success: false, error: message }, 400);
  }
  logger.error(`[ClaimReview] ${label} failed`, toErrorMeta(error));
  return c.json({ success: false, error: `${label} failed` }, 500);
}

async function json(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

const approveBody = z.object({
  checklist: z.record(z.string(), z.boolean()).optional(),
});
const correctionItem = z.object({
  message: z.string().trim().min(1).max(4000),
  documentRole: z.string().max(40).nullish(),
  part: z.string().trim().max(LIMITS.part).nullish(),
  accepts: z.enum(['files', 'text', 'both']).optional(),
});
const correctionBody = z.union([
  z.object({
    items: z.array(correctionItem).min(1).max(10),
    dueDate: isoDate.nullish(),
  }),
  correctionItem.extend({ dueDate: isoDate.nullish() }),
]);
const version = z.string().max(4000);
const checkBody = z.object({
  item: z.string().max(40),
  answer: z.enum(['ok', 'not_ok']).nullable(),
  note: z.string().trim().max(1000).nullish(),
  seen: version,
});
const a1002DateBody = z.object({
  certifiedOn: isoDate.nullable(),
  seen: version,
});
const fileFromBody = z.object({ fileFrom: isoDate.nullable() });
const resetBody = z.object({ reason: z.string().max(500).optional() });

function badRequest(c: Context, error: z.ZodError) {
  return c.json(
    {
      success: false,
      error: `Invalid input: ${error.issues.map((i) => i.message).join(', ')}`,
    },
    400
  );
}

const state = async (claimId: string) => ClaimReviewService.getState(claimId);

router.get('/claims/:id', validateUuidParams('id'), async (c) => {
  try {
    return c.json({ success: true, review: await state(id(c)) });
  } catch (error) {
    return fail(c, error, 'Loading the check');
  }
});

router.put('/claims/:id/checks', validateUuidParams('id'), async (c) => {
  const parsed = checkBody.safeParse(await json(c));
  if (!parsed.success) return badRequest(c, parsed.error);
  try {
    await answerCheck(id(c), userId(c), parsed.data);
    return c.json({ success: true, review: await state(id(c)) });
  } catch (error) {
    return fail(c, error, 'Saving the check');
  }
});

router.put('/claims/:id/a1002-date', validateUuidParams('id'), async (c) => {
  const parsed = a1002DateBody.safeParse(await json(c));
  if (!parsed.success) return badRequest(c, parsed.error);
  try {
    await recordCertificationDate(id(c), userId(c), parsed.data);
    await recheckA1002(id(c));
    return c.json({ success: true, review: await state(id(c)) });
  } catch (error) {
    return fail(c, error, 'Saving the certification date');
  }
});

router.post('/claims/:id/approve', validateUuidParams('id'), async (c) => {
  const parsed = approveBody.safeParse(await json(c));
  if (!parsed.success) return badRequest(c, parsed.error);
  try {
    const result = await ClaimReviewService.approve(id(c), userId(c), {
      checklist: parsed.data.checklist,
    });
    return c.json({ success: true, ...result, review: await state(id(c)) });
  } catch (error) {
    return fail(c, error, 'Approving the claim');
  }
});

router.post(
  '/claims/:id/request-correction',
  validateUuidParams('id'),
  async (c) => {
    const parsed = correctionBody.safeParse(await json(c));
    if (!parsed.success) return badRequest(c, parsed.error);
    try {
      const result = await ClaimReviewService.requestCorrection(
        id(c),
        userId(c),
        parsed.data
      );
      return c.json({ success: true, ...result, review: await state(id(c)) });
    } catch (error) {
      return fail(c, error, 'Requesting the correction');
    }
  }
);

router.post(
  '/claims/:id/close-correction',
  validateUuidParams('id'),
  async (c) => {
    try {
      await ClaimReviewService.closeCorrection(id(c), userId(c));
      return c.json({ success: true, review: await state(id(c)) });
    } catch (error) {
      return fail(c, error, 'Closing the correction');
    }
  }
);

router.put('/claims/:id/file-from', validateUuidParams('id'), async (c) => {
  const parsed = fileFromBody.safeParse(await json(c));
  if (!parsed.success) return badRequest(c, parsed.error);
  try {
    const result = await ClaimReviewService.setFileFrom(
      id(c),
      userId(c),
      parsed.data.fileFrom,
      { mayChangeDecided: can(await staffRoleOf(c), 'claims.decide') }
    );
    return c.json({ success: true, ...result, review: await state(id(c)) });
  } catch (error) {
    return fail(c, error, 'Saving the filing date');
  }
});

router.get('/claims/:id/preview-pack', validateUuidParams('id'), async (c) => {
  try {
    const { bytes, fileName, warnings } = await ClaimReviewService.previewPack(
      id(c),
      userId(c)
    );
    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${fileName.replace(/[^\w.-]/g, '_')}"`,
        'Cache-Control': 'no-store',
        // The body is the PDF; a header carries ASCII only.
        'X-Pack-Warnings': encodeURIComponent(JSON.stringify(warnings)),
      },
    });
  } catch (error) {
    return fail(c, error, 'Building the preview');
  }
});

router.post(
  '/claims/:id/documents/replace',
  validateUuidParams('id'),
  async (c) => {
    try {
      const form = await c.req.formData();
      const file = form.get('file');
      const role = form.get('role');
      if (!file || !(file instanceof File)) {
        return c.json({ success: false, error: 'No file provided' }, 400);
      }
      if (typeof role !== 'string') {
        return c.json(
          { success: false, error: 'Invalid document: role missing' },
          400
        );
      }
      const result = await ClaimReviewService.replaceDocument(
        id(c),
        userId(c),
        file,
        role
      );
      return c.json({ success: true, ...result, review: await state(id(c)) });
    } catch (error) {
      return fail(c, error, 'Replacing the document');
    }
  }
);

router.post(
  '/claims/:id/documents/:documentId/verify',
  validateUuidParams('id', 'documentId'),
  async (c) => {
    try {
      await verifyUpload(id(c), c.req.param('documentId') as string, userId(c));
      return c.json({ success: true, review: await state(id(c)) });
    } catch (error) {
      return fail(c, error, 'Verifying the upload');
    }
  }
);

router.post('/claims/:id/reset-pack', validateUuidParams('id'), async (c) => {
  const parsed = resetBody.safeParse(await json(c));
  if (!parsed.success) return badRequest(c, parsed.error);
  try {
    const result = await ClaimReviewService.resetPack(
      id(c),
      userId(c),
      parsed.data.reason ?? ''
    );
    return c.json({ success: true, ...result, review: await state(id(c)) });
  } catch (error) {
    return fail(c, error, 'Resetting the pack');
  }
});

export default router;
