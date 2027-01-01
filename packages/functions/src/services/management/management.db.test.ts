/**
 * The management figures against PostgreSQL, with made-up claims.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import {
  claimWorkflowStates,
  claimsTable,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import { correctionHolds } from '../../drizzle/schema/correction-holds';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { eligibilityDecisions } from '../../drizzle/schema/eligibility-decisions';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import managementAdmin from '../../routes/management-admin';
import { claimCase } from '../client-updates/case-columns';
import { LawFirmService } from '../law-firm';
import { LawFirmMonitorService } from '../law-firm-monitor';
import { clearOpsSettingsCache } from '../ops-settings';
import { ManagementDashboard, PAGE_SIZE, type Scope } from './index';
import { SECTION_METRICS, sectionOf, type Metric } from './rules';

const app = new Hono();
app.route('/api/admin/management', managementAdmin);
const tag = `mg${Math.random().toString(36).slice(2, 8)}`;
// 29 December 2026, 15:00 in Berlin.
const now = new Date('2026-12-29T14:00:00Z');
const at = (day: string, time = '10:00') => new Date(`${day}T${time}:00Z`);
const DEC: Scope = { service: 'gpr', month: '2026-12' };
const NOV: Scope = { service: 'gpr', month: '2026-11' };

const ids: Record<string, string> = {};
const made: Record<string, string> = {};
let firmId = '';

type Extra = Partial<typeof claimsTable.$inferInsert>;

/** A claim under a name, which is also its first name. */
async function claim(
  name: string,
  extra: Extra = {},
  more: Partial<typeof claimCase.$inferInsert> = {}
) {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: name,
      lastName: tag,
      reviewStatus: 'pending',
      lawFirmId: firmId,
      ...extra,
    })
    .returning();
  if (Object.keys(more).length)
    await db.update(claimCase).set(more).where(eq(claimCase.id, row.id));
  made[name] = row.id;
  return row.id as string;
}

const posted = (day: string): Extra => ({
  status: 'processing',
  reviewStatus: 'approved',
  lawFirmReleasedAt: at('2025-06-01'),
  lawFirmSubmittedAt: at(day),
  lawFirmCaseState: 'submitted',
});

const ordered = (name: string, placedAt: Date) =>
  db
    .insert(refundOrders)
    .values({ claimId: made[name], userId: ids.client, placedAt });

const status = (name: string, state: string, from: string, createdAt: Date) =>
  db.insert(claimWorkflowStates).values({
    claimId: made[name],
    state,
    previousState: from,
    triggeredBy: 'admin',
    createdAt,
  });

async function payout(name: string, over: object = {}, lines: object[] = []) {
  const claimId = await claim(name, posted('2025-07-01'));
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId,
      amountReceivedEur: '5000.10',
      valueDate: '2026-12-10',
      feeEur: '500.00',
      lawFirmFeeEur: '100.00',
      atlaesShareEur: '400.00',
      clientAmountEur: '4500.10',
      status: 'signed',
      signedAt: at('2026-12-15'),
      matchedAt: at('2026-12-11'),
      route: 'A',
      ...over,
    } as typeof payoutReleases.$inferInsert)
    .returning();
  if (lines.length)
    await db.insert(payoutLines).values(
      lines.map((l, i) => ({
        claimId,
        payoutReleaseId: r.id,
        kind: 'client',
        part: i + 1,
        route: 'A',
        recipient: 'Specimen',
        amount: '4500.10',
        account: 'TEST',
        transferMethod: 'SEPA',
        reference: 'Test',
        ...l,
      }))
    );
  return r.id as string;
}

const decision = (name: string, over: object) =>
  db.insert(payoutDecisions).values({
    claimId: made[name],
    receivedAt: '2026-12-01',
    clientReviewBy: '2026-12-20',
    publishedAt: at('2026-12-02'),
    ...over,
  });

/** Every page of a list; only the rows of this file. */
async function rows(metric: Metric, scope: Scope & { bucket?: any } = DEC) {
  const out = [];
  let total = 0;
  for (let page = 1; ; page++) {
    const r = await ManagementDashboard.records(
      metric,
      { ...scope, page },
      now
    );
    total = r.total;
    out.push(...r.rows);
    if (page * r.limit >= r.total) break;
  }
  expect(out).toHaveLength(total);
  return out.filter((r) => r.client.endsWith(` ${tag}`));
}
const names = async (metric: Metric, scope?: Scope & { bucket?: any }) =>
  (await rows(metric, scope)).map((r) => r.client.split(' ')[0]).sort();

beforeAll(async () => {
  for (const name of ['client', 'manager', 'case_manager', 'caller']) {
    const [u] = await db
      .insert(users)
      .values({
        email: `${tag}-${name}@example.com`,
        emailVerified: true,
        authProvider: 'magic_link',
        role: name === 'client' ? 'user' : 'admin',
      })
      .returning();
    ids[name] = u.id;
    if (name !== 'client')
      await db
        .insert(staffRoles)
        .values({ userId: u.id, role: name } as typeof staffRoles.$inferInsert);
  }
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Kanzlei ${tag}`, slug: tag } as any)
    .returning();
  firmId = firm.id;
  vi.spyOn(LawFirmService, 'getDefaultFirm').mockResolvedValue(firm);
}, 60_000);

afterAll(async () => {
  vi.restoreAllMocks();
  const claims = Object.values(made);
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, claims));
  await db
    .delete(payoutDecisions)
    .where(inArray(payoutDecisions.claimId, claims));
  await db.delete(claimsTable).where(eq(claimsTable.userId, ids.client));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, Object.values(ids)));
});

describe('the month', () => {
  beforeAll(async () => {
    // Midnight in Berlin decides, not in UTC.
    await claim('OrderDec');
    await ordered('OrderDec', at('2026-11-30', '23:30'));
    await claim('OrderNov');
    await ordered('OrderNov', at('2026-11-30', '22:30'));
    await claim('OrderJan', { submittedAt: at('2026-12-10') });
    await ordered('OrderJan', at('2026-12-31', '23:30'));
    await claim('OrderPayoutOnly', { payoutOnly: true });
    await ordered('OrderPayoutOnly', at('2026-12-03'));
    await claim('OrderBav', {
      caseType: 'bav_cashout',
      submittedAt: at('2026-12-05'),
      lawFirmReleasedAt: at('2026-12-06'),
    });

    await claim('Handed', { lawFirmReleasedAt: at('2026-12-08') });
    await claim('HandedNov', {
      lawFirmReleasedAt: at('2026-11-08'),
      lawFirmSubmittedAt: at('2026-12-01'),
    });

    const done: Extra = { status: 'completed' };
    await claim('DoneOnce', done);
    await status('DoneOnce', 'completed', 'processing', at('2026-12-04'));
    // Opened again and closed again: still one completion, in November.
    await claim('DoneTwice', done);
    await status('DoneTwice', 'completed', 'processing', at('2026-11-04'));
    await status('DoneTwice', 'processing', 'completed', at('2026-12-01'));
    await status('DoneTwice', 'completed', 'processing', at('2026-12-02'));
    // A note on a completed claim is no completion.
    await claim('DoneUndated', done);
    await status('DoneUndated', 'completed', 'completed', at('2026-12-02'));
    await claim('Reopened', { status: 'processing' });
    await status('Reopened', 'completed', 'processing', at('2026-12-02'));
  });

  it('counts orders on the day of the order in Berlin', async () => {
    expect(await names('orders')).toEqual(['OrderDec']);
    expect(await names('orders', NOV)).toEqual(['OrderNov']);
    expect(
      await names('orders', { ...DEC, service: 'company_pension' })
    ).toEqual(['OrderBav']);
  });

  it('counts releases as the law firm section does', async () => {
    expect(await names('releases')).toEqual(['Handed']);
    expect(await names('releases', NOV)).toEqual(['HandedNov']);
    const { counts } = await ManagementDashboard.section('month', NOV, now);
    const firm = (await LawFirmMonitorService.overview(now, '2026-11'))!;
    expect(counts!.releases).toBe(firm.counts.released);
    // Posted later, but one of those handed over in November.
    expect(firm.counts.submitted).toBe(1);
    expect(
      await names('releases', { ...DEC, service: 'company_pension' })
    ).toEqual(['OrderBav']);
  });

  it('counts a completion once, at its first date', async () => {
    expect(await names('completed')).toEqual(['DoneOnce']);
    expect(await names('completed', NOV)).toEqual(['DoneTwice']);
    expect(await names('completed_undated')).toEqual(['DoneUndated']);
  });
});

it('a release counts while it stands, in the month it was made', async () => {
  await claim('TakenBack', { lawFirmReleasedAt: at('2026-11-10') });
  expect(await names('releases', NOV)).toContain('TakenBack');
  const release = (lawFirmReleasedAt: Date | null) =>
    db
      .update(claimsTable)
      .set({ lawFirmReleasedAt })
      .where(eq(claimsTable.id, made.TakenBack));
  await release(null);
  expect(await names('releases', NOV)).not.toContain('TakenBack');
  await release(at('2026-12-20'));
  expect(await names('releases', NOV)).not.toContain('TakenBack');
  expect(await names('releases')).toContain('TakenBack');
  await release(null);
});

describe('open cases now', () => {
  beforeAll(async () => {
    await claim('Draft', { status: 'draft' });
    await claim('Check');
    await claim('Asked', { reviewStatus: 'changes_requested' });
    for (const [name, fileFrom] of [
      ['Early1', '2027-01-01'],
      ['Early2', '2027-02-01'],
      ['Early3', '2027-03-31'],
      ['Early4', '2027-04-01'],
      ['Early6', '2027-06-30'],
      ['Early7', '2027-07-01'],
    ])
      await claim(name, { fileFrom });
    await claim('SixMonths', posted('2026-06-29'));
    await claim('AlmostSix', posted('2026-06-30'));
    await claim('Refused', posted('2026-01-10'));
    await db.insert(drvRejections).values({
      claimId: made.Refused,
      state: 'recorded',
      nextAction: 'refer',
      decisionDate: '2026-12-01',
      recordedAt: at('2026-12-03'),
    });
    await claim('Again', posted('2026-01-10'));
    await db.insert(drvRejections).values({
      claimId: made.Again,
      state: 'recorded',
      nextAction: 'schedule_resubmission',
      disposition: 'no_objection',
      resubmitFrom: '2027-02-15',
      decisionDate: '2026-12-01',
      recordedAt: at('2026-12-03'),
    });
  });

  it('puts each claim in one figure', async () => {
    expect(await names('open_intake')).toEqual(['Draft']);
    expect(await names('open_client')).toEqual(['Asked']);
    expect(await names('open_atlaes')).toContain('Check');
    expect(await names('open_firm')).toEqual(['Handed']);
    expect(await names('open_office')).toEqual(
      expect.arrayContaining(['AlmostSix', 'Refused', 'SixMonths'])
    );
    // Reopened, posted cases of other tests are apart.
    expect(await names('open_office_6m')).toEqual(['SixMonths']);
    const all = await Promise.all(
      SECTION_METRICS.open
        .filter((m) => m !== 'open_office_6m')
        .map((m) => names(m))
    );
    const flat = all.flat();
    expect(new Set(flat).size).toBe(flat.length);
  });

  it('future eligibility: the months add up to the figure', async () => {
    const open = (await ManagementDashboard.section('open', DEC, now)) as any;
    expect(open.buckets.reduce((n: number, b: any) => n + b.count, 0)).toBe(
      open.counts.open_eligibility
    );
    expect(await names('open_eligibility')).toHaveLength(7);
    const of = (bucket: string) =>
      names('open_eligibility', { ...DEC, bucket });
    expect(await of('m1')).toEqual(['Early1']);
    // The checked date of the second application.
    expect(await of('m2')).toEqual(['Again', 'Early2']);
    expect(await of('m3')).toEqual(['Early3']);
    expect(await of('m4')).toEqual(['Early4', 'Early6']);
    expect(await of('later')).toEqual(['Early7']);
    for (const b of open.buckets)
      expect(
        await ManagementDashboard.records(
          'open_eligibility',
          { ...DEC, bucket: b.key },
          now
        )
      ).toMatchObject({
        total: b.count,
        bucket: { key: b.key, from: b.from, to: b.to },
      });
  });

  it('is the same whatever the month', async () => {
    const [a, b] = (await Promise.all(
      [DEC, NOV].map((s) => ManagementDashboard.section('open', s, now))
    )) as any[];
    expect(a.counts).toEqual(b.counts);
    expect(a.observedAt).toBe(now.toISOString());
  });
});

describe('decisions and payments', () => {
  beforeAll(async () => {
    const unsigned = { status: 'open', signedAt: null };
    await payout('FundsOnly', { ...unsigned, matchedAt: null });
    await claim('DecisionOnly', posted('2025-07-01'));
    await decision('DecisionOnly', { refundAmountEur: '1234.56' });
    await payout('Ze', unsigned);
    // Two parts, one of them sent.
    await payout('Parts', {}, [
      { amount: '4000.00', status: 'paid', paidOn: '2026-12-16' },
      { amount: '500.10' },
    ]);
    // SummitFX has the euros and has not paid out.
    await payout('Fx', { route: 'B' }, [
      { status: 'paid', paidOn: '2026-12-16' },
    ]);
    await payout('PaidNov', { valueDate: '2026-11-30' }, [
      { status: 'paid', paidOn: '2026-12-16' },
    ]);
    const held = await payout('Held', { heldAt: at('2026-12-16') });
    await db.insert(payoutReleaseHolds).values({
      claimId: made.Held,
      releaseId: held,
      kind: 'bank_change',
      reason: 'Account to check',
    });
    // 4,000 of 4,500.10 went out before the stop.
    const part = await payout('HeldPart', { heldAt: at('2026-12-17') }, [
      { amount: '4000.00', status: 'paid', paidOn: '2026-12-16' },
      { amount: '500.10' },
    ]);
    await db.insert(payoutReleaseHolds).values({
      claimId: made.HeldPart,
      releaseId: part,
      kind: 'bank_change',
      reason: 'Account to check',
    });
    const back = await payout('Back', { heldAt: at('2026-12-16') });
    await db.insert(payoutReleaseHolds).values({
      claimId: made.Back,
      releaseId: back,
      kind: 'returned_payment',
      reason: 'Account closed',
    });
    await db.insert(payoutReturns).values({
      claimId: made.Back,
      releaseId: back,
      leg: 'line',
      instructionVersion: 1,
      sentEur: '4500.10',
      source: 'staff',
      reason: 'Account closed',
    });
    await payout('Cancelled', { status: 'cancelled' });
  });

  it('finds each case in its place', async () => {
    expect(await names('funds_only')).toEqual(['FundsOnly']);
    expect(await names('decision_only')).toEqual(['DecisionOnly']);
    expect(await names('awaiting_ze')).toEqual(['Ze']);
    expect(await names('awaiting_transfer')).toEqual(['Fx', 'Parts']);
    expect(await names('payout_on_hold')).toEqual(['Held', 'HeldPart']);
    expect(await names('investigations')).toEqual(['Back']);
  });

  it('knows the amounts to the cent', async () => {
    const [d] = await rows('decision_only');
    expect(d.amountCents).toBe(123456);
    const amounts = async (metric: Metric) =>
      Object.fromEntries(
        (await rows(metric)).map((r) => [
          r.client.split(' ')[0],
          [r.amountCents, r.stage],
        ])
      );
    // Only what the firm still has to send, on hold or not; the money at
    // SummitFX left.
    expect(await amounts('outstanding')).toEqual({
      Parts: [50010, 'Sent in part'],
      Held: [450010, 'On hold · Not sent'],
      HeldPart: [50010, 'On hold · Sent in part'],
      Back: [450010, 'Under investigation · Not sent'],
    });
    expect(await amounts('payout_on_hold')).toEqual({
      Held: [450010, 'Account to check'],
      HeldPart: [50010, 'Account to check'],
    });
    expect(await amounts('awaiting_transfer')).toEqual({
      Parts: [50010, 'Sent in part'],
      Fx: [450010, 'With SummitFX, not sent yet'],
    });
  });

  it('counts a credit once in the month of its value date', async () => {
    expect(await names('matched_in_month')).toEqual([
      'Back',
      'Fx',
      'Held',
      'HeldPart',
      'Parts',
      'Ze',
    ]);
    for (const r of await rows('matched_in_month'))
      expect(r.amountCents).toBe(500010);
    expect(await names('matched_in_month', NOV)).toEqual(['PaidNov']);
    // The rest is as of now, whatever the month.
    expect(await names('awaiting_ze', NOV)).toEqual(['Ze']);
  });

  it('has none for another service', async () => {
    const scope: Scope = { ...DEC, service: 'company_pension' };
    expect(await ManagementDashboard.section('payments', scope, now)).toEqual({
      section: 'payments',
      ...scope,
      observedAt: now.toISOString(),
      available: false,
    });
    expect(await names('awaiting_ze', scope)).toEqual([]);
  });
});

describe('DRV performance', () => {
  beforeAll(async () => {
    await claim('Fast', posted('2026-03-01'));
    await decision('Fast', { decisionDate: '2026-04-10' });
    await claim('NoDate', posted('2026-03-01'), {
      decisionReceivedAt: at('2026-05-01'),
    });
    await claim('Left', posted('2026-03-01'));
    await db.insert(contractWithdrawals).values({
      claimId: made.Left,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'test',
    });
    // Rejected, filed again in October: the time to the first Bescheid.
    await claim('Refiled', posted('2026-02-01'), {
      submissionDate: '2026-10-01',
    });
    await db.insert(claimFilings).values([
      { claimId: made.Refiled, number: 1, filedOn: '2026-02-01' },
      { claimId: made.Refiled, number: 2, filedOn: '2026-10-01' },
    ]);
    await db.insert(drvRejections).values({
      claimId: made.Refiled,
      state: 'recorded',
      nextAction: 'schedule_resubmission',
      decisionDate: '2026-09-01',
    });
    // The first decision without a date, a further one with it.
    await claim('LaterDate', posted('2026-02-01'));
    await decision('LaterDate', { receivedAt: '2026-04-01' });
    await decision('LaterDate', {
      receivedAt: '2026-11-25',
      decisionDate: '2026-11-20',
    });
    // Ended without a letter: by the client, by ATLAES, by the office.
    const ended = { ...posted('2026-03-01'), status: 'rejected' };
    await claim('Stopped', ended, { clientUpdateStopReason: 'client_stopped' });
    await claim('Ineligible', ended);
    await claim('Refusal', ended);
    await db.insert(eligibilityDecisions).values([
      { claimId: made.Ineligible, kind: 'closed_ineligible', reason: 'x' },
      { claimId: made.Refusal, kind: 'closed_office_rejection', reason: 'x' },
    ]);
    await claim('Unread', posted('2026-12-01'));
    await decision('Unread', {
      decisionDate: '2026-12-10',
      publishedAt: null,
      source: 'client_upload',
    });
  });

  it('separates decided, open, undated and withdrawn', async () => {
    const decided = await rows('drv_decided');
    const of = (n: string) => decided.find((r) => r.client.startsWith(n));
    expect(of('Fast')).toMatchObject({
      date: '2026-03-01',
      until: '2026-04-10',
    });
    expect(of('Refiled')).toMatchObject({
      date: '2026-02-01',
      until: '2026-09-01',
    });
    expect(of('LaterDate')).toBeUndefined();
    expect(await names('drv_undated')).toEqual([
      'LaterDate',
      'NoDate',
      'Refusal',
    ]);
    expect(await names('drv_withdrawn')).toEqual(['Left', 'Stopped']);
    expect(await names('drv_closed')).toEqual(['Ineligible']);
    expect(await names('drv_open')).toContain('Unread');
  });

  it('counts a window from the applications that are old enough', async () => {
    expect(await names('drv_90')).toEqual(['Fast']);
    const base = await names('drv_90_base');
    expect(base).toEqual(expect.arrayContaining(['Fast', 'Refiled']));
    for (const out of ['Unread', 'NoDate', 'Left'])
      expect(base).not.toContain(out);
  });
});

describe('a posting that only staff recorded', () => {
  const firm = async (list: 'submitted' | 'awaiting' | 'overdue', any = true) =>
    (await LawFirmMonitorService.records(list, now, '2026-12', any)).cases.map(
      (c) => c.claimant.split(' ')[0]
    );
  beforeAll(async () => {
    const released = {
      reviewStatus: 'approved',
      lawFirmReleasedAt: at('2026-12-01'),
      lawFirmDownloadedAt: at('2026-12-02'),
    };
    await claim('ByStaff', released, { submissionDate: '2026-12-05' });
    // Held, and the firm says it did not post: the firm knows.
    for (const [name, firmAnswer] of [
      ['FirmDenies', 'not_posted'],
      ['FirmConfirms', 'posted'],
    ] as const) {
      await claim(
        name,
        { ...released, lawFirmStoppedAt: at('2026-12-06') },
        name === 'FirmDenies' ? { submissionDate: '2026-12-05' } : {}
      );
      await db.insert(correctionHolds).values({
        claimId: made[name],
        reason: 'Name is wrong',
        filingState: 'downloaded',
        firmAnswer,
      });
    }
  });

  it('is one answer on the page', async () => {
    const office = await names('open_office');
    const submitted = await firm('submitted');
    const awaiting = await firm('awaiting');
    for (const name of ['ByStaff', 'FirmConfirms']) {
      expect(office, name).toContain(name);
      expect(submitted, name).toContain(name);
      expect(awaiting, name).not.toContain(name);
    }
    expect(office).not.toContain('FirmDenies');
    expect(await names('open_atlaes')).toContain('FirmDenies');
    expect(submitted).not.toContain('FirmDenies');
    expect(awaiting).toContain('FirmDenies');
    const drv = await names('drv_posted');
    expect(drv).toContain('ByStaff');
    expect(drv).not.toContain('FirmDenies');
  });

  it('leaves the report outside the dashboard as it was', async () => {
    expect(await firm('submitted', false)).not.toContain('ByStaff');
    expect(await firm('overdue', false)).toContain('ByStaff');
    expect(await firm('overdue')).not.toContain('ByStaff');
  });
});

it('every figure is the number of rows it opens', async () => {
  for (const service of ['gpr', 'company_pension'] as const)
    for (const section of ['month', 'open', 'payments', 'drv'] as const) {
      const scope = { ...DEC, service };
      const d = (await ManagementDashboard.section(section, scope, now)) as any;
      if (!d.available) continue;
      for (const metric of SECTION_METRICS[section]) {
        const r = await ManagementDashboard.records(metric, scope, now);
        expect(r.total, metric).toBe(d.counts[metric]);
        if (d.amounts) expect(r.totalCents, metric).toBe(d.amounts[metric]);
      }
    }
}, 60_000);

describe('the route', () => {
  const call = (who: string, path: string) =>
    app.request(`/api/admin/management${path}`, {
      headers: {
        Authorization: `Bearer ${
          AuthService.generateTokens({
            userId: ids[who],
            email: `${tag}-${who}@example.com`,
            emailVerified: true,
            role: who === 'client' ? 'user' : 'admin',
          }).accessToken
        }`,
      },
    });

  it('is for managers only, the lists as well', async () => {
    for (const path of [
      '/month',
      '/open',
      '/payments',
      '/drv',
      '/records/orders',
    ]) {
      expect((await call('manager', path)).status, path).toBe(200);
      for (const who of ['case_manager', 'caller', 'client'])
        expect((await call(who, path)).status, `${who} ${path}`).toBe(403);
    }
    expect((await app.request('/api/admin/management/month')).status).toBe(401);
  });

  it('refuses what it does not know', async () => {
    expect((await call('manager', '/other')).status).toBe(404);
    expect((await call('manager', '/records/other')).status).toBe(404);
    for (const q of ['month=2099-01', 'month=x', 'service=x', 'page=0'])
      expect((await call('manager', `/records/orders?${q}`)).status, q).toBe(
        400
      );
  });

  it('starts with the pension refund and this month', async () => {
    const r = await (await call('manager', '/month')).json();
    expect(r).toMatchObject({
      success: true,
      service: 'gpr',
      section: 'month',
    });
    expect(Date.now() - Date.parse(r.observedAt)).toBeLessThan(60_000);
  });
});

describe('a few thousand claims', () => {
  it('takes the same number of queries, page after page', async () => {
    const queries = async (metric: Metric) => {
      clearOpsSettingsCache();
      const spy = vi.spyOn((db as any).session.client, 'unsafe');
      try {
        await ManagementDashboard.section(sectionOf(metric)!, DEC, now);
        await ManagementDashboard.records(metric, DEC, now);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const all: Metric[] = ['orders', 'open_office', 'outstanding', 'drv_open'];
    const few: number[] = [];
    for (const m of all) few.push(await queries(m));

    for (let i = 0; i < 6; i++) {
      const bulk: { id: string }[] = await db
        .insert(claimsTable)
        .values(
          Array.from({ length: 500 }, () => ({
            ...posted('2026-08-01'),
            lawFirmReleasedAt: at('2026-12-09'),
            lawFirmId: firmId,
            userId: ids.client,
            caseType: 'drv_refund',
            firstName: 'Bulk',
            lastName: tag,
          }))
        )
        .returning({ id: claimsTable.id });
      await db.insert(refundOrders).values(
        bulk.map((c) => ({
          claimId: c.id,
          userId: ids.client,
          placedAt: at('2026-12-07'),
        }))
      );
      await db.insert(payoutReleases).values(
        bulk.slice(0, 250).map((c) => ({
          claimId: c.id,
          amountReceivedEur: '100.00',
          valueDate: '2026-12-10',
          feeEur: '10.00',
          lawFirmFeeEur: '0.00',
          atlaesShareEur: '10.00',
          clientAmountEur: '90.00',
          status: 'signed',
          signedAt: at('2026-12-15'),
          matchedAt: at('2026-12-11'),
          route: 'A',
        }))
      );
    }
    const many: number[] = [];
    for (const m of all) {
      const start = performance.now();
      many.push(await queries(m));
      const ms = Math.round(performance.now() - start);
      console.info(`Management ${m}: ${many.at(-1)} queries, ${ms} ms`);
      expect(ms).toBeLessThan(8000);
    }
    expect(many).toEqual(few);

    const page = (n: number) =>
      ManagementDashboard.records('orders', { ...DEC, page: n }, now);
    const [first, second, beyond] = [
      await page(1),
      await page(2),
      await page(9999),
    ];
    expect(first.total).toBeGreaterThanOrEqual(3001);
    expect(first.rows).toHaveLength(PAGE_SIZE);
    const keys = [...first.rows, ...second.rows].map((r) => r.key);
    expect(new Set(keys).size).toBe(2 * PAGE_SIZE);
    expect(beyond.page).toBe(Math.ceil(beyond.total / PAGE_SIZE));
  }, 120_000);
});
