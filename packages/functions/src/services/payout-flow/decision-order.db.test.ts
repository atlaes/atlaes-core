/**
 * After the second review: which decision a payout belongs to when several
 * are on file, and what a corrected or unchecked one does to it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { invoices, payoutLines } from '../../drizzle/schema/payout-queue';
import { moneyWorld } from '../../test/money';
import { setInvoiceProviderForTests } from '../invoicing';
import { PayoutEmailService } from '../payout-emails';
import { FundsService } from '../payout-queue/funds';
import { lockForTransfer } from '../payout-queue/transfer-lock';
import { StatementImportService } from '../statement-import';
import {
  clientDecision,
  latestFirst,
  matchChoices,
  settledByChoice,
} from './decision-order';
import { todayBerlin } from './deadlines';
import { PayoutEscrowService } from './escrow';
import { PayoutFlowService } from './index';
import { RefundDocumentsService } from './refund-documents';

const w = moneyWorld();
const OLD = '2026-12-01';
const LATER = '2026-12-20';
let amount = 40000;
type Case = Awaited<ReturnType<typeof w.newCase>>;

const release = async (claimId: string) => (await w.releases(claimId))[0];
const pay = async (c: Case, eur: number) => {
  await w.credits([[c.text, eur]]);
  await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
  return release(c.id);
};
const invited = async (claimId: string): Promise<number> =>
  (
    await db
      .select({ t: payoutEmailLog.template })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, claimId))
  ).filter((r: { t: string }) => r.t === 'E1R').length;
const tasks = (claimId: string, kind = 'award_mismatch') =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.claimId, claimId),
        eq(payoutTasks.kind, kind as never),
        eq(payoutTasks.status, 'open')
      )
    );
const publish = (claimId: string, id: string) =>
  PayoutFlowService.publishDecision(
    claimId,
    id,
    { confirmRefundDecision: true, conflictReason: 'Checked' },
    w.actor()
  );
const correct = (claimId: string, id: string, refundAmountEur: number) =>
  PayoutFlowService.updateDecision(
    claimId,
    id,
    { refundAmountEur },
    w.actor('case_manager')
  );
const match = (
  id: string,
  body: Record<string, unknown> = { note: 'The firm confirmed it' },
  who: 'manager' | 'case_manager' = 'manager'
) => w.call(who, 'POST', `/admin/payout/releases/${id}/match`, body);
const held = async (releaseId: string) =>
  db.transaction(
    async (tx: any) => (await lockForTransfer(tx, releaseId)).held
  ) as Promise<boolean>;
const daily = (claimId: string) =>
  PayoutEmailService.run(claimId, new Date(), true);
const view = async (claimId: string) =>
  (await PayoutEscrowService.adminView(claimId)).releases[0];
const matched = async () => {
  const c = await w.newCase();
  amount += 10;
  const first = await w.decide(c.id, amount, { decisionDate: OLD });
  const r = await pay(c, amount);
  expect(r).toMatchObject({ matchedBy: 'auto', decisionId: first.id });
  return { c, first, r, amount };
};

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'fake',
    createInvoice: async () => {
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

describe('a later-dated decision that was stored first', () => {
  async function both(newerPublished: boolean, newerAmount?: number | null) {
    const c = await w.newCase();
    amount += 10;
    const later = await w.decide(c.id, amount - 5000, {
      publish: false,
      decisionDate: LATER,
    });
    if (newerAmount !== undefined)
      await db
        .update(payoutDecisions)
        .set({ refundAmountEur: newerAmount?.toFixed(2) ?? null })
        .where(eq(payoutDecisions.id, later.id));
    const old = await w.decide(c.id, amount, { decisionDate: OLD });
    if (newerPublished) await publish(c.id, later.id);
    return { c, later, old, amount };
  }
  const expectHeld = async (claimId: string) => {
    expect(await release(claimId)).toMatchObject({
      matchedAt: null,
      invitedAt: null,
      matchHeldReason: expect.stringContaining('A newer decision'),
    });
    expect(await invited(claimId)).toBe(0);
    expect(
      await db.select().from(invoices).where(eq(invoices.claimId, claimId))
    ).toHaveLength(0);
    expect(await tasks(claimId)).toHaveLength(1);
  };

  it('published after the credit: a manager decides, once', async () => {
    const x = await both(false);
    const r = await pay(x.c, x.amount);
    expect(r).toMatchObject({ matchedAt: null, matchHeldAt: null });
    await publish(x.c.id, x.later.id);
    await expectHeld(x.c.id);
    await PayoutFlowService.recheckOpenRelease(x.c.id);
    await daily(x.c.id);
    await expectHeld(x.c.id);
    expect((await match(r.id, undefined, 'case_manager')).status).toBe(403);
    expect((await match(r.id, { note: ' ' })).status).toBe(400);
    expect((await match(r.id)).status).toBe(200);
    expect(await release(x.c.id)).toMatchObject({ decisionId: x.old.id });
    expect(await invited(x.c.id)).toBe(1);
    expect(await tasks(x.c.id)).toHaveLength(0);
  });

  it('published before the credit: the same', async () => {
    const x = await both(true);
    const r = await pay(x.c, x.amount);
    await expectHeld(x.c.id);
    // The manager picks the later one instead.
    expect(
      (await match(r.id, { note: 'Short paid', decisionId: x.later.id })).status
    ).toBe(200);
    expect(await release(x.c.id)).toMatchObject({ decisionId: x.later.id });
  });

  it('a later one without an amount holds as well', async () => {
    const x = await both(true, null);
    await pay(x.c, x.amount);
    await expectHeld(x.c.id);
  });

  it('the credit of the later one waits too: the other was recorded last', async () => {
    const x = await both(true);
    const r = await pay(x.c, x.amount - 5000);
    await expectHeld(x.c.id);
    expect((await match(r.id)).status).toBe(200);
    expect(await release(x.c.id)).toMatchObject({ decisionId: x.later.id });
  });

  it('signed: the transfer is held, the payout keeps its decision', async () => {
    const c = await w.newCase();
    amount += 10;
    const old = await w.decide(c.id, amount, { decisionDate: OLD });
    const r = await pay(c, amount);
    await w.sign(c, r.id);
    const later = await w.decide(c.id, amount - 5000, {
      publish: false,
      decisionDate: LATER,
    });
    await db
      .update(payoutDecisions)
      .set({ createdAt: new Date(Date.now() - 86400_000) })
      .where(eq(payoutDecisions.id, later.id));
    await publish(c.id, later.id);
    expect(await held(r.id)).toBe(true);
    expect(await tasks(c.id)).toHaveLength(1);
    expect((await match(r.id)).status).toBe(200);
    expect(await held(r.id)).toBe(false);
    expect(await release(c.id)).toMatchObject({
      status: 'signed',
      decisionId: old.id,
    });
    expect(
      await db
        .select()
        .from(payoutLines)
        .where(
          and(
            eq(payoutLines.payoutReleaseId, r.id),
            eq(payoutLines.kind, 'client')
          )
        )
    ).toHaveLength(1);
  });
});

describe('a wrong or missing decision date', () => {
  const WRONG_YEAR = '2026-01-05';
  const redate = (claimId: string, id: string, decisionDate: string) =>
    PayoutFlowService.updateDecision(
      claimId,
      id,
      { decisionDate },
      w.actor('case_manager')
    );
  /** The newer decision got the old year; the older one's credit comes. */
  const wrongYear = async () => {
    const c = await w.newCase();
    amount += 10;
    const old = await w.decide(c.id, amount, { decisionDate: OLD });
    const newer = await w.decide(c.id, amount - 5000, {
      decisionDate: WRONG_YEAR,
      conflictReason: 'Checked',
    });
    const r = await pay(c, amount);
    return { c, old, newer, r };
  };
  const expectWaits = async (claimId: string) => {
    expect(await release(claimId)).toMatchObject({
      matchedAt: null,
      invitedAt: null,
      matchHeldReason: expect.stringContaining('A newer decision'),
    });
    expect(await invited(claimId)).toBe(0);
    expect(
      await db.select().from(invoices).where(eq(invoices.claimId, claimId))
    ).toHaveLength(0);
    expect(await tasks(claimId)).toHaveLength(1);
  };

  it('the year is wrong: the credit waits for a manager', async () => {
    const { c } = await wrongYear();
    await expectWaits(c.id);
    await daily(c.id);
    await expectWaits(c.id);
  });

  it('the older one has no date: the same', async () => {
    const c = await w.newCase();
    amount += 10;
    await w.decide(c.id, amount, {
      decisionDate: undefined,
      conflictReason: 'No date on it',
    });
    await w.decide(c.id, amount - 5000, { decisionDate: LATER });
    await pay(c, amount);
    await expectWaits(c.id);
  });

  it('the date is corrected after the match: held again, once', async () => {
    const { c, old, newer, r } = await wrongYear();
    expect((await match(r.id, { note: 'x', decisionId: old.id })).status).toBe(
      200
    );
    expect(await invited(c.id)).toBe(1);
    // Still the earlier one of the two: nothing changes.
    await redate(c.id, newer.id, '2026-01-06');
    expect((await release(c.id)).matchedAt).not.toBeNull();
    await redate(c.id, newer.id, LATER);
    expect(await release(c.id)).toMatchObject({
      matchedAt: null,
      matchHeldReason: expect.stringContaining('A newer decision'),
    });
    expect(await tasks(c.id)).toHaveLength(1);
    expect((await match(r.id, undefined, 'case_manager')).status).toBe(403);
    expect((await match(r.id, { note: ' ' })).status).toBe(400);
    expect((await match(r.id, { note: 'x', decisionId: old.id })).status).toBe(
      200
    );
    await redate(c.id, newer.id, '2026-12-21');
    expect((await release(c.id)).matchedAt).not.toBeNull();
    expect(await tasks(c.id)).toHaveLength(0);
  });

  it('signed: the transfer is held; money that was sent is left alone', async () => {
    for (const sent of [false, true]) {
      const { c, old, newer, r } = await wrongYear();
      await match(r.id, { note: 'x', decisionId: old.id });
      await w.sign(c, r.id);
      expect(await held(r.id)).toBe(false);
      if (sent)
        await db
          .update(payoutLines)
          .set({ status: 'paid', paidOn: '2026-12-30' })
          .where(eq(payoutLines.payoutReleaseId, r.id));
      await redate(c.id, newer.id, LATER);
      expect(!!(await release(c.id)).heldAt).toBe(!sent);
      expect(await tasks(c.id)).toHaveLength(sent ? 0 : 1);
      if (sent) continue;
      expect(await held(r.id)).toBe(true);
      expect((await match(r.id)).status).toBe(200);
      expect(await held(r.id)).toBe(false);
      expect(await release(c.id)).toMatchObject({ decisionId: old.id });
    }
  });
});

describe('the decision a person picked', () => {
  it('the one that fits is preselected, and every check follows it', async () => {
    const c = await w.newCase();
    amount += 10;
    const later = await w.decide(c.id, amount - 5000, { decisionDate: LATER });
    const r = await pay(c, amount);
    expect(r.matchHeldReason).toContain('The decision said');
    const old = await w.decide(c.id, amount, { decisionDate: OLD });
    expect((await view(c.id)).readiness.decisionChoices).toMatchObject([
      { decisionId: later.id, suggested: false },
      { decisionId: old.id, suggested: true },
    ]);
    expect((await match(r.id)).status).toBe(200);
    expect(await release(c.id)).toMatchObject({ decisionId: old.id });
    const month = new Date(Date.now() + 30 * 86400_000);
    const none = async () => {
      await PayoutEmailService.run(c.id, month, true);
      expect(await tasks(c.id, 'missing_funds')).toHaveLength(0);
      const { items } = await RefundDocumentsService.list(month, c.id);
      expect(items).toHaveLength(0);
    };
    await none();
    await PayoutFlowService.confirmDecision(c.userId, old.id);
    await none();
    // `sign` confirms the decision itself.
    await db
      .update(payoutDecisions)
      .set({ reviewOutcome: null })
      .where(eq(payoutDecisions.id, old.id));
    await w.sign(c, r.id);
    // From here on it may be a further award: staff look once.
    await PayoutEmailService.run(c.id, month, true);
    expect(await tasks(c.id, 'missing_funds')).toHaveLength(1);
  });

  it('corrected at the same moment: the match is refused', async () => {
    const c = await w.newCase();
    amount += 10;
    const first = await w.decide(c.id, amount, { decisionDate: OLD });
    await w.decide(c.id, amount - 5000, { decisionDate: LATER });
    const r = await pay(c, amount);
    const service = PayoutFlowService as unknown as {
      lockClaim: (tx: any, id: string) => Promise<void>;
    };
    // The correction was saved just before the match gets the lock.
    const spy = vi
      .spyOn(service, 'lockClaim')
      .mockImplementationOnce(async (tx) => {
        await tx
          .update(payoutDecisions)
          .set({ refundAmountEur: (amount - 300).toFixed(2) })
          .where(eq(payoutDecisions.id, first.id));
      });
    const res = await match(r.id, { note: 'x', decisionId: first.id });
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect((await release(c.id)).matchedAt).toBeNull();
    expect(
      (await match(r.id, { note: 'x', decisionId: first.id })).status
    ).toBe(200);
  });
});

describe('a further award before the first payout is signed', () => {
  it('the first payout stays with its decision; the award gets its credit', async () => {
    const { c, first, r } = await matched();
    const award = await w.decide(c.id, 500, { decisionDate: LATER });
    expect((await release(c.id)).matchedAt).toBeNull();
    expect((await view(c.id)).readiness.decisionChoices).toMatchObject([
      { decisionId: award.id, suggested: false },
      { decisionId: first.id, suggested: true },
    ]);
    expect((await match(r.id, { note: 'x', decisionId: 'no' })).status).toBe(
      400
    );
    expect(
      (await match(r.id, { note: 'x', decisionId: randomUUID() })).status
    ).toBe(409);
    expect((await match(r.id)).status).toBe(200);
    expect(await release(c.id)).toMatchObject({ decisionId: first.id });
    expect(await invited(c.id)).toBe(1);
    await w.sign(c, r.id);
    await PayoutFlowService.updateDecision(
      c.id,
      award.id,
      { awardBasis: 'additional', priorAwardEur: amount },
      w.actor()
    );
    await FundsService.recordFundsReceived({
      claimId: c.id,
      amountEur: 500,
      valueDate: todayBerlin(),
      actorId: w.ids.manager,
    });
    const rows = await w.releases(c.id);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      matchedBy: 'auto',
      decisionId: award.id,
    });
    expect(await held(r.id)).toBe(false);
  });

  it.each(['before', 'after'])(
    'published %s the signature: its missing money is followed',
    async (when) => {
      const { c, r } = await matched();
      if (when === 'after') await w.sign(c, r.id);
      const award = await w.decide(c.id, 500, { decisionDate: LATER });
      expect((await match(r.id, { note: 'Further award' })).status).toBe(200);
      if (when === 'before') await w.sign(c, r.id);
      const later = new Date(Date.now() + 60 * 86400_000);
      await PayoutEmailService.run(c.id, later, true);
      expect(await tasks(c.id, 'missing_funds')).toHaveLength(1);
      const { items } = await RefundDocumentsService.list(later, c.id);
      expect(items).toMatchObject([
        { kind: 'payment', key: `missing_funds:${award.id}` },
      ]);
    }
  );

  it('an award a manager recorded is no choice for the first payout', async () => {
    const { c, first, r } = await matched();
    const award = await w.decide(c.id, 500, { decisionDate: LATER });
    await db
      .update(payoutDecisions)
      .set({
        awardBasis: 'additional',
        priorAwardEur: amount.toFixed(2),
        awardApprovedBy: w.ids.manager,
      })
      .where(eq(payoutDecisions.id, award.id));
    expect(
      (await match(r.id, { note: 'x', decisionId: award.id })).status
    ).toBe(409);
    expect((await match(r.id)).status).toBe(200);
    expect(await release(c.id)).toMatchObject({ decisionId: first.id });
  });
});

describe('a newer decision nobody checked', () => {
  const waiting = async () => {
    // Matched, and the invitation is still to come.
    setInvoiceProviderForTests(null);
    const x = await matched();
    await db
      .update(payoutReleases)
      .set({ invitedAt: null, invoiceNumber: `T-${randomUUID().slice(0, 8)}` })
      .where(eq(payoutReleases.id, x.r.id));
    const newer = await w.decide(x.c.id, x.amount - 100, {
      verifyFirst: true,
      decisionDate: LATER,
    });
    return { ...x, newer };
  };
  const closeUpload = (claimId: string) =>
    db
      .update(payoutTasks)
      .set({ status: 'done' })
      .where(
        and(
          eq(payoutTasks.claimId, claimId),
          eq(payoutTasks.kind, 'decision_upload')
        )
      );

  it('one task while the invitation waits, closed by the check', async () => {
    for (const end of ['publish', 'reject'] as const) {
      const { c, newer } = await waiting();
      await daily(c.id);
      // The decision came with its own task: no second one.
      expect(await tasks(c.id, 'decision_upload')).toHaveLength(1);
      expect(await tasks(c.id, 'newer_unchecked')).toHaveLength(0);
      await closeUpload(c.id);
      await daily(c.id);
      await daily(c.id);
      const open = await tasks(c.id, 'newer_unchecked');
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ urgent: false });
      expect(await invited(c.id)).toBe(0);
      if (end === 'publish') await publish(c.id, newer.id);
      else
        await PayoutFlowService.rejectUpload(
          c.id,
          newer.id,
          'Not a decision',
          w.actor()
        );
      expect(await tasks(c.id, 'newer_unchecked')).toHaveLength(0);
    }
  });

  it('a signed payout is not stopped, but the manager reads of it', async () => {
    const { c, r, amount: eur } = await matched();
    await w.sign(c, r.id);
    expect((await view(c.id)).readiness.uncheckedNote).toBeNull();
    await w.decide(c.id, eur - 300, { publish: false, decisionDate: LATER });
    expect((await view(c.id)).readiness).toMatchObject({
      decisionHold: null,
      uncheckedNote: expect.stringContaining(todayBerlin()),
    });
    expect(await held(r.id)).toBe(false);
  });
});

describe('the amount of the matched decision is corrected', () => {
  it('not signed: the match ends until a manager matches again', async () => {
    const { c, first, r, amount: eur } = await matched();
    await PayoutFlowService.updateDecision(
      c.id,
      first.id,
      { office: 'DRV Nord', refundAmountEur: eur },
      w.actor('case_manager')
    );
    expect((await release(c.id)).matchedAt).not.toBeNull();
    await correct(c.id, first.id, eur - 300);
    expect(await release(c.id)).toMatchObject({
      matchedAt: null,
      matchHeldReason: expect.stringContaining('was corrected'),
    });
    const open = await tasks(c.id);
    expect(open).toHaveLength(1);
    expect(open[0].detail).toContain('was corrected');
    await expect(
      PayoutFlowService.previewZe(c.userId, r.id)
    ).rejects.toMatchObject({ status: 404 });
    // Corrected back: still a manager's decision.
    await correct(c.id, first.id, eur);
    expect((await release(c.id)).matchedAt).toBeNull();
    expect((await match(r.id, undefined, 'case_manager')).status).toBe(403);
    expect((await match(r.id)).status).toBe(200);
    expect(await release(c.id)).toMatchObject({ decisionId: first.id });
    expect(await tasks(c.id)).toHaveLength(0);
  });

  it('signed: the transfer is held; money that was sent is left alone', async () => {
    const { c, first, r, amount: eur } = await matched();
    await w.sign(c, r.id);
    await correct(c.id, first.id, eur - 300);
    expect(await held(r.id)).toBe(true);
    expect(await tasks(c.id)).toHaveLength(1);
    expect((await match(r.id, undefined, 'case_manager')).status).toBe(403);
    expect((await match(r.id)).status).toBe(200);
    expect(await held(r.id)).toBe(false);
    await db
      .update(payoutLines)
      .set({ status: 'paid', paidOn: '2026-12-30' })
      .where(eq(payoutLines.payoutReleaseId, r.id));
    await correct(c.id, first.id, eur - 400);
    expect(await release(c.id)).toMatchObject({ heldAt: null });
  });

  it('a date that makes another decision the newer one holds too', async () => {
    const c = await w.newCase();
    amount += 10;
    await w.decide(c.id, amount - 700, { decisionDate: '2026-12-10' });
    const last = await w.decide(c.id, amount, { decisionDate: LATER });
    const r = await pay(c, amount);
    expect(r.decisionId).toBe(last.id);
    await PayoutFlowService.updateDecision(
      c.id,
      last.id,
      { decisionDate: OLD },
      w.actor()
    );
    expect((await release(c.id)).matchedAt).toBeNull();
  });
});

describe('the order', () => {
  const d = (id: string, date: string | null, at: string, over = {}) =>
    ({
      id,
      decisionDate: date,
      createdAt: new Date(at),
      publishedAt: new Date(at),
      refundAmountEur: '100.00',
      ...over,
    }) as never;
  const ids = (x: unknown[]) => x.map((y) => (y as { id: string }).id);

  it('the date, then the time it was stored; without a date the day', () => {
    expect(
      ids(
        latestFirst([
          d('a', OLD, '2026-12-28T10:00:00Z'),
          d('b', LATER, '2026-12-21T10:00:00Z'),
          d('c', LATER, '2026-12-22T10:00:00Z'),
          d('e', null, '2026-12-15T10:00:00Z'),
        ])
      )
    ).toEqual(['c', 'b', 'e', 'a']);
  });

  it('the client reviews the decision the open payout was kept with', () => {
    const list = [
      d('a', OLD, '2026-12-02T10:00:00Z'),
      d('b', LATER, '2026-12-21T10:00:00Z'),
    ];
    const r = (over = {}) =>
      ({
        id: 'r',
        status: 'open',
        decisionId: 'a',
        matchedAt: new Date('2026-12-23'),
        matchHeldAt: null,
        matchHeldReason: null,
        ...over,
      }) as never;
    for (const matchedBy of ['auto', 'backfill', null])
      expect(clientDecision(list, [r({ matchedBy })])).toMatchObject({
        id: 'b',
      });
    const byHand = r({ matchedBy: 'someone' });
    expect(clientDecision(list, [byHand])).toMatchObject({ id: 'a' });
    expect(settledByChoice(list[1], [byHand])).toBe(true);
    // A further award has a payment of its own.
    const award = d('b', LATER, '2026-12-21T10:00:00Z', {
      awardBasis: 'additional',
    });
    expect(settledByChoice(award, [byHand])).toBe(false);
    expect(ids(matchChoices(list, [r()], 'r'))).toEqual(['b', 'a']);
  });
});
