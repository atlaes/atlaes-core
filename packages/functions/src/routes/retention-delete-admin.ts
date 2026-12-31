/**
 * Deletion of approved retention items. Mounted at
 * /api/admin/privacy/deletion by routes/privacy-admin.ts, behind its staff
 * check. Managers (privacy.manage) only.
 *
 *   GET  /settings                   the switch for live deletion
 *   PUT  /settings                   { on, reason, confirm? }
 *   GET  /batches/:id                what became of the approved items
 *   POST /batches/:id                { confirm, since? } the next items
 *   POST /files/retry                { confirm }
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireCapability } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { DeletionSettingsService } from '../services/privacy/deletion-settings';
import { RetentionDeleteService } from '../services/privacy/retention-delete';
import { answer } from './privacy-answer';

const router = new Hono();
router.use('*', requireCapability('privacy.manage'));
const uuid = validateUuidParams('id');
const id = (c: Context) => c.req.param('id') as string;
const nothing = z.object({});
const confirm = z.string({ required_error: 'Confirm the deletion' }).max(50);

router.get('/settings', (c) =>
  answer(c, nothing, async () => ({
    live: await DeletionSettingsService.live(),
  }))
);
router.put('/settings', (c) =>
  answer(
    c,
    z.object({
      on: z.boolean(),
      reason: z.string({ required_error: 'Say why' }).trim().max(1000),
      confirm: z.string().max(50).nullish(),
    }),
    async (data, viewer) => ({
      live: await DeletionSettingsService.setLive(data, viewer),
    })
  )
);
router.get('/batches/:id', uuid, (c) =>
  answer(c, nothing, async () => ({
    deletion: await RetentionDeleteService.view(id(c)),
  }))
);
router.post('/batches/:id', uuid, (c) =>
  answer(
    c,
    z.object({ confirm, since: z.string().datetime().nullish() }),
    (data, viewer) => RetentionDeleteService.run(id(c), data, viewer)
  )
);
router.post('/files/retry', (c) =>
  answer(c, z.object({ confirm }), (data, viewer) =>
    RetentionDeleteService.retryFiles(data.confirm, viewer)
  )
);

export default router;
