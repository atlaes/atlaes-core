/**
 * Cases of the management figures where a number would say more than is
 * known: failed invoices, money in doubt, rejected orders, test accounts and
 * one person with two addresses. Each group has a year of its own.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, like, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimWorkflowStates } from '../drizzle/schema/claims';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { leads } from '../drizzle/schema/leads';
import { invoices } from '../drizzle/schema/payout-queue';
import { users } from '../drizzle/schema/shared';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { placedClaims } from '../services/claims-list';
import { WrongAssignmentService } from '../services/payout-flow/wrong-assignment';
import { FundsService } from '../services/payout-queue/funds';
import { moneyWorld } from '../test/money';

const w = moneyWorld();
const get = async (path: string) => {
  const res = await w.call(
    'manager',
    'GET',
    `/admin/management-figures${path}`
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const book = async (claimId: string, amountEur: number, valueDate: string) => {
  await FundsService.recordFundsReceived({
    claimId,
    amountEur,
    valueDate,
    actorId: w.ids.manager,
  });
  return (await w.releases(claimId)).at(-1)!;
};
const invoice = (
  claimId: string,
  over: Partial<typeof invoices.$inferInsert>
) =>
  db.insert(invoices).values({
    claimId,
    provider: 'lexoffice',
    status: 'issued',
    grossAmount: '119.00',
    taxRatePercent: '19.00',
    voucherDate: '2015-03-05',
    ...over,
  } as typeof invoices.$inferInsert);
const setEmail = (id: string, email: string) =>
  db.update(users).set({ email }).where(eq(users.id, id));
const day = (n: number) => todayBerlin(new Date(Date.now() + n * 86_400_000));

async function orders(): Promise<Map<string, any>> {
  const all = new Map<string, any>();
  for (let page = 1; ; page++) {
    const p = await get(`/pipeline/list?page=${page}`);
    for (const r of p.rows) all.set(r.claimId, r);
    if (page * p.limit >= p.total) return all;
  }
}

beforeAll(() => w.start(), 60_000);
afterAll(() => w.stop());

it('names invoices that failed before a document was created', async () => {
  const c = await w.newCase();
  await invoice(c.id, { providerId: null, status: 'pending' });
  const { figures } = await get('/revenue?period=month&day=2015-03-10');
  expect(figures).toMatchObject({
    netCents: 0,
    invoices: { count: 0 },
    unconfirmed: 1,
  });
});

it('shows a credit in doubt on its own until it is checked', async () => {
  const c = await w.newCase();
  const r = await book(c.id, 1000, '2015-04-05');
  const q = 'period=month&day=2015-04-10';
  const figures = async () => (await get(`/refunds?${q}`)).figures;
  await WrongAssignmentService.stop(
    c.id,
    r.id,
    { reason: 'Whose payment is it' },
    w.actor()
  );
  expect(await figures()).toMatchObject({
    count: 0,
    amountCents: 0,
    checking: { count: 1, amountCents: 100000 },
    corrected: { count: 0 },
  });
  const rows = async (list: string) =>
    (await get(`/refunds/list?${q}&list=${list}`)).rows.map(
      (x: any) => x.claimId
    );
  expect(await rows('checking')).toEqual([c.id]);
  expect(await rows('counted')).toEqual([]);
  expect(await rows('corrected')).toEqual([]);
});

describe('orders the pension office rejected', () => {
  const rejected = async (
    over: Partial<typeof drvRejections.$inferInsert>,
    claim: Parameters<typeof w.newCase>[0] = {}
  ) => {
    const c = await w.newCase({
      lawFirmSubmittedAt: new Date(Date.now() - 90 * 86_400_000),
      ...claim,
    });
    await db.insert(drvRejections).values({
      claimId: c.id,
      state: 'recorded',
      reason: 'waiting_period',
      nextAction: 'refer',
      decisionDate: day(-10),
      recordedAt: new Date(),
      ...over,
    });
    return c.id;
  };

  it('are future, active or out, as on the dashboard', async () => {
    const before = (await get('/pipeline')).leftOut.rejected;
    const again = {
      nextAction: 'schedule_resubmission' as const,
      disposition: 'no_objection' as const,
    };
    const later = await rejected({ ...again, resubmitFrom: day(200) });
    const now = await rejected({ ...again, resubmitFrom: day(-1) });
    const over = [
      await rejected({}),
      await rejected({ nextAction: 'request_evidence' }),
      // Planned again, but nobody has decided whether to object.
      await rejected({
        ...again,
        disposition: null,
        resubmitFrom: day(200),
      }),
    ];
    // Filed again after the decision, and a letter nobody has read yet.
    const refiled = await rejected({}, { lawFirmSubmittedAt: new Date() });
    const possible = await rejected({ state: 'possible' });

    const all = await orders();
    expect(all.get(later)).toMatchObject({
      group: 'future',
      fileFrom: day(200),
    });
    for (const id of [now, refiled, possible])
      expect(all.get(id)?.group).toBe('active');
    for (const id of over) expect(all.has(id)).toBe(false);
    expect((await get('/pipeline')).leftOut.rejected - before).toBe(3);

    // The dashboard counts "Future eligibility" by this place.
    const views = new Map(
      (await placedClaims(todayBerlin())).map((c) => [c.id, c.view])
    );
    for (const [id, o] of all)
      expect(views.get(id) === 'eligibility', id).toBe(o.group === 'future');
  });
});

it('takes the later check, by account or by address', async () => {
  const c = await w.newCase();
  const [u] = await db.select().from(users).where(eq(users.id, c.userId));
  const check = (estimateEur: number, at: string, userId: string | null) =>
    db.insert(leads).values({
      type: 'eligibility',
      email: u.email,
      userId,
      createdAt: new Date(at),
      answers: { estimate: { estimateEur } },
    } as unknown as typeof leads.$inferInsert);
  // The first one by account only.
  await check(3000, '2026-10-01T10:00:00Z', c.userId);
  await check(8000, '2026-10-02T10:00:00Z', null);
  expect((await orders()).get(c.id).estimate.totalCents).toBe(800000);
});

it('leaves test accounts out of every figure', async () => {
  const c = await w.newCase({ createdAt: new Date('2015-06-05T10:00:00Z') });
  const q = 'period=month&day=2015-06-10';
  await book(c.id, 1000, '2015-06-05');
  await db.delete(invoices).where(eq(invoices.claimId, c.id));
  await invoice(c.id, {
    providerId: `${w.tag}-t`,
    voucherDate: '2015-06-06',
  });
  const read = async () => [
    (await get(`/refunds?${q}`)).figures.count,
    (await get(`/revenue?${q}`)).figures.netCents,
    (await get(`/leads?${q}`)).totals.month.count,
    (await orders()).has(c.id),
  ];
  expect(await read()).toEqual([1, 10000, 1, true]);
  await setEmail(c.userId, `${w.tag}-client@E2E.test`);
  expect(await read()).toEqual([0, 0, 0, false]);
});

describe('leads', () => {
  const enquiry = (email: string, at: string) =>
    db.insert(leads).values({
      type: 'claim-lead',
      email,
      createdAt: new Date(at),
    } as typeof leads.$inferInsert);
  const months = async () => {
    const { totals } = await get('/leads?period=month&day=2015-10-15');
    return [totals.month.previousCount, totals.month.count];
  };

  it('keep one person as one after staff change the address', async () => {
    const old = `before-${w.tag}@example.com`;
    const c = await w.newCase({ createdAt: new Date('2015-10-05T10:00:00Z') });
    await setEmail(c.userId, old);
    await enquiry(old.toUpperCase(), '2015-09-05T10:00:00Z');
    expect(await months()).toEqual([1, 0]);
    await db.insert(claimWorkflowStates).values({
      claimId: c.id,
      state: 'submitted',
      previousState: 'submitted',
      triggeredBy: 'admin',
      metadata: { action: 'client_details_update', before: { email: old } },
    } as typeof claimWorkflowStates.$inferInsert);
    await setEmail(c.userId, `after-${w.tag}@example.com`);
    expect(await months()).toEqual([1, 0]);

    // Somebody else signs in with it today: then it is theirs.
    const other = await w.newCase({
      createdAt: new Date('2015-10-06T10:00:00Z'),
    });
    await setEmail(other.userId, old);
    expect(await months()).toEqual([1, 1]);
  });

  it('are read as fast for many people, with the same queries', async () => {
    const counted = async () => {
      const client = (db as any).session.client;
      const { unsafe } = client;
      let n = 0;
      client.unsafe = (...a: unknown[]) => (n++, unsafe.apply(client, a));
      try {
        await get('/leads?period=month&day=2016-02-10');
      } finally {
        client.unsafe = unsafe;
      }
      return n;
    };
    const few = await counted();
    const name = sql`'crowd' || n || ${`-${w.tag}@example.com`}`;
    await db.execute(sql`insert into shared.users (email)
      select ${name} from generate_series(1, 6000) n`);
    await db.execute(sql`insert into gpr.leads (type, email, created_at)
      select 'claim-lead', ${name}, '2016-02-05' from generate_series(1, 6000) n`);
    try {
      const start = Date.now();
      expect(await counted()).toBe(few);
      // Compared one by one this takes several times as long.
      expect(Date.now() - start).toBeLessThan(2500);
      const { totals } = await get('/leads?period=month&day=2016-02-10');
      expect(totals.month.count).toBe(6000);
    } finally {
      const crowd = `crowd%-${w.tag}@example.com`;
      await db.delete(leads).where(like(leads.email, crowd));
      await db.delete(users).where(like(users.email, crowd));
    }
  }, 60_000);
});
