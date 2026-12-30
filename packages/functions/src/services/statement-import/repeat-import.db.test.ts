/**
 * Statement imports that stop halfway, are repeated or run at the same
 * time: every credit ends up booked once or in front of staff (handover
 * v1.2, ch. 07). Also what migration 0063 repairs in earlier imports.
 */
import { readFileSync } from 'fs';
import path from 'path';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  statementImports,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { publishedDecision } from '../../test/payout';
import { FundsService } from '../payout-queue/funds';
import { PayoutFlowService } from '../payout-flow';
import {
  InvoicingService,
  setInvoiceProviderForTests,
  type InvoiceProvider,
} from '../invoicing';
import { reliableCount, StatementImportService } from '.';
import { trustFiles } from './test-layout';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
let firmId = '';
let userId = '';
let n = 0;
let created = 0;

const lexware = {
  name: 'lexoffice',
  async createInvoice() {
    created++;
    return {
      status: 'issued',
      providerId: `rep-${tag}-${created}`,
      invoiceNumber: `REP-${tag}-${created}`,
    };
  },
  async createCancellation() {
    return { status: 'issued', providerId: null, invoiceNumber: null };
  },
} as unknown as InvoiceProvider;

async function newCase() {
  n++;
  const lastName = `Zz${tag}${String.fromCharCode(64 + n)}`;
  const vsnr = `${10 + n}010190Z${500 + n}`;
  const lawFirmRef = `${20000 + n}-26`;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Test',
      lastName,
      vsnr,
      lawFirmRef,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  return {
    id: c.id,
    row: (amount: string) =>
      `21.12.26;21.12.26;ERSTATTUNG AZ ${lawFirmRef} ${vsnr} Test ${lastName};DRV Bund;${amount}`,
  };
}

const csv = (...rows: string[]) =>
  Buffer.from(
    [
      'Buchungstag;Valutadatum;Verwendungszweck;Beguenstigter/Zahlungspflichtiger;Betrag',
      ...rows,
    ].join('\n')
  );
const upload = (buf: Buffer, fileName = 'konto.csv') =>
  StatementImportService.importStatement({
    firmId,
    userId,
    fileName,
    buf,
    columnMap: {
      valueDate: 'Valutadatum',
      amount: 'Betrag',
      reference: 'Verwendungszweck',
      payer: 'Beguenstigter/Zahlungspflichtiger',
      amountSigned: true,
    },
  });
const statuses = (r: { lines: { status: string }[] }) =>
  r.lines.map((l) => l.status);
const receipts = (claimId: string) =>
  db.select().from(fundsReceipts).where(eq(fundsReceipts.claimId, claimId));
const releases = (claimId: string) =>
  db.select().from(payoutReleases).where(eq(payoutReleases.claimId, claimId));
const line = async (id: string) =>
  (await db.select().from(statementLines).where(eq(statementLines.id, id)))[0];
const queued = async () =>
  (await StatementImportService.listReconciliation(null)).filter(
    (l) => l.firm?.id === firmId
  );

beforeEach(trustFiles);
beforeAll(async () => {
  setInvoiceProviderForTests(lexware);
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Repeat ${tag}`, active: true })
    .returning();
  firmId = f.id;
  const [u] = await db
    .insert(users)
    .values({
      email: `repeat-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  userId = u.id;
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => setInvoiceProviderForTests(null));

describe('interrupted import', () => {
  it('stays in front of staff and is finished by the next upload', async () => {
    const c = await newCase();
    const buf = csv(c.row('6.000,00'));
    // The process dies before the funds are booked.
    const dead = vi
      .spyOn(FundsService, 'recordFundsReceived')
      .mockImplementation(() => new Promise(() => {}));
    void upload(buf);
    await vi.waitFor(() => expect(dead).toHaveBeenCalled(), 5000);
    dead.mockRestore();

    const [waiting] = (await queued()).filter((l) =>
      l.suggestions.some((s) => s.claimId === c.id)
    );
    expect(waiting.status).toBe('unmatched');
    expect(waiting.resolutionNote).toMatch(/not booked yet/);

    const again = await upload(buf);
    expect(again).toMatchObject({ id: waiting.importId, repeat: true });
    expect(await receipts(c.id)).toHaveLength(1);
    expect(await line(waiting.id)).toMatchObject({
      status: 'matched',
      resolutionNote: null,
    });
    const [imp] = await db
      .select()
      .from(statementImports)
      .where(eq(statementImports.id, (await line(waiting.id)).importId));
    expect(imp).toMatchObject({ matchedCount: 1, matchedTotal: '6000.00' });

    // Another name, the same file: still the first import, with its date.
    expect(await upload(buf, 'renamed.csv')).toMatchObject({
      id: waiting.importId,
      fileName: 'konto.csv',
      createdAt: again.createdAt,
      repeat: true,
    });
    expect(await receipts(c.id)).toHaveLength(1);
    expect(await releases(c.id)).toHaveLength(1);
  });

  it('books release, receipt and line together or not at all', async () => {
    const c = await newCase();
    const buf = csv(c.row('6.100,00'));
    await db.execute(
      sql`create or replace function claims.zz_fail() returns trigger language plpgsql as 'begin if new.amount_received = 6100 then raise exception ''disk full''; end if; return new; end'`
    );
    await db.execute(
      sql`create trigger zz_fail before insert on claims.funds_receipts for each row execute function claims.zz_fail()`
    );
    let first;
    try {
      first = await upload(buf);
    } finally {
      await db.execute(sql`drop trigger zz_fail on claims.funds_receipts`);
      await db.execute(sql`drop function claims.zz_fail()`);
    }
    expect(statuses(first)).toEqual(['unmatched']);
    expect((await line(first.lines[0].id)).resolutionNote).toMatch(
      /Recording funds failed/
    );
    expect(await releases(c.id)).toHaveLength(0);

    await upload(buf);
    expect(await line(first.lines[0].id)).toMatchObject({ status: 'matched' });
    expect(await receipts(c.id)).toHaveLength(1);
    expect(await releases(c.id)).toHaveLength(1);
  });

  it('finishes the match and the invoice when only those were lost', async () => {
    const c = await newCase();
    const buf = csv(c.row('6.200,00'));
    await publishedDecision(c.id, 6200);
    const match = vi
      .spyOn(PayoutFlowService, 'matchReleases')
      .mockRejectedValue(new Error('stopped'));
    await upload(buf);
    match.mockRestore();
    expect(await receipts(c.id)).toHaveLength(1);
    expect((await releases(c.id))[0].matchedAt).toBeNull();
    const before = created;
    await upload(buf);
    await upload(buf);
    expect((await releases(c.id))[0].matchedAt).not.toBeNull();
    expect(created).toBe(before + 1);
  });

  it('leaves a payment alone that staff took back or dismissed', async () => {
    const back = await newCase();
    const gone = await newCase();
    const buf = csv(back.row('6.300,00'), gone.row('6.400,00'));
    await upload(buf);
    for (const c of [back, gone])
      await PayoutFlowService.cancelRelease(
        (await releases(c.id))[0].id,
        { reason: 'wrong case' },
        { id: userId }
      );
    const goneLine = (await queued()).find((l) => l.amount === 6400)!;
    await StatementImportService.dismiss({
      lineId: goneLine.id,
      adminId: userId,
      note: 'not a refund',
    });
    await upload(buf);
    for (const c of [back, gone])
      expect((await releases(c.id)).map((r) => r.status)).toEqual([
        'cancelled',
      ]);
    expect((await line(goneLine.id)).status).toBe('dismissed');
  });

  it('an interrupted assignment leaves the payment in the queue', async () => {
    const c = await newCase();
    await upload(csv(`21.12.26;21.12.26;OHNE NAMEN ${tag};DRV Bund;77,00`));
    const l = (await queued()).find((x) => x.amount === 77)!;
    const args = {
      lineId: l.id,
      claimId: c.id,
      adminId: userId,
      note: 'Name in the bank letter',
    };
    // The process dies during the assignment.
    const dead = vi
      .spyOn(FundsService, 'recordFundsReceived')
      .mockImplementation(() => new Promise(() => {}));
    void StatementImportService.assign(args);
    await vi.waitFor(() => expect(dead).toHaveBeenCalled(), 5000);
    dead.mockRestore();
    expect((await line(l.id)).status).toBe('unmatched');
    const both = await Promise.allSettled([
      StatementImportService.assign(args),
      StatementImportService.assign(args),
    ]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((await line(l.id)).status).toBe('assigned');
    expect(await receipts(c.id)).toHaveLength(1);
  });

  it('a receipt means stored; a file that was not is no upload', async () => {
    const rows = () =>
      db
        .select()
        .from(statementImports)
        .where(eq(statementImports.lawFirmId, firmId));
    const put = vi
      .spyOn(s3, 'uploadFile')
      .mockResolvedValue(undefined as never);
    const ok = await upload(
      csv(`21.12.26;21.12.26;A ${tag};X;-1,00`),
      'K 1.csv'
    );
    const [stored] = (await rows()).filter((r) => r.id === ok.id);
    expect(stored).toMatchObject({
      s3Key: `law-firm/${firmId}/statements/${ok.id}/K_1.csv`,
      state: 'done',
      fileRows: 1,
    });
    expect(put.mock.calls[0][0]).toBe(stored.s3Key);

    const c = await newCase();
    const buf = csv(c.row('6.500,00'));
    put.mockRejectedValue(new Error('S3 down'));
    await expect(upload(buf, 'lost.csv')).rejects.toMatchObject({
      code: 'not_stored',
      status: 503,
    });
    const [lost] = (await rows()).filter((r) => r.fileName === 'lost.csv');
    expect(lost).toMatchObject({ state: 'not_stored', s3Key: null });
    expect(await receipts(c.id)).toHaveLength(0);
    // Not shown to the firm as its last upload.
    expect(
      (await StatementImportService.lastUpload(firmId))?.importId
    ).not.toBe(lost.id);

    // Tried again: the same row, now with the date it really arrived.
    put.mockResolvedValue(undefined as never);
    const retried = await upload(buf, 'lost.csv');
    expect(retried).toMatchObject({ id: lost.id, repeat: false });
    expect(Date.parse(retried.createdAt!)).toBeGreaterThan(
      lost.createdAt!.getTime()
    );
    expect(statuses(retried)).toEqual(['matched']);
  });

  it('a file that cannot be processed is received and kept for ATLAES', async () => {
    const broken = await upload(Buffer.from('PK nothing'), 'broken.xlsx');
    expect(broken).toMatchObject({
      state: 'failed',
      error: expect.stringMatching(/damaged/),
      lines: [],
    });
    expect(reliableCount(broken)).toBeNull();
  });

  it('unknown columns wait for staff, who can choose them once', async () => {
    const [f] = await db
      .insert(lawFirms)
      .values({ name: `Columns ${tag}`, active: true })
      .returning();
    const buf = Buffer.from(
      'Wann;Was;Wieviel\n21.12.26;Miete;12,00\n22.12.26;Strom;oops'
    );
    const args = { firmId: f.id, userId, fileName: 'own.csv', buf };
    const first = await StatementImportService.importStatement(args);
    expect(first).toMatchObject({ state: 'needs_columns', lines: [] });
    vi.spyOn(s3, 'downloadFile').mockResolvedValue(buf);
    const columnMap = {
      valueDate: 'Wann',
      amount: 'Wieviel',
      reference: 'Was',
      payer: null,
      amountSigned: true,
    };
    await Promise.all([
      StatementImportService.process(first.id, userId, { columnMap }),
      StatementImportService.process(first.id, userId, { columnMap }),
    ]);
    const done = (await StatementImportService.getImport(null, first.id))!;
    // Every row once, the unreadable one too, so no count for the firm.
    expect(done.state).toBe('done');
    expect(statuses(done)).toEqual(['unmatched', 'invalid']);
    expect(reliableCount(done)).toBeNull();
    // The next file with these columns needs nobody.
    const next = await StatementImportService.importStatement({
      ...args,
      buf: Buffer.from('Wann;Was;Wieviel\n23.12.26;Wasser;13,00'),
    });
    expect(next.state).toBe('done');
    expect(reliableCount(next)).toBe(1);
  });
});

const byHand = (claimId: string, amountEur: number, valueDate = '2026-12-21') =>
  FundsService.recordFundsReceived({
    claimId,
    amountEur,
    valueDate,
    actorId: userId,
  });
const sign = (claimId: string) =>
  db
    .update(payoutReleases)
    .set({ status: 'signed', signedAt: new Date() })
    .where(eq(payoutReleases.claimId, claimId));
const amounts = async (claimId: string) =>
  (await receipts(claimId)).map((r) => r.amountReceived).sort();
const migrate = async () => {
  const file = readFileSync(
    path.join(__dirname, '../../drizzle/migrations/0063_payment_safety.sql'),
    'utf8'
  );
  for (const stmt of file.split('--> statement-breakpoint'))
    await db.execute(sql.raw(stmt));
};
/** Shown as booked by the old import, which stopped before the funds. */
async function halfLine(
  c: { id: string; row: (amount: string) => string },
  amount: string,
  set: Partial<typeof statementLines.$inferInsert> = {}
) {
  const dead = vi
    .spyOn(FundsService, 'recordFundsReceived')
    .mockRejectedValue(new Error('stopped'));
  const r = await upload(csv(c.row(amount)));
  dead.mockRestore();
  await db
    .update(statementLines)
    .set({
      status: 'matched',
      claimId: c.id,
      resolutionNote: null,
      bookingStartedAt: null,
      createdAt: new Date(Date.now() - 86_400_000),
      ...set,
    })
    .where(eq(statementLines.importId, r.id));
  return r.lines[0].id;
}

describe('only staff book a line from their queue', () => {
  it('a refused booking is not repeated after the client signed', async () => {
    const c = await newCase();
    await byHand(c.id, 4001);
    const first = await upload(csv(c.row('4.000,00')));
    expect(await line(first.lines[0].id)).toMatchObject({
      status: 'unmatched',
      claimId: null,
      suggestedClaimIds: [c.id],
      matchReason: 'case_not_open',
      matchEvidence: { why: expect.stringMatching(/EUR 4001\.00, value/) },
    });
    await sign(c.id);
    await upload(csv(c.row('4.000,00')), 'week2.csv');
    expect(await amounts(c.id)).toEqual(['4001.00']);
    expect(await releases(c.id)).toHaveLength(1);
  });

  it('recorded by hand on another case: named, not booked, staff confirm', async () => {
    const [x, y] = [await newCase(), await newCase()];
    const id = await halfLine(x, '2.000,00');
    await byHand(y.id, 2000);
    await migrate();
    expect((await line(id)).resolutionNote).toMatch(
      /No booking is linked to this line; it may have been recorded by hand.*2000\.00, value date 2026-12-21, case Test Zz/
    );
    await upload(csv(x.row('2.000,00')), 'overlap.csv');
    expect(await amounts(x.id)).toEqual([]);
    expect((await line(id)).status).toBe('unmatched');

    const args = { lineId: id, claimId: x.id, adminId: userId };
    await expect(StatementImportService.assign(args)).rejects.toMatchObject({
      status: 409,
      code: 'recorded_on_other_case',
    });
    expect(await amounts(x.id)).toEqual([]);
    const confirmed = { ...args, confirmOtherCase: true };
    await expect(
      StatementImportService.assign(confirmed)
    ).rejects.toMatchObject({ status: 400, code: 'reason_required' });
    await StatementImportService.assign({
      ...confirmed,
      reassignmentReason: 'two credits on the bank statement',
    });
    expect(await amounts(x.id)).toEqual(['2000.00']);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, x.id),
          eq(auditLogs.action, 'statement_line_confirmed')
        )
      );
    expect(audit.userId).toBe(userId);
  });

  it('the first upload already checks what was recorded by hand', async () => {
    const [x, y] = [await newCase(), await newCase()];
    await byHand(y.id, 2050);
    const r = await upload(csv(x.row('2.050,00')));
    expect(statuses(r)).toEqual(['unmatched']);
    expect(await amounts(x.id)).toEqual([]);
    expect(await line(r.lines[0].id)).toMatchObject({
      claimId: null,
      suggestedClaimIds: [x.id],
      resolutionNote: expect.stringMatching(
        /Recorded by hand: EUR 2050\.00, value date 2026-12-21, case Test Zz/
      ),
    });
    await StatementImportService.assign({
      lineId: r.lines[0].id,
      claimId: x.id,
      adminId: userId,
      confirmOtherCase: true,
      reassignmentReason: 'two credits on the bank statement',
    });
    expect(await amounts(x.id)).toEqual(['2050.00']);
  });

  it('a later credit for an unsigned payout is explained to staff', async () => {
    const c = await newCase();
    await upload(csv(c.row('610,00')));
    const r = await upload(csv(c.row('45,00')), 'week2.csv');
    const { matchEvidence, suggestedClaimIds } = await line(r.lines[0].id);
    expect(suggestedClaimIds).toEqual([c.id]);
    expect(matchEvidence!.why).toMatch(
      /has a payment already \(EUR 610\.00, value date 2026-12-21\)/
    );
    expect(matchEvidence!.why).not.toMatch(/cancel/i);
  });

  it('recorded by hand on the same case weeks apart: asks before a second', async () => {
    const c = await newCase();
    const id = await halfLine(c, '3.000,00');
    await byHand(c.id, 3000, '2026-12-05');
    await sign(c.id);
    await migrate();
    await upload(csv(c.row('3.000,00')), 'overlap.csv');
    expect(await amounts(c.id)).toEqual(['3000.00']);
    await expect(
      StatementImportService.assign({
        lineId: id,
        claimId: c.id,
        adminId: userId,
      })
    ).rejects.toMatchObject({ code: 'funds_already_recorded' });
    expect(await amounts(c.id)).toEqual(['3000.00']);
  });

  it('an interrupted line is not finished once staff recorded it', async () => {
    const [x, y] = [await newCase(), await newCase()];
    for (const [on, amount] of [
      [y, 2100],
      [x, 2201],
    ] as const) {
      const row = x.row(on === y ? '2.100,00' : '2.200,00');
      const dead = vi
        .spyOn(FundsService, 'recordFundsReceived')
        .mockRejectedValue(new Error('stopped'));
      const r = await upload(csv(row));
      dead.mockRestore();
      expect((await line(r.lines[0].id)).bookingStartedAt).not.toBeNull();
      await byHand(on.id, amount);
      await sign(on.id);
      await upload(csv(row), 'overlap.csv');
      expect(await line(r.lines[0].id)).toMatchObject({
        status: 'unmatched',
        claimId: null,
        resolutionNote: expect.stringMatching(/recorded by hand/i),
      });
    }
    expect(await amounts(x.id)).toEqual(['2201.00']);
  });

  it('an old half line the migration left alone goes to staff', async () => {
    const c = await newCase();
    const id = await halfLine(c, '2.300,00', {
      createdAt: new Date(Date.now() - 30 * 60_000),
    });
    await migrate();
    expect((await line(id)).status).toBe('matched');
    await upload(csv(c.row('2.300,00')));
    expect(await line(id)).toMatchObject({
      status: 'unmatched',
      claimId: null,
    });
    expect(await amounts(c.id)).toEqual([]);
  });

  it('the migration keeps what staff wrote', async () => {
    const c = await newCase();
    const resolvedAt = new Date(Date.now() - 86_400_000);
    const id = await halfLine(c, '2.400,00', {
      status: 'assigned',
      resolvedBy: userId,
      resolvedAt,
      resolutionNote: 'AZ checked.',
    });
    await migrate();
    await migrate();
    expect(await line(id)).toMatchObject({
      status: 'unmatched',
      claimId: null,
      suggestedClaimIds: [c.id],
      resolvedBy: userId,
      resolvedAt,
      resolutionNote:
        'AZ checked. No booking is linked to this line; it may have been recorded by hand. Check the case before you assign it.',
    });
  });
});

describe('identical credits', () => {
  it('staff can book the second as a separate payment, with a reason', async () => {
    const c = await newCase();
    const r = await upload(csv(c.row('500,00'), c.row('500,00')));
    const args = {
      lineId: r.lines[1].id,
      claimId: c.id,
      adminId: userId,
      note: 'Two credits',
    };
    const separateReason = 'two credits on the bank statement';
    // One open release per case: the second follows once this is signed.
    for (const reason of [undefined, separateReason]) {
      const refused = await StatementImportService.assign({
        ...args,
        separateReason: reason,
      }).catch((e: unknown) => e);
      expect(refused).toMatchObject({
        status: 409,
        code: 'second_payment_waits',
        message: expect.stringMatching(
          /looks like a second payment to the same case.*can be assigned once the client has signed the first payout/
        ),
      });
      expect((refused as Error).message).not.toMatch(/cancel/i);
    }
    await sign(c.id);
    // A reason alone does not settle a possible duplicate.
    for (const reason of [undefined, separateReason])
      await expect(
        StatementImportService.assign({ ...args, separateReason: reason })
      ).rejects.toMatchObject({ code: 'possible_duplicate' });
    expect(await receipts(c.id)).toHaveLength(1);
    await StatementImportService.assign({
      ...args,
      separateReason,
      duplicateEvidence: 'DRV letter names two instalments',
    });
    expect(await amounts(c.id)).toEqual(['500.00', '500.00']);
    expect(await line(args.lineId)).toMatchObject({
      status: 'assigned',
      resolutionNote: `Two credits Second, separate payment: ${separateReason} Evidence: DRV letter names two instalments`,
    });
    const audit = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, c.id),
          eq(auditLogs.action, 'statement_line_confirmed')
        )
      );
    expect(audit).toMatchObject([
      { userId, details: { separatePaymentReason: separateReason } },
    ]);
  });

  it('keeps both, books the first, asks staff about the second', async () => {
    const c = await newCase();
    const buf = csv(c.row('700,00'), c.row('700,00'));
    const first = await upload(buf);
    expect(statuses(first)).toEqual(['matched', 'unmatched']);
    const second = (await queued()).find((l) => l.id === first.lines[1].id)!;
    expect(second.resolutionNote).toMatch(/Possible duplicate/);
    expect(second.suggestions.map((s) => s.claimId)).toEqual([c.id]);

    // The same file again, also with only one of the two rows.
    expect((await upload(buf)).id).toBe(first.id);
    expect(statuses(await upload(csv(c.row('700,00'))))).toEqual(['duplicate']);
    expect(await receipts(c.id)).toHaveLength(1);
    expect((await line(second.id)).status).toBe('unmatched');
  });

  it('a later file with one more of them adds only that one', async () => {
    const c = await newCase();
    await upload(csv(c.row('710,00')));
    const later = await upload(csv(c.row('710,00'), c.row('710,00')));
    expect(statuses(later)).toEqual(['duplicate', 'unmatched']);
    expect(await receipts(c.id)).toHaveLength(1);
  });

  it('uploads at the same time count every credit once', async () => {
    const c = await newCase();
    const buf = csv(c.row('720,00'), c.row('720,00'));
    await publishedDecision(c.id, 720);
    const before = created;
    // Slow enough that all of them are under way together.
    await db.execute(
      sql`create or replace function claims.zz_slow() returns trigger language plpgsql as 'begin perform pg_sleep(0.3); return new; end'`
    );
    await db.execute(
      sql`create trigger zz_slow before insert on claims.statement_imports for each row execute function claims.zz_slow()`
    );
    try {
      await Promise.all([upload(buf), upload(buf), upload(buf)]);
    } finally {
      await db.execute(sql`drop trigger zz_slow on claims.statement_imports`);
      await db.execute(sql`drop function claims.zz_slow()`);
    }
    const own = (
      await db
        .select()
        .from(statementLines)
        .where(eq(statementLines.lawFirmId, firmId))
    ).filter((l) => l.amount === '720.00');
    expect(own.map((l) => l.status).sort()).toEqual(['matched', 'unmatched']);
    expect(await receipts(c.id)).toHaveLength(1);
    expect(await releases(c.id)).toHaveLength(1);
    expect(created).toBe(before + 1);
  });
});

describe('migration 0063', () => {
  it('puts lost credits in front of staff and marks invoices, twice', async () => {
    const [half, twin] = [await newCase(), await newCase()];
    const r = await upload(csv(twin.row('800,00'), twin.row('800,00')));
    // As the old import left them.
    await db
      .update(statementLines)
      .set({
        status: 'duplicate',
        suggestedClaimIds: null,
        resolutionNote: null,
      })
      .where(eq(statementLines.id, r.lines[1].id));
    const [imp] = await db
      .insert(statementImports)
      .values({
        lawFirmId: firmId,
        fileName: 'o',
        fileKind: 'csv',
        columnMap: {},
      })
      .returning();
    const old = {
      importId: imp.id,
      lawFirmId: firmId,
      status: 'matched',
      valueDate: '2026-12-01',
      claimId: half.id,
    };
    const [lost, running] = await db
      .insert(statementLines)
      .values([
        {
          ...old,
          lineNo: 2,
          amount: '810.00',
          dedupeHash: `h1${tag}`,
          createdAt: new Date(Date.now() - 86_400_000),
        },
        { ...old, lineNo: 3, amount: '820.00', dedupeHash: `h2${tag}` },
      ])
      .returning();
    const inv = (provider: string, lastError: string) => ({
      claimId: half.id,
      provider,
      lastError,
      status: 'pending',
      grossAmount: '1.00',
      taxRatePercent: '19.00',
      voucherDate: '2026-12-01',
    });
    const post = 'Lexoffice POST /invoices?finalize=true failed:';
    const rows = await db
      .insert(invoices)
      .values([
        inv('none', 'No invoice provider configured'),
        inv('lexoffice', `${post} 401 x`),
        inv('lexoffice', `${post} 500 x`),
        inv('lexoffice', 'fetch failed'),
      ])
      .returning();

    for (let i = 0; i < 2; i++) {
      await migrate();
      expect(await line(lost.id)).toMatchObject({
        status: 'unmatched',
        claimId: null,
        suggestedClaimIds: [half.id],
      });
      expect((await line(running.id)).status).toBe('matched');
      expect(await line(r.lines[0].id)).toMatchObject({ status: 'matched' });
      expect(await line(r.lines[1].id)).toMatchObject({
        status: 'unmatched',
        claimId: null,
        suggestedClaimIds: [twin.id],
      });
      const now = await InvoicingService.listForClaim(half.id);
      expect(
        rows.map((x) => now.find((y) => y.id === x.id)!.createOutcome)
      ).toEqual(['not_created', 'not_created', null, null]);
    }
    const [counts] = await db
      .select()
      .from(statementImports)
      .where(eq(statementImports.id, r.id));
    expect(counts).toMatchObject({ matchedCount: 1, unmatchedCount: 1 });
  });
});
