/**
 * Funds received (handover v1.2 ch. 07): who sees what, every credit once,
 * the original statement, period and gaps, and the yearly settlement of
 * small refunds.
 */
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
import { readFileSync } from 'fs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import app from '../index';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { auditLogs, lawFirms, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  fundsReceipts,
  smallRefundSettlements,
  statementImports,
} from '../drizzle/schema/payout-queue';
import { FundsService } from '../services/payout-queue/funds';
import { PayoutFlowService } from '../services/payout-flow';
import { setInvoiceProviderForTests } from '../services/invoicing';
import { StatementImportService } from '../services/statement-import';
import {
  confirmLayout,
  trustFiles,
} from '../services/statement-import/test-layout';
import { statementMonitoring } from '../services/statement-import/overview';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
const NIL = '00000000-0000-4000-8000-000000000000';
type Who = 'manager' | 'case_manager' | 'caller';
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
let firmId = '';
let n = 0;

const call = (who: Who, method: string, path: string, body?: unknown) =>
  app.request(`/api/admin/funds${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      ...(body instanceof FormData
        ? {}
        : { 'Content-Type': 'application/json' }),
    },
    body:
      body instanceof FormData
        ? body
        : body === undefined
          ? undefined
          : JSON.stringify(body),
  });
const get = async (who: Who, path: string) =>
  (await (await call(who, 'GET', path)).json()) as any;

async function newCase(caseType = 'drv_refund') {
  n++;
  const lastName = `Ww${tag}${String.fromCharCode(64 + n)}`;
  const vsnr = `${30 + n}030370W${700 + n}`;
  const lawFirmRef = `${20000 + n}-26`;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: ids.manager,
      caseType,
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
    lastName,
    row: (amount: string, day: string) =>
      `${day};${day};ERSTATTUNG AZ ${lawFirmRef} ${vsnr} Test ${lastName};DRV Bund;${amount}`,
  };
}
const HEAD = 'Buchungstag;Valuta;Verwendungszweck;Zahler;Betrag';
const file = (...rows: string[]) => [HEAD, ...rows].join('\n');
const send = async (who: Who, name: string, text: string, firm = firmId) => {
  const form = new FormData();
  form.append('firmId', firm);
  form.append('file', new File([text], name));
  return call(who, 'POST', '/statements', form);
};
const record = (claimId: string, amountEur: number, valueDate: string) =>
  FundsService.recordFundsReceived({
    claimId,
    amountEur,
    valueDate,
    actorId: ids.manager,
  });
const sign = (claimId: string) =>
  db
    .update(payoutReleases)
    .set({ status: 'signed', signedAt: new Date() })
    .where(eq(payoutReleases.claimId, claimId));

beforeEach(trustFiles);
beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Funds ${tag}`, active: true })
    .returning();
  firmId = f.id;
  await confirmLayout(firmId, HEAD);
  for (const who of ['manager', 'case_manager', 'caller'] as const) {
    const [u] = await db
      .insert(users)
      .values({
        email: `funds-${who}-${tag}@example.com`.toLowerCase(),
        emailVerified: true,
        role: 'admin',
      })
      .returning();
    await db.insert(staffRoles).values({ userId: u.id, role: who });
    ids[who] = u.id;
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role: 'admin',
    }).accessToken;
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => setInvoiceProviderForTests(null));

const WORK: [string, string, unknown?][] = [
  ['GET', '/monitoring'],
  ['GET', '/attention'],
  ['GET', '/attention/count'],
  ['GET', '/payments'],
  ['GET', '/statements'],
  ['POST', '/statements', {}],
  ['GET', `/statements/${NIL}`],
  ['GET', `/statements/${NIL}/columns`],
  ['POST', `/statements/${NIL}/columns`, {}],
  ['POST', `/statements/${NIL}/process`, {}],
  ['PUT', `/statements/${NIL}/period`, {}],
];
const MANAGERS: [string, string, unknown?][] = [
  ['GET', '/payments.csv'],
  ['GET', `/statements/${NIL}/original`],
  ['GET', `/statements/${NIL}/bookings`],
  ['POST', `/statements/${NIL}/undo`, {}],
  ['GET', '/layouts'],
  ['GET', `/layouts/${NIL}/bookings`],
  ['POST', `/layouts/${NIL}/withdraw`, {}],
  ['GET', '/small-refunds'],
  ['GET', '/small-refunds.csv'],
  ['POST', '/small-refunds/settle', {}],
  ['POST', '/small-refunds/reopen', {}],
];

describe('who may do what', () => {
  it('callers nothing, case managers the work, managers the finances', async () => {
    for (const [method, path, body] of [...WORK, ...MANAGERS]) {
      const label = `${method} ${path}`;
      expect((await call('caller', method, path, body)).status, label).toBe(
        403
      );
      const managers = MANAGERS.some(([m, p]) => m === method && p === path);
      const status = (await call('case_manager', method, path, body)).status;
      if (managers) expect(status, label).toBe(403);
      else expect([200, 400, 404], label).toContain(status);
      expect([200, 400, 404], label).toContain(
        (await call('manager', method, path, body)).status
      );
    }
  });
});

describe('bank statements', () => {
  it('staff upload one, see every row, and only managers the totals', async () => {
    const c = await newCase();
    const text = file(
      c.row('1.111,11', '01.12.26'),
      `02.12.26;02.12.26;GEBUEHR ${tag};Bank;-3,50`,
      `03.12.26;03.12.26;UNBEKANNT ${tag};X;22,22`,
      `;;Summe ${tag};;`
    );
    const first = (await (
      await send('case_manager', 'Dezember 1.csv', text)
    ).json()) as any;
    expect(first).toMatchObject({ repeat: false, state: 'done' });
    // Under another name: the same import with its first date.
    expect(
      await (await send('manager', 'Kopie.csv', text)).json()
    ).toMatchObject({
      id: first.id,
      repeat: true,
      uploadedAt: first.uploadedAt,
    });
    expect((await StatementImportService.lastUpload(firmId))?.uploadedBy).toBe(
      'ATLAES'
    );

    const seen = await get('case_manager', `/statements/${first.id}`);
    expect(seen.lines.map((l: any) => l.status)).toEqual([
      'matched',
      'debit',
      'unmatched',
      'invalid',
    ]);
    expect(seen.lines[0].bookingDate).toBe('2026-12-01');
    expect(seen.statement).toMatchObject({
      rows: 4,
      uploadedVia: 'staff',
      period: { from: '2026-12-01', to: '2026-12-03', source: 'rows' },
      check: { complete: false, reasons: ['1 row could not be read.'] },
    });
    expect(seen.statement.totals).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain('1133.33');
    const list = await get('manager', '/statements');
    expect(list.statements.find((s: any) => s.id === first.id).totals).toEqual({
      credits: 1133.33,
      booked: 1111.11,
      outside: 0,
    });

    // The unreadable row is looked at and dismissed: all accounted for.
    const queue = await get('case_manager', '/attention');
    const sum = queue.lines.find((l: any) => l.id === seen.lines[3].id);
    expect(sum.status).toBe('invalid');
    await StatementImportService.dismiss({
      lineId: sum.id,
      adminId: ids.case_manager,
      note: 'sum of the statement',
    });
    const after = await get('case_manager', `/statements/${first.id}`);
    expect(after.statement.check).toEqual({ complete: true, reasons: [] });
  });

  it('a failed file is shown to staff and processed later', async () => {
    const before = (await get('case_manager', '/attention/count')).count;
    const res = (await (
      await send('manager', 'ohne.csv', `Tag;Zweck;Wert\n01.11.26;A${tag};5,00`)
    ).json()) as any;
    expect(res.state).toBe('needs_columns');
    expect((await get('case_manager', '/attention/count')).count).toBe(
      before + 1
    );
    vi.spyOn(s3, 'downloadFile').mockResolvedValue(
      Buffer.from(`Tag;Zweck;Wert\n01.11.26;A${tag};5,00`)
    );
    const path = `/statements/${res.id}`;
    const columnMap = { valueDate: 'Tag', amount: 'Wert', reference: 'Zweck' };
    const { preview } = await get(
      'case_manager',
      `${path}/columns?${new URLSearchParams(columnMap)}`
    );
    expect(preview).toMatchObject({
      headers: ['Tag', 'Zweck', 'Wert'],
      questions: [{ kind: 'signed' }],
    });
    // Without the answer it goes on waiting.
    const open = (await (
      await call('case_manager', 'POST', `${path}/process`, { columnMap })
    ).json()) as any;
    expect(open.statement).toMatchObject({
      state: 'needs_columns',
      error: expect.stringContaining('Say how it shows outgoing payments.'),
    });
    const done = (await (
      await call('case_manager', 'POST', `${path}/process`, {
        columnMap: { ...columnMap, amountSigned: true },
      })
    ).json()) as any;
    expect(done.statement).toMatchObject({
      state: 'done',
      error: null,
      check: { complete: true },
    });
  });

  it('the original is streamed to managers and every download logged', async () => {
    const { id } = (await (
      await send(
        'manager',
        'Auszug März.csv',
        file(`04.12.26;04.12.26;ORIGINAL ${tag};X;1,00`)
      )
    ).json()) as any;
    const open = vi.spyOn(s3, 'openFile').mockImplementation(async () => ({
      stream: new Blob(['the original']).stream() as never,
      size: 12,
      contentType: 'text/csv',
    }));
    const path = `/statements/${id}/original`;
    expect((await call('case_manager', 'GET', path)).status).toBe(403);
    expect(open).not.toHaveBeenCalled();
    const res = await call('manager', 'GET', path);
    expect(await res.text()).toBe('the original');
    expect(res.headers.get('content-disposition')).toContain(
      `filename*=UTF-8''Auszug%20M%C3%A4rz.csv`
    );
    // An import from before the key was kept: found under the same path.
    const [row] = await db
      .update(statementImports)
      .set({ s3Key: null })
      .where(eq(statementImports.id, id))
      .returning();
    await call('manager', 'GET', path);
    expect(open.mock.calls[1][0]).toBe(open.mock.calls[0][0]);
    expect(open.mock.calls[0][0]).toContain(`statements/${row.id}/`);
    const logged = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'statement_original_downloaded'),
          eq(auditLogs.resourceId, firmId)
        )
      );
    expect(logged.map((l) => l.userId)).toEqual([ids.manager, ids.manager]);
    open.mockResolvedValue(null);
    expect((await call('manager', 'GET', path)).status).toBe(404);
  });

  it('warns after seven days and shows gaps apart from that', async () => {
    const [f] = await db
      .insert(lawFirms)
      .values({ name: `Coverage ${tag}`, active: true })
      .returning();
    const mine = async (now = new Date()) =>
      (await statementMonitoring(now)).find((m) => m.firm.id === f.id)!;
    // Never uploaded: information, no warning.
    expect(await mine()).toMatchObject({ lastUpload: null, overdue: false });
    await confirmLayout(f.id, HEAD);
    const up = async (name: string, ...rows: string[]) =>
      ((await (await send('manager', name, file(...rows), f.id)).json()) as any)
        .id as string;
    const early = await up(
      'a.csv',
      `01.12.26;01.12.26;G1 ${tag};X;1,00`,
      `03.12.26;03.12.26;G2 ${tag};X;2,00`
    );
    await up('b.csv', `07.12.26;07.12.26;G3 ${tag};X;3,00`);
    const now = await mine();
    expect(now.coverage).toMatchObject({
      through: '2026-12-07',
      unbrokenThrough: '2026-12-03',
      gaps: [{ from: '2026-12-04', to: '2026-12-04' }],
    });
    const at = Date.parse(now.lastUpload!.at);
    const days = (d: number) => new Date(at + d * 86_400_000);
    expect((await mine(days(6))).overdue).toBe(false);
    expect(await mine(days(7))).toMatchObject({
      overdue: true,
      limitDays: 7,
      lastUpload: { daysAgo: 7 },
    });

    // The statement says it runs to the 4th.
    const period = (from: string, to: string) =>
      call('case_manager', 'PUT', `/statements/${early}/period`, {
        from,
        to,
        note: 'read on the statement',
      });
    expect((await period('2026-12-02', '2026-12-04')).status).toBe(400);
    expect((await period('2026-12-01', '2099-12-04')).status).toBe(400);
    expect((await period('2026-12-01', '2026-12-04')).status).toBe(200);
    expect((await mine()).coverage.gaps).toEqual([]);
  });
});

describe('what a statement covers', () => {
  const firm = async (name: string) => {
    const [f] = await db
      .insert(lawFirms)
      .values({ name: `${name} ${tag}`, active: true })
      .returning();
    await confirmLayout(f.id, HEAD);
    return f.id;
  };
  const coverageOf = async (id: string) =>
    (await statementMonitoring()).find((m) => m.firm.id === id)!.coverage;

  it('no future day, and no weeks between by a backdated value date', async () => {
    const id = await firm('Backdated');
    await send(
      'manager',
      'nov.csv',
      file(
        `02.11.26;02.11.26;C1 ${tag};X;1,00`,
        `06.11.26;06.11.26;C2 ${tag};X;2,00`
      ),
      id
    );
    await send(
      'manager',
      'dez.csv',
      file(
        `14.12.26;04.11.26;C3 ${tag};X;3,00`,
        `15.12.26;15.12.26;C4 ${tag};X;4,00`
      ),
      id
    );
    const seen = await coverageOf(id);
    expect(seen.gaps).toEqual([{ from: '2026-11-09', to: '2026-12-11' }]);
    expect(seen.unbrokenThrough).toBe('2026-11-06');

    const next = await firm('Future');
    const day = (n: number) =>
      new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const german = day(400).split('-').reverse().join('.');
    await send(
      'manager',
      'jahr.csv',
      `Zeitraum: 01.12.2026 - ${german}\n${file(`01.12.26;01.12.26;C5 ${tag};X;5,00`)}`,
      next
    );
    const { from, through } = await coverageOf(next);
    expect(from).toBe('2026-12-01');
    expect(through! >= day(-1) && through! <= day(1)).toBe(true);
  });

  it('the migration fills old imports by the same rule', async () => {
    const id = await firm('Old import');
    const old = async (name: string, ...rows: string[]) => {
      const res = (await (
        await send('manager', name, file(...rows), id)
      ).json()) as any;
      await db
        .update(statementImports)
        .set({
          fileHash: null,
          periodFrom: null,
          periodTo: null,
          periodSource: null,
        })
        .where(eq(statementImports.id, res.id));
      return res.id as string;
    };
    const booked = await old(
      'booked.csv',
      `14.12.26;04.11.26;D1 ${tag};X;1,00`,
      `15.12.2026;31.12.27;D2 ${tag};X;2,00`,
      // No such day; it must not stop the migration.
      `30.02.26;15.12.26;D3 ${tag};X;3,00`
    );
    const valued = await old(
      'valued.csv',
      `;01.12.26;D4 ${tag};X;1,00`,
      `;31.12.27;D5 ${tag};X;2,00`
    );
    const text = readFileSync(
      new URL(
        '../drizzle/migrations/0084_statement_receipts.sql',
        import.meta.url
      ),
      'utf8'
    );
    const backfill = text.split('--> statement-breakpoint').pop()!;
    for (let i = 0; i < 2; i++) await db.execute(sql.raw(backfill));
    const period = async (importId: string) =>
      (
        await db
          .select()
          .from(statementImports)
          .where(eq(statementImports.id, importId))
      )[0];
    expect(await period(booked)).toMatchObject({
      periodFrom: '2026-03-02',
      periodTo: '2026-12-15',
      periodSource: 'rows',
    });
    expect(await period(valued)).toMatchObject({
      periodFrom: '2026-12-01',
      periodTo: '2026-12-01',
      periodSource: 'value_days',
    });
  });
});

describe('all payments', () => {
  it('lists every credit once, with its case and payout', async () => {
    const [a, b] = [await newCase(), await newCase()];
    await send('manager', 'p1.csv', file(a.row('2.345,67', '08.12.26')));
    // An overlapping file: the row is there again, the credit is not.
    await send(
      'manager',
      'p2.csv',
      file(
        a.row('2.345,67', '08.12.26'),
        `09.12.26;09.12.26;ZWEITER ${tag};X;0,99`
      )
    );
    await record(b.id, 3456.78, '2026-12-10');
    const find = async (q: string) =>
      (await get('case_manager', `/payments?q=${encodeURIComponent(q)}`))
        .payments as any[];
    expect(await find(a.lastName)).toMatchObject([
      {
        source: 'statement',
        fileName: 'p1.csv',
        amount: 2345.67,
        status: 'matched',
        case: { claimId: a.id, company: false },
        payout: 'waiting_for_decision',
      },
    ]);
    expect(await find(b.lastName)).toMatchObject([
      { source: 'by_hand', amount: 3456.78, case: { claimId: b.id } },
    ]);
    expect((await find('3.456,78')).map((p) => p.case?.claimId)).toContain(
      b.id
    );
    // Taken back: recorded by hand it is gone, on a statement it waits.
    for (const c of [a, b]) {
      const [r] = await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, c.id));
      await PayoutFlowService.cancelRelease(
        r.id,
        { reason: 'wrong case' },
        { id: ids.manager }
      );
    }
    expect(await find('3456.78')).toEqual([]);
    expect((await find('2345.67')).map((p) => p.status)).toEqual(['unmatched']);
    const csv = await (await call('manager', 'GET', '/payments.csv')).text();
    expect(csv.split('2345.67').length).toBe(2);
  });
});

describe('yearly settlement of small refunds', () => {
  const own = (body: any, claimId: string) =>
    body.mandates.filter((m: any) => m.claimId === claimId);

  it('one full fee per mandate, whatever follows, settled once', async () => {
    const [a, b, big] = [await newCase(), await newCase(), await newCase()];
    await record(a.id, 1000, '2024-03-01');
    await record(b.id, 500, '2024-05-01');
    await record(big.id, 10000, '2024-06-01');
    // A large and a small top-up of the small one: still one obligation.
    for (const [amount, date] of [
      [4000, '2025-02-01'],
      [300, '2025-08-01'],
    ] as const) {
      await sign(a.id);
      const { receipt } = await record(a.id, amount, date);
      expect(receipt).toMatchObject({
        lawFirmFee: '0.00',
        smallRefund: false,
        clientAmount: (amount - amount * 0.0975).toFixed(2),
      });
    }
    // Nor does a small follow-up after ordinary retention create one.
    await sign(big.id);
    await record(big.id, 200, '2025-03-01');

    const before = await get('manager', '/small-refunds');
    expect(own(before, a.id)).toMatchObject([
      { year: 2024, owed: 178.5, state: 'open', service: 'GPR' },
    ]);
    expect(own(before, big.id)).toEqual([]);
    const year = (body: any) => body.years.find((y: any) => y.year === 2024);
    expect(year(before).open).toEqual({ mandates: 2, total: 357 });

    const settle = (claimIds: string[], y = 2024) =>
      call('manager', 'POST', '/small-refunds/settle', {
        year: y,
        claimIds,
        reference: 'RE 2024-99',
      });
    expect((await settle([a.id], 2025)).status).toBe(409);
    expect((await settle([big.id])).status).toBe(409);
    // Clicked twice at once: one settlement each.
    const twice = (await Promise.all(
      [1, 2].map(async () => (await settle([a.id, b.id])).json())
    )) as any[];
    expect(twice.map((r) => r.settled).sort()).toEqual([0, 2]);
    expect(twice.map((r) => r.already).sort()).toEqual([0, 2]);
    expect(
      await db
        .select()
        .from(smallRefundSettlements)
        .where(inArray(smallRefundSettlements.claimId, [a.id, b.id]))
    ).toHaveLength(2);

    const after = await get('manager', '/small-refunds');
    expect(year(after)).toMatchObject({
      open: { mandates: 0, total: 0 },
      settled: { mandates: 2, total: 357 },
    });
    // Exporting again shows nothing left to pay.
    for (let i = 0; i < 2; i++) {
      const open = await (
        await call('manager', 'GET', '/small-refunds.csv?year=2024&state=open')
      ).text();
      expect(open).not.toContain(a.id);
    }

    const reopen = () =>
      call('manager', 'POST', '/small-refunds/reopen', {
        claimId: b.id,
        reason: 'not on the invoice',
      });
    expect((await reopen()).status).toBe(200);
    expect((await reopen()).status).toBe(404);
    expect(year(await get('manager', '/small-refunds')).open.mandates).toBe(1);
  });

  it('CompanyPension payouts are listed and exported as before', async () => {
    const c = await newCase('bav_cashout');
    await record(c.id, 1000, '2022-03-01');
    await sign(c.id);
    const second = await record(c.id, 900, '2022-09-01');
    // As on a payout from before the fee was corrected: small as well.
    await db
      .update(fundsReceipts)
      .set({ smallRefund: true })
      .where(eq(fundsReceipts.id, second.receipt.id));
    await db
      .update(fundsReceipts)
      .set({ lawFirmFee: '178.50' })
      .where(eq(fundsReceipts.claimId, c.id));
    const list = await get('manager', '/small-refunds');
    expect(own(list, c.id)).toMatchObject([
      { state: 'listed', amountReceived: 1000, valueDate: '2022-03-01' },
      { state: 'listed', amountReceived: 900, valueDate: '2022-09-01' },
    ]);
    expect(list.years.find((y: any) => y.year === 2022)).toMatchObject({
      open: { mandates: 0, total: 0 },
      listed: { mandates: 2, total: 357 },
    });
    for (const query of ['year=2022', 'year=2022&state=open']) {
      const text = await (
        await call('manager', 'GET', `/small-refunds.csv?${query}`)
      ).text();
      expect(text.split(c.id)).toHaveLength(3);
    }
    const settle = await call('manager', 'POST', '/small-refunds/settle', {
      year: 2022,
      claimIds: [c.id],
      reference: 'RE 1',
    });
    expect(settle.status).toBe(409);
  });

  it('a fee kept back later under the old rule is not owed on top', async () => {
    const c = await newCase();
    await record(c.id, 1000, '2023-03-01');
    await sign(c.id);
    const { receipt } = await record(c.id, 4000, '2023-09-01');
    await db
      .update(fundsReceipts)
      .set({ lawFirmFee: '178.50' })
      .where(eq(fundsReceipts.id, receipt.id));
    const list = await get('manager', '/small-refunds');
    expect(own(list, c.id)).toMatchObject([{ state: 'retained' }]);
    expect(list.years.find((y: any) => y.year === 2023).open).toEqual({
      mandates: 0,
      total: 0,
    });
  });
});
