/**
 * Two paper originals of a GPR claim (services/paper-originals).
 *
 *  - `firmOriginals` → /api/law-firm/originals. Filing right, same chain as
 *    routes/law-firm.ts.
 *      GET  /                    { active }: is the flow on?
 *      POST /claims/:id/receipt  { papers, receivedOn } these are here
 *      POST /claims/:id/problem  { papers, receivedOn, note? }
 *      POST /by-reference        { reference, papers, receivedOn } for a
 *                                case the firm cannot open; the answer never
 *                                says whether there is one
 *  - `adminOriginals` → /api/admin/paper-originals. Closed to the caller
 *    role (middleware/caller-routes.ts).
 *      GET  /claims/:claimId           OriginalsAdminState or null
 *      POST /claims/:claimId/decision  { needed, reason }
 *      POST /claims/:claimId/ask       e-mails the guide to the client
 *      GET  /guide, GET /guide/file    managers: the approved guide
 *      POST /guide                     managers, multipart: file, approval
 *      DELETE /guide                   managers: the flow is off again
 *  - `accountOriginals` → /api/account/originals. The client's own claim.
 *      GET  /:claimId, /:claimId/forms, /:claimId/guide
 */
import { Hono, type Context, type Next } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { RateLimit } from '../middleware/rate-limiter';
import { requireFirmRight } from '../middleware/firm-rights';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { LawFirmService } from '../services/law-firm';
import {
  PaperOriginalsError,
  askClient,
  clientForms,
  clientGuide,
  clientOriginals,
  decideOriginals,
  guideFile,
  guideStatus,
  originalsAdminState,
  recordEarlyReceipt,
  recordReceipt,
  reportProblem,
  saveGuide,
  withdrawGuide,
} from '../services/paper-originals';
import { originalsFlow } from '../services/paper-originals/state';
import { requirePortalSecurity } from '../services/totp/portal-guard';
import { logger, toErrorMeta } from '../utils/logger';
import { PAPERS } from '../utils/paper-originals-rules';

function fail(c: Context, error: unknown) {
  if (error instanceof PaperOriginalsError)
    return c.json({ success: false, error: error.message }, error.status);
  logger.error('Paper originals request failed', toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
}

async function answer(c: Context, run: () => Promise<object | void>) {
  try {
    return c.json({ success: true, ...((await run()) ?? {}) });
  } catch (error) {
    return fail(c, error);
  }
}

async function pdf(
  c: Context,
  run: () => Promise<{ bytes: Uint8Array; fileName: string }>
) {
  try {
    const { bytes, fileName } = await run();
    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${fileName.replace(/[^\w. -]/g, '_')}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    return fail(c, error);
  }
}

/** The parsed body, or the 400 to answer with. */
async function body<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
  message: string
): Promise<{ data: z.output<T> } | { refused: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  return parsed.success
    ? { data: parsed.data }
    : { refused: c.json({ success: false, error: message }, 400) };
}

const param = (c: Context, name: string) => c.req.param(name) as string;
const userId = (c: Context) => c.get('user').id as string;
const day = z.string().max(10);

// ------------------------------------------------------------- the firm

export const firmOriginals = new Hono();
firmOriginals.use(
  '*',
  authMiddleware,
  requireRole('law_firm', 'admin'),
  async (c: Context, next: Next) => {
    const ctx = await LawFirmService.getFirmContext(userId(c));
    if (!ctx)
      return c.json(
        { success: false, error: 'Forbidden: no active law-firm membership' },
        403
      );
    c.set('firm', ctx);
    await next();
  },
  requirePortalSecurity,
  requireFirmRight('filing')
);

const by = (c: Context) => ({
  userId: userId(c),
  firmId: c.get('firm').firm.id,
});

/** Released to this firm, or not found. */
async function visible(c: Context): Promise<string> {
  const id = param(c, 'id');
  const claim = await LawFirmService.getClaimRowForFirm(by(c).firmId, id, {
    visibleOnly: true,
  });
  if (!claim || claim.status === 'draft')
    throw new PaperOriginalsError('Claim not found', 404);
  return id;
}

const papers = z.array(z.enum(PAPERS)).min(1).max(2);
const NO_PAPERS = 'Invalid papers: name at least one and the day of receipt';

firmOriginals.post(
  '/claims/:id/receipt',
  validateUuidParams('id'),
  async (c) => {
    const b = await body(c, z.object({ papers, receivedOn: day }), NO_PAPERS);
    if ('refused' in b) return b.refused;
    return answer(c, async () =>
      recordReceipt(await visible(c), by(c), b.data)
    );
  }
);

firmOriginals.post(
  '/claims/:id/problem',
  validateUuidParams('id'),
  async (c) => {
    const b = await body(
      c,
      z.object({
        papers,
        receivedOn: day,
        note: z.string().trim().max(1000).nullish(),
      }),
      NO_PAPERS
    );
    if ('refused' in b) return b.refused;
    return answer(c, async () =>
      reportProblem(await visible(c), by(c), b.data)
    );
  }
);

firmOriginals.get('/', (c) =>
  answer(c, async () => ({ active: (await originalsFlow()).active }))
);

// A morning's post fits; one login cannot fill the task list.
const byReference = new RateLimit({ windowMs: 60 * 60 * 1000, max: 60 });

firmOriginals.post('/by-reference', async (c) => {
  if (!byReference.hit(userId(c)).allowed)
    return c.json({ success: false, error: 'Too many requests' }, 429);
  const b = await body(
    c,
    z.object({
      reference: z.string().trim().min(1).max(40),
      papers,
      receivedOn: day,
    }),
    'Invalid reference: enter it, the papers and the day of receipt'
  );
  if ('refused' in b) return b.refused;
  return answer(c, () => recordEarlyReceipt(by(c), b.data));
});

// ------------------------------------------------------------- staff

export const adminOriginals = new Hono();
adminOriginals.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('cases.work')
);
const manager = requireCapability('settings.edit');

adminOriginals.get('/claims/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, async () => ({
    originals: await originalsAdminState(param(c, 'claimId')),
  }))
);

adminOriginals.post(
  '/claims/:claimId/decision',
  validateUuidParams('claimId'),
  async (c) => {
    const b = await body(
      c,
      z.object({
        needed: z.boolean(),
        reason: z.string().trim().min(1).max(1000),
      }),
      'Write the reason'
    );
    if ('refused' in b) return b.refused;
    const id = param(c, 'claimId');
    return answer(c, async () => {
      await decideOriginals(id, userId(c), b.data);
      return { originals: await originalsAdminState(id) };
    });
  }
);

adminOriginals.post(
  '/claims/:claimId/ask',
  validateUuidParams('claimId'),
  requireCapability('customer.contact'),
  (c) =>
    answer(c, async () => {
      const id = param(c, 'claimId');
      const { sent } = await askClient(id, userId(c));
      return { sent, originals: await originalsAdminState(id) };
    })
);

adminOriginals.get('/guide', manager, (c) => answer(c, guideStatus));
adminOriginals.get('/guide/file', manager, (c) => pdf(c, guideFile));

adminOriginals.post('/guide', manager, async (c) => {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  const approval = form?.get('approval');
  if (!(file instanceof File))
    return c.json({ success: false, error: 'Choose the guide as a PDF' }, 400);
  return answer(c, async () => {
    await saveGuide(
      userId(c),
      { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) },
      typeof approval === 'string' ? approval : ''
    );
    return guideStatus();
  });
});

adminOriginals.delete('/guide', manager, (c) =>
  answer(c, async () => {
    await withdrawGuide(userId(c));
    return guideStatus();
  })
);

// ------------------------------------------------------------- the client

export const accountOriginals = new Hono();
accountOriginals.use('*', authMiddleware);

accountOriginals.get('/:claimId', validateUuidParams('claimId'), (c) =>
  answer(c, async () => ({
    originals: await clientOriginals(param(c, 'claimId'), userId(c)),
  }))
);
accountOriginals.get('/:claimId/forms', validateUuidParams('claimId'), (c) =>
  pdf(c, async () => ({
    bytes: await clientForms(param(c, 'claimId'), userId(c)),
    fileName: 'Forms-to-sign-by-hand.pdf',
  }))
);
accountOriginals.get('/:claimId/guide', validateUuidParams('claimId'), (c) =>
  pdf(c, () => clientGuide(param(c, 'claimId'), userId(c)))
);
