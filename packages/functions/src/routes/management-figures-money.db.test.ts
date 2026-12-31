/**
 * Invoiced revenue and the pipeline against PostgreSQL. The invoices have a
 * year of their own; the pipeline has no period, so it is compared before
 * and after, and by the cases of this file.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import { fundsReceipts, invoices } from '../drizzle/schema/payout-queue';
import { refundEstimates } from '../drizzle/schema/refund-estimates';
import { auditLogs, users } from '../drizzle/schema/shared';
import { FundsService } from '../services/payout-queue/funds';
import { publishedDecision } from '../test/payout';
import { moneyWorld } from '../test/money';

const w = moneyWorld();
const BASE = '/admin/management-figures';
const NIL = '00000000-0000-4000-8000-000000000000';
const get = async (path: string) => {
  const res = await w.call('manager', 'GET', `${BASE}${path}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const invoice = async (
  claimId: string,
  over: Partial<typeof invoices.$inferInsert>
) => {
  const [row] = await db
    .insert(invoices)
    .values({
      claimId,
      provider: 'lexoffice',
      status: 'issued',
      grossAmount: '119.00',
      taxRatePercent: '19.00',
      voucherDate: '2014-03-05',
      ...over,
    } as typeof invoices.$inferInsert)
    .returning();
  return row.id as string;
};
const estimate = (claimId: string, body: unknown, who = 'manager') =>
  w.call(who as 'manager', 'PUT', `${BASE}/pipeline/${claimId}/estimate`, body);
/** Every order of the pipeline, over all pages. */
async function orders(query = ''): Promise<Map<string, any>> {
  const all = new Map<string, any>();
  for (let page = 1; ; page++) {
    const p = await get(`/pipeline/list?page=${page}${query}`);
    for (const r of p.rows) {
      expect(all.has(r.claimId)).toBe(false);
      all.set(r.claimId, r);
    }
    if (page * p.limit >= p.total) return all;
  }
}

beforeAll(() => w.start(), 60_000);
afterAll(() => w.stop());

describe('who may read and change them', () => {
  it.each(['/revenue', '/revenue/list', '/pipeline', '/pipeline/list'])(
    'only a manager reads %s',
    async (path) => {
      expect((await w.call('manager', 'GET', BASE + path)).status).toBe(200);
      for (const who of ['case_manager', 'caller'] as const) {
        const res = await w.call(who, 'GET', BASE + path);
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toMatch(/Cents|rows/);
      }
    }
  );

  it('only a manager enters an estimate', async () => {
    const c = await w.newCase();
    const body = { amountEur: 5000, reason: 'From the insurance record' };
    for (const who of ['case_manager', 'caller'])
      expect((await estimate(c.id, body, who)).status).toBe(403);
    expect(
      await db
        .select()
        .from(refundEstimates)
        .where(eq(refundEstimates.claimId, c.id))
    ).toEqual([]);
    expect(
      (
        await w.call(
          'case_manager',
          'GET',
          `${BASE}/pipeline/${c.id}/estimates`
        )
      ).status
    ).toBe(403);
  });
});

describe('invoiced revenue', () => {
  it('counts issued documents of German refunds by their own date', async () => {
    const c = await w.newCase();
    const other = await w.newCase({ caseType: 'bav_settlement' });
    const first = await invoice(c.id, {
      providerId: `${w.tag}-1`,
      invoiceNumber: 'RE-1',
      status: 'cancelled',
    });
    await invoice(c.id, { providerId: `${w.tag}-2`, status: 'paid' });
    await invoice(c.id, {
      kind: 'cancellation',
      cancelsInvoiceId: first,
      providerId: `${w.tag}-3`,
      voucherDate: '2014-04-02',
    });
    // Failed, waiting, and another service.
    await invoice(c.id, { providerId: null, status: 'pending' });
    await invoice(c.id, { providerId: null, status: 'cancelled' });
    await invoice(other.id, { providerId: `${w.tag}-4` });

    const march = await get('/revenue?period=month&day=2014-03-10');
    expect(march).toMatchObject({
      service: 'drv_refund',
      figures: { netCents: 20000, invoices: { count: 2 } },
    });
    const april = await get('/revenue?period=month&day=2014-04-10');
    expect(april.figures).toMatchObject({
      netCents: -10000,
      previousNetCents: 20000,
      corrections: { count: 1, netCents: -10000 },
    });
    const list = await get('/revenue/list?period=quarter&day=2014-04-10');
    expect(list.rows).toMatchObject([
      {
        kind: 'cancellation',
        corrects: 'RE-1',
        netCents: -10000,
        claimId: c.id,
        pdfUrl: null,
      },
    ]);
    const kind = '/revenue/list?period=month&day=2014-03-10&kind=';
    expect((await get(`${kind}invoice`)).total).toBe(2);
    expect((await get(`${kind}cancellation`)).total).toBe(0);
  });
});

describe('the pipeline', () => {
  it('holds each open order once and no lead, draft or closed case', async () => {
    const before = (await get('/pipeline')).figures;
    const open = await w.newCase();
    const future = await w.newCase({ fileFrom: '2999-01-01' });
    const filed = await w.newCase({
      fileFrom: '2999-01-01',
      lawFirmSubmittedAt: new Date(),
    });
    const out = [
      await w.newCase({ status: 'draft', submittedAt: null }),
      await w.newCase({ status: 'completed' }),
      await w.newCase({ status: 'rejected' }),
      await w.newCase({ payoutOnly: true }),
      await w.newCase({ caseType: 'bav_settlement' }),
    ];
    const withdrawn = await w.newCase();
    await db.insert(contractWithdrawals).values({
      claimId: withdrawn.id,
      userId: withdrawn.userId,
      policyVersion: 'test',
      declarationText: 'test',
      applicationAlreadySubmitted: false,
    } as typeof contractWithdrawals.$inferInsert);
    await publishedDecision(open.id, 10000);

    const all = await orders();
    expect(all.get(open.id)).toMatchObject({
      group: 'active',
      estimate: { basis: 'decision', totalCents: 1_000_000 },
      remainingRevenueCents: 66933,
    });
    expect(all.get(future.id)).toMatchObject({
      group: 'future',
      estimate: null,
    });
    expect(all.get(filed.id)?.group).toBe('active');
    for (const c of [...out, withdrawn]) expect(all.has(c.id)).toBe(false);

    const after = (await get('/pipeline')).figures;
    expect(after.active.orders - before.active.orders).toBe(2);
    expect(after.future.orders - before.future.orders).toBe(1);
    expect(after.combined.orders).toBe(all.size);
    expect(after.combined.withoutEstimate).toBe(
      (await orders('&estimate=without')).size
    );
    expect((await orders('&group=future')).has(open.id)).toBe(false);
  });

  it('uses the last eligibility check of the person', async () => {
    const c = await w.newCase();
    const [u] = await db.select().from(users).where(eq(users.id, c.userId));
    const check = (estimateEur: number, at: string) =>
      db.insert(leads).values({
        type: 'eligibility',
        email: u.email.toUpperCase(),
        createdAt: new Date(at),
        answers: { estimate: { estimateEur } },
      } as unknown as typeof leads.$inferInsert);
    await check(8000, '2026-10-02T10:00:00Z');
    await check(3000, '2026-10-01T10:00:00Z');
    expect((await orders()).get(c.id).estimate).toEqual({
      basis: 'check',
      totalCents: 800000,
      on: '2026-10-02',
    });
  });

  it('takes off what is invoiced, and leaves a refund paid out in full', async () => {
    const c = await w.newCase();
    await publishedDecision(c.id, 30000);
    await FundsService.recordFundsReceived({
      claimId: c.id,
      amountEur: 20000,
      valueDate: '2014-06-02',
      actorId: w.ids.manager,
    });
    const [r] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.claimId, c.id));
    await db.delete(invoices).where(eq(invoices.claimId, c.id));
    expect((await orders()).get(c.id)).toMatchObject({
      invoicedCents: 0,
      remainingRefundCents: 3_000_000,
    });
    await invoice(c.id, {
      fundsReceiptId: r.id,
      providerId: `${w.tag}-5`,
      grossAmount: r.atlaesShare,
    });
    expect((await orders()).get(c.id)).toMatchObject({
      invoicedCents: 2_000_000,
      remainingRefundCents: 1_000_000,
      remainingRevenueCents: 46218,
    });
    await estimate(c.id, { amountEur: 20000, reason: 'No more to come' });
    expect((await orders()).has(c.id)).toBe(false);
  });

  it('reads all orders with the same number of queries', async () => {
    const spy = async () => {
      const client = (db as any).session.client;
      let n = 0;
      const unsafe = client.unsafe;
      client.unsafe = (...a: unknown[]) => (n++, unsafe.apply(client, a));
      try {
        await get('/pipeline');
      } finally {
        client.unsafe = unsafe;
      }
      return n;
    };
    const few = await spy();
    expect(few).toBeGreaterThan(5);
    for (let i = 0; i < 5; i++) await w.newCase();
    expect(await spy()).toBe(few);
  });
});

describe('the value of staff', () => {
  it('goes first, is kept with its reason and can be taken back', async () => {
    const c = await w.newCase();
    await publishedDecision(c.id, 10000);
    const claim = () =>
      db.select().from(claimsTable).where(eq(claimsTable.id, c.id));
    const before = await claim();
    const set = await estimate(c.id, {
      amountEur: 12000.5,
      reason: 'Second record, account DE89 3704 0044 0532 0130 00',
    });
    expect(set).toMatchObject({
      status: 200,
      body: { success: true, accountNumberRemoved: true },
    });
    expect((await orders()).get(c.id)).toMatchObject({
      estimate: { basis: 'staff', totalCents: 1_200_050 },
      staff: { amountEur: '12000.50' },
    });
    expect(
      (await estimate(c.id, { amountEur: null, reason: 'Wrong case' })).status
    ).toBe(200);
    expect((await orders()).get(c.id)).toMatchObject({
      estimate: { basis: 'decision' },
      staff: null,
    });
    expect(
      (await estimate(c.id, { amountEur: null, reason: 'Again' })).status
    ).toBe(409);

    const { entries } = await get(`/pipeline/${c.id}/estimates`);
    expect(entries).toMatchObject([
      { amountCents: null, reason: 'Wrong case' },
      { amountCents: 1_200_050 },
    ]);
    expect(entries[1].reason).not.toContain('3704');
    const log = await db
      .select({ details: auditLogs.details })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, c.id),
          eq(auditLogs.action, 'refund_estimate_set')
        )
      );
    expect(log).toHaveLength(2);
    // For the figures only: the case itself is as it was.
    expect(await claim()).toEqual(before);
  });

  it('refuses a value without a reason, a wrong amount and a closed case', async () => {
    const c = await w.newCase();
    const closed = await w.newCase({ status: 'completed' });
    for (const body of [
      { amountEur: 500 },
      { amountEur: 500, reason: '  ' },
      { amountEur: 0, reason: 'Nothing' },
      { amountEur: -5, reason: 'Negative' },
      { amountEur: 1.234, reason: 'Decimals' },
      { amountEur: '500', reason: 'Text' },
      { reason: 'No amount' },
    ])
      expect((await estimate(c.id, body)).status).toBe(400);
    const ok = { amountEur: 500, reason: 'A reason' };
    expect((await estimate(closed.id, ok)).status).toBe(409);
    expect((await estimate(NIL, ok)).status).toBe(409);
    expect((await estimate('x', ok)).status).toBe(404);
  });

  it('the migration can run again and keeps the entries', async () => {
    const c = await w.newCase();
    await estimate(c.id, { amountEur: 700, reason: 'Kept' });
    const file = readFileSync(
      join(__dirname, '../drizzle/migrations/0156_refund_estimates.sql'),
      'utf8'
    );
    for (const s of file.split('--> statement-breakpoint'))
      await db.execute(sql.raw(s));
    expect(
      await db
        .select()
        .from(refundEstimates)
        .where(eq(refundEstimates.claimId, c.id))
    ).toHaveLength(1);
  });
});
