/**
 * Deletion of approved retention items. Mounted at
 * /api/admin/privacy/deletion by routes/privacy-admin.ts, behind its staff
 * check. Managers (privacy.manage) only.
 *
 *   GET  /settings                   both switches, files that wait
 *   PUT  /settings                   { kind, on, reason, confirm? }
 *   GET  /batches/:id                what became of the approved items
 *   POST /batches/:id                { confirm, since? } the next items
 *   POST /files/retry                { kind, confirm }
 *   PUT  /notices                    { startOn } first day, null: off
 *   GET  /batches/:id/notices
 *   POST /notices/:id/returned       the e-mail came back
 *   POST /notices/:id/resolve        { decision, note }
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireCapability } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { DeletionNoticeService } from '../services/privacy/deletion-notices';
import {
  DeletionSettingsService,
  noticesStartOn,
} from '../services/privacy/deletion-settings';
import { RetentionDeleteService } from '../services/privacy/retention-delete';
import { filesWaiting } from '../services/privacy/erase-files';
import { NOTICE_LINES } from '../services/client-mails/deletion-notice';
import { answer } from './privacy-answer';

const router = new Hono();
router.use('*', requireCapability('privacy.manage'));
const uuid = validateUuidParams('id');
const id = (c: Context) => c.req.param('id') as string;
const nothing = z.object({});
const kind = z.enum(['retention', 'test_data']);
const confirm = z.string({ required_error: 'Confirm the deletion' }).max(50);

router.get('/settings', (c) =>
  answer(c, nothing, async () => ({
    live: await DeletionSettingsService.switch('retention'),
    testData: await DeletionSettingsService.switch('test_data'),
    filesWaiting: {
      retention: await filesWaiting('retention'),
      test_data: await filesWaiting('test_data'),
    },
    noticesStartOn: await noticesStartOn(),
    noticeLines: NOTICE_LINES,
  }))
);
router.put('/settings', (c) =>
  answer(
    c,
    z.object({
      kind,
      on: z.boolean(),
      reason: z.string({ required_error: 'Say why' }).trim().max(1000),
      confirm: z.string().max(50).nullish(),
    }),
    async (data, viewer) => ({
      changed: await DeletionSettingsService.setLive(data, viewer),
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
  answer(c, z.object({ kind, confirm }), (data, viewer) =>
    RetentionDeleteService.retryFiles(data.kind, data.confirm, viewer)
  )
);
router.put('/notices', (c) =>
  answer(
    c,
    z.object({ startOn: z.string().max(10).nullable() }),
    async (data, viewer) => ({
      noticesStartOn: await DeletionSettingsService.setNoticesStart(
        data.startOn,
        viewer
      ),
    })
  )
);
router.get('/batches/:id/notices', uuid, (c) =>
  answer(c, nothing, async () => ({
    notices: await DeletionNoticeService.list(id(c)),
  }))
);
router.post('/notices/:id/returned', uuid, (c) =>
  answer(c, nothing, async (_data, viewer) => {
    await DeletionNoticeService.returned(id(c), viewer);
    return {};
  })
);
router.post('/notices/:id/resolve', uuid, (c) =>
  answer(
    c,
    z.object({
      decision: z.enum(['informed', 'kept']),
      note: z.string({ required_error: 'Add a note' }).max(1000),
    }),
    async (data, viewer) => {
      await DeletionNoticeService.resolve(id(c), data, viewer);
      return {};
    }
  )
);

export default router;
