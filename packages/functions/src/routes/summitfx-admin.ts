/**
 * Staff side of the SummitFX payment portal (launch task 114). Mounted at
 * /api/admin/summitfx; closed to the caller role.
 *
 *   GET    /operators                                        managers
 *   POST   /operators            { email, firstName, lastName }  managers;
 *                                mails the invitation
 *                                { id, mailSent }
 *   POST   /operators/:id/invitation   sends it again        managers
 *   POST   /operators/:id/authenticator/reset  { reset }     managers
 *   DELETE /operators/:id                                    managers
 *   GET    /claims/:claimId      PortalProgress
 *   POST   /claims/:claimId/questions/:questionId/answer  { answer }
 *   POST   /claims/:claimId/releases/:releaseId/booking/void  { reason }
 *                                                            managers
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { PayoutFlowError } from '../services/payout-flow';
import {
  inviteOperator,
  listOperators,
  removeOperator,
  resetAuthenticator,
  sendInvitationAgain,
} from '../services/summitfx-portal/operators';
import { answerQuestion } from '../services/summitfx-portal/questions';
import { progressOf, takeBookingBack } from '../services/summitfx-portal/staff';
import { portalClientIp } from '../services/totp/portal-guard';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

const run =
  (work: (c: Context, actor: { id: string }) => Promise<object>) =>
  async (c: Context): Promise<Response> => {
    try {
      const data = await work(c, { id: c.get('user').id });
      return c.json({ success: true, data });
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (error instanceof PayoutFlowError)
        return c.json(
          { success: false, error: error.message, code: error.code },
          error.status
        );
      logger.error('SummitFX staff request failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  };

const param = (c: Context, name: string) => c.req.param(name) as string;
const json = (c: Context) => c.req.json().catch(() => ({}));
const text = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);

const inviteSchema = z.object({
  email: z
    .string({ required_error: 'Enter the e-mail address' })
    .trim()
    .email('Enter a valid e-mail address')
    .max(255),
  firstName: text('Enter the first name', 100),
  lastName: text('Enter the last name', 100),
});

router.get(
  '/operators',
  requireCapability('staff.manage'),
  run(async () => ({ operators: await listOperators() }))
);
router.post(
  '/operators',
  requireCapability('staff.manage'),
  run(async (c, actor) =>
    inviteOperator(inviteSchema.parse(await json(c)), actor.id)
  )
);
router.post(
  '/operators/:id/invitation',
  requireCapability('staff.manage'),
  validateUuidParams('id'),
  run((c, actor) => sendInvitationAgain(param(c, 'id'), actor.id))
);
router.post(
  '/operators/:id/authenticator/reset',
  requireCapability('staff.manage'),
  validateUuidParams('id'),
  run((c, actor) =>
    resetAuthenticator(param(c, 'id'), actor.id, portalClientIp(c))
  )
);
router.delete(
  '/operators/:id',
  requireCapability('staff.manage'),
  validateUuidParams('id'),
  run(async (c, actor) => ({
    removed: await removeOperator(param(c, 'id'), actor.id),
  }))
);
router.get(
  '/claims/:claimId',
  requireCapability('cases.work'),
  validateUuidParams('claimId'),
  run((c) => progressOf(param(c, 'claimId')))
);
router.post(
  '/claims/:claimId/questions/:questionId/answer',
  requireCapability('cases.work'),
  validateUuidParams('claimId', 'questionId'),
  run(async (c, actor) =>
    answerQuestion(
      param(c, 'claimId'),
      param(c, 'questionId'),
      z
        .object({ answer: text('Enter the answer for SummitFX', 2000) })
        .parse(await json(c)).answer,
      actor
    )
  )
);
router.post(
  '/claims/:claimId/releases/:releaseId/booking/void',
  requireCapability('payout_hold.release'),
  validateUuidParams('claimId', 'releaseId'),
  run(async (c, actor) =>
    takeBookingBack(
      param(c, 'claimId'),
      param(c, 'releaseId'),
      z.object({ reason: text('Enter a reason', 1000) }).parse(await json(c))
        .reason,
      actor
    )
  )
);

export default router;
