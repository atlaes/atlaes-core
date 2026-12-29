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
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { lawFirms, users } from '../../drizzle/schema/shared';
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
import { StatementImportService } from '.';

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
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Test',
      lastName,
      vsnr,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  return {
    id: c.id,
    row: (amount: string) =>
      `21.12.26;21.12.26;ERSTATTUNG ${vsnr} ${lastName};DRV Bund;${amount}`,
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

beforeAll(async () => {
  setInvoiceProviderForTests(lexware);
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Repeat ${tag}`, active: true })
    .returning();
  firmId = f.id;
  const [u] = await db
    .insert(users)
    .values({ email: `repeat-${tag}@example.com`, emailVerified: true })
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

    expect(statuses(await upload(buf))).toEqual(['duplicate']);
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

    expect(statuses(await upload(buf, 'renamed.csv'))).toEqual(['duplicate']);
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
    expect(first.lines[0].resolutionNote).toMatch(/Recording funds failed/);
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
    const args = { lineId: l.id, claimId: c.id, adminId: userId };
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

  it('keeps the key of the original file, or none when storing failed', async () => {
    const row = async (id: string) =>
      (
        await db
          .select()
          .from(statementImports)
          .where(eq(statementImports.id, id))
      )[0];
    const put = vi
      .spyOn(s3, 'uploadFile')
      .mockResolvedValue(undefined as never);
    const ok = await upload(
      csv(`21.12.26;21.12.26;A ${tag};X;-1,00`),
      'K 1.csv'
    );
    expect((await row(ok.id)).s3Key).toBe(
      `law-firm/${firmId}/statements/${ok.id}/K_1.csv`
    );
    expect(put.mock.calls[0][0]).toBe((await row(ok.id)).s3Key);
    put.mockRejectedValue(new Error('S3 down'));
    const failed = await upload(csv(`21.12.26;21.12.26;A ${tag};X;-1,00`));
    expect((await row(failed.id)).s3Key).toBeNull();
  });
});

describe('identical credits', () => {
  it('keeps both, books the first, asks staff about the second', async () => {
    const c = await newCase();
    const buf = csv(c.row('700,00'), c.row('700,00'));
    const first = await upload(buf);
    expect(statuses(first)).toEqual(['matched', 'unmatched']);
    const second = (await queued()).find((l) => l.id === first.lines[1].id)!;
    expect(second.resolutionNote).toMatch(/Possible duplicate/);
    expect(second.suggestions.map((s) => s.claimId)).toEqual([c.id]);

    // The same file again, also with only one of the two rows.
    expect(statuses(await upload(buf))).toEqual(['duplicate', 'duplicate']);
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
    expect(own.map((l) => l.status).sort()).toEqual([
      'duplicate',
      'duplicate',
      'duplicate',
      'duplicate',
      'matched',
      'unmatched',
    ]);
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

    const file = readFileSync(
      path.join(__dirname, '../../drizzle/migrations/0063_payment_safety.sql'),
      'utf8'
    );
    for (let i = 0; i < 2; i++) {
      for (const stmt of file.split('--> statement-breakpoint'))
        await db.execute(sql.raw(stmt));
      expect(await line(lost.id)).toMatchObject({
        status: 'unmatched',
        claimId: half.id,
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
