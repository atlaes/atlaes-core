/**
 * Staff's answers for the V0901 of a surviving spouse. Mounted at
 * /api/admin/survivor-pack; closed to the caller role
 * (middleware/caller-routes.ts).
 *
 *   GET /claims/:claimId  { applicable, frozenReason, maritalStatus, otherSurvivors }
 *   PUT /claims/:claimId  { maritalStatus, otherSurvivors }
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  getSurvivorAnswers,
  saveSurvivorAnswers,
  survivorAnswersSchema,
  SurvivorPackError,
} from '../services/survivor-pack-admin';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

const claimIdOf = (c: Context) => c.req.param('claimId') as string;
const failed = (c: Context, error: unknown) => {
  if (error instanceof SurvivorPackError)
    return c.json({ success: false, error: error.message }, error.status);
  logger.error('Survivor pack request failed', toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
};

router.get('/claims/:claimId', validateUuidParams('claimId'), async (c) => {
  try {
    const state = await getSurvivorAnswers(claimIdOf(c));
    return c.json({ success: true, ...state });
  } catch (error) {
    return failed(c, error);
  }
});

router.put('/claims/:claimId', validateUuidParams('claimId'), async (c) => {
  const body = survivorAnswersSchema.safeParse(
    await c.req.json().catch(() => null)
  );
  if (!body.success)
    return c.json({ success: false, error: 'Invalid answers' }, 400);
  try {
    const state = await saveSurvivorAnswers(
      claimIdOf(c),
      c.get('user').id,
      body.data
    );
    return c.json({ success: true, ...state });
  } catch (error) {
    return failed(c, error);
  }
});

export default router;
