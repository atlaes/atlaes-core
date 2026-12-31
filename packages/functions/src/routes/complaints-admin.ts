/**
 * Complaints to the pension office (launch task 69). Mounted at
 * /api/admin/complaints; closed to the caller role
 * (middleware/caller-routes.ts): the call that follows is on their list.
 * Nothing here writes to the office, the law firm or the client.
 *
 *   GET  /claims/:claimId           ClaimComplaints
 *   POST /claims/:claimId/decision  { decision, reason, contactIds,
 *                                     letterIds, after }     managers
 *   POST /:id/proof                 multipart: kind, file, content?
 *   POST /:id/sent                  { sentOn, channel, officeReference,
 *                                     callOn, callReason }; needs the proof
 *   POST /:id/withdraw              { reason }               managers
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
import { ComplaintsService as Service } from '../services/complaints';
import {
  CORRESPONDENCE_ALLOWED_TYPES,
  CORRESPONDENCE_MAX_BYTES,
} from '../services/law-firm';
import { isIsoDate } from '../services/payout-flow/deadlines';
import { StaffTaskError } from '../services/staff-tasks';
import {
  COMPLAINT_CHANNELS,
  COMPLAINT_DECISIONS,
  PROOF_KINDS,
} from '../utils/complaints';
import { contentMatchesType } from '../utils/file-content';
import { logger, toErrorMeta } from '../utils/logger';
import type { TaskViewer } from '../utils/staff-tasks';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

const run =
  (
    work: (
      c: Context,
      viewer: TaskViewer & { email: string }
    ) => Promise<object | void>
  ) =>
  async (c: Context): Promise<Response> => {
    try {
      const { id, email } = c.get('user');
      const viewer = { id, email, role: await staffRoleOf(c) };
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
      logger.error('Complaint request failed', toErrorMeta(error));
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
const reason = z
  .string({ required_error: 'Give the reason' })
  .trim()
  .min(3, 'Give the reason')
  .max(5000);
const ids = z.array(z.string().uuid()).max(100).default([]);

const decisionSchema = z.object({
  decision: z.enum(COMPLAINT_DECISIONS, {
    errorMap: () => ({ message: 'Choose the decision' }),
  }),
  reason,
  contactIds: ids,
  letterIds: ids,
  after: z.string().uuid().nullable().default(null),
});
const kindSchema = z.enum(PROOF_KINDS, {
  errorMap: () => ({
    message:
      'Choose what proves that it was sent. The copy to the law firm, a draft or a note does not.',
  }),
});
const sentSchema = z.object({
  sentOn: day('the date it was sent'),
  channel: z.enum(COMPLAINT_CHANNELS, {
    errorMap: () => ({ message: 'Choose how it was sent' }),
  }),
  officeReference: z
    .string()
    .trim()
    .max(200)
    .nullish()
    .transform((v) => v || null),
  callOn: day('the date of the call')
    .nullish()
    .transform((v) => v ?? null),
  callReason: z
    .string()
    .trim()
    .max(5000)
    .nullish()
    .transform((v) => v || null),
});

async function checkedFile(file: unknown): Promise<File | null> {
  if (!(file instanceof File) || !file.size) return null;
  if (file.size > CORRESPONDENCE_MAX_BYTES)
    throw new StaffTaskError('The file is larger than 10 MB', 400);
  if (!CORRESPONDENCE_ALLOWED_TYPES.has(file.type))
    throw new StaffTaskError('Allowed files: PDF, JPG, PNG', 400);
  if (!(await contentMatchesType(file)))
    throw new StaffTaskError(
      `“${file.name}” is not a real PDF, JPG or PNG file. Save it again in one of these formats.`,
      400
    );
  return file;
}

const id = validateUuidParams('id');
const claimId = validateUuidParams('claimId');
const decides = requireCapability('complaints.decide');
const records = requireCapability('cases.work');

router.get(
  '/claims/:claimId',
  claimId,
  records,
  run((c, viewer) => Service.ofClaim(param(c, 'claimId'), viewer))
);
router.post(
  '/claims/:claimId/decision',
  claimId,
  decides,
  run(async (c, viewer) =>
    Service.decide(
      param(c, 'claimId'),
      decisionSchema.parse(await json(c)),
      viewer
    )
  )
);
router.post(
  '/:id/proof',
  id,
  records,
  run(async (c, viewer) => {
    const form: Record<string, unknown> = await c.req
      .parseBody()
      .catch(() => ({}));
    const kind = kindSchema.parse(form.kind);
    const file = await checkedFile(form.file);
    if (!file) throw new StaffTaskError('Choose the file with the proof', 400);
    await Service.saveProof(
      param(c, 'id'),
      { kind, file, content: await checkedFile(form.content) },
      viewer
    );
  })
);
router.post(
  '/:id/sent',
  id,
  records,
  run(async (c, viewer) =>
    Service.recordSent(param(c, 'id'), sentSchema.parse(await json(c)), viewer)
  )
);
router.post(
  '/:id/withdraw',
  id,
  decides,
  run(async (c, viewer) =>
    Service.withdraw(
      param(c, 'id'),
      z.object({ reason }).parse(await json(c)),
      viewer
    )
  )
);

export default router;
