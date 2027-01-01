/**
 * "After the update" (services/move-check). Mounted at
 * /api/admin/move-check; managers only.
 *
 *   GET  /        what was under way, per kind; changes nothing
 *   POST /tasks   { confirm: true }: staff tasks for that work
 *   POST /mails   { send: true, seen } or { send: false }: may the daily run
 *                 write to clients about payouts from before the update
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import {
  moveCheck,
  openOlderTasks,
  setOlderMails,
} from '../services/move-check';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  // The counts cover the payout accounts and settings as well.
  requireCapability('settings.edit')
);

router.get('/', async (c) => {
  try {
    return c.json({ success: true, check: await moveCheck() });
  } catch (error) {
    logger.error('Move check failed', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Could not load the check after the update' },
      500
    );
  }
});

router.post('/tasks', requireCapability('tasks.manage'), async (c) => {
  const body = await c.req.json().catch(() => null);
  if (body?.confirm !== true)
    return c.json({ success: false, error: 'Confirm it first' }, 400);
  try {
    const result = await openOlderTasks(c.get('user').id);
    return c.json({ success: true, ...result });
  } catch (error) {
    logger.error('Tasks after the update not opened', toErrorMeta(error));
    return c.json(
      {
        success: false,
        error: 'Not all tasks could be opened. You can start it again.',
      },
      500
    );
  }
});

router.post('/mails', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (
    typeof body?.send !== 'boolean' ||
    (body.send && typeof body.seen !== 'string')
  )
    return c.json({ success: false, error: 'Confirm the list first' }, 400);
  try {
    const done = await setOlderMails(body.send, body.seen ?? null, {
      id: c.get('user').id,
    });
    return done
      ? c.json({ success: true })
      : c.json(
          {
            success: false,
            error: 'The list has changed. Read it again, then confirm.',
          },
          409
        );
  } catch (error) {
    logger.error('Older payout e-mails not switched', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not save it' }, 500);
  }
});

export default router;
