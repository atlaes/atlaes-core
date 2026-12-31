/**
 * "View as customer" (services/customer-view.ts).
 *
 * /api/customer-view, used by the client site, without a session:
 *   POST /open { code }   the one-time code of the link → the access
 *   POST /end  { token }  ends the view
 *
 * /api/admin/customer-views, staff:
 *   POST /claims/:claimId  starts a view → { url, expiresAt }
 *   GET  /                 managers: who looked at which account and when
 *                          (?claimId= for one claim)
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { clientIp, rateLimiter } from '../middleware/rate-limiter';
import { requireCapability, requireRole } from '../middleware/roles';
import { isUuid, validateUuidParams } from '../middleware/validate-uuid';
import {
  CustomerViewError,
  CustomerViewService,
} from '../services/customer-view';
import { logger, toErrorMeta } from '../utils/logger';

const failed = (c: Context, error: unknown) => {
  if (error instanceof CustomerViewError)
    return c.json({ success: false, error: error.message }, error.status);
  logger.error('Staff view request failed', toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
};

const customerView = new Hono();
customerView.use(
  '*',
  rateLimiter({ windowMs: 60 * 1000, max: 30 }),
  async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  }
);

const field = async (c: Context, name: 'code' | 'token') => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.string().min(20).max(100).safeParse(body?.[name]);
  return parsed.success ? parsed.data : '';
};

customerView.post('/open', async (c) => {
  try {
    const opened = await CustomerViewService.open(await field(c, 'code'));
    return c.json({ success: true, ...opened });
  } catch (error) {
    return failed(c, error);
  }
});

customerView.post('/end', async (c) => {
  try {
    await CustomerViewService.end(await field(c, 'token'));
    return c.json({ success: true });
  } catch (error) {
    return failed(c, error);
  }
});

export default customerView;

export const customerViewsAdmin = new Hono();
customerViewsAdmin.use('*', authMiddleware, requireRole('admin'));

customerViewsAdmin.post(
  '/claims/:claimId',
  requireCapability('customer.view_as'),
  validateUuidParams('claimId'),
  async (c) => {
    try {
      const started = await CustomerViewService.start(
        c.req.param('claimId') as string,
        { id: c.get('user').id, ipAddress: clientIp(c).slice(0, 45) }
      );
      c.header('Cache-Control', 'no-store');
      return c.json({ success: true, ...started }, 201);
    } catch (error) {
      return failed(c, error);
    }
  }
);

customerViewsAdmin.get('/', requireCapability('team.view'), async (c) => {
  const claimId = c.req.query('claimId');
  if (claimId !== undefined && !isUuid(claimId))
    return c.json({ success: false, error: 'Claim not found' }, 404);
  try {
    const views = await CustomerViewService.log(claimId);
    return c.json({ success: true, views });
  } catch (error) {
    return failed(c, error);
  }
});
