/**
 * The employer directory for staff. Mounted at /api/admin/employers.
 * Managers and case managers (capability employers.edit); closed to callers.
 *
 *   GET  /?q=&kind=&shown=&evidence=&page=   { employers, total, page, limit }
 *   POST /                                   { name, city?, aliases?, kind? }
 *   GET  /:id                                with evidence and history
 *   PUT  /:id                                all fields + updatedAt as read
 *   POST /:id/evidence                       { scheme, status, source,
 *                                              verifiedOn, schemeName?, note? }
 *   POST /evidence/:id/withdraw              { reason }
 *   POST /import                             { csv, dryRun }
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  EmployerAdminService,
  EmployerError,
} from '../services/employer-admin';
import { ImportFileError } from '../services/employer-import';
import { todayBerlin } from '../services/payout-flow/deadlines';
import {
  EMPLOYER_KINDS,
  EMPLOYER_SCHEMES,
  EVIDENCE_STATUSES,
} from '../utils/employers';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('employers.edit')
);

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (data: z.output<T>, actorId: string) => Promise<object>,
  status: 200 | 201 = 200
): Promise<Response> {
  const input =
    c.req.method === 'GET'
      ? c.req.query()
      : await c.req.json().catch(() => null);
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return c.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
        details: parsed.error.flatten(),
      },
      400
    );
  try {
    const result = await run(parsed.data, c.get('user').id);
    return c.json({ success: true, ...result }, status);
  } catch (error) {
    if (error instanceof EmployerError)
      return c.json({ success: false, error: error.message }, error.status);
    if (error instanceof ImportFileError)
      return c.json({ success: false, error: error.message }, 400);
    logger.error('Employer directory request failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const id = (c: Context) => c.req.param('id') as string;
const required = (message: string, max: number) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const listSchema = z.object({
  q: z.string().max(255).optional(),
  kind: z.enum([...EMPLOYER_KINDS, 'none']).optional(),
  shown: z.enum(['active', 'hidden', 'all']).optional(),
  evidence: z.enum(['yes', 'no']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const employerSchema = z.object({
  name: required('Enter the name', 255),
  city: optional(100),
  aliases: z.array(z.string().max(255)).max(50).default([]),
  kind: z
    .enum(EMPLOYER_KINDS)
    .nullish()
    .transform((v) => v ?? null),
  isActive: z.boolean().default(true),
});
// Everything is sent on a change, so nothing is cleared by leaving it out.
const changeSchema = z.object({
  name: employerSchema.shape.name,
  city: z.string().trim().max(100).nullable(),
  aliases: z.array(z.string().max(255)).max(50),
  kind: z.enum(EMPLOYER_KINDS).nullable(),
  isActive: z.boolean(),
  updatedAt: z.string().datetime(),
});

const evidenceSchema = z.object({
  scheme: z.enum(EMPLOYER_SCHEMES),
  schemeName: optional(255),
  status: z.enum(EVIDENCE_STATUSES),
  source: required('Say where this comes from', 500),
  verifiedOn: z
    .string({ required_error: 'Enter the date it was checked' })
    .date('Enter the date it was checked')
    .refine((d) => d <= todayBerlin(), 'The date is in the future'),
  note: optional(2000),
});

router.get('/', (c) =>
  answer(c, listSchema, (filter) => EmployerAdminService.list(filter))
);

router.post('/', (c) =>
  answer(
    c,
    employerSchema,
    async (data, actor) => ({
      employer: await EmployerAdminService.create(data, actor),
    }),
    201
  )
);

router.post('/import', (c) =>
  answer(
    c,
    z.object({
      csv: z.string().min(1, 'The file is empty').max(5_000_000),
      dryRun: z.boolean().default(true),
    }),
    async (data, actor) => ({
      result: await EmployerAdminService.importCsv(
        data.csv,
        data.dryRun,
        actor
      ),
    })
  )
);

router.post('/evidence/:id/withdraw', validateUuidParams('id'), (c) =>
  answer(
    c,
    z.object({ reason: required('Say why it no longer counts', 1000) }),
    async (data, actor) => ({
      evidence: await EmployerAdminService.withdrawEvidence(
        id(c),
        data.reason,
        actor
      ),
    })
  )
);

router.get('/:id', validateUuidParams('id'), (c) =>
  answer(c, z.object({}), async () => ({
    employer: await EmployerAdminService.get(id(c)),
  }))
);

router.put('/:id', validateUuidParams('id'), (c) =>
  answer(c, changeSchema, async (data, actor) => ({
    employer: await EmployerAdminService.update(id(c), data, actor),
  }))
);

router.post('/:id/evidence', validateUuidParams('id'), (c) =>
  answer(
    c,
    evidenceSchema,
    async (data, actor) => ({
      evidence: await EmployerAdminService.addEvidence(id(c), data, actor),
    }),
    201
  )
);

export default router;
