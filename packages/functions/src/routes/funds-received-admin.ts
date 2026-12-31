/**
 * Funds received (handover v1.2 ch. 07). Mounted at /api/admin/funds.
 * Assigning and dismissing a credit stays at /api/admin/payouts.
 *
 *   GET  /monitoring              last upload, days covered and gaps per firm
 *   GET  /attention               credits, files and amounts to look at
 *   GET  /attention/count         how many, for the menu
 *   GET  /payments                every incoming credit once, searchable
 *   GET  /payments.csv            the same as a file (managers)
 *   GET  /statements              uploaded files, totals for managers only
 *   POST /statements              upload for a firm, or the file it sent
 *   GET  /statements/:id          with every row
 *   GET  /statements/:id/original the file itself (managers), logged
 *   GET  /statements/:id/columns  its table, to choose the columns
 *   POST /statements/:id/columns  the same for a choice of columns, with what
 *                                 it would do to the whole file
 *   POST /statements/:id/process  confirm the summary and book it; a refused
 *                                 one only with the reason of a manager
 *   GET  /statements/:id/bookings what an undo would reach (managers)
 *   POST /statements/:id/undo     undo all its bookings (managers)
 *   GET  /layouts                 saved answers about columns (managers)
 *   GET  /layouts/:id/bookings    money booked with one
 *   POST /layouts/:id/withdraw    the next file waits again
 *   PUT  /statements/:id/period   period read on the statement
 *   GET  /small-refunds           yearly settlement (managers), also .csv
 *   POST /small-refunds/settle    on an invoice of the firm
 *   POST /small-refunds/reopen    marked by mistake
 *   GET  /old-process             refunds the old process paid, with cases
 *   GET  /old-process/template.csv the columns of the file
 *   POST /old-process             one entry
 *   POST /old-process/import      { file } a CSV, all rows or none
 *   POST /old-process/:id/decide  same money or not (managers)
 *   POST /old-process/:id/remove  entered by mistake (managers)
 */

import { Hono, type Context } from 'hono';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { blankTypedText } from '../middleware/typed-text';
import { clientIp } from '../middleware/rate-limiter';
import {
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { auditLogs, lawFirms } from '../drizzle/schema/shared';
import { statementImports } from '../drizzle/schema/payout-queue';
import { OldProcessService } from '../services/old-process';
import {
  OLD_PROCESS_TEMPLATE,
  parseOldProcessFile,
} from '../services/old-process/match';
import { PayoutFlowError } from '../services/payout-flow';
import { isIsoDate } from '../services/payout-flow/deadlines';
import {
  reopenSmallRefund,
  SettlementError,
  settlementYears,
  settleSmallRefunds,
  smallRefunds,
  smallRefundsCsv,
} from '../services/small-refunds';
import {
  MANAGER_BOOKS_REFUSED,
  StatementImportService,
} from '../services/statement-import';
import { bookingsOf, undoUpload } from '../services/statement-import/bookings';
import {
  layoutBookings,
  listLayouts,
  withdrawLayout,
} from '../services/statement-import/layouts';
import { syncDuplicateTasks } from '../services/statement-import/duplicate-tasks';
import { COLUMN_MEANINGS } from '../services/statement-import/direction';
import {
  amountDifferences,
  confirmPeriod,
  incomingPayments,
  incomingPaymentsCsv,
  listStatements,
  needsAttention,
  PAYMENT_PAGE,
  statementMonitoring,
} from '../services/statement-import/overview';
import {
  statementKey,
  StatementUploadError,
} from '../services/statement-import/receive';
import { readStatementUpload } from '../services/statement-import/upload';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { openFile } from '../utils/s3';
import { can, forbiddenMessage } from '../utils/staff-roles';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));
// A new entry of the old process is cleaned, and counted, by its service.
router.use('*', (c, next) =>
  c.req.path.endsWith('/old-process') ? next() : blankTypedText(c, next)
);
const work = requireCapability('cases.work');
const finance = requireCapability('finance.view');
// The same right as undoing one booking on its case.
const undo = requireCapability('money.reassign');

function fail(c: Context, error: unknown, fallback: string) {
  if (error instanceof PayoutFlowError && error.status === 403)
    return c.json(
      { success: false, error: error.message, code: error.code },
      403
    );
  if (error instanceof StatementUploadError || error instanceof SettlementError)
    return c.json(
      {
        success: false,
        error: error.message,
        ...(error instanceof StatementUploadError ? { code: error.code } : {}),
      },
      error.status
    );
  const message = error instanceof Error ? error.message : '';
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

async function body<T extends z.ZodTypeAny>(
  c: Context,
  schema: T
): Promise<z.output<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new Error(
      `Invalid input: ${[issue?.path.join('.'), issue?.message].filter(Boolean).join(' ')}`
    );
  }
  return parsed.data;
}

const seesTotals = async (c: Context) =>
  can(await staffRoleOf(c), 'finance.view');

const csv = (text: string, name: string) =>
  new Response(text, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'private, no-store',
    },
  });

const columnMapSchema = z.object({
  valueDate: z.string().min(1),
  amount: z.string().min(1),
  reference: z.string().min(1),
  payer: z.string().min(1).nullable().optional(),
  /** How the file shows outgoing payments (statement-import/direction.ts). */
  amountSigned: z.boolean().optional(),
  meanings: z.record(z.string(), z.enum(COLUMN_MEANINGS)).optional(),
  incomingColumn: z.string().min(1).optional(),
});

router.get('/monitoring', work, async (c) => {
  try {
    return c.json({ success: true, firms: await statementMonitoring() });
  } catch (error) {
    return fail(c, error, 'Could not load the statement status');
  }
});

const attention = async () => {
  const [lines, statements, differences] = await Promise.all([
    StatementImportService.listReconciliation(),
    listStatements({ withTotals: false }),
    amountDifferences(),
  ]);
  return {
    lines,
    // Unreadable rows are in `lines`; a file counts for its own problem.
    statements: statements.filter(
      (s) =>
        needsAttention(s) &&
        !(
          s.state === 'done' &&
          s.check.reasons.length === 1 &&
          s.counts.invalid
        )
    ),
    differences,
  };
};

router.get('/attention', work, async (c) => {
  try {
    return c.json({ success: true, ...(await attention()) });
  } catch (error) {
    return fail(c, error, 'Could not load the payments');
  }
});

router.get('/attention/count', work, async (c) => {
  try {
    const a = await attention();
    return c.json({
      success: true,
      count: a.lines.length + a.statements.length + a.differences.length,
    });
  } catch (error) {
    return fail(c, error, 'Could not count the payments');
  }
});

const listQuery = (c: Context) => ({
  q: c.req.query('q')?.slice(0, 200),
  status: c.req.query('status'),
});

router.get('/payments', work, async (c) => {
  try {
    const page = Number.parseInt(c.req.query('page') ?? '1', 10) || 1;
    const result = await incomingPayments({ ...listQuery(c), page });
    return c.json({ success: true, ...result, pageSize: PAYMENT_PAGE });
  } catch (error) {
    return fail(c, error, 'Could not load the payments');
  }
});

router.get('/payments.csv', finance, async (c) => {
  try {
    return csv(await incomingPaymentsCsv(listQuery(c)), 'funds-received.csv');
  } catch (error) {
    return fail(c, error, 'Could not export the payments');
  }
});

router.get('/statements', work, async (c) => {
  try {
    const statements = await listStatements({
      withTotals: await seesTotals(c),
    });
    return c.json({ success: true, statements });
  } catch (error) {
    return fail(c, error, 'Could not load the statements');
  }
});

router.post('/statements', work, async (c) => {
  try {
    const { fileName, buf, form } = await readStatementUpload(c);
    const firmId = z.string().uuid().safeParse(form.get('firmId'));
    const [firm] = firmId.success
      ? await db
          .select({ id: lawFirms.id })
          .from(lawFirms)
          .where(eq(lawFirms.id, firmId.data))
      : [];
    if (!firm) throw new Error('Invalid law firm');
    const result = await StatementImportService.importStatement({
      firmId: firm.id,
      userId: c.get('user').id,
      fileName,
      buf,
      via: 'staff',
      ip: clientIp(c),
    });
    return c.json({
      success: true,
      id: result.id,
      repeat: !!result.repeat,
      uploadedAt: result.createdAt,
      state: result.state,
    });
  } catch (error) {
    return fail(c, error, 'Could not upload the statement');
  }
});

const id = validateUuidParams('id');
const idOf = (c: Context) => c.req.param('id') as string;

router.get('/statements/:id', work, id, async (c) => {
  try {
    const [statement] = await listStatements({
      id: idOf(c),
      withTotals: await seesTotals(c),
    });
    const full = await StatementImportService.getImport(null, idOf(c));
    if (!statement || !full) throw new Error('Statement not found');
    return c.json({ success: true, statement, lines: full.lines });
  } catch (error) {
    return fail(c, error, 'Could not load the statement');
  }
});

router.get(
  '/statements/:id/original',
  requireCapability('statements.download'),
  id,
  async (c) => {
    try {
      const [row] = await db
        .select()
        .from(statementImports)
        .where(eq(statementImports.id, idOf(c)));
      if (!row) throw new Error('Statement not found');
      // Older imports did not keep the key, but the file may be there.
      const file = await openFile(row.s3Key ?? statementKey(row));
      if (!file?.stream)
        return c.json(
          {
            success: false,
            error: 'The original of this statement is not stored.',
            code: 'file_missing',
          },
          404
        );
      await db.insert(auditLogs).values({
        userId: c.get('user').id,
        action: 'statement_original_downloaded',
        resource: 'law_firm',
        resourceId: row.lawFirmId,
        details: { importId: row.id, fileName: row.fileName },
        ipAddress: clientIp(c),
      });
      const plain = row.fileName.replace(/[^\w.\- ]+/g, '_');
      return new Response(file.stream as ReadableStream, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(row.fileName)}`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (error) {
      return fail(c, error, 'Could not download the statement');
    }
  }
);

router.get('/statements/:id/columns', work, id, async (c) => {
  try {
    // Without a choice: the questions of the suggested columns.
    const chosen = columnMapSchema.safeParse(c.req.query());
    const preview = await StatementImportService.previewImport(
      idOf(c),
      chosen.success
        ? { ...chosen.data, payer: chosen.data.payer ?? null }
        : undefined
    );
    return c.json({ success: true, preview });
  } catch (error) {
    return fail(c, error, 'Could not read the statement');
  }
});

router.post('/statements/:id/columns', work, id, async (c) => {
  try {
    const { columnMap } = await body(
      c,
      z.object({ columnMap: columnMapSchema })
    );
    const preview = await StatementImportService.previewImport(idOf(c), {
      ...columnMap,
      payer: columnMap.payer ?? null,
    });
    return c.json({ success: true, preview });
  } catch (error) {
    return fail(c, error, 'Could not read the statement');
  }
});

const reason = z.string().trim().min(3).max(500);

router.get('/statements/:id/bookings', undo, id, async (c) => {
  try {
    return c.json({ success: true, bookings: await bookingsOf([idOf(c)]) });
  } catch (error) {
    return fail(c, error, 'Could not load the bookings');
  }
});

router.post('/statements/:id/undo', undo, id, async (c) => {
  try {
    const input = await body(
      c,
      z.object({ reason, leaveBlocked: z.boolean().optional() })
    );
    const actorId = c.get('user').id;
    const result = await undoUpload({
      ...input,
      importId: idOf(c),
      actorId,
      ip: clientIp(c),
    });
    if (!result.undone.length)
      return c.json(
        {
          success: false,
          error:
            'Nothing was undone: some bookings cannot be undone here. Handle them on the case, or undo only the others.',
          code: 'blocked',
          ...result,
        },
        409
      );
    await StatementImportService.refreshCounts(idOf(c));
    await syncDuplicateTasks(actorId);
    return c.json({ success: true, ...result });
  } catch (error) {
    return fail(c, error, 'Could not undo the bookings');
  }
});

router.get('/layouts', undo, async (c) => {
  try {
    return c.json({ success: true, layouts: await listLayouts() });
  } catch (error) {
    return fail(c, error, 'Could not load the saved answers');
  }
});

router.get('/layouts/:id/bookings', undo, id, async (c) => {
  try {
    return c.json({ success: true, bookings: await layoutBookings(idOf(c)) });
  } catch (error) {
    return fail(c, error, 'Could not load the bookings');
  }
});

router.post('/layouts/:id/withdraw', undo, id, async (c) => {
  try {
    const { correction, ...input } = await body(
      c,
      z.object({ reason, correction: columnMapSchema.optional() })
    );
    const bookings = await withdrawLayout({
      ...input,
      layoutId: idOf(c),
      correction: correction && {
        ...correction,
        payer: correction.payer ?? null,
      },
      actorId: c.get('user').id,
      ip: clientIp(c),
    });
    return c.json({ success: true, bookings });
  } catch (error) {
    return fail(c, error, 'Could not withdraw the answer');
  }
});

router.post('/statements/:id/process', work, id, async (c) => {
  try {
    const { columnMap, override, confirm } = await body(
      c,
      z.object({
        columnMap: columnMapSchema.optional(),
        /** A manager has the file booked although it is refused. */
        override: z
          .object({
            reason,
            incoming: z.object({
              count: z.number().int().min(0),
              total: z.number().min(0),
            }),
          })
          .optional(),
        /** The hash of the summary on the screen. */
        confirm: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      })
    );
    if (override && !can(await staffRoleOf(c), 'money.reassign'))
      return c.json(
        {
          success: false,
          error: MANAGER_BOOKS_REFUSED,
          code: 'role_forbidden',
        },
        403
      );
    const refused = await StatementImportService.process(
      idOf(c),
      c.get('user').id,
      {
        columnMap: columnMap && {
          ...columnMap,
          payer: columnMap.payer ?? null,
        },
        override,
        confirm,
      }
    );
    const [statement] = await listStatements({
      id: idOf(c),
      withTotals: false,
    });
    await db.insert(auditLogs).values({
      userId: c.get('user').id,
      action: 'statement_processed',
      resource: 'law_firm',
      resourceId: statement.firm.id,
      details: {
        importId: idOf(c),
        columnMap,
        state: statement.state,
        refused,
      },
      ipAddress: clientIp(c),
    });
    if (refused)
      return c.json(
        { success: false, error: refused, code: 'implausible' },
        409
      );
    return c.json({ success: true, statement });
  } catch (error) {
    return fail(c, error, 'Could not process the statement');
  }
});

const day = z.string().refine(isIsoDate, 'is no date');

router.put('/statements/:id/period', work, id, async (c) => {
  try {
    const input = await body(
      c,
      z.object({
        from: day,
        to: day,
        note: z.string().trim().min(3).max(500),
      })
    );
    await confirmPeriod({
      ...input,
      importId: idOf(c),
      actorId: c.get('user').id,
    });
    return c.json({ success: true });
  } catch (error) {
    return fail(c, error, 'Could not save the period');
  }
});

router.get('/small-refunds', finance, async (c) => {
  try {
    const list = await smallRefunds();
    return c.json({
      success: true,
      years: settlementYears(list),
      mandates: list,
    });
  } catch (error) {
    return fail(c, error, 'Could not load the small refunds');
  }
});

router.get('/small-refunds.csv', finance, async (c) => {
  try {
    const year = Number(c.req.query('year')) || undefined;
    return csv(
      await smallRefundsCsv({ year, state: c.req.query('state') }),
      `small-refunds${year ? `-${year}` : ''}.csv`
    );
  } catch (error) {
    return fail(c, error, 'Could not export the small refunds');
  }
});

router.post('/small-refunds/settle', finance, async (c) => {
  try {
    const input = await body(
      c,
      z.object({
        year: z.number().int().min(2020).max(2100),
        claimIds: z.array(z.string().uuid()).min(1).max(2000),
        reference: z.string().trim().min(1).max(100),
      })
    );
    const result = await settleSmallRefunds({
      ...input,
      actorId: c.get('user').id,
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    return fail(c, error, 'Could not settle the small refunds');
  }
});

router.post('/small-refunds/reopen', finance, async (c) => {
  try {
    const input = await body(
      c,
      z.object({
        claimId: z.string().uuid(),
        reason: z.string().trim().min(3).max(500),
      })
    );
    await reopenSmallRefund({ ...input, actorId: c.get('user').id });
    return c.json({ success: true });
  } catch (error) {
    return fail(c, error, 'Could not reopen the case');
  }
});

// ------------------------------------------------- the process before this one

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);
const why = z.string().trim().min(5).max(1000);

/** Refusals here say what to do, with their own code. */
const refuse = (c: Context, error: unknown, fallback: string) =>
  error instanceof PayoutFlowError
    ? c.json(
        { success: false, error: error.message, code: error.code ?? null },
        error.status
      )
    : fail(c, error, fallback);

router.get('/old-process', work, async (c) => {
  try {
    return c.json({ success: true, entries: await OldProcessService.list() });
  } catch (error) {
    return fail(c, error, 'Could not load the list');
  }
});

router.get('/old-process/template.csv', work, () =>
  csv(OLD_PROCESS_TEMPLATE, 'old-process-template.csv')
);

router.post('/old-process', work, async (c) => {
  try {
    const row = await body(
      c,
      z.object({
        firstName: z.string().trim().min(1).max(255),
        lastName: z.string().trim().min(1).max(255),
        vsnr: optional(20),
        lawFirmRef: optional(100),
        amount: z
          .number()
          .positive()
          .lt(1e9)
          .nullish()
          .transform((v) => (v == null ? null : Math.round(v * 100) / 100)),
        receivedOn: z
          .string()
          .refine(isIsoDate, 'is not a date')
          .nullish()
          .transform((v) => v ?? null),
        reference: optional(500),
        note: optional(1000),
      })
    );
    const result = await OldProcessService.add([row], 'manual', {
      id: c.get('user').id,
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    return refuse(c, error, 'Could not save the entry');
  }
});

router.post('/old-process/import', work, async (c) => {
  try {
    const { file } = await body(
      c,
      z.object({ file: z.string().min(1).max(5_000_000) })
    );
    const read = parseOldProcessFile(file);
    if ('errors' in read)
      return c.json(
        {
          success: false,
          error: `Nothing was imported. ${read.errors.slice(0, 10).join(' ')}${read.errors.length > 10 ? ` And ${read.errors.length - 10} more.` : ''}`,
        },
        400
      );
    const result = await OldProcessService.add(read.rows, 'import', {
      id: c.get('user').id,
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    return refuse(c, error, 'Could not import the file');
  }
});

router.post('/old-process/:id/decide', id, undo, async (c) => {
  try {
    const { claimId, ...input } = await body(
      c,
      z.object({
        claimId: z.string().uuid(),
        decision: z.enum(['same', 'separate', 'twice']),
        reason: why,
        releaseId: z.string().uuid().nullish(),
        lineId: z.string().uuid().nullish(),
        nothingSent: z.boolean().optional(),
      })
    );
    const result = await OldProcessService.decide(idOf(c), claimId, input, {
      id: c.get('user').id,
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    return refuse(c, error, 'Could not save the decision');
  }
});

router.post('/old-process/:id/remove', id, undo, async (c) => {
  try {
    const { reason } = await body(c, z.object({ reason: why }));
    await OldProcessService.remove(idOf(c), reason, {
      id: c.get('user').id,
    });
    return c.json({ success: true });
  } catch (error) {
    return refuse(c, error, 'Could not remove the entry');
  }
});

export default router;
