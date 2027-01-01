/**
 * Pension office times (migration 0158, launch task 136) against PostgreSQL:
 * the history of the offices, its backfill, the figures and their lists.
 *   pnpm vitest run src/routes/office-times.db.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';

vi.mock('../services/client-updates/emails/send', async (original) => ({
  ...(await original<object>()),
  sendClientUpdateEmail: vi.fn(async () => true),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));

import { db } from '../utils/db';
import { claimFilings } from '../drizzle/schema/claim-filings';
import { claimOfficeChanges } from '../drizzle/schema/claim-office-changes';
import { claimsTable } from '../drizzle/schema/claims';
import { clientContactLog } from '../drizzle/schema/client-updates';
import { officeComplaints } from '../drizzle/schema/complaints';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { payoutDecisions } from '../drizzle/schema/payout';
import { auditLogs, users } from '../drizzle/schema/shared';
import { ClientUpdatesService } from '../services/client-updates';
import { claimCase } from '../services/client-updates/case-columns';
import { OfficeTimesService } from '../services/office-times';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { letterWorld } from '../test/letters';
import officeTimesAdmin from './office-times-admin';

const w = letterWorld({ '/api/admin/office-times': officeTimesAdmin });
const today = todayBerlin();
const actor = () => ({
  id: w.ids.manager,
  email: `queue-manager-${w.tag}@example.com`,
});

beforeAll(() => w.start());
afterAll(() => w.stop());

async function posted(set: object = {}, claim: object = {}) {
  const c = await w.newCase(claim);
  await db
    .update(claimCase)
    .set({ submissionDate: '2024-02-05', pensionOffice: 'DRV Bund', ...set })
    .where(eq(claimCase.id, c.id));
  return c;
}
const transfer = (id: string, office: string, on: string, details = {}) =>
  ClientUpdatesService.logContact(
    id,
    {
      contactDate: on,
      channel: 'written',
      type: 'transfer',
      outcome: `Moved to ${office}`,
      newOffice: office,
      updateWarranted: false,
      details,
    },
    actor()
  );
const history = (id: string) =>
  db
    .select()
    .from(claimOfficeChanges)
    .where(eq(claimOfficeChanges.claimId, id))
    .orderBy(claimOfficeChanges.recordedAt);
const decision = (claimId: string, over: object = {}) =>
  db.insert(payoutDecisions).values({
    claimId,
    receivedAt: today,
    clientReviewBy: today,
    decisionDate: '2024-06-04',
    publishedAt: new Date(),
    ...over,
  });
const complaint = (claimId: string, over: object = {}) =>
  db.insert(officeComplaints).values({
    claimId,
    decision: 'file',
    status: 'sent',
    reason: 'No answer',
    office: 'DRV Bund',
    sentOn: '2024-05-05',
    ...over,
  });
const get = (month: string, path = '?') =>
  w.call(
    'manager',
    'GET',
    `/admin/office-times${path}from=${month}&to=${month}`
  );
const figures = async (month: string) => (await get(month)).body.figures;
const listed = async (month: string, query: string) =>
  (await get(month, `/claims?${query}&`)).body;

describe('the history of the offices', () => {
  it('keeps every transfer with the office before', async () => {
    const c = await posted();
    await transfer(c.id, 'DRV Nord', '2024-04-10', { date: '2024-04-02' });
    // Filed later, of an earlier date: the case stays with Nord.
    await transfer(c.id, 'DRV Hessen', '2024-04-12', { date: '2024-03-01' });
    expect(await history(c.id)).toMatchObject([
      {
        kind: 'transfer',
        office: 'DRV Nord',
        previousOffice: 'DRV Bund',
        effectiveOn: '2024-04-02',
        datedBy: 'letter',
      },
      { office: 'DRV Hessen', previousOffice: null },
    ]);
  });

  it('follows an edited and a deleted entry', async () => {
    const c = await posted();
    const { contactId } = await transfer(c.id, 'DRV Nord', '2024-04-10');
    await ClientUpdatesService.updateContact(
      contactId,
      { contactDate: '2024-04-08' },
      actor()
    );
    expect(await history(c.id)).toMatchObject([
      { effectiveOn: '2024-04-08', datedBy: 'contact' },
    ]);
    await ClientUpdatesService.deleteContact(contactId, actor());
    expect(await history(c.id)).toEqual([]);
  });

  it('notes an office saved by hand, and only a real change', async () => {
    const c = await posted();
    const save = (pensionOffice: string) =>
      ClientUpdatesService.updateCaseFields(c.id, { pensionOffice }, actor());
    await save('DRV Bund');
    await save('DRV Nord');
    expect(await history(c.id)).toMatchObject([
      { kind: 'staff', office: 'DRV Nord', previousOffice: 'DRV Bund' },
    ]);
  });

  it('writes nothing for the other services', async () => {
    const c = await posted({}, { caseType: 'vbl' });
    await transfer(c.id, 'DRV Nord', '2024-04-10');
    expect(await history(c.id)).toEqual([]);
  });
});

describe('the backfill', () => {
  const statements = readFileSync(
    join(__dirname, '../drizzle/migrations/0158_claim_office_changes.sql'),
    'utf8'
  ).split('--> statement-breakpoint');
  const run = async () => {
    for (const s of statements) await db.execute(sql.raw(s));
  };
  const stored = (ids: string[]) =>
    db
      .select({ c: sql`to_jsonb(${sql.raw('"claims"."claims"')}.*)::text` })
      .from(claimsTable)
      .where(inArray(claimsTable.id, ids))
      .orderBy(claimsTable.id);
  const facts = async (id: string) =>
    (await history(id)).map((h: any) => [
      h.kind,
      h.previousOffice,
      h.office,
      h.effectiveOn,
      h.rebuilt,
    ]);

  it('rebuilds what the logs hold, twice the same, and moves nothing', async () => {
    const known = await posted({ pensionOffice: 'DRV Hessen' });
    const lost = await posted({ pensionOffice: 'DRV Nord' });
    const other = await posted({}, { caseType: 'vbl' });
    const ids = [known.id, lost.id, other.id];
    const log = (claimId: string, over: object, createdAt: string) =>
      db.insert(clientContactLog).values({
        claimId,
        contactDate: '2024-04-10',
        channel: 'phone',
        type: 'transfer',
        outcome: 'Moved',
        createdAt: new Date(createdAt),
        ...over,
      });
    await db.insert(auditLogs).values({
      userId: w.ids.manager,
      action: 'client_updates_case_updated',
      resource: 'claim',
      resourceId: known.id,
      details: { pensionOffice: 'DRV Bund' },
      createdAt: new Date('2024-02-06T10:00:00Z'),
    });
    await log(
      known.id,
      { newOffice: 'DRV Nord', details: { date: '2024-04-01' } },
      '2024-04-10T10:00:00Z'
    );
    await log(
      known.id,
      {
        newOffice: 'DRV Hessen',
        contactDate: '2024-05-10',
        // No such day: the date of the contact counts.
        details: { date: '2024-02-31', previousOffice: 'DRV Nord' },
      },
      '2024-05-10T10:00:00Z'
    );
    await log(lost.id, { newOffice: 'DRV Nord' }, '2024-04-10T10:00:00Z');
    await log(other.id, { newOffice: 'DRV Nord' }, '2024-04-10T10:00:00Z');

    const before = await stored(ids);
    await run();
    const expected = [
      ['staff', null, 'DRV Bund', '2024-02-06', true],
      ['transfer', null, 'DRV Nord', '2024-04-01', true],
      ['transfer', 'DRV Nord', 'DRV Hessen', '2024-05-10', true],
    ];
    expect(await facts(known.id)).toEqual(expected);
    expect(await facts(lost.id)).toEqual([
      ['transfer', null, 'DRV Nord', '2024-04-10', true],
    ]);
    expect(await facts(other.id)).toEqual([]);
    await run();
    expect(await facts(known.id)).toEqual(expected);
    expect(await stored(ids)).toEqual(before);
  });

  it('leaves what the platform recorded itself alone', async () => {
    const c = await posted();
    await ClientUpdatesService.updateCaseFields(
      c.id,
      { pensionOffice: 'DRV Nord' },
      actor()
    );
    await transfer(c.id, 'DRV Hessen', '2024-04-10');
    const before = await history(c.id);
    expect(before).toHaveLength(2);
    await run();
    expect(await history(c.id)).toEqual(before);
  });
});

describe('the figures', () => {
  // Months of their own, so that no claim of another test is in them.
  const M = '2024-08';
  const set = { submissionDate: '2024-08-01' };

  it('is for managers only', async () => {
    for (const path of ['', '/claims?measure=handling&list=all'])
      for (const who of ['case_manager', 'caller', 'client', 'firm'] as const)
        expect(
          (await w.call(who, 'GET', `/admin/office-times${path}`)).status
        ).toBe(403);
  });

  it('refuses an unknown list or month', async () => {
    for (const q of [
      'measure=handling&list=constructor',
      'measure=gaps&list=all',
      'measure=handling&list=all&from=2024-13',
    ])
      expect(
        (await w.call('manager', 'GET', `/admin/office-times/claims?${q}`))
          .status
      ).toBe(400);
  });

  it('counts, and opens exactly the claims it counts', async () => {
    // Bund, decided after 61 days.
    const a = await posted(set);
    await decision(a.id, { decisionDate: '2024-10-01' });
    // Complaint to Bund, then Rheinland took over and decided.
    const b = await posted(set);
    await complaint(b.id, { sentOn: '2024-11-01' });
    await transfer(b.id, 'Deutsche Rentenversicherung Rheinland', '2024-11-20');
    await decision(b.id, { decisionDate: '2024-12-20' });
    // Two complaints, one from before proofs, one withdrawn; still open.
    const c = await posted(set);
    await db.insert(clientContactLog).values([
      {
        claimId: c.id,
        contactDate: '2024-12-01',
        channel: 'written',
        type: 'complaint',
        outcome: 'Sent',
      },
      {
        claimId: c.id,
        contactDate: '2024-10-01',
        channel: 'phone',
        type: 'complaint',
        outcome: 'Said on the phone',
      },
    ]);
    await complaint(c.id, { sentOn: '2025-01-10' });
    await complaint(c.id, { sentOn: '2025-02-10', status: 'withdrawn' });
    // Not confirmed, uploaded by mistake: no decision.
    const d = await posted(set);
    await decision(d.id, { publishedAt: null, source: 'client_upload' });
    await decision(d.id, { publishedAt: null, source: 'upload_rejected' });
    // Left out: other service, payout only, automatic test, not posted.
    await posted(set, { caseType: 'vbl' });
    await posted({ ...set, payoutOnly: true });
    const e2e = await posted(set);
    await db
      .update(users)
      .set({ email: `office-times-${w.tag}@e2e.test` })
      .where(eq(users.id, e2e.userId));
    await w.newCase();

    const f = await figures(M);
    expect(f.overall.handling).toMatchObject({
      total: 4,
      moved: 1,
      medianDays: 101,
      states: { decided: 2, open: 2 },
    });
    expect(f.overall.complaints).toMatchObject({
      total: 2,
      dispatches: 3,
      repeat: 1,
      medianDays: 49,
    });
    expect(f.offices.map((o: any) => [o.name, o.handling.total])).toEqual([
      ['Deutsche Rentenversicherung Bund', 4],
      ['Deutsche Rentenversicherung Rheinland', 1],
    ]);
    const [bund, rheinland] = f.offices;
    expect(bund.complaints).toMatchObject({
      total: 2,
      states: { transferred: 1, open: 1 },
    });
    expect(rheinland).toMatchObject({
      handling: { medianDays: 30 },
      complaints: { total: 0 },
    });
    expect(f.months).toEqual([{ month: M, row: f.overall }]);
    expect(f.gaps).toEqual([{ gap: 'decision_unconfirmed', count: 1 }]);

    const idsOf = async (q: string) =>
      (await listed(M, q)).rows.map((r: any) => r.claimId).sort();
    expect(await idsOf('measure=handling&list=decided')).toEqual(
      [a.id, b.id].sort()
    );
    expect(
      await idsOf('measure=complaints&list=transferred&office=bund')
    ).toEqual([b.id]);
    expect(await idsOf('measure=gaps&list=decision_unconfirmed')).toEqual([
      d.id,
    ]);
    const pages = await Promise.all(
      [1, 2].map((p) =>
        listed(M, `measure=handling&list=all&limit=3&page=${p}`)
      )
    );
    expect(pages.map((p) => [p.total, p.rows.length])).toEqual([
      [4, 3],
      [4, 1],
    ]);
    expect(
      new Set(pages.flatMap((p) => p.rows.map((r: any) => r.claimId))).size
    ).toBe(4);
  });

  it('keeps a claim filed again in the month of its first posting', async () => {
    const c = await posted({ submissionDate: '2025-03-01' });
    const [r] = await db
      .insert(drvRejections)
      .values({ claimId: c.id, state: 'recorded', decisionDate: '2024-11-01' })
      .returning();
    await db.insert(claimFilings).values([
      { claimId: c.id, number: 1, filedOn: '2024-09-02' },
      {
        claimId: c.id,
        number: 2,
        filedOn: '2025-03-01',
        answeredRejections: [r.id],
      },
    ]);
    expect((await figures('2025-03')).overall.handling.total).toBe(0);
    expect((await figures('2024-09')).overall.handling).toMatchObject({
      total: 1,
      medianDays: 60,
    });
  });

  it('answers for a few thousand claims with the same few queries', async () => {
    const seed = await posted({ submissionDate: '2023-05-02' });
    await db.execute(sql`insert into claims.claims
      (user_id, case_type, status, pension_office, submission_date)
      select ${seed.userId}::uuid, 'drv_refund', 'submitted',
        (array['DRV Bund', 'DRV Nord', 'DRV Hessen'])[1 + g % 3],
        date '2023-05-02' + (g % 28)
      from generate_series(1, 4000) g`);
    try {
      await db.execute(sql`insert into claims.client_contact_log
        (claim_id, contact_date, channel, type, outcome)
        select id, date '2023-09-01', 'written', 'complaint', 'Sent'
        from claims.claims where user_id = ${seed.userId}::uuid`);
      const execute = vi.spyOn(db, 'execute');
      const started = Date.now();
      const f = await OfficeTimesService.overview({
        from: '2023-05',
        to: '2023-05',
      });
      const took = Date.now() - started;
      console.log(`4,001 claims: ${took} ms`);
      expect(took).toBeLessThan(10_000);
      expect(execute.mock.calls.length).toBeLessThanOrEqual(6);
      execute.mockRestore();
      expect(f.overall.handling.total).toBe(4001);
      expect(f.overall.complaints.total).toBe(4001);
      expect(f.offices.reduce((n, o) => n + o.handling.total, 0)).toBe(4001);
    } finally {
      await db.delete(claimsTable).where(eq(claimsTable.userId, seed.userId));
    }
  });
});
