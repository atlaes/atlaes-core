/**
 * Payout customers (task 110). Mounted at /api/admin/payout-customers.
 *
 *   GET  /context?letterId= | ?lineId=   what the form starts with
 *   POST /records                        existing records of a person
 *   POST /                               create, or the one created before
 *   POST /credits/:id/assign             book a first credit with its terms
 *   GET  /claims/:id                     the record behind a case
 *   POST /claims/:id/invite              send the one invitation
 *   POST /claims/:id/release-item        manager: free an item never booked
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { blankTypedText } from '../middleware/typed-text';
import { validateUuidParams } from '../middleware/validate-uuid';
import { LetterError } from '../services/law-firm-letters';
import {
  creditSchema,
  customerSchema,
  PayoutCustomerError,
  PayoutCustomersService,
  personSchema,
  releaseSchema,
  sourceSchema,
} from '../services/payout-customers';
import {
  invitationState,
  sendInvitation,
} from '../services/payout-customers/invitation';
import { PayoutFlowError } from '../services/payout-flow';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));
router.use('*', blankTypedText);
const work = requireCapability('cases.work');

function fail(c: Context, error: unknown, fallback: string) {
  if (
    error instanceof PayoutCustomerError ||
    error instanceof PayoutFlowError ||
    error instanceof LetterError
  )
    return c.json(
      {
        success: false,
        error: error.message,
        ...(error.code ? { code: error.code } : {}),
        ...(error instanceof PayoutCustomerError && error.details
          ? { details: error.details }
          : {}),
      },
      error.status
    );
  const message = error instanceof Error ? error.message : fallback;
  if (/not found$/i.test(message))
    return c.json({ success: false, error: message }, 404);
  if (/^Invalid/.test(message))
    return c.json({ success: false, error: message }, 409);
  logger.error(`${fallback}:`, toErrorMeta(error));
  return c.json({ success: false, error: fallback }, 500);
}

async function read<T extends z.ZodTypeAny>(
  c: Context,
  schema: T
): Promise<z.output<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new PayoutCustomerError(
    [issue.path.join('.'), issue.message].filter(Boolean).join(': '),
    400,
    'invalid_input'
  );
}

router.get('/context', work, async (c) => {
  try {
    const source = sourceSchema.safeParse(c.req.query());
    if (!source.success)
      return c.json(
        { success: false, error: 'Name one letter or one payment' },
        400
      );
    return c.json({
      success: true,
      ...(await PayoutCustomersService.context(source.data)),
    });
  } catch (error) {
    return fail(c, error, 'Could not open the form');
  }
});

router.post('/records', work, async (c) => {
  try {
    const person = await read(c, personSchema.strict());
    return c.json({
      success: true,
      ...(await PayoutCustomersService.findRecords(person)),
    });
  } catch (error) {
    return fail(c, error, 'Could not search the records');
  }
});

router.post('/', work, async (c) => {
  try {
    const input = await read(c, customerSchema);
    const result = await PayoutCustomersService.create(input, {
      id: c.get('user').id,
      email: c.get('user').email,
    });
    return c.json({ success: true, ...result }, result.created ? 201 : 200);
  } catch (error) {
    return fail(c, error, 'Could not create the payout customer');
  }
});

router.post(
  '/credits/:id/assign',
  validateUuidParams('id'),
  work,
  async (c) => {
    try {
      const input = await read(c, creditSchema);
      await PayoutCustomersService.bookFirstCredit(
        c.req.param('id') as string,
        input,
        { id: c.get('user').id }
      );
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Could not book the payment');
    }
  }
);

router.get('/claims/:id', validateUuidParams('id'), async (c) => {
  try {
    const id = c.req.param('id') as string;
    const customer = await PayoutCustomersService.forClaim(id);
    return c.json({
      success: true,
      customer: customer && {
        ...customer,
        invitation: await invitationState(id),
      },
    });
  } catch (error) {
    return fail(c, error, 'Could not load the payout customer');
  }
});

router.post('/claims/:id/invite', validateUuidParams('id'), work, async (c) => {
  try {
    const { email } = await read(
      c,
      z.object({ email: z.string().trim().email() }).strict()
    );
    const { sent } = await sendInvitation(c.req.param('id') as string, email, {
      id: c.get('user').id,
    });
    return c.json({ success: true, sent });
  } catch (error) {
    return fail(c, error, 'Could not send the invitation');
  }
});

/** Entered for the wrong person, never booked: free for the right one. */
router.post(
  '/claims/:id/release-item',
  validateUuidParams('id'),
  requireCapability('money.reassign'),
  async (c) => {
    try {
      const { reason } = await read(c, releaseSchema);
      await PayoutCustomersService.releaseItem(
        c.req.param('id') as string,
        reason,
        { id: c.get('user').id }
      );
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Could not release the item');
    }
  }
);

export default router;
