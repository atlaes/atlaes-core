/**
 * Rejections by the pension office (launch handover v1.2 ch. 06). Mounted
 * at /api/admin/rejections; closed to the caller role
 * (middleware/caller-routes.ts). Nothing here writes to the law firm.
 *
 *   GET  /claims/:claimId          ClaimRejections
 *   GET  /letters/:letterId        the record of one letter
 *   POST /letters/:letterId/record RecordInput
 *   POST /:id/not-a-rejection      { version, reason }
 *   PUT  /:id/deadline             { version, notificationDate,
 *                                    objectionDeadline }; both null: unknown
 *   POST /:id/disposition          JSON, or multipart with `file` (proof)
 *
 *   POST /:id/message              { promisedDate }: writes the draft
 *   PUT  /:id/message              MessageEdit
 *   POST /:id/message/send         { version, expectedTo }
 *   POST /:id/message/delivery     { delivered }, after an interrupted send
 *
 * The message needs `customer.contact`, every other change
 * `rejections.decide` (managers).
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import {
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  RejectionsService as Service,
  type DispositionInput,
} from '../services/drv-rejections';
import { RejectionMessagesService as Messages } from '../services/drv-rejections/messages';
import { StaffTaskError } from '../services/staff-tasks';
import { isIsoDate } from '../services/payout-flow/deadlines';
import {
  CORRESPONDENCE_ALLOWED_TYPES,
  CORRESPONDENCE_MAX_BYTES,
} from '../services/law-firm';
import type { TaskViewer } from '../utils/staff-tasks';
import { NEXT_ACTIONS, REJECTION_REASONS } from '../utils/rejections';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

const run =
  (work: (c: Context, viewer: TaskViewer) => Promise<object>) =>
  async (c: Context): Promise<Response> => {
    try {
      const viewer = { id: c.get('user').id, role: await staffRoleOf(c) };
      return c.json({ success: true, ...(await work(c, viewer)) });
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (error instanceof StaffTaskError)
        return c.json(
          { success: false, error: error.message, code: error.code },
          error.status
        );
      logger.error('Rejection request failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  };

const param = (c: Context, name: string) => c.req.param(name) as string;
const json = (c: Context) => c.req.json().catch(() => ({}));

const day = (label: string) =>
  z
    .string({
      required_error: `Enter ${label}`,
      invalid_type_error: `Enter ${label}`,
    })
    .refine(isIsoDate, `Enter ${label}`);
const words = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .nullish()
    .transform((v) => v || null);
const version = z.coerce.number().int();

const recordSchema = z.object({
  version: version.nullish().transform((v) => v ?? null),
  decisionDate: day('the date of the decision'),
  officeReference: words(200),
  filedOn: day('when the application was filed'),
  filingReference: words(200),
  reason: z.enum(REJECTION_REASONS, {
    errorMap: () => ({ message: 'Choose the reason' }),
  }),
  reasonNote: words(5000),
  nextAction: z.enum(NEXT_ACTIONS, {
    errorMap: () => ({ message: 'Choose the next step' }),
  }),
  nextActionNote: words(5000),
  ownerId: z
    .string({ required_error: 'Choose who does the next step' })
    .uuid('Choose who does the next step'),
  nextDate: day('the date of the next step'),
  resubmitFrom: day('the checked date for the new application')
    .nullish()
    .transform((v) => v ?? null),
  neededFromClient: words(2000),
  approveClosing: z.boolean().default(false),
});
const deadlineSchema = z.object({
  version,
  notificationDate: day('the notification date').nullable(),
  objectionDeadline: day('the objection deadline').nullable(),
});
const dispositionSchema = z.discriminatedUnion('disposition', [
  z.object({
    version,
    disposition: z.literal('under_review'),
    reason: words(5000),
  }),
  z.object({
    version,
    disposition: z.literal('no_objection'),
    reason: z.string().trim().max(5000).default(''),
  }),
  z.object({
    version,
    disposition: z.literal('objection_submitted'),
    reason: words(5000),
    filedOn: day('the day the law firm filed the objection'),
    evidenceLetterId: z
      .string()
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
  }),
]);

function checkedFile(file: unknown): File | null {
  if (!(file instanceof File) || !file.size) return null;
  if (file.size > CORRESPONDENCE_MAX_BYTES)
    throw new StaffTaskError('The file is larger than 10 MB', 400);
  if (!CORRESPONDENCE_ALLOWED_TYPES.has(file.type))
    throw new StaffTaskError('Allowed files: PDF, JPG, PNG', 400);
  return file;
}

const id = validateUuidParams('id');
const decides = requireCapability('rejections.decide');

router.get(
  '/claims/:claimId',
  validateUuidParams('claimId'),
  run((c, viewer) => Service.ofClaim(param(c, 'claimId'), viewer))
);
router.get(
  '/letters/:letterId',
  validateUuidParams('letterId'),
  run((c, viewer) => Service.ofLetter(param(c, 'letterId'), viewer))
);
router.post(
  '/letters/:letterId/record',
  validateUuidParams('letterId'),
  decides,
  run(async (c, viewer) => ({
    rejection: await Service.record(
      param(c, 'letterId'),
      recordSchema.parse(await json(c)),
      viewer
    ),
  }))
);
router.post(
  '/:id/not-a-rejection',
  id,
  decides,
  run(async (c, viewer) => ({
    rejection: await Service.notARejection(
      param(c, 'id'),
      z
        .object({ version, reason: z.string().trim().max(5000).default('') })
        .parse(await json(c)),
      viewer
    ),
  }))
);
router.post(
  '/:id/duplicate',
  id,
  decides,
  run(async (c, viewer) => ({
    rejection: await Service.duplicate(
      param(c, 'id'),
      z
        .object({ version, of: z.string().uuid('Choose the first letter') })
        .parse(await json(c)),
      viewer
    ),
  }))
);
router.put(
  '/:id/deadline',
  id,
  decides,
  run(async (c, viewer) => ({
    rejection: await Service.setDeadline(
      param(c, 'id'),
      deadlineSchema.parse(await json(c)),
      viewer
    ),
  }))
);
router.post(
  '/:id/disposition',
  id,
  decides,
  run(async (c, viewer) => {
    const upload = /^multipart\//i.test(c.req.header('content-type') ?? '');
    const form = upload ? await c.req.formData() : null;
    const file = checkedFile(form?.get('file'));
    const input = dispositionSchema.parse(
      form
        ? Object.fromEntries([...form].filter(([key]) => key !== 'file'))
        : await json(c)
    );
    return {
      rejection: await Service.decide(
        param(c, 'id'),
        (input.disposition === 'objection_submitted'
          ? { ...input, file }
          : input) as DispositionInput,
        viewer
      ),
    };
  })
);

const contacts = requireCapability('customer.contact');
const promisedDate = day('a date')
  .nullish()
  .transform((v) => v ?? null);
const part = (max: number) =>
  z.string().trim().min(1, 'A text is empty').max(max);
const editSchema = z.object({
  version,
  subject: part(300),
  body: part(20000),
  accountHeading: part(300),
  accountBody: part(20000),
  promisedDate,
});

router.post(
  '/:id/message',
  id,
  contacts,
  run(async (c, viewer) => ({
    rejection: await Messages.write(
      param(c, 'id'),
      z.object({ promisedDate }).parse(await json(c)),
      viewer
    ),
  }))
);
router.put(
  '/:id/message',
  id,
  contacts,
  run(async (c, viewer) => ({
    rejection: await Messages.edit(
      param(c, 'id'),
      editSchema.parse(await json(c)),
      viewer
    ),
  }))
);
router.post(
  '/:id/message/send',
  id,
  contacts,
  run(async (c, viewer) =>
    Messages.send(
      param(c, 'id'),
      z
        .object({
          version,
          expectedTo: z
            .string()
            .nullish()
            .transform((v) => v ?? null),
          namedRequests: z.array(z.string().max(60)).max(200).default([]),
        })
        .parse(await json(c)),
      viewer
    )
  )
);
router.post(
  '/:id/message/delivery',
  id,
  contacts,
  run(async (c, viewer) =>
    Messages.settle(
      param(c, 'id'),
      z.object({ delivered: z.boolean() }).parse(await json(c)),
      viewer
    )
  )
);

export default router;
