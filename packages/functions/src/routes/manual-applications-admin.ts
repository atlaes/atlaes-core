/**
 * Applications prepared by hand (services/manual-application). Mounted at
 * /api/admin/manual-applications; auth + admin.
 *
 *   GET  /claims/:id   does this claim need another form than the V0901,
 *                      and what was recorded
 *   POST /claims/:id   managers; multipart: outcome (by_hand |
 *                      ordinary_form | taken_back), reason; with by_hand also
 *                      formName and file (PDF)
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { adminMiddleware } from '../middleware/admin';
import { authMiddleware } from '../middleware/auth';
import { requireCapability } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  getManualApplication,
  ManualApplicationError,
  recordManualApplication,
} from '../services/manual-application';
import { MANUAL_OUTCOMES } from '../services/manual-application/rules';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, adminMiddleware);

const id = (c: Context) => c.req.param('id') as string;

function fail(c: Context, error: unknown) {
  if (error instanceof ManualApplicationError)
    return c.json({ success: false, error: error.message }, error.status);
  logger.error('Application by hand: request failed', toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
}

const body = z.object({
  outcome: z.enum(MANUAL_OUTCOMES),
  reason: z.string().trim().min(1).max(2000),
  formName: z.string().trim().nullish(),
});

router.get('/claims/:id', validateUuidParams('id'), async (c) => {
  try {
    return c.json({
      success: true,
      application: await getManualApplication(id(c)),
    });
  } catch (error) {
    return fail(c, error);
  }
});

router.post(
  '/claims/:id',
  validateUuidParams('id'),
  requireCapability('applications.by_hand'),
  async (c) => {
    const form = await c.req.formData().catch(() => null);
    const parsed = body.safeParse({
      outcome: form?.get('outcome'),
      reason: form?.get('reason'),
      formName: form?.get('formName'),
    });
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Choose what was done and write the reason.' },
        400
      );
    const file = form!.get('file');
    try {
      await recordManualApplication(id(c), c.get('user').id, {
        ...parsed.data,
        file: file instanceof File ? file : null,
      });
      return c.json({
        success: true,
        application: await getManualApplication(id(c)),
      });
    } catch (error) {
      return fail(c, error);
    }
  }
);

export default router;
