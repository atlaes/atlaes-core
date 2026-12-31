/**
 * Staff correct name, birth date and passport details of a GPR claim
 * (launch handover v1.2 ch. 03; services/identity-corrections.ts). Mounted
 * at /api/admin/identity-corrections; closed to the caller role. Every
 * change needs `client_identity.correct`. Nothing here writes to anybody.
 *
 *   GET  /claims/:claimId           IdentityState
 *   POST /claims/:claimId/preview   { person, values, shown }
 *   POST /claims/:claimId           the same and { reason, evidenceDocumentId }
 *   POST /claims/:claimId/:correctionId/papers
 *                                   { key, evidenceDocumentId, note, opened }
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
  IDENTITY_FIELDS,
  type IdentityField,
} from '../services/identity-correction-rules';
import { SCAN_NEEDS } from '../services/document-signing/rules';
import { IdentityCorrectionsService as Service } from '../services/identity-corrections';
import { StaffTaskError } from '../services/staff-tasks';
import type { TaskViewer } from '../utils/staff-tasks';
import { logger } from '../utils/logger';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));

async function answer<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  run: (
    claimId: string,
    data: z.output<T>,
    viewer: TaskViewer
  ) => Promise<object>
): Promise<Response> {
  const input =
    c.req.method === 'GET' ? {} : await c.req.json().catch(() => ({}));
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return c.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message ?? 'Validation failed',
      },
      400
    );
  try {
    const viewer = { id: c.get('user').id, role: await staffRoleOf(c) };
    const identity = await run(
      c.req.param('claimId') as string,
      parsed.data,
      viewer
    );
    return c.json({ success: true, identity });
  } catch (error) {
    if (error instanceof StaffTaskError)
      return c.json(
        { success: false, error: error.message, code: error.code },
        error.status
      );
    // The text of a query error can carry the values: only its kind.
    logger.error('Identity correction failed', {
      name: error instanceof Error ? error.name : 'unknown',
      code: (error as { code?: unknown })?.code,
    });
    return c.json({ success: false, error: 'Request failed' }, 500);
  }
}

const fields = Object.keys(IDENTITY_FIELDS) as [
  IdentityField,
  ...IdentityField[],
];
const values = z.record(z.enum(fields), z.string().max(500).nullable());
const document = z
  .string({ required_error: 'Choose the supporting document' })
  .uuid('Choose the supporting document');
const input = {
  person: z.enum(['applicant', 'deceased']),
  values,
  shown: values,
};
const correctSchema = z.object({
  ...input,
  reason: z
    .string({ required_error: 'Write why the details are corrected' })
    .trim()
    .min(1, 'Write why the details are corrected')
    .max(5000),
  evidenceDocumentId: document,
});
const paperSchema = z.object({
  key: z.enum(['a1310', 'poa', 'reply', 'a1002', 'direct_forms']),
  evidenceDocumentId: document,
  note: z
    .string({ required_error: SCAN_NEEDS })
    .trim()
    .min(1, SCAN_NEEDS)
    .max(2000),
  opened: z.literal(true, { errorMap: () => ({ message: SCAN_NEEDS }) }),
});

const claim = validateUuidParams('claimId');
const corrects = requireCapability('client_identity.correct');

router.get('/claims/:claimId', claim, (c) =>
  answer(c, z.object({}), (id, _, viewer) => Service.state(id, viewer))
);
router.post('/claims/:claimId/preview', claim, corrects, (c) =>
  answer(c, z.object(input), (id, data, viewer) =>
    Service.preview(id, data, viewer)
  )
);
router.post('/claims/:claimId', claim, corrects, (c) =>
  answer(c, correctSchema, (id, data, viewer) =>
    Service.correct(id, data, viewer)
  )
);
router.post(
  '/claims/:claimId/:correctionId/papers',
  validateUuidParams('claimId', 'correctionId'),
  corrects,
  (c) =>
    answer(c, paperSchema, (id, data, viewer) =>
      Service.settle(id, c.req.param('correctionId') as string, data, viewer)
    )
);

export default router;
