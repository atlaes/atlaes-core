/** The rest of a partial payment is followed up (S3, handover ch. 07). */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { auditLogs } from '../drizzle/schema/shared';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { moneyWorld, type MoneyCase } from '../test/money';
import { taskDueDate } from '../utils/staff-tasks';
import { setInvoiceProviderForTests } from './invoicing';
import { OpsSettingsService } from './ops-settings';
import { PayoutFlowService } from './payout-flow';
import { StatementImportService } from './statement-import';
import { todayBerlin } from './payout-flow/deadlines';

const w = moneyWorld();
beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  await w.start();
});
afterAll(async () => {
  await w.stop();
  setInvoiceProviderForTests(null);
});

const restTasks = async (claimId: string) => {
  const ids = (await w.releases(claimId)).map((r) => `partial_rest:${r.id}`);
  return ids.length
    ? await db
        .select()
        .from(staffTasks)
        .where(inArray(staffTasks.dedupeKey, ids))
        .orderBy(staffTasks.createdAt)
    : [];
};
const credit = async (c: MoneyCase, amount: number) => {
  const { lines } = await w.credits([[c.text, amount]]);
  await w.assign(lines[0], c.id);
  return (await w.releases(c.id)).at(-1)!;
};
/** The same case again: a manager says why it is a payment of its own. */
const further = async (c: MoneyCase, amount: number) => {
  const { lines } = await w.credits([[c.text, amount]]);
  await StatementImportService.assign({
    lineId: lines[0],
    claimId: c.id,
    adminId: w.ids.manager,
    separateReason: 'The rest of the refund',
    duplicateEvidence: 'Another amount and another statement',
  });
  return (await w.releases(c.id)).at(-1)!;
};
const match = (id: string) =>
  PayoutFlowService.matchRelease(
    id,
    { note: 'Checked against the decision', mayApproveDifference: true },
    w.actor()
  );
const matchedLog = async (claimId: string) =>
  (
    await db
      .select({ details: auditLogs.details })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, claimId),
          eq(auditLogs.action, 'payout_release_matched')
        )
      )
      .orderBy(auditLogs.createdAt)
  ).map((l: { details: any }) => l.details);

it('15,000 decided, 12,000 received: one task follows the 3,000 until they are matched', async () => {
  const c = await w.newCase();
  const d = await w.decide(c.id, 15000);
  const first = await credit(c, 12000);
  expect(await restTasks(c.id)).toEqual([]);
  await match(first.id);

  const { closures } = await OpsSettingsService.forStaffTasks(db);
  const { missingPayment } = await OpsSettingsService.refundDocuments();
  const [task, ...more] = await restTasks(c.id);
  expect(more).toEqual([]);
  expect(task).toMatchObject({
    status: 'open',
    claimId: c.id,
    dueDate: taskDueDate(
      'general',
      todayBerlin(),
      closures,
      missingPayment.alertDay
    ),
  });
  expect(task.detail).toContain('Still due: EUR 3000.00');
  expect((await matchedLog(c.id))[0]).toMatchObject({
    priorReleases: [],
    balanceDueEur: '3000.00',
  });

  // The same again changes nothing and is refused.
  await expect(match(first.id)).rejects.toThrow('already matched');
  expect(await restTasks(c.id)).toHaveLength(1);

  await w.sign(c, first.id);
  const second = await further(c, 3000);
  expect((await restTasks(c.id))[0].status).toBe('open');
  await match(second.id);
  const after = await restTasks(c.id);
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ status: 'done', closedBy: null });
  expect((await matchedLog(c.id)).at(-1)).toMatchObject({
    priorReleases: [
      {
        releaseId: first.id,
        amountEur: '12000.00',
        status: 'signed',
      },
    ],
    balanceDueEur: '0.00',
  });
  // Both receipts stay.
  expect(
    (await w.releases(c.id)).map((r) => [r.amountReceivedEur, r.decisionId])
  ).toEqual([
    ['12000.00', d.id],
    ['3000.00', d.id],
  ]);

  // The second credit is cancelled: its money is missing again.
  await PayoutFlowService.cancelRelease(
    second.id,
    { reason: 'Recorded by mistake' },
    w.actor()
  );
  expect((await restTasks(c.id))[0].status).toBe('open');
});

it('a second partial credit carries the follow-up; the first task closes', async () => {
  const c = await w.newCase();
  await w.decide(c.id, 9000);
  const first = await credit(c, 5000);
  await match(first.id);
  await w.sign(c, first.id);
  const second = await further(c, 1000);
  await match(second.id);
  const tasks = await restTasks(c.id);
  const of = (id: string) =>
    tasks.find((t: any) => t.dedupeKey === `partial_rest:${id}`);
  expect(tasks).toHaveLength(2);
  expect(of(first.id)?.status).toBe('done');
  expect(of(second.id)).toMatchObject({ status: 'open' });
  expect(of(second.id)?.detail).toContain('Still due: EUR 3000.00');
});

it('a task a person completed stays closed; a corrected decision closes an open one', async () => {
  const c = await w.newCase();
  const d = await w.decide(c.id, 8000);
  const r = await credit(c, 7000);
  await match(r.id);
  await PayoutFlowService.updateDecision(
    c.id,
    d.id,
    { refundAmountEur: 7000 },
    w.actor()
  );
  expect((await restTasks(c.id))[0].status).toBe('done');
  await PayoutFlowService.updateDecision(
    c.id,
    d.id,
    { refundAmountEur: 8000 },
    w.actor()
  );
  // A corrected amount holds the payout until a manager matches it again.
  await match(r.id);
  const [open] = await restTasks(c.id);
  expect(open.status).toBe('open');
  await db
    .update(staffTasks)
    .set({ status: 'done', closedBy: w.ids.manager, closedAt: new Date() })
    .where(eq(staffTasks.id, open.id));
  await PayoutFlowService.updateDecision(
    c.id,
    d.id,
    { refundAmountEur: 8100 },
    w.actor()
  );
  await match(r.id);
  expect((await restTasks(c.id))[0].status).toBe('done');
});

it('a full or a higher payment opens none', async () => {
  const c = await w.newCase();
  await w.decide(c.id, 6100);
  const r = await credit(c, 6100);
  expect(r.matchedAt).not.toBeNull();
  const e = await w.newCase();
  await w.decide(e.id, 6200);
  await match((await credit(e, 6300)).id);
  expect(await restTasks(c.id)).toEqual([]);
  expect(await restTasks(e.id)).toEqual([]);
});

it('CompanyPension cases get none', async () => {
  const c = await w.newCase({ caseType: 'vbl_refund' });
  await w.decide(c.id, 4400);
  const r = await credit(c, 4000).catch(() => null);
  if (r && !r.matchedAt) await match(r.id);
  expect(await restTasks(c.id)).toEqual([]);
});

it('older partial payments are listed until a task follows them', async () => {
  const c = await w.newCase();
  await w.decide(c.id, 7331);
  const r = await credit(c, 7031);
  await match(r.id);
  const listed = async () => {
    const res = await w.call(
      'case_manager',
      'GET',
      '/admin/payout/outstanding/partial'
    );
    expect(res.status).toBe(200);
    return res.body.items.filter(
      (i: { claimId: string }) => i.claimId === c.id
    );
  };
  // A new match has its task; an older one has none.
  expect(await listed()).toEqual([]);
  await db
    .delete(staffTasks)
    .where(eq(staffTasks.dedupeKey, `partial_rest:${r.id}`));
  expect(await listed()).toMatchObject([
    {
      releaseId: r.id,
      payableEur: '7331.00',
      receivedEur: '7031.00',
      missingEur: '300.00',
      credits: 1,
    },
  ]);
  const open = () =>
    w.call(
      'case_manager',
      'POST',
      `/admin/payout/outstanding/partial/${c.id}/${r.id}/task`
    );
  expect((await open()).status).toBe(200);
  expect((await open()).status).toBe(409);
  expect(await restTasks(c.id)).toMatchObject([{ status: 'open' }]);
  expect(await listed()).toEqual([]);
  // Completed by a person: dealt with, not listed again.
  await db
    .update(staffTasks)
    .set({ status: 'done', closedBy: w.ids.manager, closedAt: new Date() })
    .where(eq(staffTasks.dedupeKey, `partial_rest:${r.id}`));
  expect(await listed()).toEqual([]);
});

it('a payment in full, and other services, are not in that list', async () => {
  const c = await w.newCase();
  await w.decide(c.id, 6400);
  await credit(c, 6400);
  const { partialPayments } = await import('./partial-payment-list');
  expect(await partialPayments(c.id)).toEqual([]);
});
