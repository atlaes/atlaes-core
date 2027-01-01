/**
 * Pension office figures and DRV performance on the same made-up claims:
 * both parts of the management page count the same claims, in the same state.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
vi.mock('../services/client-updates/emails/send', async (o) => ({
  ...(await o<object>()),
  sendClientUpdateEmail: vi.fn(async () => true),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));
import { db } from '../utils/db';
import { claimFilings } from '../drizzle/schema/claim-filings';
import { claimOfficeChanges } from '../drizzle/schema/claim-office-changes';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import { correctionHolds } from '../drizzle/schema/correction-holds';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { officeComplaints } from '../drizzle/schema/complaints';
import { eligibilityDecisions } from '../drizzle/schema/eligibility-decisions';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { users } from '../drizzle/schema/shared';
import { claimCase } from '../services/client-updates/case-columns';
import { ManagementDashboard } from '../services/management';
import { OfficeTimesService } from '../services/office-times';
import { STATES } from '../services/office-times/measures';
import { letterWorld } from '../test/letters';
import officeTimesAdmin from './office-times-admin';
import managementAdmin from './management-admin';

const w = letterWorld({
  '/api/admin/office-times': officeTimesAdmin,
  '/api/admin/management': managementAdmin,
});
const now = new Date('2026-12-29T14:00:00Z');
const P = { from: '2026-01', to: '2026-12' };
const names = new Map<string, string>();
const ids: Record<string, string> = {};

async function posted(name: string, set: object = {}, claim: object = {}) {
  const c = await w.newCase(claim);
  await db
    .update(claimCase)
    .set({
      submissionDate: '2026-02-01',
      pensionOffice: 'DRV Bund',
      ...set,
    } as any)
    .where(eq(claimCase.id, c.id));
  names.set(c.id, name);
  ids[name] = c.id;
  return c;
}
const decision = (
  claimId: string,
  decisionDate: string | null,
  receivedAt: string,
  over: object = {}
) =>
  db.insert(payoutDecisions).values({
    claimId,
    receivedAt,
    clientReviewBy: receivedAt,
    decisionDate,
    publishedAt: now,
    ...over,
  } as any);
const rejection = async (
  claimId: string,
  decisionDate: string | null,
  on: string
) =>
  (
    await db
      .insert(drvRejections)
      .values({
        claimId,
        state: 'recorded',
        decisionDate,
        createdAt: new Date(`${on}T10:00:00Z`),
      } as any)
      .returning()
  )[0];
const filings = (
  claimId: string,
  first: string,
  second: string,
  answered: string[] = []
) =>
  db.insert(claimFilings).values([
    { claimId, number: 1, filedOn: first },
    { claimId, number: 2, filedOn: second, answeredRejections: answered },
  ] as any);

beforeAll(async () => {
  await w.start();
  let c = await posted('plain decided');
  await decision(c.id, '2026-04-02', '2026-04-05');
  await posted('plain open');
  c = await posted('rejected, filed again, awarded', {
    submissionDate: '2026-05-01',
  });
  const r = await rejection(c.id, '2026-04-01', '2026-04-03');
  await filings(c.id, '2026-02-01', '2026-05-01', [r.id]);
  await decision(c.id, '2026-09-01', '2026-09-03');
  c = await posted('filed again, no first decision on file', {
    submissionDate: '2026-05-01',
  });
  await filings(c.id, '2026-02-01', '2026-05-01');
  await decision(c.id, '2026-09-01', '2026-09-03');
  c = await posted('filed again, no decision at all', {
    submissionDate: '2026-05-01',
  });
  await filings(c.id, '2026-02-01', '2026-05-01');
  c = await posted('rejected, objection won');
  await rejection(c.id, '2026-04-01', '2026-04-03');
  await decision(c.id, '2026-09-01', '2026-09-03');
  c = await posted('withdrawn');
  await db.insert(contractWithdrawals).values({
    claimId: c.id,
    userId: c.userId,
    policyVersion: 'test',
    declarationText: 'test',
  });
  await posted('completed, no letter', {}, { status: 'completed' });
  c = await posted(
    'closed: office rejected, no letter',
    {},
    { status: 'rejected' }
  );
  await db.insert(eligibilityDecisions).values({
    claimId: c.id,
    kind: 'closed_office_rejection',
    reason: 'x',
  } as any);
  c = await posted('closed: not eligible', {}, { status: 'rejected' });
  await db
    .insert(eligibilityDecisions)
    .values({ claimId: c.id, kind: 'closed_ineligible', reason: 'x' } as any);
  c = await posted('decision before posting');
  await decision(c.id, '2026-01-15', '2026-04-05');
  c = await posted('decision in the future');
  await decision(c.id, '2027-04-15', '2026-04-05');
  c = await posted('undated letter, later a dated one');
  await rejection(c.id, null, '2026-04-03');
  await decision(c.id, '2026-09-01', '2026-09-03');
  c = await posted('impossible date, later a good one');
  await decision(c.id, '2026-01-15', '2026-04-05');
  await decision(c.id, '2026-09-01', '2026-09-03');
  await posted('no office', { pensionOffice: null });
  c = await posted('transferred, open', { pensionOffice: 'DRV Nord' });
  await db.insert(claimOfficeChanges).values({
    claimId: c.id,
    kind: 'transfer',
    office: 'DRV Nord',
    previousOffice: 'DRV Bund',
    effectiveOn: '2026-06-01',
    datedBy: 'letter',
  });
  c = await posted('transferred, decided', { pensionOffice: 'DRV Nord' });
  await db.insert(claimOfficeChanges).values({
    claimId: c.id,
    kind: 'transfer',
    office: 'DRV Nord',
    previousOffice: 'DRV Bund',
    effectiveOn: '2026-06-01',
    datedBy: 'letter',
  });
  await decision(c.id, '2026-07-01', '2026-07-03');
  c = await posted('single office', { pensionOffice: 'DRV Saarland' });
  await decision(c.id, '2026-02-01', '2026-02-05');
  await posted('money in, no letter', { fundsReceivedAt: now });
  c = await posted('money recorded, funds flag missing');
  await db.insert(payoutReleases).values({
    claimId: c.id,
    amountReceivedEur: '100.00',
    valueDate: '2026-06-01',
    feeEur: '10.00',
    lawFirmFeeEur: '0.00',
    atlaesShareEur: '10.00',
    clientAmountEur: '90.00',
  } as any);
  await posted('posted tomorrow', { submissionDate: '2026-12-30' });
  await posted('deleted', {}, { status: 'deleted' });
  await posted(
    'Berlin month edge',
    { submissionDate: null },
    { lawFirmSubmittedAt: new Date('2026-03-31T22:30:00Z') }
  );
  await posted(
    'Berlin year edge',
    { submissionDate: null },
    { lawFirmSubmittedAt: new Date('2025-12-31T23:30:00Z') }
  );
  c = await posted('undated Bescheid, later a dated one');
  await decision(c.id, null, '2026-04-05');
  await decision(c.id, '2026-09-01', '2026-09-03');
  c = await posted('firm answered: not posted');
  await db.insert(correctionHolds).values({
    claimId: c.id,
    reason: 'x',
    filingState: 'downloaded',
    firmAnswer: 'not_posted',
  });
  await posted('draft', {}, { status: 'draft' });
  c = await posted('complaint, undated letter, later a dated one');
  await db.insert(officeComplaints).values({
    claimId: c.id,
    decision: 'file',
    status: 'sent',
    reason: 'No answer',
    office: 'DRV Bund',
    sentOn: '2026-03-15',
  });
  await decision(c.id, null, '2026-04-05');
  await decision(c.id, '2026-09-01', '2026-09-03');
  c = await posted('test account');
  await db
    .update(users)
    .set({ email: `y11-${w.tag}@E2E.test` })
    .where(eq(users.id, c.userId));
});
afterAll(() => w.stop());

const y11 = async () => {
  const out = new Map<string, string>();
  for (const s of STATES) {
    const l = await OfficeTimesService.list(
      P,
      { measure: 'handling', list: s, office: null, page: 1, limit: 100 },
      now
    );
    for (const r of l.rows) {
      expect(out.has(names.get(r.claimId)!)).toBe(false);
      out.set(
        names.get(r.claimId)!,
        `${s}${r.days === null ? '' : ` ${r.days}d`}`
      );
    }
  }
  return out;
};
const y12 = async () => {
  const out = new Map<string, string>();
  for (const m of [
    'drv_decided',
    'drv_open',
    'drv_undated',
    'drv_withdrawn',
    'drv_closed',
  ] as const) {
    for (let page = 1; ; page++) {
      const l = await ManagementDashboard.records(
        m,
        { service: 'gpr', month: '2026-12', page },
        now
      );
      for (const r of l.rows) {
        const d =
          r.until && r.date
            ? (Date.parse(r.until) - Date.parse(r.date)) / 864e5
            : null;
        out.set(
          names.get(r.claimId)!,
          m.slice(4) + (m === 'drv_decided' ? ` ${d}d` : '')
        );
      }
      if (l.page * l.limit >= l.total) break;
    }
  }
  return out;
};

describe('pension offices beside DRV performance', () => {
  it('counts the same claims in the same state as DRV performance', async () => {
    const [a, b] = [await y11(), await y12()];
    const same: Record<string, string> = {
      missing_date: 'undated',
      inconsistent_date: 'undated',
    };
    expect(
      Object.fromEntries([...a].map(([k, v]) => [k, same[v] ?? v]))
    ).toEqual(
      Object.fromEntries(
        [...b].map(([k, v]) => [
          k,
          v === 'withdrawn' || v === 'closed' ? 'ended' : v,
        ])
      )
    );
    const f = (await OfficeTimesService.overview(P, now)).overall.handling;
    const d: any = await ManagementDashboard.section(
      'drv',
      { service: 'gpr', month: '2026-12' },
      now
    );
    expect(f.total).toBe(d.counts.drv_posted);
    expect(f.medianDays).toBe(d.medianDays);
    expect(
      f.windows.map((x) => [x.days, x.within, x.mature, x.pending])
    ).toEqual(d.windows.map((x: any) => [x.days, x.within, x.of, x.pending]));
  });

  it.each([
    ['firm answered: not posted', undefined],
    ['undated letter, later a dated one', 'missing_date'],
    ['undated Bescheid, later a dated one', 'missing_date'],
    ['impossible date, later a good one', 'inconsistent_date'],
    ['closed: office rejected, no letter', 'missing_date'],
    ['completed, no letter', 'missing_date'],
    ['closed: not eligible', 'ended'],
    ['withdrawn', 'ended'],
    ['deleted', undefined],
    ['draft', undefined],
    ['posted tomorrow', undefined],
    ['money recorded, funds flag missing', 'missing_date'],
    ['filed again, no decision at all', 'open'],
    ['filed again, no first decision on file', 'decided 212d'],
    ['rejected, filed again, awarded', 'decided 59d'],
  ])('%s: %s', async (name, state) => {
    expect((await y11()).get(name)).toBe(state);
  });

  it('gives a complaint no date of a later letter either', async () => {
    const l = await OfficeTimesService.list(
      P,
      { measure: 'complaints', list: 'all', office: null, page: 1, limit: 100 },
      now
    );
    expect(l.rows).toMatchObject([
      {
        claimId: ids['complaint, undated letter, later a dated one'],
        state: 'missing_date',
        days: null,
      },
    ]);
  });

  it('every line adds up and every count opens its claims', async () => {
    const f = await OfficeTimesService.overview(P, now);
    for (const o of [f.overall, ...f.offices]) {
      const s = o.handling.states;
      expect(Object.values(s).reduce((x, y) => x + y, 0)).toBe(
        o.handling.total
      );
      if (o.key !== null) expect(o.handling.moved).toBe(s.transferred);
      for (const win of o.handling.windows) {
        expect(win.mature + win.pending).toBe(s.decided + s.open);
        for (const [k, n] of [
          ['within', win.within],
          ['mature', win.mature],
          ['undated', win.undated],
        ] as const)
          expect(
            (
              await OfficeTimesService.list(
                P,
                {
                  measure: 'handling',
                  list: `${k}_${win.days}`,
                  office: o.key,
                  page: 1,
                  limit: 100,
                },
                now
              )
            ).total
          ).toBe(n);
      }
    }
  });

  it('leaves test accounts out and puts Berlin edges in the right month', async () => {
    const a = await y11();
    expect(a.has('test account')).toBe(false);
    const total = async (m: string) =>
      (await OfficeTimesService.overview({ from: m, to: m }, now)).overall
        .handling.total;
    expect(await total('2026-03')).toBe(0);
    expect(await total('2026-04')).toBe(1);
    expect(await total('2026-01')).toBe(1);
    expect(await total('2025-12')).toBe(0);
  });

  it('gives the same refusal as the management route; figures hold no client data', async () => {
    for (const who of ['case_manager', 'caller', 'client', 'firm'] as const) {
      const a = await w.call(who, 'GET', '/admin/office-times');
      const b = await w.call(
        who,
        'GET',
        '/admin/office-times/claims?measure=handling&list=all'
      );
      const c = await w.call(who, 'GET', '/admin/management/drv');
      expect([a.status, b.status]).toEqual([c.status, c.status]);
    }
    const ok = await w.call('manager', 'GET', '/admin/office-times');
    const text = JSON.stringify(ok.body);
    for (const id of Object.values(ids)) expect(text).not.toContain(id);
    expect(text).not.toContain('Mei');
    const list = await w.call(
      'manager',
      'GET',
      '/admin/office-times/claims?measure=handling&list=all&limit=1'
    );
    expect(Object.keys(list.body.rows[0])).not.toContain('email');
  });

  it('speed: 3,000 mixed claims, both parts', async () => {
    await db.execute(sql`insert into claims.claims (user_id, case_type, status, pension_office, submission_date)
      select ${w.ids.client}::uuid, 'drv_refund', 'submitted', (array['DRV Bund','DRV Nord','DRV Hessen'])[1 + g % 3],
        date '2026-01-01' + (g % 330) from generate_series(1, 3000) g`);
    await db.execute(sql`insert into claims.payout_decisions (claim_id, received_at, client_review_by, decision_date, published_at)
      select id, submission_date + 100, submission_date + 120, submission_date + 95, now() from claims.claims
      where user_id = ${w.ids.client}::uuid`);
    await db.execute(sql`insert into claims.claim_office_changes (claim_id, kind, office, previous_office, effective_on, dated_by)
      select id, 'transfer', 'DRV Hessen', pension_office, submission_date + 30, 'letter' from claims.claims
      where user_id = ${w.ids.client}::uuid`);
    let t = Date.now();
    await OfficeTimesService.overview(P, now);
    expect(Date.now() - t).toBeLessThan(10_000);
    t = Date.now();
    await OfficeTimesService.list(
      P,
      { measure: 'handling', list: 'all', office: null, page: 1, limit: 25 },
      now
    );
    expect(Date.now() - t).toBeLessThan(10_000);
    await db.delete(claimsTable).where(eq(claimsTable.userId, w.ids.client));
  });
});
