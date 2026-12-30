/**
 * After the payout (launch handover ch. 08 and 09), mounted in
 * payout-admin.ts, which checks the login and the role.
 *
 *   GET /claims/:id/review-invitation   sent when, or why not
 *   PUT /claims/:id/review-opt-out      { optedOut, note }: the client said so
 *   GET  /claims/:id/releases/:releaseId/refund-confirmation   versions
 *   POST the same { reason? }: try again, or replace with a reason
 *
 * There is no way to send, skip or repeat an invitation by hand: the same
 * rules apply to every client.
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { validateUuidParams } from '../middleware/validate-uuid';
import { ReviewInvitationService } from '../services/payout-emails/review-invitation';
import { RefundConfirmationService } from '../services/payout-flow/refund-confirmation';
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

router.get(
  '/claims/:id/releases/:releaseId/refund-confirmation',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    try {
      return c.json({
        success: true,
        versions: await RefundConfirmationService.view(
          pid(c, 'id'),
          pid(c, 'releaseId')
        ),
      });
    } catch (error) {
      return payoutFail(c, error, 'Admin refund confirmation');
    }
  }
);

router.post(
  '/claims/:id/releases/:releaseId/refund-confirmation',
  validateUuidParams('id', 'releaseId'),
  async (c) => {
    const parsed = z
      .object({ reason: z.string().trim().max(300).nullish() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json({ success: false, error: 'Validation failed' }, 400);
    try {
      await RefundConfirmationService.retry(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data.reason || null,
        { id: (c.get('user') as { id: string }).id }
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin refund confirmation retry');
    }
  }
);

export default router;
