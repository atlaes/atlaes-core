/**
 * Reminders for unfinished GPR applications (services/application-reminders).
 *
 * Public, mounted at /api/application-reminders:
 *   POST /stop { token }   the button behind "Stop application reminders".
 *   Never a GET: mail programs open links by themselves.
 *
 * Admin, mounted at /api/admin/application-reminders (cases.work):
 *   GET  /figures
 *   POST /claims/:claimId/pause   { paused: boolean }
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { rateLimiter } from '../middleware/rate-limiter';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  ReminderError,
  reminderFigures,
  setRemindersPaused,
  stopReminders,
} from '../services/application-reminders';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', rateLimiter({ windowMs: 60 * 60 * 1000, max: 30 }));

const stopSchema = z.object({ token: z.string().regex(/^[0-9a-f]{48}$/) });

router.post('/stop', async (c) => {
  const parsed = stopSchema.safeParse(await c.req.json().catch(() => ({})));
  try {
    if (parsed.success && (await stopReminders(parsed.data.token)))
      return c.json({ success: true });
    return c.json({ success: false, error: 'This link is not valid.' }, 404);
  } catch (error) {
    logger.error('Stop reminders failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
});

export default router;

export const applicationRemindersAdmin = new Hono();
applicationRemindersAdmin.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('cases.work')
);

applicationRemindersAdmin.get('/figures', async (c) => {
  try {
    return c.json({ success: true, figures: await reminderFigures() });
  } catch (error) {
    logger.error('Reminder figures failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
});

const pauseSchema = z.object({ paused: z.boolean() });

applicationRemindersAdmin.post(
  '/claims/:claimId/pause',
  validateUuidParams('claimId'),
  async (c) => {
    const parsed = pauseSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json({ success: false, error: 'Say whether to pause' }, 400);
    try {
      const reminders = await setRemindersPaused(
        c.req.param('claimId') as string,
        c.get('user').id,
        parsed.data.paused
      );
      return c.json({ success: true, reminders });
    } catch (error) {
      if (error instanceof ReminderError)
        return c.json({ success: false, error: error.message }, error.status);
      logger.error('Reminder pause failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  }
);
