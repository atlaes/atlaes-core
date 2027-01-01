/**
 * After review, item 1: a newer published decision with another amount stops
 * a payout that is matched to the older one until a manager matches again.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import {
  payoutReleaseHolds,
  payoutTransferReports,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { moneyWorld } from '../../test/money';
import { setInvoiceProviderForTests } from '../invoicing';
import { PayoutEmailService } from '../payout-emails';
import { PayoutQueueService } from '../payout-queue';
import { lockForTransfer } from '../payout-queue/transfer-lock';
import { StatementImportService } from '../statement-import';
import { PayoutFlowService } from './index';
import { todayBerlin } from './deadlines';
import { PayoutEscrowService } from './escrow';
import { RefundDocumentsService } from './refund-documents';
import { clearHeldAt } from './release-holds';

const w = moneyWorld();
let invoices = 0;
let amount = 20000;
const mails = async (claimId: string): Promise<string[]> =>
  (
    await db
      .select({ t: payoutEmailLog.template })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, claimId))
  ).map((r: { t: string }) => r.t);
const invited = async (claimId: string) =>
  (await mails(claimId)).filter((t) => t === 'E1R').length;
const tasks = (claimId: string) =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.claimId, claimId),
        eq(payoutTasks.kind, 'award_mismatch'),
        eq(payoutTasks.status, 'open')
      )
    );
const release = async (claimId: string) => (await w.releases(claimId))[0];
const rematch = (
  id: string,
  who: 'manager' | 'case_manager',
  note: string | null = 'The firm confirmed the amount'
) => w.call(who, 'POST', `/admin/payout/releases/${id}/match`, { note });

/** Decision and credit agree, matched by itself. */
async function matched(over: Parameters<typeof w.newCase>[0] = {}) {
  const c = await w.newCase(over);
  amount += 10;
  const first = await w.decide(c.id, amount);
  await w.credits([[c.text, amount]]);
  await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
  const r = await release(c.id);
  expect(r).toMatchObject({ matchedBy: 'auto', decisionId: first.id });
  return { c, first, r, amount };
}
const held = async (releaseId: string) =>
  db.transaction(
    async (tx: any) => (await lockForTransfer(tx, releaseId)).held
  ) as Promise<boolean>;

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'fake',
    createInvoice: async () => {
      invoices++;
      const id = randomUUID();
      return {
        status: 'created',
        providerId: id,
        invoiceNumber: `T-${id.slice(0, 8)}`,
      };
    },
  } as never);
  await w.start();
});
afterAll(async () => {
  await w.stop();
  setInvoiceProviderForTests(null);
});

describe('before the invitation', () => {
  it('no invitation until a manager matched it again, then exactly one', async () => {
    const {
      c,
      r,
      first,
      amount: old,
    } = await matched({ contactPausedAt: new Date() });
    const before = invoices;
    const newer = await w.decide(c.id, old - 5000, { publish: false });
    await PayoutFlowService.publishDecision(
      c.id,
      newer.id,
      { confirmRefundDecision: true, conflictReason: 'Checked' },
      w.actor()
    );
    await db
      .update(claimsTable)
      .set({ contactPausedAt: null })
      .where(eq(claimsTable.id, c.id));
    await PayoutEmailService.run(c.id);
    await PayoutEmailService.run(c.id, new Date(), true);
    await PayoutFlowService.recheckOpenRelease(c.id);
    expect(await release(c.id)).toMatchObject({
      matchedAt: null,
      invitedAt: null,
    });
    expect(await invited(c.id)).toBe(0);
    const open = await tasks(c.id);
    expect(open).toHaveLength(1);
    expect(open[0].detail).toContain('A newer decision with another amount');
    expect(open[0].detail).toContain('not invited yet');
    expect(
      (await RefundDocumentsService.list(new Date(), c.id)).items
    ).toMatchObject([{ kind: 'reconcile', releaseId: r.id }]);

    expect((await rematch(r.id, 'case_manager')).status).toBe(403);
    expect((await rematch(r.id, 'manager', null)).status).toBe(400);
    const both = await Promise.all([
      rematch(r.id, 'manager'),
      rematch(r.id, 'manager'),
    ]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    // The amount that arrived is the one of the first decision.
    expect(await release(c.id)).toMatchObject({
      decisionId: first.id,
      matchNote: 'The firm confirmed the amount',
    });
    expect(await invited(c.id)).toBe(1);
    expect(invoices).toBe(before);
    expect(await tasks(c.id)).toHaveLength(0);
  });

  it('a newer one with the same amount, or an older one, holds nothing', async () => {
    const same = await matched();
    await w.decide(same.c.id, same.amount);
    expect((await release(same.c.id)).matchedAt).not.toBeNull();
    const other = await matched();
    await db
      .update(payoutDecisions)
      .set({ createdAt: new Date(Date.now() + 60_000) })
      .where(eq(payoutDecisions.id, other.first.id));
    await w.decide(other.c.id, 100, { decisionDate: '2026-01-05' });
    expect((await release(other.c.id)).matchedAt).not.toBeNull();
  });

  it('correcting the amount of the newer one holds as well, once', async () => {
    const { c, amount: old } = await matched();
    const newer = await w.decide(c.id, old);
    const change = (refundAmountEur: number) =>
      PayoutFlowService.updateDecision(
        c.id,
        newer.id,
        { refundAmountEur },
        w.actor()
      );
    await change(old + 1);
    const r = await release(c.id);
    expect(r.matchedAt).toBeNull();
    // Corrected back: still a manager's decision.
    await change(old);
    expect((await release(c.id)).matchedAt).toBeNull();
    expect((await rematch(r.id, 'manager')).status).toBe(200);
    await PayoutFlowService.updateDecision(
      c.id,
      newer.id,
      { office: 'DRV Nord' },
      w.actor()
    );
    expect((await release(c.id)).matchedAt).not.toBeNull();
  });
});

describe('after the invitation', () => {
  it('the client cannot sign, gets no second invitation and no reminder', async () => {
    const { c, r, amount: old } = await matched();
    expect(await invited(c.id)).toBe(1);
    await db
      .update(payoutReleases)
      .set({ invitedAt: new Date(Date.now() - 8 * 86400_000) })
      .where(eq(payoutReleases.id, r.id));
    await w.decide(c.id, old + 700);
    await PayoutEmailService.run(c.id, new Date(), true);
    expect((await mails(c.id)).filter((t) => t !== 'mark')).toEqual(['E1R']);
    const [task, ...more] = await tasks(c.id);
    expect(more).toHaveLength(0);
    expect(task.detail).toContain('already invited on');
    await expect(
      PayoutFlowService.previewZe(c.userId, r.id)
    ).rejects.toMatchObject({ status: 404 });
    expect((await rematch(r.id, 'manager')).status).toBe(200);
    expect(await invited(c.id)).toBe(1);
    expect((await release(c.id)).status).toBe('open');
  });
});

describe('after the signature', () => {
  const lines = (id: string) =>
    db
      .select()
      .from(payoutLines)
      .where(
        and(eq(payoutLines.payoutReleaseId, id), eq(payoutLines.kind, 'client'))
      );

  it('the transfer waits for a manager; then it goes on once', async () => {
    const { c, r, first, amount: old } = await matched();
    await w.sign(c, r.id);
    const queued = await lines(r.id);
    expect(queued).toHaveLength(1);
    expect(await held(r.id)).toBe(false);
    await w.decide(c.id, old - 300);
    expect(await release(c.id)).toMatchObject({
      status: 'signed',
      decisionId: first.id,
      heldAt: expect.any(Date),
    });
    expect(await held(r.id)).toBe(true);
    await expect(
      PayoutQueueService.markLinePaid({
        firmId: w.firmId(),
        lineId: queued[0].id,
        paidOn: todayBerlin(),
        actorId: w.ids.manager,
      } as never)
    ).rejects.toMatchObject({ name: 'PayoutOnHoldError' });
    const [task, ...more] = await tasks(c.id);
    expect(more).toHaveLength(0);
    expect(task.detail).toContain('The client has signed');
    const view = (await PayoutEscrowService.adminView(c.id)).releases[0];
    expect(view.readiness).toMatchObject({
      matchedAt: null,
      rematch: expect.stringContaining('A newer decision'),
    });

    // The end of another hold does not let it go.
    await db.transaction((tx: any) => clearHeldAt(tx, r.id));
    expect(await held(r.id)).toBe(true);

    expect((await rematch(r.id, 'case_manager')).status).toBe(403);
    expect((await rematch(r.id, 'manager', ' ')).status).toBe(400);
    expect(await held(r.id)).toBe(true);
    // The refused transfer was reported: that is answered first.
    expect((await rematch(r.id, 'manager')).status).toBe(409);
    expect(await held(r.id)).toBe(true);
    await db
      .update(payoutTransferReports)
      .set({ resolvedAt: new Date() })
      .where(eq(payoutTransferReports.releaseId, r.id));
    const both = await Promise.all([
      rematch(r.id, 'manager'),
      rematch(r.id, 'manager'),
    ]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await held(r.id)).toBe(false);
    expect(await release(c.id)).toMatchObject({
      status: 'signed',
      decisionId: first.id,
      heldAt: null,
    });
    expect(await lines(r.id)).toHaveLength(1);
    expect(await tasks(c.id)).toHaveLength(0);
  });

  it('another hold stays when the manager matched again', async () => {
    const { c, r, amount: old } = await matched();
    await w.sign(c, r.id);
    await w.decide(c.id, old - 300);
    await db.insert(payoutReleaseHolds).values({
      claimId: c.id,
      releaseId: r.id,
      kind: 'bank_change',
      reason: 'New account',
      execution: 'not_started',
      placedAt: new Date(),
    });
    expect((await rematch(r.id, 'manager')).status).toBe(200);
    expect(await held(r.id)).toBe(true);
  });

  it('a payment that was sent is left alone', async () => {
    const { c, r, amount: old } = await matched();
    await w.sign(c, r.id);
    await db
      .update(payoutLines)
      .set({ status: 'paid', paidOn: '2026-12-30' })
      .where(eq(payoutLines.payoutReleaseId, r.id));
    await w.decide(c.id, old - 300);
    expect(await release(c.id)).toMatchObject({
      heldAt: null,
      matchHeldAt: null,
    });
    expect(
      (await tasks(c.id)).filter(
        (t: { releaseId: string | null }) => t.releaseId === r.id
      )
    ).toHaveLength(0);
  });
});
