/**
 * The management page as a whole: its parts leave out the same test
 * accounts, and two people who had one address stay two people.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimCorrespondence,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
import { claimRefilings } from '../drizzle/schema/claim-refilings';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { leads } from '../drizzle/schema/leads';
import { payoutReleases } from '../drizzle/schema/payout';
import { refundOrders } from '../drizzle/schema/refund-orders';
import { documents, lawFirms, users } from '../drizzle/schema/shared';
import { LawFirmService } from '../services/law-firm';
import { LawFirmMonitorService } from '../services/law-firm-monitor';
import { ManagementDashboard } from '../services/management';
import { METRICS } from '../../../../apps/admin/lib/management-rules';
import type { Metric } from '../services/management/rules';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { FundsService } from '../services/payout-queue/funds';
import { moneyWorld } from '../test/money';

const w = moneyWorld();
const now = new Date();
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
const month = todayBerlin(now).slice(0, 7);
const get = async (path: string) => {
  const res = await w.call(
    'manager',
    'GET',
    `/admin/management-figures${path}`
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const setEmail = (id: string, email: string) =>
  db.update(users).set({ email }).where(eq(users.id, id));

beforeAll(async () => {
  await w.start();
  const [firm] = await db
    .select()
    .from(lawFirms)
    .where(eq(lawFirms.id, w.firmId()));
  vi.spyOn(LawFirmService, 'getDefaultFirm').mockResolvedValue(firm);
}, 60_000);
afterAll(async () => {
  vi.restoreAllMocks();
  await db
    .delete(lawFirmLetters)
    .where(eq(lawFirmLetters.lawFirmId, w.firmId()));
  await w.stop();
});

/** The claims among `ids` behind every figure of Y12's part. */
async function shown(ids: Set<string>) {
  const out: Record<string, string[]> = {};
  const add = (key: string, rows: { claimId: string | null }[]) => {
    const own = rows.map((r) => r.claimId!).filter((id) => ids.has(id));
    if (own.length) out[key] = own;
  };
  for (const metric of Object.keys(METRICS) as Metric[])
    for (let page = 1; ; page++) {
      const r = await ManagementDashboard.records(
        metric,
        { service: 'gpr', month, page },
        now
      );
      add(`${metric} ${page}`, r.rows);
      if (page * r.limit >= r.total) break;
    }
  for (const list of ['released', 'awaiting', 'letters'] as const) {
    const r = await LawFirmMonitorService.records(list, now, month, true);
    add(`firm ${list}`, [...r.cases, ...r.uploads]);
  }
  return out;
}

it('leaves the automatic test accounts out of every part', async () => {
  const waiting = await w.newCase({
    reviewStatus: 'approved',
    lawFirmReleasedAt: now,
  });
  await db
    .insert(refundOrders)
    .values({ claimId: waiting.id, userId: waiting.userId, placedAt: now });
  const posted = {
    status: 'processing',
    reviewStatus: 'approved',
    lawFirmReleasedAt: ago(90),
    lawFirmSubmittedAt: ago(60),
  };
  const paid = await w.newCase(posted);
  await db.insert(payoutReleases).values({
    claimId: paid.id,
    amountReceivedEur: '5000.00',
    valueDate: `${month}-01`,
    feeEur: '500.00',
    lawFirmFeeEur: '100.00',
    atlaesShareEur: '400.00',
    clientAmountEur: '4500.00',
    status: 'signed',
    signedAt: now,
    matchedAt: now,
    route: 'A',
  } as typeof payoutReleases.$inferInsert);
  // Rejected and filed again: the second application is with the firm.
  const again = await w.newCase(posted);
  const [rejection] = await db
    .insert(drvRejections)
    .values({
      claimId: again.id,
      state: 'recorded',
      reason: 'waiting_period',
      nextAction: 'schedule_resubmission',
      resubmitFrom: todayBerlin(ago(-200)),
      decisionDate: todayBerlin(ago(5)),
      recordedAt: now,
    })
    .returning();
  await db.insert(claimRefilings).values({
    claimId: again.id,
    rejectionId: rejection.id,
    state: 'released',
    releasedAt: now,
  } as typeof claimRefilings.$inferInsert);
  // A letter in the return channel, and one on the page of the case.
  await db.insert(lawFirmLetters).values({
    lawFirmId: w.firmId(),
    claimId: waiting.id,
    fileName: 'letter.pdf',
    fileType: 'application/pdf',
    fileSize: 10,
    s3Key: 'x',
    fileSha256: w.tag.padEnd(64, '0'),
    status: 'matched',
    letterType: 'other',
    matchReason: 'vsnr_name',
    ocrStatus: 'done',
    channel: 'firm_bulk',
  } as typeof lawFirmLetters.$inferInsert);
  const [file] = await db
    .insert(documents)
    .values({
      userId: paid.userId,
      fileName: 'letter.pdf',
      fileSize: 10,
      fileType: 'application/pdf',
      s3Key: `x-${w.tag}`,
    } as unknown as typeof documents.$inferInsert)
    .returning();
  await db.insert(claimCorrespondence).values({
    claimId: paid.id,
    documentId: file.id,
    lawFirmId: w.firmId(),
    direction: 'provider_in',
    source: 'portal_upload',
  } as unknown as typeof claimCorrespondence.$inferInsert);

  // Money without a decision.
  const early = await w.newCase(posted);
  await FundsService.recordFundsReceived({
    claimId: early.id,
    amountEur: 1000,
    valueDate: todayBerlin(now),
    actorId: w.ids.manager,
  });

  const cases = [waiting, paid, again, early];
  const ids = new Set(cases.map((c) => c.id));
  const before = Object.keys(await shown(ids)).map((k) => k.split(' ')[0]);
  for (const metric of [
    'orders',
    'releases',
    'open_firm',
    'funds_only',
    'awaiting_transfer',
    'outstanding',
    'matched_in_month',
    'drv_posted',
    'firm',
  ])
    expect(before).toContain(metric);
  const firm = await LawFirmMonitorService.records('letters', now);
  expect(firm.uploads.map((u) => u.claimId).sort()).toEqual(
    [waiting.id, paid.id].sort()
  );

  for (const [i, c] of cases.entries())
    await setEmail(c.userId, `${w.tag}${i}@E2E.test`);
  expect(await shown(ids)).toEqual({});
  const overview = await LawFirmMonitorService.overview(now, month, true);
  expect(overview!.counts).toMatchObject({ released: 0, awaiting: 0 });
  expect(overview!.letters.lastOn).toBeNull();
}, 60_000);

it('shows the same future cases in both parts, without test accounts', async () => {
  const later = { fileFrom: todayBerlin(ago(-300)) };
  const [real, test] = [await w.newCase(later), await w.newCase(later)];
  await setEmail(test.userId, `${w.tag}-later@e2e.test`);
  const future = async () => {
    const out: string[] = [];
    for (let page = 1; ; page++) {
      const p = await get(`/pipeline/list?page=${page}`);
      out.push(
        ...p.rows
          .filter((r: any) => r.group === 'future')
          .map((r: any) => r.claimId)
      );
      if (page * p.limit >= p.total) return out.sort();
    }
  };
  const open: string[] = [];
  for (let page = 1; ; page++) {
    const r = await ManagementDashboard.records(
      'open_eligibility',
      { service: 'gpr', month, page },
      now
    );
    open.push(...r.rows.map((x) => x.claimId));
    if (page * r.limit >= r.total) break;
  }
  expect(open.sort()).toEqual(await future());
  expect(open).toContain(real.id);
  expect(open).not.toContain(test.id);
});

it('keeps two people apart when one now has the address the other had', async () => {
  const shared = `shared-${w.tag}@example.com`;
  const at = (day: string) => new Date(`${day}T10:00:00Z`);
  const a = await w.newCase({ createdAt: at('2014-03-05') });
  await db.insert(leads).values({
    type: 'gpr-elig-reminder',
    email: shared,
    userId: a.userId,
    createdAt: at('2014-03-04'),
    answers: { estimate: { estimateEur: 7777 } },
  } as unknown as typeof leads.$inferInsert);
  await db.insert(claimWorkflowStates).values({
    claimId: a.id,
    state: 'submitted',
    previousState: 'submitted',
    triggeredBy: 'admin',
    metadata: { action: 'client_details_update', before: { email: shared } },
  } as typeof claimWorkflowStates.$inferInsert);
  const b = await w.newCase({ createdAt: at('2014-03-06') });
  await setEmail(b.userId, shared);

  const { totals } = await get('/leads?period=month&day=2014-03-20');
  expect(totals.month.count).toBe(2);

  const estimates = new Map<string, any>();
  for (let page = 1; ; page++) {
    const p = await get(`/pipeline/list?page=${page}`);
    for (const r of p.rows) estimates.set(r.claimId, r.estimate);
    if (page * p.limit >= p.total) break;
  }
  expect(estimates.get(a.id)?.totalCents).toBe(777700);
  expect(estimates.has(b.id)).toBe(true);
  expect(estimates.get(b.id)).toBeNull();
});
