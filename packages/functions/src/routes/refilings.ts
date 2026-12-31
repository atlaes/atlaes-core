/**
 * A second application after a rejection (launch handover v1.2 ch. 06,
 * services/refilings). Two routers:
 *
 * /api/admin/refilings/claims/:claimId (closed to the caller role)
 *   GET  /             RefilingView: every filing, the plan, what is missing
 *   POST /contact      the client's answers on the follow-up date
 *   POST /review       { version, note } a manager checked the changes
 *   PUT  /enclosures   { version, documentIds, fullPackReason }
 *   GET  /file         the PDF as it would go out or went out
 *   POST /release      { version }; off until the setting `refiling` is on
 *   POST /take-back    { version, reason, firmDidNotPost }
 *   POST /posted       { version, filedOn, evidenceNote }
 *   POST /filing-date  { filedOn, reason } corrects the last filing
 *
 * /api/law-firm/refilings (firm membership, right `filing`)
 *   GET  /             released second applications of the firm
 *   GET  /:id/file     the PDF
 *   POST /:id/posted   { date }
 */

import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { z } from 'zod';
import { REFILING_CHANGES } from '../drizzle/schema/claim-refilings';
import { authMiddleware } from '../middleware/auth';
import { requireFirmRight } from '../middleware/firm-rights';
import { requireRole, staffRoleOf } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { LawFirmService } from '../services/law-firm';
import { isIsoDate } from '../services/payout-flow/deadlines';
import {
  CONTACT_CHANNELS,
  RefilingsService as Service,
} from '../services/refilings';
import { StaffTaskError } from '../services/staff-tasks';
import { requirePortalSecurity } from '../services/totp/portal-guard';
import { logger, toErrorMeta } from '../utils/logger';
import type { TaskViewer } from '../utils/staff-tasks';

const answer = async (
  c: Context,
  work: () => Promise<object>
): Promise<Response> => {
  try {
    const result = await work();
    if (Buffer.isBuffer(result))
      return c.body(new Uint8Array(result), 200, {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
      });
    return c.json({ success: true, ...result });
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
    logger.error('Refiling request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
};

const json = (c: Context) => c.req.json().catch(() => ({}));
const day = (what: string) =>
  z
    .string({ required_error: what, invalid_type_error: what })
    .refine(isIsoDate, what);
const words = (what: string, max = 5000) =>
  z
    .string({ required_error: what, invalid_type_error: what })
    .trim()
    .min(1, what)
    .max(max, `Use at most ${max} characters`);
const optional = z
  .string()
  .trim()
  .max(5000, 'Use at most 5000 characters')
  .nullish()
  .transform((v) => v || null);
const version = z.number().int();

const contactSchema = z.object({
  version,
  contactedOn: day('Enter the day the client was contacted'),
  channel: z.string().refine((v) => CONTACT_CHANNELS.includes(v), 'Choose how'),
  answers: words('Write what the client answered'),
  changes: z.enum(REFILING_CHANGES, {
    errorMap: () => ({ message: 'Choose whether something changed' }),
  }),
  declarationRequested: z.boolean({
    required_error: 'Say whether the DRV asked for a declaration',
  }),
});
const reviewSchema = z.object({ version, note: optional });
const enclosuresSchema = z.object({
  version,
  documentIds: z.array(z.string().uuid()).max(50),
  fullPackReason: optional,
});
const releaseSchema = z.object({ version });
const takeBackSchema = z.object({
  version,
  reason: words('Write why it is taken back'),
  firmDidNotPost: z.boolean().default(false),
});
const postedSchema = z.object({
  version,
  filedOn: day('Enter the day it was posted'),
  evidenceNote: words('Write what proves the posting'),
});
const resumeSchema = z.object({
  reason: words('Write why the client updates can go on'),
});
const dateSchema = z.object({
  filedOn: day('Enter the day it was posted'),
  reason: words('Write why the date is corrected'),
});

const admin = new Hono();
admin.use('*', authMiddleware, requireRole('admin'));

const run =
  (work: (id: string, viewer: TaskViewer, c: Context) => Promise<object>) =>
  (c: Context): Promise<Response> =>
    answer(c, async () =>
      work(
        c.req.param('claimId') as string,
        { id: c.get('user').id, role: await staffRoleOf(c) },
        c
      )
    );
const id = validateUuidParams('claimId');
const CLAIM = '/claims/:claimId';

admin.get(
  CLAIM,
  id,
  run((claimId, viewer) => Service.ofClaim(claimId, viewer))
);
admin.get(
  `${CLAIM}/file`,
  id,
  run((claimId, viewer) => Service.file(claimId, viewer))
);
admin.post(
  `${CLAIM}/contact`,
  id,
  run(async (claimId, viewer, c) =>
    Service.contact(claimId, contactSchema.parse(await json(c)), viewer)
  )
);
admin.post(
  `${CLAIM}/review`,
  id,
  run(async (claimId, viewer, c) =>
    Service.review(claimId, reviewSchema.parse(await json(c)), viewer)
  )
);
admin.put(
  `${CLAIM}/enclosures`,
  id,
  run(async (claimId, viewer, c) =>
    Service.enclosures(claimId, enclosuresSchema.parse(await json(c)), viewer)
  )
);
admin.post(
  `${CLAIM}/release`,
  id,
  run(async (claimId, viewer, c) =>
    Service.release(claimId, releaseSchema.parse(await json(c)), viewer)
  )
);
admin.post(
  `${CLAIM}/take-back`,
  id,
  run(async (claimId, viewer, c) =>
    Service.takeBack(claimId, takeBackSchema.parse(await json(c)), viewer)
  )
);
admin.post(
  `${CLAIM}/posted`,
  id,
  run(async (claimId, viewer, c) =>
    Service.recordPosting(claimId, postedSchema.parse(await json(c)), viewer)
  )
);
admin.post(
  `${CLAIM}/filing-date`,
  id,
  run(async (claimId, viewer, c) =>
    Service.correctDate(claimId, dateSchema.parse(await json(c)), viewer)
  )
);

admin.post(
  `${CLAIM}/resume-updates`,
  id,
  run(async (claimId, viewer, c) =>
    Service.resumeUpdates(claimId, resumeSchema.parse(await json(c)), viewer)
  )
);

const firmScope = async (c: Context, next: Next) => {
  const ctx = await LawFirmService.getFirmContext(c.get('user').id);
  if (!ctx)
    return c.json(
      { success: false, error: 'Forbidden: no active law-firm membership' },
      403
    );
  c.set('firm', ctx);
  await next();
};

/** Same chain as routes/law-firm.ts. */
export const firmRefilings = new Hono();
firmRefilings.use(
  '*',
  authMiddleware,
  requireRole('law_firm', 'admin'),
  firmScope,
  requirePortalSecurity
);
const filing = requireFirmRight('filing');

firmRefilings.get('/', filing, (c) =>
  answer(c, async () => ({
    refilings: await Service.forFirm(c.get('firm').firm.id),
  }))
);
firmRefilings.get('/:id/file', filing, validateUuidParams('id'), (c) =>
  answer(c, () =>
    Service.fileForFirm(
      c.get('firm').firm.id,
      c.req.param('id') as string,
      c.get('user').id
    )
  )
);
firmRefilings.post('/:id/posted', filing, validateUuidParams('id'), (c) =>
  answer(c, async () => {
    const { date } = z
      .object({ date: day('Enter the day it was posted') })
      .parse(await json(c));
    await Service.postedByFirm(
      c.get('firm').firm,
      c.req.param('id') as string,
      date,
      c.get('user').id
    );
    return {};
  })
);

export default admin;
