/**
 * Intake checks of the client's own GPR draft (services/intake-checks.ts).
 * Mounted inside /api/claims.
 *
 *   GET /:id/intake-checks                 warnings and the pension question
 *   PUT /:id/intake-checks/local-pension   { country, answer }
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  LOCAL_PENSION_ANSWERS,
  LOCAL_PENSION_COUNTRIES,
} from '../services/intake-check-rules';
import {
  IntakeCheckError,
  intakeView,
  saveLocalPension,
} from '../services/intake-checks';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();

const answerSchema = z.object({
  country: z.string().refine((c) => c in LOCAL_PENSION_COUNTRIES),
  answer: z.enum(LOCAL_PENSION_ANSWERS),
});

function fail(c: Context, error: unknown) {
  if (error instanceof IntakeCheckError)
    return c.json({ success: false, error: error.message }, error.status);
  logger.error('Intake checks request failed', toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
}

router.get(
  '/:id/intake-checks',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      return c.json({
        success: true,
        intake: await intakeView(c.req.param('id') as string, c.get('user').id),
      });
    } catch (error) {
      return fail(c, error);
    }
  }
);

router.put(
  '/:id/intake-checks/local-pension',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    const parsed = answerSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Please choose one of the answers.' },
        400
      );
    try {
      await saveLocalPension(
        c.req.param('id') as string,
        c.get('user').id,
        parsed.data
      );
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error);
    }
  }
);

export default router;
