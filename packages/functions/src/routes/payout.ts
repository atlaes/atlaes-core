/**
 * Client payout flow (GPR `/account/payout/**`, Figma section B 08–13).
 * Mounted at /api/account/payout; every route needs the client's JWT and
 * acts on the client's own current claim.
 *
 *   GET  /                              tasks + decision + release state
 *   GET  /decision/:id/document         { url } presigned Bescheid (15 min);
 *                                        ?download=1 serves it as a download
 *   POST /decision/:id/confirm          "Everything looks right"
 *   PUT  /decision/:id/report-draft     { description, noEvidence }
 *   POST /decision/:id/report-draft/files            multipart { file }
 *   DELETE /decision/:id/report-draft/files/:fileId
 *   POST /decision/:id/report           multipart { description, noEvidence }
 *                                        submits the draft; needs a file or
 *                                        noEvidence=true (files[] accepted)
 *   POST /report/:id/documents          multipart { files[] }, also after
 *                                        the payout
 *   GET  /release/:id/options           destination, payout methods, estimate
 *   PUT  /release/:id/destination       { country, currency }
 *   PUT  /release/:id/bank              { route, …fields } → { errors, release }
 *   GET  /release/:id/ze                the instruction to sign + blockers
 *   GET  /release/:id/ze-draft.pdf      the same as an unsigned PDF
 *   POST /release/:id/sign              { signature, version, confirmed }
 *   GET  /release/:id/ze.pdf            signed ZE (redirect to S3 / bytes)
 *   POST /decision-upload               multipart { file } — EM: client's copy
 *                                        of the decision (admin verifies)
 *   POST /decision-not-received         EM: "I have not received it"
 *   POST /release/:id/receipt           { status: confirmed | not_received } (E5)
 *   GET  /release/:id/transfer-receipt  { url } payment confirmation (GPR:
 *                                        once published; ?part=2)
 *   GET  /release/:id/documents         { documents: [{ kind, name }] }
 *   GET  /release/:id/documents/:kind   { url } one of them
 *   GET  /release/:id/documents.zip     all of them
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { validateUuidParams } from '../middleware/validate-uuid';
import { PayoutFlowError, PayoutFlowService } from '../services/payout-flow';
import { PayoutEscrowService } from '../services/payout-flow/escrow';
import { ClientDocumentsService } from '../services/payout-flow/client-documents';
import { DecisionReportService } from '../services/payout-flow/decision-report';

const router = new Hono();
router.use('*', authMiddleware);

const userId = (c: Context) => (c.get('user') as { id: string }).id;
/** ?claim=: the refund chosen in the account, checked by the service. */
const claimId = (c: Context) => c.req.query('claim') || null;
export const pid = (c: Context, name: string): string =>
  c.req.param(name) ?? '';

export function payoutFail(c: Context, error: unknown, label: string) {
  if (error instanceof PayoutFlowError) {
    return c.json(
      { success: false, error: error.message, code: error.code ?? null },
      error.status
    );
  }
  logger.error(`${label} error:`, toErrorMeta(error));
  return c.json({ success: false, error: 'Request failed' }, 500);
}

async function json(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

function clientIp(c: Context): string | null {
  const fwd = c.req.header('x-forwarded-for');
  return fwd?.split(',')[0]?.trim() || c.req.header('x-real-ip') || null;
}

router.get('/', async (c) => {
  try {
    return c.json({
      success: true,
      ...(await PayoutFlowService.getClientState(userId(c), claimId(c))),
    });
  } catch (error) {
    return payoutFail(c, error, 'Payout state');
  }
});

router.get('/decision/:id/document', validateUuidParams('id'), async (c) => {
  try {
    const url = await PayoutFlowService.decisionDocumentUrl(
      userId(c),
      pid(c, 'id'),
      c.req.query('download') === '1'
    );
    return c.json({ success: true, url });
  } catch (error) {
    return payoutFail(c, error, 'Payout decision document');
  }
});

router.post('/decision/:id/confirm', validateUuidParams('id'), async (c) => {
  try {
    await PayoutFlowService.confirmDecision(userId(c), pid(c, 'id'));
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Payout decision confirm');
  }
});

const filesOf = (form: FormData, key: string) =>
  form.getAll(key).filter((f) => typeof f !== 'string') as unknown as File[];

const draftSchema = z.object({
  description: z.string().max(5000),
  noEvidence: z.boolean(),
});

router.put(
  '/decision/:id/report-draft',
  validateUuidParams('id'),
  async (c) => {
    const parsed = draftSchema.safeParse(await json(c));
    if (!parsed.success)
      return c.json({ success: false, error: 'Validation failed' }, 400);
    try {
      await DecisionReportService.saveDraft(
        userId(c),
        pid(c, 'id'),
        parsed.data
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Payout report draft');
    }
  }
);

router.post(
  '/decision/:id/report-draft/files',
  validateUuidParams('id'),
  async (c) => {
    try {
      const [file] = filesOf(await c.req.formData(), 'file');
      if (!file)
        return c.json({ success: false, error: 'Please choose a file.' }, 400);
      const saved = await DecisionReportService.addDraftFile(
        userId(c),
        pid(c, 'id'),
        file
      );
      return c.json({ success: true, file: saved }, 201);
    } catch (error) {
      return payoutFail(c, error, 'Payout report upload');
    }
  }
);

router.delete(
  '/decision/:id/report-draft/files/:fileId',
  validateUuidParams('id', 'fileId'),
  async (c) => {
    try {
      await DecisionReportService.removeDraftFile(
        userId(c),
        pid(c, 'id'),
        pid(c, 'fileId')
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Payout report file removal');
    }
  }
);

router.post('/decision/:id/report', validateUuidParams('id'), async (c) => {
  try {
    const form = await c.req.formData();
    const result = await DecisionReportService.submit(userId(c), pid(c, 'id'), {
      description: String(form.get('description') ?? ''),
      noEvidence: form.get('noEvidence') === 'true',
      files: filesOf(form, 'files'),
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    return payoutFail(c, error, 'Payout missing-period report');
  }
});

router.post('/report/:id/documents', validateUuidParams('id'), async (c) => {
  try {
    await DecisionReportService.addDocuments(
      userId(c),
      pid(c, 'id'),
      filesOf(await c.req.formData(), 'files')
    );
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Payout report documents');
  }
});

const opt = z.string().trim().max(64).nullish();
const bankSchema = z.object({
  route: z.enum(['A', 'B', 'C']),
  accountHolder: z.string().trim().max(200),
  bank: z.string().trim().max(200),
  account: opt,
  routing: opt,
  bic: opt,
  accountType: opt,
  taxId: opt,
  phone: opt,
  region: opt,
  postalCode: opt,
  bankStreet: opt,
  bankCity: opt,
  bankPostalCode: opt,
  bankRegion: opt,
  eurConfirmed: z.boolean().optional(),
});

router.get('/release/:id/options', validateUuidParams('id'), async (c) => {
  try {
    const options = await PayoutFlowService.payoutOptions(
      userId(c),
      pid(c, 'id')
    );
    return c.json({ success: true, ...options });
  } catch (error) {
    return payoutFail(c, error, 'Payout options');
  }
});

const destinationSchema = z.object({
  country: z.string().trim().length(2),
  currency: z.string().trim().length(3),
});

router.put('/release/:id/destination', validateUuidParams('id'), async (c) => {
  const parsed = destinationSchema.safeParse(await json(c));
  if (!parsed.success)
    return c.json(
      { success: false, error: 'Choose a bank country and a currency' },
      400
    );
  try {
    const options = await PayoutFlowService.chooseDestination(
      userId(c),
      pid(c, 'id'),
      parsed.data
    );
    return c.json({ success: true, ...options });
  } catch (error) {
    return payoutFail(c, error, 'Payout destination');
  }
});

router.put('/release/:id/bank', validateUuidParams('id'), async (c) => {
  const parsed = bankSchema.safeParse(await json(c));
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        error: 'Validation failed',
        details: parsed.error.flatten(),
      },
      400
    );
  }
  try {
    const { route, ...input } = parsed.data;
    const { validation, release } = await PayoutFlowService.saveBankDetails(
      userId(c),
      pid(c, 'id'),
      route,
      input
    );
    return c.json(
      { success: validation.ok, errors: validation.errors, release },
      validation.ok ? 200 : 422
    );
  } catch (error) {
    return payoutFail(c, error, 'Payout bank details');
  }
});

router.get('/release/:id/ze', validateUuidParams('id'), async (c) => {
  try {
    const preview = await PayoutFlowService.previewZe(userId(c), pid(c, 'id'));
    return c.json({ success: true, ...preview });
  } catch (error) {
    return payoutFail(c, error, 'Payout ZE preview');
  }
});

router.get('/release/:id/ze-draft.pdf', validateUuidParams('id'), async (c) => {
  try {
    const bytes = await PayoutFlowService.draftZePdf(
      userId(c),
      pid(c, 'id'),
      // The version on screen; without it, the latest.
      c.req.query('version')?.slice(0, 64)
    );
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    return payoutFail(c, error, 'Payout ZE draft');
  }
});

const signSchema = z.object({
  signature: z.string().max(1_000_000),
  /** The exact text the client reviewed (GET /ze). */
  version: z.string().max(64),
  confirmed: z.literal(true),
});

router.post('/release/:id/sign', validateUuidParams('id'), async (c) => {
  const parsed = signSchema.safeParse(await json(c));
  if (!parsed.success) {
    return c.json(
      {
        success: false,
        error:
          'Please draw your signature and confirm the payment instruction.',
      },
      400
    );
  }
  try {
    const result = await PayoutFlowService.sign(userId(c), pid(c, 'id'), {
      signatureDataUrl: parsed.data.signature,
      version: parsed.data.version,
      ip: clientIp(c),
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    return payoutFail(c, error, 'Payout ZE signing');
  }
});

router.get('/release/:id/ze.pdf', validateUuidParams('id'), async (c) => {
  try {
    const url = await PayoutFlowService.signedZeUrl(userId(c), pid(c, 'id'));
    if (url) return c.json({ success: true, url });
    const bytes = await PayoutFlowService.signedZeBytes(
      userId(c),
      pid(c, 'id')
    );
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'application/pdf' },
    });
  } catch (error) {
    return payoutFail(c, error, 'Payout ZE download');
  }
});

router.post('/decision-upload', async (c) => {
  try {
    const form = await c.req.formData();
    const files = form
      .getAll('file')
      .filter((f) => typeof f !== 'string') as unknown as File[];
    const result = await PayoutEscrowService.clientUploadDecision(
      userId(c),
      files,
      claimId(c)
    );
    return c.json({ success: true, ...result }, 201);
  } catch (error) {
    return payoutFail(c, error, 'Payout decision upload');
  }
});

router.post('/decision-not-received', async (c) => {
  try {
    await PayoutEscrowService.clientDecisionNotReceived(userId(c), claimId(c));
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Payout decision not received');
  }
});

const receiptSchema = z.object({
  status: z.enum(['confirmed', 'not_received']),
  // Handover v1.6 "Report a problem": what is wrong, in the client's words.
  problem: z.enum(['not_received', 'returned', 'other']).optional(),
  note: z.string().max(500).optional(),
});

router.post('/release/:id/receipt', validateUuidParams('id'), async (c) => {
  const parsed = receiptSchema.safeParse(await json(c));
  if (!parsed.success)
    return c.json({ success: false, error: 'Choose an answer' }, 400);
  try {
    await PayoutEscrowService.clientReceipt(
      userId(c),
      pid(c, 'id'),
      parsed.data.status,
      { problem: parsed.data.problem, note: parsed.data.note }
    );
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Payout receipt');
  }
});

router.get(
  '/release/:id/transfer-receipt',
  validateUuidParams('id'),
  async (c) => {
    try {
      const url = await PayoutEscrowService.clientReceiptUrl(
        userId(c),
        pid(c, 'id'),
        Number(c.req.query('part')) || 1,
        c.req.query('kind') === 'proof' ? 'proof' : 'summary'
      );
      if (!url) return c.json({ success: false, error: 'No receipt yet' }, 404);
      return c.json({ success: true, url });
    } catch (error) {
      return payoutFail(c, error, 'Payout transfer receipt');
    }
  }
);

// "Your refund documents" (handover ch. 08): one payout of the client.
router.get('/release/:id/documents', validateUuidParams('id'), async (c) => {
  try {
    const docs = await ClientDocumentsService.list(userId(c), pid(c, 'id'));
    return c.json({
      success: true,
      documents: docs.map(({ kind, name }) => ({ kind, name })),
    });
  } catch (error) {
    return payoutFail(c, error, 'Payout documents');
  }
});

router.get(
  '/release/:id/documents.zip',
  validateUuidParams('id'),
  async (c) => {
    try {
      const file = await ClientDocumentsService.all(userId(c), pid(c, 'id'));
      return c.body(new Uint8Array(file), 200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="Refund-documents.zip"',
        'Cache-Control': 'private, no-store',
      });
    } catch (error) {
      return payoutFail(c, error, 'Payout documents download');
    }
  }
);

router.get(
  '/release/:id/documents/:kind',
  validateUuidParams('id'),
  async (c) => {
    try {
      return c.json({
        success: true,
        url: await ClientDocumentsService.url(
          userId(c),
          pid(c, 'id'),
          pid(c, 'kind')
        ),
      });
    } catch (error) {
      return payoutFail(c, error, 'Payout document');
    }
  }
);

export default router;
