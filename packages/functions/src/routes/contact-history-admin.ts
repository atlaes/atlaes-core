/**
 * The contact history of the client behind a claim, over all their claims,
 * and their word on optional e-mails (services/contact-history). Mounted at
 * /api/admin/contact-history; closed to the caller role.
 *
 *   GET /claims/:claimId           ContactHistory
 *   PUT /claims/:claimId/opt-out   { optedOut, note }: the client wants none,
 *                                  or that entry of staff was a mistake;
 *                                  409 for an opt-out by the client's link
 *
 * Staff cannot enter a permission: it needs the text the client agreed to.
 */
import { Hono, type Context } from 'hono';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { contactHistoryOf } from '../services/contact-history/history';
import { setOptOutByStaff } from '../services/contact-history/permission';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('cases.work')
);

async function clientOf(claimId: string): Promise<string | null> {
  const [claim] = await db
    .select({ userId: claimsTable.userId })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return claim?.userId ?? null;
}

const notFound = (c: Context) =>
  c.json({ success: false, error: 'Claim not found' }, 404);

router.get('/claims/:claimId', validateUuidParams('claimId'), async (c) => {
  try {
    const userId = await clientOf(c.req.param('claimId') as string);
    const history = userId && (await contactHistoryOf(userId));
    return history ? c.json({ success: true, history }) : notFound(c);
  } catch (error) {
    logger.error('Contact history failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
});

const optOutSchema = z.object({
  optedOut: z.boolean(),
  note: z.string().trim().min(5).max(1000),
});

router.put(
  '/claims/:claimId/opt-out',
  validateUuidParams('claimId'),
  async (c) => {
    const parsed = optOutSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Say when and how the client told us' },
        400
      );
    try {
      const claimId = c.req.param('claimId') as string;
      const userId = await clientOf(claimId);
      if (!userId) return notFound(c);
      const saved = await setOptOutByStaff(userId, parsed.data, {
        staffId: c.get('user').id,
        claimId,
      });
      if (saved === 'no_client') return notFound(c);
      if (saved === 'client_only')
        return c.json(
          {
            success: false,
            error: 'The client opted out themselves. Only they can undo that.',
          },
          409
        );
      return c.json({ success: true });
    } catch (error) {
      logger.error('Optional e-mail opt-out failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  }
);

export default router;
