/**
 * The client's side of the identity step after the order (services/
 * identity-window). Mounted inside /api/claims; own claims only.
 *
 *   POST /:id/identity/changes      { residence, citizenship, work, note? }
 *   POST /:id/identity/resend-link  e-mails the link to this step again
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  answerIdentityQuestions,
  IdentityWindowError,
  resendIdentityLink,
} from '../services/identity-window';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();

const changesSchema = z.object({
  residence: z.boolean(),
  citizenship: z.boolean(),
  work: z.boolean(),
  note: z.string().max(2000).nullish(),
});

export async function answerWith(
  c: Context,
  run: () => Promise<object>
): Promise<Response> {
  try {
    return c.json({ success: true, ...(await run()) });
  } catch (error) {
    if (error instanceof IdentityWindowError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    logger.error('Identity step request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

router.post(
  '/:id/identity/changes',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    const parsed = changesSchema.safeParse(
      await c.req.json().catch(() => ({}))
    );
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Please answer all three questions.' },
        400
      );
    return answerWith(c, async () => {
      await answerIdentityQuestions(
        c.req.param('id') as string,
        c.get('user').id,
        parsed.data
      );
      return {};
    });
  }
);

router.post(
  '/:id/identity/resend-link',
  authMiddleware,
  validateUuidParams('id'),
  (c) =>
    answerWith(c, () =>
      resendIdentityLink(c.req.param('id') as string, c.get('user').id)
    )
);

export default router;
