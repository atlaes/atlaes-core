import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { FriendReferralError } from '../services/friend-referrals/introductions';
import { decidePartnerConflict } from '../services/partner-friend-decision';
import { openPartnerHold } from '../services/partner-holds';
import {
  addPartnerLink,
  addPartnerTerms,
  changePartner,
  createPartner,
  linkSchema,
  newPartnerSchema,
  partnerChangeSchema,
  partnerRegisterView,
  refreshPartnerRegister,
  removePartnerLink,
  termsSchema,
  withdrawPartnerTerms,
  type ChangeResult,
} from '../services/partner-register-store';
import {
  SourceListError,
  checkSourceList,
} from '../services/partner-source-check';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';

/**
 * The partner register (launch task 138), mounted at /api/admin/partners:
 *
 *   Managers (partners.manage):
 *   GET    /manage                        partners, links and terms
 *   POST   /manage                        a new partner
 *   PATCH  /manage/:id                    name, kind, note, active
 *   POST   /manage/:id/links              link, placement, source, website
 *   DELETE /manage/:id/links/:linkId
 *   POST   /manage/:id/terms              a new version of the terms
 *   POST   /manage/:id/terms/:termsId/withdraw { reason }
 *   POST   /claims/:id/conflict/decide { resolution, counts? } counts: partner or
 *                                         friend, when both are on record
 *   POST   /source-check { csv }          compares a list of old sources
 *                                         with the rules; stores nothing
 *
 *   Everyone who works on cases, without rates or figures:
 *   POST   /claims/:id/conflict { reason }
 */
const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));
router.use('/manage', requireCapability('partners.manage'));
router.use('/manage/*', requireCapability('partners.manage'));
router.use('/source-check', requireCapability('partners.manage'));

const actor = (c: Context) => (c.get('user') as { id: string }).id;

const EXISTS: Record<string, string> = {
  partner: 'This short name is already used',
  link: 'This link already belongs to a partner. Remove it there first.',
};

/** Reads the body, runs the change and answers with the new register. */
const change =
  <S extends z.ZodTypeAny>(
    schema: S | null,
    run: (c: Context, input: z.output<S>) => Promise<ChangeResult>,
    what = 'partner'
  ) =>
  async (c: Context) => {
    let input: z.output<S> = undefined as z.output<S>;
    if (schema) {
      const parsed = schema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        return c.json(
          {
            success: false,
            error: parsed.error.issues[0]?.message ?? 'Invalid',
          },
          400
        );
      input = parsed.data;
    }
    try {
      const result = await run(c, input);
      if (result === 'not_found')
        return c.json({ success: false, error: 'Not found' }, 404);
      if (result === 'exists')
        return c.json({ success: false, error: EXISTS[what] }, 409);
      return c.json({ success: true, partners: await partnerRegisterView() });
    } catch (error) {
      logger.error('Partner register change failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to save' }, 500);
    }
  };

const param = (c: Context, name: string) => c.req.param(name) as string;
const reasonSchema = z.object({
  reason: z.string().trim().min(3, 'Give a reason').max(500),
});

router.get('/manage', async (c) => {
  try {
    return c.json({ success: true, partners: await partnerRegisterView() });
  } catch (error) {
    logger.error('Partner register not read', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load' }, 500);
  }
});
router.post(
  '/manage',
  change(newPartnerSchema, (c, input) => createPartner(input, actor(c)))
);
router.patch(
  '/manage/:id',
  change(partnerChangeSchema, (c, input) =>
    changePartner(param(c, 'id'), input, actor(c))
  )
);
router.post(
  '/manage/:id/links',
  change(
    linkSchema,
    (c, input) => addPartnerLink(param(c, 'id'), input, actor(c)),
    'link'
  )
);
router.delete(
  '/manage/:id/links/:linkId',
  validateUuidParams('linkId'),
  change(null, (c) =>
    removePartnerLink(param(c, 'id'), param(c, 'linkId'), actor(c))
  )
);
router.post(
  '/manage/:id/terms',
  change(termsSchema, (c, input) =>
    addPartnerTerms(param(c, 'id'), input, actor(c))
  )
);
router.post(
  '/manage/:id/terms/:termsId/withdraw',
  validateUuidParams('termsId'),
  change(reasonSchema, (c, input) =>
    withdrawPartnerTerms(
      param(c, 'id'),
      param(c, 'termsId'),
      input.reason,
      actor(c)
    )
  )
);

// ------------------------------------------------- a disputed introduction

router.post('/claims/:id/conflict', validateUuidParams('id'), async (c) => {
  const parsed = reasonSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ success: false, error: 'Say what the conflict is' }, 400);
  try {
    const result = await openPartnerHold(db, {
      claimId: param(c, 'id'),
      reason: parsed.data.reason,
      source: 'staff',
      actorId: actor(c),
    });
    if (result === 'not_found')
      return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({ success: true, result });
  } catch (error) {
    logger.error('Partner conflict not saved', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to save' }, 500);
  }
});

router.post(
  '/claims/:id/conflict/decide',
  validateUuidParams('id'),
  requireCapability('partners.manage'),
  // It may decline the reward of a friend.
  requireCapability('friend_rewards.decide'),
  async (c) => {
    const parsed = z
      .object({
        resolution: z.string().trim().min(3).max(1000),
        counts: z.enum(['partner', 'friend']).nullish(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Write down what you decided' },
        400
      );
    try {
      const { resolution, counts } = parsed.data;
      await decidePartnerConflict(
        param(c, 'id'),
        { resolution, counts: counts ?? null },
        actor(c)
      );
      return c.json({ success: true });
    } catch (error) {
      if (error instanceof FriendReferralError)
        return c.json({ success: false, error: error.message }, error.status);
      logger.error('Partner conflict not decided', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to save' }, 500);
    }
  }
);

router.post('/source-check', async (c) => {
  const body = z
    .object({ csv: z.string().max(5_000_000) })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ success: false, error: 'Invalid' }, 400);
  try {
    await refreshPartnerRegister(true);
    return c.json({ success: true, ...checkSourceList(body.data.csv) });
  } catch (error) {
    if (error instanceof SourceListError)
      return c.json({ success: false, error: error.message }, 400);
    logger.error('Source list check error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to check the list' }, 500);
  }
});

export default router;
