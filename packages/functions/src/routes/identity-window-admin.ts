/**
 * The identity step of an ordered GPR claim, for staff. Mounted at
 * /api/admin/identity-window; closed to the caller role
 * (middleware/caller-routes.ts).
 *
 *   GET  /uninvited              UninvitedOrders, for Home and Settings
 *   GET  /claims/:claimId        IdentityAdminState
 *   POST /claims/:claimId/check  { note, notify } a reported change is checked
 *   POST /claims/:claimId/invite { reason } the invitation is sent again
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  identityAdminState,
  resolveIdentityChange,
  sendInvitationAgain,
} from '../services/identity-window';
import { uninvitedOrders } from '../services/identity-window/state';
import { answerWith } from './identity-step';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('cases.work')
);

const checkSchema = z.object({
  note: z.string().trim().min(1).max(5000),
  notify: z.boolean().default(false),
});

const inviteSchema = z.object({ reason: z.string().trim().min(1).max(1000) });

router.get('/uninvited', (c) =>
  answerWith(c, async () => ({ orders: await uninvitedOrders() }))
);

router.get('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answerWith(c, async () => ({
    identity: await identityAdminState(c.req.param('claimId') as string),
  }))
);

router.post(
  '/claims/:claimId/check',
  validateUuidParams('claimId'),
  async (c) => {
    const parsed = checkSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json({ success: false, error: 'Write what you checked' }, 400);
    const claimId = c.req.param('claimId') as string;
    return answerWith(c, async () => {
      const { notified } = await resolveIdentityChange(
        claimId,
        c.get('user').id,
        parsed.data
      );
      return { notified, identity: await identityAdminState(claimId) };
    });
  }
);

router.post(
  '/claims/:claimId/invite',
  validateUuidParams('claimId'),
  async (c) => {
    const parsed = inviteSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Write why it is sent again' },
        400
      );
    const claimId = c.req.param('claimId') as string;
    return answerWith(c, async () => {
      await sendInvitationAgain(claimId, c.get('user').id, parsed.data);
      return { identity: await identityAdminState(claimId) };
    });
  }
);

export default router;
