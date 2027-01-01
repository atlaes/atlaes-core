/**
 * The management figures against PostgreSQL: which rows count, once each,
 * and who may read them. Every group has a year of its own long ago, so
 * rows of other tests are never in its period.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import {
  oldProcessDecisions,
  oldProcessPayments,
} from '../drizzle/schema/money-corrections';
import { payoutReturns } from '../drizzle/schema/payout-holds';
import { fundsReceipts } from '../drizzle/schema/payout-queue';
import { partnerIntroductions, users } from '../drizzle/schema/shared';
import { WrongAssignmentService } from '../services/payout-flow/wrong-assignment';
import { FundsService } from '../services/payout-queue/funds';
import { StatementImportService } from '../services/statement-import';
import { moneyWorld } from '../test/money';

const w = moneyWorld();
const BASE = '/admin/management-figures';
const get = async (path: string) => {
  const res = await w.call('manager', 'GET', `${BASE}${path}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const book = (claimId: string, amountEur: number, valueDate: string) =>
  FundsService.recordFundsReceived({
    claimId,
    amountEur,
    valueDate,
    actorId: w.ids.manager,
  });

beforeAll(() => w.start(), 60_000);
afterAll(async () => {
  await db.delete(oldProcessPayments).where(eq(oldProcessPayments.note, w.tag));
  await w.stop();
});

describe('who may read them', () => {
  it.each(['/refunds', '/refunds/list', '/leads', '/leads/list'])(
    'only a manager reads %s',
    async (path) => {
      expect((await w.call('manager', 'GET', BASE + path)).status).toBe(200);
      for (const who of ['case_manager', 'caller'] as const) {
        const res = await w.call(who, 'GET', BASE + path);
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toMatch(/count|rows/);
      }
    }
  );

  it('refuses a period it does not know', async () => {
    for (const q of ['period=year', 'day=2026-02-30', 'day=2999-01-01']) {
      const res = await w.call('manager', 'GET', `${BASE}/leads?${q}`);
      expect(res.status).toBe(400);
    }
  });
});

describe('refunds received', () => {
  const day = 'period=month&day=2011-03-15';
  const figures = async () => (await get(`/refunds?${day}`)).figures;
  const list = async (which: string) =>
    (await get(`/refunds/list?${day}&list=${which}`)).rows;
  const inMarch = (releaseId: string) =>
    db
      .update(fundsReceipts)
      .set({ valueDate: '2011-03-05' })
      .where(eq(fundsReceipts.payoutReleaseId, releaseId));

  it('counts a credit once, also after it moved to the right case', async () => {
    const right = await w.newCase();
    const wrong = await w.newCase();
    const other = await w.newCase();
    await book(other.id, 1000.1, '2011-02-10');
    await book(right.id, 0.2, '2011-03-31');
    const text = `${w.tag} no case named`;
    const { lines } = await w.credits([[text, 4321.99]]);
    await w.assign(lines[0], wrong.id);
    const [booked] = await w.releases(wrong.id);
    await inMarch(booked.id);
    expect(await figures()).toMatchObject({
      count: 2,
      amountCents: 432219,
      previousCount: 1,
      previousAmountCents: 100010,
      countChange: { kind: 'percent', percent: 100 },
      corrected: { count: 0 },
    });

    await WrongAssignmentService.undo(
      wrong.id,
      booked.id,
      { reason: 'Another client', evidence: 'The letter names somebody else' },
      w.actor()
    );
    expect(await figures()).toMatchObject({
      count: 1,
      amountCents: 20,
      corrected: { count: 1, amountCents: 432199 },
    });
    expect(await list('corrected')).toMatchObject([
      {
        claimId: wrong.id,
        reference: text,
        amountCents: 432199,
        correction: { kind: 'taken_back', reason: 'Another client' },
      },
    ]);

    const third = await w.newCase();
    await StatementImportService.assign({
      lineId: lines[0],
      claimId: third.id,
      adminId: w.ids.manager,
      confirmOtherCase: true,
      reassignmentReason: 'It was on another case first',
    });
    await inMarch((await w.releases(third.id))[0].id);
    expect(await figures()).toMatchObject({ count: 2, amountCents: 432219 });
    expect((await list('counted')).map((r: any) => r.claimId)).toEqual([
      right.id,
      third.id,
    ]);
  });

  it('is not changed by a payment to the client that came back', async () => {
    const before = await figures();
    const c = await w.newCase();
    await book(c.id, 2000, '2011-03-20');
    const [r] = await w.releases(c.id);
    await db.insert(payoutReturns).values({
      claimId: c.id,
      releaseId: r.id,
      leg: 'line',
      instructionVersion: 1,
      sentEur: '1805.00',
      source: 'staff',
      reason: 'Account closed',
    });
    const after = await figures();
    expect(after.count).toBe(before.count + 1);
    expect(after.amountCents).toBe(before.amountCents + 200000);
  });

  it('leaves out what the sender paid twice, until decided again', async () => {
    const before = await figures();
    const c = await w.newCase();
    await book(c.id, 3000, '2011-03-21');
    const [r] = await w.releases(c.id);
    const [entry] = await db
      .insert(oldProcessPayments)
      .values({
        firstName: 'Some',
        lastName: 'One',
        note: w.tag,
        dedupeHash: randomUUID(),
      })
      .returning();
    const decide = (decision: 'twice' | 'separate') =>
      db.insert(oldProcessDecisions).values({
        entryId: entry.id,
        claimId: c.id,
        decision,
        releaseId: r.id,
        reason: 'Compared with the old list',
      });
    await decide('twice');
    expect((await figures()).amountCents).toBe(before.amountCents);
    expect((await list('corrected'))[0]).toMatchObject({
      claimId: c.id,
      correction: { kind: 'paid_twice' },
    });
    await decide('separate');
    expect((await figures()).amountCents).toBe(before.amountCents + 300000);
  });

  it('does not count other services', async () => {
    const before = await figures();
    const c = await w.newCase({ caseType: 'bav_settlement' });
    await db.insert(fundsReceipts).values({
      claimId: c.id,
      amountReceived: '500.00',
      valueDate: '2011-03-22',
      fee: '0',
      lawFirmFee: '0',
      atlaesShare: '0',
      clientAmount: '500.00',
      feeConfig: {},
    });
    expect(await figures()).toMatchObject({ count: before.count });
  });
});

describe('leads', () => {
  const at = (d: string) => new Date(`${d}T10:00:00Z`);
  const mail = (name: string) => `${name}-${w.tag}@example.com`;
  const lead = (name: string, day: string, over: object = {}) =>
    db.insert(leads).values({
      type: 'gpr-elig-review',
      email: mail(name),
      createdAt: at(day),
      ...over,
    } as typeof leads.$inferInsert);

  it('counts people once and leaves out guides, tests and staff', async () => {
    // An enquiry in March, the claim of the same person in April.
    const c = await w.newCase({ createdAt: at('2012-04-10') });
    await db
      .update(users)
      .set({ email: mail('mei') })
      .where(eq(users.id, c.userId));
    await lead('mei', '2012-03-05', {
      partner: 'simplegermany',
      placement: 'simplegermany-blog',
      result: 'PROCEED',
    });
    await lead('mei', '2012-04-02', { type: 'gpr-elig-reminder' });
    const direct = await w.newCase({
      createdAt: at('2012-04-11'),
      attribution: {
        touches: [
          { utmSource: 'google', utmMedium: 'cpc', utmCampaign: 'refund' },
        ],
      },
    });
    await lead('widget', '2012-04-12', { type: 'claim-lead', verdict: 'no' });
    await db.insert(partnerIntroductions).values([
      {
        email: mail('introduced'),
        partner: 'allaboutberlin',
        channel: 'email',
        source: 'staff',
        introducedAt: at('2012-04-13'),
      },
      {
        email: mail('guide-import'),
        channel: 'legacy_guide',
        source: 'legacy_import',
        introducedAt: at('2012-04-13'),
      },
    ]);
    // Never leads.
    await lead('guide', '2012-04-14', { type: 'wegzug-guide' });
    await lead('vbl', '2012-04-14', { type: 'vbl-reminder' });
    await lead('x', '2012-04-14', { email: `${w.tag}@e2e.test` });
    await lead('tagged', '2012-04-14', { utmSource: 'testform' });
    await lead('staff', '2012-04-14', { userId: w.ids.caller });
    const later = { createdAt: at('2012-04-15') };
    await w.newCase({ ...later, payoutOnly: true });
    await w.newCase({ ...later, caseType: 'bav_settlement' });

    const q = 'period=month&day=2012-04-20';
    const body = await get(`/leads?${q}`);
    expect(body.totals.month).toMatchObject({
      count: 3,
      previousCount: 1,
      change: { kind: 'percent', percent: 200 },
    });
    expect(body.totals.quarter.count).toBe(3);
    expect(
      body.sources.map((s: any) => [s.key, s.total, s.previousTotal])
    ).toEqual([
      ['partner:allaboutberlin', 1, 0],
      ['partner:simplegermany', 0, 1],
      ['paid', 1, 0],
      ['none', 1, 0],
    ]);

    const paid = await get(`/leads/list?${q}&source=paid`);
    expect(paid.rows).toMatchObject([
      { via: 'signup', claimId: direct.id, eligibility: 'undetermined' },
    ]);
    const not = await get(`/leads/list?${q}&eligibility=not_eligible`);
    expect(not.rows.map((r: any) => r.email)).toEqual([mail('widget')]);
    const march = await get('/leads/list?period=month&day=2012-03-01');
    expect(march.rows).toMatchObject([
      { claimId: c.id, eligibility: 'now', via: 'review' },
    ]);
  });

  it('counts paid clicks that carry only a mark of the ad platform', async () => {
    const visit = (touch: object) => ({
      attribution: { touches: [touch, { utmSource: 'news' }] },
    });
    await lead('ios', '2014-06-03', visit({ gbraid: 'x' }));
    await lead('app', '2014-06-03', visit({ wbraid: 'x' }));
    await lead('bing', '2014-06-03', visit({ msclkid: 'x' }));
    await w.newCase({
      createdAt: at('2014-06-04'),
      ...visit({ msclkid: 'x' }),
    });
    // Only the first visit counts, as for every other source.
    await lead('later', '2014-06-03', {
      attribution: { touches: [{ landingPage: '/' }, { gbraid: 'x' }] },
    });
    const { sources } = await get('/leads?period=month&day=2014-06-20');
    expect(sources.map((s: any) => [s.key, s.total])).toEqual([
      ['paid', 4],
      ['none', 1],
    ]);
  });

  it('gives a page of the filtered leads', async () => {
    for (let i = 0; i < 27; i++)
      await lead(`page${i}`, '2013-05-03', {
        result: i < 26 ? 'PROCEED_FROM_DATE' : 'PROCEED',
      });
    const two = await get(
      '/leads/list?period=week&day=2013-05-03&eligibility=later&page=2'
    );
    expect(two).toMatchObject({ total: 26, page: 2, limit: 25 });
    expect(two.rows).toHaveLength(1);
    expect(two.rows[0].eligibility).toBe('later');
  });
});

it('does not touch what it reads', async () => {
  const claims = async () =>
    JSON.stringify(await db.select().from(claimsTable).orderBy(claimsTable.id));
  const before = await claims();
  await get('/leads');
  await get('/refunds');
  expect(await claims()).toBe(before);
});
