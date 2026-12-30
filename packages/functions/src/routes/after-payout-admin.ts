/**
 * After the payout (launch handover ch. 08 and 09), mounted in
 * payout-admin.ts, which checks the login and the role.
 *
 *   GET /claims/:id/review-invitation   sent when, or why not
 *   PUT /claims/:id/review-opt-out      { optedOut, note }: the client said so
 *
 * There is no way to send, skip or repeat an invitation by hand: the same
 * rules apply to every client.
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ReviewInvitationService } from '../services/payout-emails/review-invitation';
import { payoutFail, pid } from './payout';

const router = new Hono();

router.get(
  '/claims/:id/review-invitation',
  validateUuidParams('id'),
  async (c) => {
    try {
      return c.json({
        success: true,
        invitation: await ReviewInvitationService.view(pid(c, 'id')),
      });
    } catch (error) {
      return payoutFail(c, error, 'Admin review invitation');
    }
  }
);

router.put(
  '/claims/:id/review-opt-out',
  validateUuidParams('id'),
  async (c) => {
    const parsed = z
      .object({
        optedOut: z.boolean(),
        note: z.string().trim().min(5).max(1000),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json(
        {
          success: false,
          error: 'Validation failed',
          details: parsed.error.flatten(),
        },
        400
      );
    try {
      await ReviewInvitationService.setOptOut(pid(c, 'id'), parsed.data, {
        id: (c.get('user') as { id: string }).id,
      });
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin review opt-out');
    }
  }
);

export default router;
