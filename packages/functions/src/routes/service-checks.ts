/**
 * Checks of another German pension (services/service-checks).
 *
 *  - `accountOtherRefunds` → /api/account/other-refunds. The client's own.
 *      GET  /:claimId               { otherRefunds: OtherRefundsView | null }
 *      POST /:claimId/files         multipart: files, employer?, checkId?
 *      POST /:claimId/help          { message, employer?, checkId? }
 *      POST /:claimId/later         "Maybe later"
 *      POST /checks/:id/next-step   the client wants to go on; no order
 *  - `serviceChecksAdmin` → /api/admin/service-checks. Closed to the caller
 *    role. No route sends an e-mail.
 *      GET  /?list=work|waiting|closed
 *      GET  /claims/:claimId        every check of this client
 *      POST /claims/:claimId        { employer, scheme, note }
 *      GET  /draft                  the wording a finding starts from
 *      GET  /:id
 *      POST /:id/findings/:findingId/show   one saved while it was off
 *      POST /:id/files | findings | steps | notes | link | close
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { RateLimit } from '../middleware/rate-limiter';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  ServiceCheckError,
  addClientFiles,
  addNote,
  addStaffFiles,
  askForHelp,
  checkDetail,
  checksOfClaim,
  closeCheck,
  createCheck,
  linkClaim,
  listChecks,
  maybeLater,
  otherRefundsFor,
  publishFinding,
  recordStep,
  showFinding,
  wantNextStep,
} from '../services/service-checks';
import { logger, toErrorMeta } from '../utils/logger';
import { findingDraft } from '../utils/service-check-texts';
import { CHECK_OUTCOMES, CHECK_SCHEMES } from '../utils/service-checks';

async function answer(c: Context, run: () => Promise<object | void>) {
  try {
    return c.json({ success: true, ...((await run()) ?? {}) });
  } catch (error) {
    if (error instanceof ServiceCheckError)
      return c.json({ success: false, error: error.message }, error.status);
    if (error instanceof z.ZodError)
      return c.json(
        { success: false, error: error.issues[0]?.message ?? 'Invalid entry' },
        400
      );
    logger.error('Additional service request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const json = (c: Context) => c.req.json().catch(() => ({}));
const param = (c: Context, name: string) => c.req.param(name) as string;
const userId = (c: Context) => c.get('user').id as string;
const text = (max: number, message: string) =>
  z
    .string({ required_error: message, invalid_type_error: message })
    .trim()
    .min(1, message)
    .max(max, `Please use up to ${max} characters`);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Please use up to ${max} characters`)
    .nullish()
    .transform((v) => v || null);
const id = z
  .string()
  .uuid('Invalid id')
  .nullish()
  .transform((v) => v ?? null);

async function uploads(c: Context) {
  const form = await c.req.formData().catch(() => null);
  const field = (name: string) => {
    const v = form?.get(name);
    return typeof v === 'string' && v.trim() ? v : null;
  };
  return {
    files: ((form?.getAll('files') ?? []) as unknown[]).filter(
      (f): f is File => f instanceof File
    ),
    ask: z
      .object({ employer: optional(255), checkId: id })
      .parse({ employer: field('employer'), checkId: field('checkId') }),
  };
}

// ------------------------------------------------------------------ client

export const accountOtherRefunds = new Hono();
accountOtherRefunds.use('*', authMiddleware);

/** One account cannot fill the storage or the task list. */
const asks = new RateLimit({ windowMs: 60 * 60 * 1000, max: 30 });
const tooMany = (c: Context) =>
  asks.hit(userId(c)).allowed
    ? null
    : c.json(
        {
          success: false,
          error: 'Too many requests. Please try again in an hour.',
        },
        429
      );

accountOtherRefunds.get('/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, async () => ({
    otherRefunds: await otherRefundsFor(userId(c), param(c, 'claimId')),
  }))
);

accountOtherRefunds.post(
  '/:claimId/files',
  validateUuidParams('claimId'),
  (c) =>
    tooMany(c) ??
    answer(c, async () => {
      const { files, ask } = await uploads(c);
      return addClientFiles(userId(c), param(c, 'claimId'), ask, files);
    })
);

accountOtherRefunds.post(
  '/:claimId/help',
  validateUuidParams('claimId'),
  (c) =>
    tooMany(c) ??
    answer(c, async () => {
      const { message, ...ask } = z
        .object({
          message: text(2000, 'Please tell us what you remember.'),
          employer: optional(255),
          checkId: id,
        })
        .parse(await json(c));
      return askForHelp(userId(c), param(c, 'claimId'), ask, message);
    })
);

accountOtherRefunds.post(
  '/:claimId/later',
  validateUuidParams('claimId'),
  (c) => answer(c, () => maybeLater(userId(c), param(c, 'claimId')))
);

accountOtherRefunds.post(
  '/checks/:id/next-step',
  validateUuidParams('id'),
  (c) => answer(c, () => wantNextStep(userId(c), param(c, 'id')))
);

// ------------------------------------------------------------------- staff

export const serviceChecksAdmin = new Hono();
serviceChecksAdmin.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('cases.work')
);

const scheme = z.enum(CHECK_SCHEMES);
const outcome = z.enum(CHECK_OUTCOMES);

serviceChecksAdmin.get('/', (c) =>
  answer(c, async () => ({
    checks: await listChecks(
      z
        .enum(['work', 'waiting', 'closed'])
        .catch('work')
        .parse(c.req.query('list'))
    ),
  }))
);

serviceChecksAdmin.get('/draft', (c) =>
  answer(c, async () => {
    const q = z
      .object({ outcome, scheme, employer: optional(255) })
      .parse(c.req.query());
    return { draft: findingDraft(q.outcome, q.scheme, q.employer) };
  })
);

serviceChecksAdmin.get('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, () => checksOfClaim(param(c, 'claimId')))
);

serviceChecksAdmin.post(
  '/claims/:claimId',
  validateUuidParams('claimId'),
  (c) =>
    answer(c, async () =>
      createCheck(
        param(c, 'claimId'),
        z
          .object({
            employer: optional(255),
            scheme: scheme.default('unknown'),
            note: text(2000, 'Write why this check is opened.'),
          })
          .parse(await json(c)),
        userId(c)
      )
    )
);

serviceChecksAdmin.get('/:id', validateUuidParams('id'), (c) =>
  answer(c, async () => ({ check: await checkDetail(param(c, 'id')) }))
);

serviceChecksAdmin.post('/:id/files', validateUuidParams('id'), (c) =>
  answer(c, async () =>
    addStaffFiles(param(c, 'id'), (await uploads(c)).files, userId(c))
  )
);

serviceChecksAdmin.post(
  '/:id/findings',
  validateUuidParams('id'),
  // The client reads it.
  requireCapability('customer.contact'),
  (c) =>
    answer(c, async () =>
      publishFinding(
        param(c, 'id'),
        z
          .object({
            outcome,
            scheme,
            needsDecision: z.boolean().default(false),
            heading: text(200, 'Write the heading.'),
            body: text(5000, 'Write what the client reads.'),
            internalNote: optional(5000),
            nextAction: optional(1000),
            nextActionOn: optional(10),
            seenHistoryId: id,
          })
          .parse(await json(c)),
        userId(c)
      )
    )
);

serviceChecksAdmin.post(
  '/:id/findings/:findingId/show',
  validateUuidParams('id', 'findingId'),
  requireCapability('customer.contact'),
  (c) =>
    answer(c, () =>
      showFinding(param(c, 'id'), param(c, 'findingId'), userId(c))
    )
);

serviceChecksAdmin.post('/:id/steps', validateUuidParams('id'), (c) =>
  answer(c, async () =>
    recordStep(
      param(c, 'id'),
      z
        .object({
          done: text(2000, 'Write what was done.'),
          nextAction: optional(1000),
          nextActionOn: optional(10),
        })
        .parse(await json(c)),
      userId(c)
    )
  )
);

serviceChecksAdmin.post('/:id/notes', validateUuidParams('id'), (c) =>
  answer(c, async () =>
    addNote(
      param(c, 'id'),
      z.object({ note: text(2000, 'Write the note.') }).parse(await json(c))
        .note,
      userId(c)
    )
  )
);

serviceChecksAdmin.post('/:id/link', validateUuidParams('id'), (c) =>
  answer(c, async () =>
    linkClaim(
      param(c, 'id'),
      z.object({ linkedClaimId: id }).parse(await json(c)).linkedClaimId,
      userId(c)
    )
  )
);

serviceChecksAdmin.post('/:id/close', validateUuidParams('id'), (c) =>
  answer(c, async () =>
    closeCheck(
      param(c, 'id'),
      z.object({ reason: text(1000, 'Write the reason.') }).parse(await json(c))
        .reason,
      userId(c)
    )
  )
);
