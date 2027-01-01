/**
 * Test claims and accounts, removed by a manager. Mounted at
 * /api/admin/privacy/test-data by routes/privacy-admin.ts, behind its staff
 * check. Managers (privacy.manage) only.
 *
 *   GET  /?q=        clients to select from
 *   GET  /log        what was removed so far
 *   POST /preview    { claimIds, userIds } what would go; changes nothing
 *   POST /remove     the same, with { fingerprint, confirm, reason }
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { requireCapability } from '../middleware/roles';
import { TestDataService } from '../services/privacy/test-data';
import { answer } from './privacy-answer';

const router = new Hono();
router.use('*', requireCapability('privacy.manage'));
const ids = z.array(z.string().uuid()).max(100).default([]);
const selection = z.object({ claimIds: ids, userIds: ids });

router.get('/', (c) =>
  answer(
    c,
    z.object({ q: z.string({ required_error: 'Enter a name' }).max(200) }),
    async ({ q }) => ({ found: await TestDataService.search(q) })
  )
);
router.get('/log', (c) =>
  answer(c, z.object({}), async () => ({ log: await TestDataService.log() }))
);
router.post('/preview', (c) =>
  answer(c, selection, async (data) => ({
    preview: await TestDataService.preview(data),
  }))
);
router.post('/remove', (c) =>
  answer(
    c,
    selection.extend({
      fingerprint: z.string().max(100),
      confirm: z.string({ required_error: 'Confirm the deletion' }).max(50),
      reason: z.string({ required_error: 'Say who agreed' }).max(1000),
    }),
    (data, viewer) => TestDataService.remove(data, viewer)
  )
);

export default router;
