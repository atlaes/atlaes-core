/**
 * "Forwarded to the pension office" on the claim page
 * (services/document-dispatches). Mounted at /api/admin/document-dispatches.
 * GPR claims only; closed to the caller role. On a restricted closed case
 * only reading (middleware/closed-case-guard.ts). Nothing here writes to the
 * office, the law firm or the client.
 *
 *   GET  /claims/:claimId            records, what can be chosen, people
 *   POST /claims/:claimId/files      multipart: file, purpose (proof | sent)
 *   GET  /claims/:claimId/files/:documentId
 *   POST /claims/:claimId            "Mark as forwarded" (DispatchInput)
 *   POST /claims/:claimId/:dispatchId/take-back  { reason }
 *   PUT  /claims/:claimId/:dispatchId/access-code  { expiresOn: day | null }
 *
 * Marking with the same `key` again answers `repeated: true` and changes
 * nothing. 409 `sent_before`: send it again with `sentAgain: true` once
 * staff confirmed it.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  DispatchError,
  DocumentDispatchesService as Service,
  type DispatchActor,
} from '../services/document-dispatches';
import {
  DISPATCH_CHANNELS,
  FILE_PURPOSES,
  ITEM_SOURCES,
  LIMITS,
} from '../services/document-dispatches/rules';
import { notMigratedYet } from '../services/client-requests/store';
import { logger, toErrorMeta } from '../utils/logger';
import { isMissingColumn } from '../utils/missing-table';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));
const mayWork = requireCapability('cases.work');

const param = (c: Context, name: string) => c.req.param(name) as string;
const actorOf = (c: Context): DispatchActor => {
  const { id, email } = c.get('user');
  return { id, email };
};

const run =
  (work: (c: Context) => Promise<object>, status: 200 | 201 = 200) =>
  async (c: Context): Promise<Response> => {
    try {
      return c.json({ success: true, ...(await work(c)) }, status);
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (error instanceof DispatchError)
        return c.json(
          { success: false, error: error.message, code: error.code },
          error.status
        );
      // Between a deploy and its migration a new column is missing.
      if (isMissingColumn(error))
        return c.json({ success: false, error: notMigratedYet().message }, 503);
      logger.error('Document dispatch failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  };

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .nullish()
    .transform((v) => v || null);

const recordSchema = z.object({
  key: z.string().uuid(),
  forwardedOn: z
    .string({ required_error: 'Enter the day the documents were sent' })
    .max(10),
  channel: z.enum(DISPATCH_CHANNELS, {
    errorMap: () => ({ message: 'Choose how the documents were sent' }),
  }),
  pensionOffice: z
    .string({
      required_error: 'Enter the office the documents were sent to',
    })
    .max(LIMITS.office),
  officeReference: optional(LIMITS.reference),
  letterId: z
    .string()
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  submittedBy: z
    .string({ required_error: 'Choose who sent the documents' })
    .uuid('Choose who sent the documents'),
  notes: optional(LIMITS.notes),
  items: z
    .array(
      z.object({
        source: z.enum(ITEM_SOURCES),
        id: z.string().uuid(),
        label: z.string().max(1000),
      })
    )
    .max(LIMITS.items, `Use at most ${LIMITS.items} documents`)
    .default([]),
  proofIds: z.array(z.string().uuid()).max(LIMITS.proofs).default([]),
  officeActionId: optional(100),
  accessCodeExpiresOn: optional(10),
  sentAgain: z.boolean().default(false),
});
const accessCodeSchema = z.object({
  expiresOn: z
    .string({ required_error: 'Enter the day, or null to clear it' })
    .max(10)
    .nullable(),
});
const takeBackSchema = z.object({
  reason: z
    .string({ required_error: 'Give a reason' })
    .trim()
    .min(1, 'Give a reason')
    .max(LIMITS.reason),
});
const json = (c: Context) => c.req.json().catch(() => ({}));

router.get(
  '/claims/:claimId',
  validateUuidParams('claimId'),
  run((c) => Service.list(param(c, 'claimId')))
);

router.post(
  '/claims/:claimId/files',
  validateUuidParams('claimId'),
  mayWork,
  run(async (c) => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File)) throw new DispatchError('No file provided');
    const purpose = z.enum(FILE_PURPOSES).parse(form?.get('purpose'));
    return Service.upload(param(c, 'claimId'), file, purpose, actorOf(c));
  }, 201)
);

router.get(
  '/claims/:claimId/files/:documentId',
  validateUuidParams('claimId', 'documentId'),
  run((c) =>
    Service.open(param(c, 'claimId'), param(c, 'documentId'), actorOf(c))
  )
);

router.post(
  '/claims/:claimId',
  validateUuidParams('claimId'),
  mayWork,
  run(async (c) =>
    Service.record(
      param(c, 'claimId'),
      recordSchema.parse(await json(c)),
      actorOf(c)
    )
  )
);

router.post(
  '/claims/:claimId/:dispatchId/take-back',
  validateUuidParams('claimId', 'dispatchId'),
  mayWork,
  run(async (c) =>
    Service.takeBack(
      param(c, 'claimId'),
      param(c, 'dispatchId'),
      takeBackSchema.parse(await json(c)).reason,
      actorOf(c)
    )
  )
);

router.put(
  '/claims/:claimId/:dispatchId/access-code',
  validateUuidParams('claimId', 'dispatchId'),
  mayWork,
  run(async (c) =>
    Service.setAccessCode(
      param(c, 'claimId'),
      param(c, 'dispatchId'),
      accessCodeSchema.parse(await json(c)).expiresOn,
      actorOf(c)
    )
  )
);

export default router;
