/**
 * Law-firm payout queue and account-statement upload (platform brief
 * Part 2: E1, §5 payout queue, §6 invoicing).
 *
 *  - `lawFirmPayouts` → /api/law-firm/payouts (law-firm role, firm
 *    membership, portal security — same chain as routes/law-firm.ts).
 *  - `adminPayouts` → /api/admin/payouts (ATLAES admin: reconciliation
 *    queue, small-refund settlement list, invoice corrections).
 */

import { outsidePayments } from './drv-letters-admin';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Context, Next } from 'hono';
import { logger, toErrorMeta } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import {
  denyWithout,
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { can } from '../utils/staff-roles';
import { requireFirmRight } from '../middleware/firm-rights';
import { validateUuidParams } from '../middleware/validate-uuid';
import { LawFirmService, type FirmContext } from '../services/law-firm';
import {
  portalClientIp,
  requirePortalSecurity,
} from '../services/totp/portal-guard';
import {
  StatementImportService,
  type StatementImportResult,
} from '../services/statement-import';
import {
  PayoutOnHoldError,
  PayoutQueueError,
  PayoutQueueService,
} from '../services/payout-queue';
import { InvoicingError, InvoicingService } from '../services/invoicing';
import { PayoutFlowError } from '../services/payout-flow';
import { STATEMENT_MAX_BYTES } from '../services/payout-queue/config';
import {
  pendingTransferMateRows,
  transferMateSheetCsv,
} from '../services/payout-flow/transfermate-sheet';

declare module 'hono' {
  interface ContextVariableMap {
    firm: FirmContext;
  }
}

const firmScope = async (c: Context, next: Next) => {
  const user = c.get('user');
  const ctx = await LawFirmService.getFirmContext(user.id);
  if (!ctx) {
    return c.json(
      { success: false, error: 'Forbidden: no active law-firm membership' },
      403
    );
  }
  c.set('firm', ctx);
  await next();
};

function fail(c: Context, error: unknown, fallback: string) {
  if (error instanceof PayoutOnHoldError)
    return c.json({ success: false, error: error.message }, 409);
  if (error instanceof PayoutQueueError)
    return c.json(
      { success: false, error: error.message, code: error.code },
      409
    );
  // Written for staff: why the booking or the invoice step was refused.
  if (error instanceof PayoutFlowError || error instanceof InvoicingError)
    return c.json(
      {
        success: false,
        error: error.message,
        ...(error instanceof PayoutFlowError && error.code
          ? { code: error.code }
          : {}),
      },
      error.status
    );
  const message = error instanceof Error ? error.message : fallback;
  const status = /not found$/i.test(message)
    ? 404
    : /^Invalid/.test(message)
      ? 400
      : 500;
  if (status === 500) logger.error(`${fallback}:`, toErrorMeta(error));
  return c.json(
    { success: false, error: status === 500 ? fallback : message },
    status
  );
}

async function body<T extends z.ZodTypeAny>(c: Context, schema: T) {
  let raw: unknown = null;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  return schema.safeParse(raw) as z.SafeParseReturnType<unknown, z.infer<T>>;
}

function invalid(c: Context, result: z.SafeParseError<unknown>) {
  return c.json(
    {
      success: false,
      error: 'Validation failed',
      issues: result.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })),
    },
    400
  );
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const columnMapSchema = z.object({
  valueDate: z.string().min(1),
  amount: z.string().min(1),
  reference: z.string().min(1),
  payer: z.string().min(1).nullable().optional(),
});

async function readUpload(c: Context) {
  const form = await c.req.formData();
  const file = form.get('file');
  if (!file || !(file instanceof File)) {
    throw new Error('Invalid upload: no file provided');
  }
  if (file.size > STATEMENT_MAX_BYTES) {
    throw new Error('Invalid upload: file larger than 5 MB');
  }
  const mapRaw = form.get('columnMap');
  let columnMap: z.infer<typeof columnMapSchema> | null = null;
  if (typeof mapRaw === 'string' && mapRaw) {
    let parsedJson: unknown = null;
    try {
      parsedJson = JSON.parse(mapRaw);
    } catch {
      throw new Error('Invalid column mapping');
    }
    const parsed = columnMapSchema.safeParse(parsedJson);
    if (!parsed.success) throw new Error('Invalid column mapping');
    columnMap = parsed.data;
  }
  return {
    fileName: file.name || 'statement',
    buf: Buffer.from(await file.arrayBuffer()),
    columnMap,
  };
}

// ---------------------------------------------------------------------------
// Law firm
// ---------------------------------------------------------------------------

export const lawFirmPayouts = new Hono();

lawFirmPayouts.use(
  '*',
  authMiddleware,
  requireRole('law_firm', 'admin'),
  firmScope,
  requirePortalSecurity
);

// Two rights share this router. Every route names the one it needs:
// statements gives nothing of the payouts, and the other way round.
const payouts = requireFirmRight('payouts');
const statements = requireFirmRight('statements');

/**
 * Statement lines without the outgoing transfers, unless they may see them.
 * A line whose amount could not be read may be one, so it stays out too.
 */
function statementFor(c: Context, result: StatementImportResult) {
  if (c.get('firm').membership.rights.payouts) return result;
  return {
    ...result,
    lines: result.lines.filter(
      (l) => l.status !== 'debit' && l.amount != null && l.amount >= 0
    ),
  };
}

// Payout queue
lawFirmPayouts.get('/', payouts, async (c) => {
  try {
    const { firm } = c.get('firm');
    const queue = await PayoutQueueService.listQueue(firm.id);
    return c.json({ success: true, ...queue });
  } catch (error) {
    return fail(c, error, 'Failed to load payout queue');
  }
});

lawFirmPayouts.get('/export.csv', payouts, async (c) => {
  try {
    const { firm } = c.get('firm');
    const csv = await PayoutQueueService.exportCsv(firm.id);
    const day = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="Uebersicht_Ueberweisungen_${day}.csv"`,
      },
    });
  } catch (error) {
    return fail(c, error, 'Failed to export payout queue');
  }
});

lawFirmPayouts.post(
  '/lines/:id/paid',
  payouts,
  validateUuidParams('id'),
  async (c) => {
    try {
      const { firm } = c.get('firm');
      const parsed = await body(
        c,
        z.object({
          paidOn: isoDate.optional(),
          confirmOverrun: z.boolean().optional(),
          // Required: a page opened before the line changed must not
          // record another amount than the one transferred.
          seen: z.object({
            amount: z.number().positive(),
            part: z.number().int().positive(),
            parts: z.number().int().positive(),
          }),
        })
      );
      if (!parsed.success) return invalid(c, parsed);
      const result = await PayoutQueueService.markLinePaid({
        firmId: firm.id,
        lineId: c.req.param('id') as string,
        paidOn: parsed.data.paidOn ?? null,
        seen: parsed.data.seen,
        confirmOverrun: parsed.data.confirmOverrun,
        actorId: c.get('user').id,
        ip: portalClientIp(c),
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      return fail(c, error, 'Failed to mark line paid');
    }
  }
);

/** A transfer over the daily limit goes out in two parts (spec v1.5 C). */
lawFirmPayouts.post(
  '/lines/:id/split',
  payouts,
  validateUuidParams('id'),
  async (c) => {
    try {
      const { firm } = c.get('firm');
      const parsed = await body(
        c,
        z.object({
          parts: z
            .array(z.object({ amount: z.number().positive(), date: isoDate }))
            .length(2),
        })
      );
      if (!parsed.success) return invalid(c, parsed);
      await PayoutQueueService.splitLine({
        firmId: firm.id,
        lineId: c.req.param('id') as string,
        parts: parsed.data.parts,
        actorId: c.get('user').id,
        ip: portalClientIp(c),
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to split the transfer');
    }
  }
);

/** Corrects a recorded transfer; paidOn null = not sent or returned. */
lawFirmPayouts.post(
  '/lines/:id/correct',
  payouts,
  validateUuidParams('id'),
  async (c) => {
    try {
      const { firm } = c.get('firm');
      const parsed = await body(
        c,
        z.object({
          paidOn: isoDate.nullable(),
          reason: z.string().trim().min(1).max(500),
        })
      );
      if (!parsed.success) return invalid(c, parsed);
      await PayoutQueueService.correctLine({
        firmId: firm.id,
        lineId: c.req.param('id') as string,
        paidOn: parsed.data.paidOn,
        reason: parsed.data.reason,
        actorId: c.get('user').id,
        ip: portalClientIp(c),
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to correct the transfer');
    }
  }
);

/** Other debits on the account that use the same daily limit. */
lawFirmPayouts.post('/debits', payouts, async (c) => {
  try {
    const { firm } = c.get('firm');
    const parsed = await body(
      c,
      z.object({
        paidOn: isoDate,
        amount: z.number().positive().max(10_000_000),
        note: z.string().trim().max(200).nullable().optional(),
      })
    );
    if (!parsed.success) return invalid(c, parsed);
    await PayoutQueueService.addDebit({
      firmId: firm.id,
      paidOn: parsed.data.paidOn,
      amount: parsed.data.amount,
      note: parsed.data.note ?? null,
      actorId: c.get('user').id,
      ip: portalClientIp(c),
    });
    return c.json({ success: true });
  } catch (error) {
    return fail(c, error, 'Failed to record the debit');
  }
});

lawFirmPayouts.delete(
  '/debits/:id',
  payouts,
  validateUuidParams('id'),
  async (c) => {
    try {
      const { firm } = c.get('firm');
      await PayoutQueueService.removeDebit({
        firmId: firm.id,
        id: c.req.param('id') as string,
        actorId: c.get('user').id,
        ip: portalClientIp(c),
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to remove the debit');
    }
  }
);

lawFirmPayouts.get(
  '/claims/:id/:kind{ze|bescheid}',
  payouts,
  validateUuidParams('id'),
  async (c) => {
    try {
      const { firm } = c.get('firm');
      const release = z
        .string()
        .uuid()
        .optional()
        .safeParse(c.req.query('release'));
      if (!release.success) return invalid(c, release);
      const result = await PayoutQueueService.getDownload({
        firmId: firm.id,
        claimId: c.req.param('id') as string,
        releaseId: release.data ?? null,
        kind: c.req.param('kind') as 'ze' | 'bescheid',
        actorId: c.get('user').id,
        ip: portalClientIp(c),
      });
      if (!result)
        return c.json({ success: false, error: 'Not available' }, 404);
      return c.json({ success: true, ...result });
    } catch (error) {
      return fail(c, error, 'Failed to get download');
    }
  }
);

// Statement upload
lawFirmPayouts.get('/statements/last', statements, async (c) => {
  try {
    const { firm } = c.get('firm');
    const last = await StatementImportService.lastUpload(firm.id);
    return c.json({ success: true, last });
  } catch (error) {
    return fail(c, error, 'Failed to load last upload');
  }
});

lawFirmPayouts.post('/statements/preview', statements, async (c) => {
  try {
    const { firm } = c.get('firm');
    const upload = await readUpload(c);
    const preview = await StatementImportService.preview(
      firm.id,
      upload.fileName,
      upload.buf
    );
    return c.json({ success: true, preview });
  } catch (error) {
    return fail(c, error, 'Failed to read statement');
  }
});

lawFirmPayouts.post('/statements', statements, async (c) => {
  try {
    const { firm } = c.get('firm');
    const upload = await readUpload(c);
    const result = await StatementImportService.importStatement({
      firmId: firm.id,
      userId: c.get('user').id,
      fileName: upload.fileName,
      buf: upload.buf,
      columnMap: upload.columnMap,
      ip: portalClientIp(c),
    });
    return c.json({ success: true, result: statementFor(c, result) });
  } catch (error) {
    return fail(c, error, 'Failed to import statement');
  }
});

lawFirmPayouts.get(
  '/statements/:id',
  statements,
  validateUuidParams('id'),
  async (c) => {
    try {
      const { firm } = c.get('firm');
      const result = await StatementImportService.getImport(
        firm.id,
        c.req.param('id') as string
      );
      if (!result) return c.json({ success: false, error: 'Not found' }, 404);
      return c.json({ success: true, result: statementFor(c, result) });
    } catch (error) {
      return fail(c, error, 'Failed to load statement');
    }
  }
);

lawFirmPayouts.get('/reconciliation', statements, async (c) => {
  try {
    const { firm } = c.get('firm');
    const lines = await StatementImportService.listReconciliation(firm.id);
    return c.json({ success: true, lines });
  } catch (error) {
    return fail(c, error, 'Failed to load reconciliation queue');
  }
});

lawFirmPayouts.post(
  '/reconciliation/:id/suggest',
  statements,
  validateUuidParams('id'),
  async (c) => {
    try {
      const { firm } = c.get('firm');
      const parsed = await body(
        c,
        z.object({ note: z.string().trim().min(1).max(1000) })
      );
      if (!parsed.success) return invalid(c, parsed);
      await StatementImportService.suggest({
        firmId: firm.id,
        lineId: c.req.param('id') as string,
        note: parsed.data.note,
        userId: c.get('user').id,
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to save suggestion');
    }
  }
);

// ---------------------------------------------------------------------------
// ATLAES admin
// ---------------------------------------------------------------------------

export const adminPayouts = new Hono();

adminPayouts.use('*', authMiddleware, requireRole('admin'));
adminPayouts.use('/small-refunds.csv', requireCapability('finance.view'));
adminPayouts.route('/', outsidePayments);

/** "Priority payout requested" for one payout; reason null clears it. */
adminPayouts.put(
  '/releases/:id/priority',
  validateUuidParams('id'),
  async (c) => {
    try {
      const parsed = await body(
        c,
        z.object({ reason: z.string().trim().min(1).max(300).nullable() })
      );
      if (!parsed.success) return invalid(c, parsed);
      await PayoutQueueService.setPriority(
        c.req.param('id') as string,
        parsed.data.reason,
        c.get('user').id
      );
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to save the priority request');
    }
  }
);

/** Reviewed plan for a transfer that needs more than two days. */
adminPayouts.post(
  '/releases/:id/transfer-plan',
  validateUuidParams('id'),
  async (c) => {
    try {
      await PayoutQueueService.splitLine({
        releaseId: c.req.param('id') as string,
        staff: true,
        actorId: c.get('user').id,
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to set the transfer plan');
    }
  }
);

adminPayouts.get('/reconciliation', async (c) => {
  try {
    const lines = await StatementImportService.listReconciliation(null);
    return c.json({ success: true, lines });
  } catch (error) {
    return fail(c, error, 'Failed to load reconciliation queue');
  }
});

adminPayouts.get(
  '/reconciliation/:id/cases',
  validateUuidParams('id'),
  async (c) => {
    try {
      const cases = await StatementImportService.searchCases(
        c.req.param('id') as string,
        c.req.query('q') ?? ''
      );
      return c.json({ success: true, cases });
    } catch (error) {
      return fail(c, error, 'Failed to search cases');
    }
  }
);

adminPayouts.post(
  '/reconciliation/:id/assign',
  validateUuidParams('id'),
  async (c) => {
    try {
      const parsed = await body(
        c,
        z.object({
          claimId: z.string().uuid(),
          note: z.string().max(1000).optional(),
          // Managers: the credit is known elsewhere and moves to this case.
          confirmOtherCase: z.boolean().optional(),
          reassignmentReason: z.string().trim().max(1000).nullish(),
          separateReason: z.string().trim().min(3).max(500).optional(),
        })
      );
      if (!parsed.success) return invalid(c, parsed);
      // A first assignment is open to case managers; a credit that was
      // booked before and came back is a reassignment.
      if (
        await StatementImportService.wasBookedBefore(
          c.req.param('id') as string
        )
      ) {
        const denied = await denyWithout(c, 'money.reassign');
        if (denied) return denied;
      }
      await StatementImportService.assign({
        lineId: c.req.param('id') as string,
        claimId: parsed.data.claimId,
        adminId: c.get('user').id,
        note: parsed.data.note ?? null,
        confirmOtherCase: parsed.data.confirmOtherCase,
        reassignmentReason: parsed.data.reassignmentReason,
        separateReason: parsed.data.separateReason,
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to assign receipt');
    }
  }
);

adminPayouts.post(
  '/reconciliation/:id/dismiss',
  validateUuidParams('id'),
  async (c) => {
    try {
      const parsed = await body(
        c,
        z.object({ note: z.string().trim().min(1).max(1000) })
      );
      if (!parsed.success) return invalid(c, parsed);
      if (
        await StatementImportService.wasBookedBefore(
          c.req.param('id') as string
        )
      ) {
        const denied = await denyWithout(c, 'money.reassign');
        if (denied) return denied;
      }
      await StatementImportService.dismiss({
        lineId: c.req.param('id') as string,
        adminId: c.get('user').id,
        note: parsed.data.note,
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to dismiss receipt');
    }
  }
);

adminPayouts.get('/small-refunds.csv', async (c) => {
  try {
    const csv = await PayoutQueueService.smallRefundSettlementCsv();
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition':
          'attachment; filename="small-refund-annual-settlement.csv"',
      },
    });
  } catch (error) {
    return fail(c, error, 'Failed to export settlement list');
  }
});

// Route-B payouts for the TransferMate "All" tab, columns A–Y.
adminPayouts.get('/transfermate.csv', async (c) => {
  try {
    const csv = transferMateSheetCsv(
      await pendingTransferMateRows({
        maskClosed: !can(await staffRoleOf(c), 'closed_cases.manage'),
      })
    );
    const day = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="TransferMate_transfers_${day}.csv"`,
      },
    });
  } catch (error) {
    return fail(c, error, 'Failed to export TransferMate sheet');
  }
});

adminPayouts.get(
  '/claims/:id/invoices',
  validateUuidParams('id'),
  async (c) => {
    try {
      const invoices = await InvoicingService.listForClaim(
        c.req.param('id') as string
      );
      return c.json({ success: true, invoices });
    } catch (error) {
      return fail(c, error, 'Failed to load invoices');
    }
  }
);

/** Staff looked in Lexware: the unconfirmed document is not there. */
const confirmedAbsentSchema = z.object({
  confirmedAbsent: z.boolean().optional(),
});

adminPayouts.post(
  '/invoices/:id/retry',
  validateUuidParams('id'),
  async (c) => {
    try {
      const parsed = await body(c, confirmedAbsentSchema.nullable());
      if (!parsed.success) return invalid(c, parsed);
      if (parsed.data?.confirmedAbsent) {
        const denied = await denyWithout(c, 'invoices.confirm_absent');
        if (denied) return denied;
      }
      const invoice = await InvoicingService.retryPending(
        c.req.param('id') as string,
        c.get('user').id,
        { confirmedAbsent: parsed.data?.confirmedAbsent }
      );
      return c.json({ success: true, invoice });
    } catch (error) {
      return fail(c, error, 'Failed to retry invoice');
    }
  }
);

// Corrections only by cancellation (+ optional new invoice), brief §6.
adminPayouts.post(
  '/invoices/:id/cancel',
  validateUuidParams('id'),
  async (c) => {
    try {
      const parsed = await body(
        c,
        z.object({
          reason: z.string().trim().min(1).max(1000),
          reissue: z.boolean().default(true),
          confirmedAbsent: z.boolean().optional(),
        })
      );
      if (!parsed.success) return invalid(c, parsed);
      if (parsed.data.confirmedAbsent) {
        const denied = await denyWithout(c, 'invoices.confirm_absent');
        if (denied) return denied;
      }
      const result = await InvoicingService.cancel(
        c.req.param('id') as string,
        {
          reissue: parsed.data.reissue,
          reason: parsed.data.reason,
          actorId: c.get('user').id,
          confirmedAbsent: parsed.data.confirmedAbsent,
        }
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return fail(c, error, 'Failed to cancel invoice');
    }
  }
);

export default lawFirmPayouts;
