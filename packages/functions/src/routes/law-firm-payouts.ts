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
import { blankTypedText } from '../middleware/typed-text';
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
  reliableCount,
  StatementImportService,
} from '../services/statement-import';
import { disputeDuplicate } from '../services/statement-import/dispute';
import { readStatementUpload } from '../services/statement-import/upload';
import { StatementUploadError } from '../services/statement-import/receive';
import {
  PayoutOnHoldError,
  PayoutQueueError,
  PayoutQueueService,
  PayoutRightError,
  firmQueue,
  isRealDay,
} from '../services/payout-queue';
import { InvoicingError, InvoicingService } from '../services/invoicing';
import { PayoutFlowError } from '../services/payout-flow';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { smallRefundsCsv } from '../services/small-refunds';
import { downloadTransferMateSheet } from '../services/payout-flow/transfermate-sheet';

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
  if (error instanceof StatementUploadError)
    return c.json(
      { success: false, error: error.message, code: error.code },
      error.status
    );
  if (error instanceof PayoutOnHoldError)
    return c.json(
      {
        success: false,
        error: error.message,
        code: 'on_hold',
        reason: error.firmReason,
      },
      409
    );
  if (error instanceof PayoutRightError)
    return c.json(
      { success: false, error: error.message, code: 'firm_right_missing' },
      403
    );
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

const isoDate = z.string().refine(isRealDay, 'Invalid date');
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

// Payout queue
lawFirmPayouts.get('/', payouts, async (c) => {
  try {
    const { firm } = c.get('firm');
    const queue = await PayoutQueueService.listQueue(firm.id);
    return c.json({ success: true, ...firmQueue(queue) });
  } catch (error) {
    return fail(c, error, 'Failed to load payout queue');
  }
});

lawFirmPayouts.get('/export.csv', payouts, async (c) => {
  try {
    const { firm } = c.get('firm');
    const csv = await PayoutQueueService.exportCsv(firm.id);
    const day = todayBerlin();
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
          // Required: a page opened before the transfer changed must not
          // record another one than the one that went out.
          seen: z.object({
            amount: z.number().positive(),
            part: z.number().int().positive(),
            parts: z.number().int().positive(),
            recipient: z.string().max(255),
            account: z.string().max(100),
            reference: z.string().max(255),
            instructionVersion: z.number().int().nonnegative(),
          }),
          confirmedAccount: z.string().max(100).optional(),
        })
      );
      if (!parsed.success) return invalid(c, parsed);
      const result = await PayoutQueueService.markLinePaid({
        firmId: firm.id,
        lineId: c.req.param('id') as string,
        paidOn: parsed.data.paidOn ?? null,
        seen: parsed.data.seen,
        confirmedAccount: parsed.data.confirmedAccount,
        checkRight: true,
        actorId: c.get('user').id,
        ip: portalClientIp(c),
      });
      return c.json({
        success: true,
        repeated: result.repeated,
        paidOn: result.line.paidOn,
      });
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

/** Recorded transfers to correct: by day, or by at least 3 characters. */
lawFirmPayouts.get('/recorded', payouts, async (c) => {
  try {
    const { firm } = c.get('firm');
    const search = z
      .object({ q: z.string().trim().max(100), day: isoDate })
      .partial()
      .safeParse(c.req.query());
    if (!search.success) return invalid(c, search);
    const found = await PayoutQueueService.findRecorded(firm.id, search.data);
    return c.json({ success: true, ...found });
  } catch (error) {
    return fail(c, error, 'Failed to find recorded transfers');
  }
});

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
        // Made by the page: a repeated save is the same debit.
        id: z.string().uuid().optional(),
        paidOn: isoDate,
        amount: z.number().positive().max(10_000_000),
        note: z.string().trim().max(200).nullable().optional(),
      })
    );
    if (!parsed.success) return invalid(c, parsed);
    await PayoutQueueService.addDebit({
      id: parsed.data.id,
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
      const mode = z
        .enum(['view', 'download'])
        .default('download')
        .safeParse(c.req.query('mode'));
      if (!mode.success) return invalid(c, mode);
      const result = await PayoutQueueService.getDownload({
        firmId: firm.id,
        claimId: c.req.param('id') as string,
        releaseId: release.data ?? null,
        kind: c.req.param('kind') as 'ze' | 'bescheid',
        mode: mode.data,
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

// Statement upload. The firm gets a receipt and nothing else: no rows,
// amounts, cases or counts of matches, and no hint that ATLAES could not
// process the file (handover v1.2 ch. 07 and 11).
lawFirmPayouts.get('/statements/last', statements, async (c) => {
  try {
    const { firm } = c.get('firm');
    const last = await StatementImportService.lastUpload(firm.id);
    return c.json({
      success: true,
      last: last && {
        fileName: last.fileName,
        createdAt: last.createdAt,
        uploadedBy: last.uploadedBy,
      },
    });
  } catch (error) {
    return fail(c, error, 'Failed to load last upload');
  }
});

lawFirmPayouts.post('/statements', statements, async (c) => {
  try {
    const { firm } = c.get('firm');
    const { fileName, buf } = await readStatementUpload(c);
    const result = await StatementImportService.importStatement({
      firmId: firm.id,
      userId: c.get('user').id,
      fileName,
      buf,
      ip: portalClientIp(c),
    });
    return c.json({
      success: true,
      receipt: {
        fileName: result.fileName,
        receivedAt: result.createdAt,
        repeat: !!result.repeat,
        transactionCount: reliableCount(result),
      },
    });
  } catch (error) {
    return fail(c, error, 'Failed to receive the statement');
  }
});

// ---------------------------------------------------------------------------
// ATLAES admin
// ---------------------------------------------------------------------------

export const adminPayouts = new Hono();

adminPayouts.use('*', authMiddleware, requireRole('admin'));
adminPayouts.use('/small-refunds.csv', requireCapability('finance.view'));
adminPayouts.use('/reconciliation/*', blankTypedText);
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
          duplicateEvidence: z.string().trim().min(3).max(1000).optional(),
          // The payout customer it was entered for, confirmed.
          earlierCase: z.string().uuid().optional(),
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
        duplicateEvidence: parsed.data.duplicateEvidence,
        earlierCase: parsed.data.earlierCase,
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
        z.object({
          note: z.string().trim().min(1).max(1000),
          duplicateEvidence: z.string().trim().min(3).max(1000).optional(),
        })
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
        duplicateEvidence: parsed.data.duplicateEvidence,
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to dismiss receipt');
    }
  }
);

// A possible duplicate the case manager cannot settle: a manager decides.
adminPayouts.post(
  '/reconciliation/:id/dispute',
  validateUuidParams('id'),
  async (c) => {
    try {
      const parsed = await body(
        c,
        z.object({ reason: z.string().trim().min(3).max(1000) })
      );
      if (!parsed.success) return invalid(c, parsed);
      await disputeDuplicate({
        lineId: c.req.param('id') as string,
        adminId: c.get('user').id,
        reason: parsed.data.reason,
      });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to mark the payment as disputed');
    }
  }
);

adminPayouts.get('/small-refunds.csv', async (c) => {
  try {
    const csv = await smallRefundsCsv({});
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
  const denied = await denyWithout(c, 'payout.bank_details');
  if (denied) return denied;
  try {
    const csv = await downloadTransferMateSheet(
      { maskClosed: !can(await staffRoleOf(c), 'closed_cases.manage') },
      c.get('user').id
    );
    const day = todayBerlin();
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Cache-Control': 'no-store',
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
