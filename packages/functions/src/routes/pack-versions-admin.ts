/**
 * The law firm's submission packs of a claim, for staff. Mounted at
 * /api/admin/pack-versions; closed to the caller role
 * (middleware/caller-routes.ts), files of a closed case are restricted
 * (middleware/closed-case-guard.ts).
 *
 *   GET /claims/:claimId                 { versions }, newest first
 *   GET /claims/:claimId/:versionId/file { downloadUrl, fileName }
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  PackOutOfDateError,
  PackVersionsService,
} from '../services/pack-versions';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

const param = (c: Context, name: string) => c.req.param(name) as string;
const failed = (c: Context, error: unknown) => {
  logger.error('Pack versions request failed', toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
};

router.get('/claims/:claimId', validateUuidParams('claimId'), async (c) => {
  try {
    const versions = await PackVersionsService.list(param(c, 'claimId'));
    return c.json({ success: true, versions });
  } catch (error) {
    return failed(c, error);
  }
});

router.get(
  '/claims/:claimId/:versionId/file',
  validateUuidParams('claimId', 'versionId'),
  async (c) => {
    try {
      const file = await PackVersionsService.openForStaff(
        param(c, 'claimId'),
        param(c, 'versionId'),
        c.get('user').id
      );
      if (!file) return c.json({ success: false, error: 'Not found' }, 404);
      return c.json({ success: true, ...file });
    } catch (error) {
      if (error instanceof PackOutOfDateError)
        return c.json({ success: false, error: error.message }, 409);
      return failed(c, error);
    }
  }
);

export default router;
