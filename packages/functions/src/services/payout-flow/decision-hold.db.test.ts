/**
 * A newer refund decision and an open withdrawal on the same payout: what a
 * manager decides on the one never lifts the other, and the client is not
 * told to continue. Made-up people, sample IBANs.
 */
import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { invoices, payoutLines } from '../../drizzle/schema/payout-queue';
import { moneyWorld } from '../../test/money';
import * as updateMails from '../client-updates/emails/send';
import { setInvoiceProviderForTests } from '../invoicing';
import { PayoutEmailService } from '../payout-emails';
import {
  isTransferStopped,
  lockForTransfer,
} from '../payout-queue/transfer-lock';
import { StatementImportService } from '../statement-import';
import { PayoutEscrowService } from './escrow';
import { PayoutFlowService } from './index';

const w = moneyWorld();
let amount = 30000;
const subjects: string[] = [];
const told = () =>
  subjects.filter((s) => s === 'You can continue with your payout').length;

const connect = () =>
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

beforeAll(async () => {
  vi.spyOn(updateMails, 'sendClientUpdateEmail').mockImplementation(
    async (m) => {
      subjects.push(m.subject);
      return true;
    }
  );
  connect();
  await w.start();
});
afterAll(async () => {
  await w.stop();
  setInvoiceProviderForTests(null);
  vi.restoreAllMocks();
});
beforeEach(() => {
  subjects.length = 0;
});

type C = Awaited<ReturnType<typeof w.newCase>>;
const release = async (c: C) => (await w.releases(c.id))[0];
/** Decision and credit agree, matched by itself. */
async function matched(over: Parameters<typeof w.newCase>[0] = {}) {
  const c = await w.newCase(over);
  amount += 10;
  await w.decide(c.id, amount);
  await w.credits([[c.text, amount]]);
  await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
  const r = await release(c);
  expect(r.matchedBy).toBe('auto');
  return { c, r, amount };
}
const withdraw = (c: C) =>
  db.insert(contractWithdrawals).values({
    claimId: c.id,
    userId: c.userId,
    policyVersion: 'test',
    declarationText: 'test',
  });
const invite = (id: string) =>
  w.call('manager', 'POST', `/admin/payout/releases/${id}/invite-anyway`, {
    reason: 'The client wants the money',
  });
const again = (id: string) =>
  w.call('manager', 'POST', `/admin/payout/releases/${id}/match`, {
    note: 'The firm confirmed the amount',
  });
const review = async (id: string) => {
  const [r] = await db
    .select()
    .from(payoutReleases)
    .where(eq(payoutReleases.id, id));
  return w.call(
    'manager',
    'POST',
    `/admin/payout/releases/${id}/clear-review`,
    { accountConfirmedAt: r.accountConfirmedAt?.toISOString() ?? null }
  );
};
const underReview = (id: string) =>
  db
    .update(payoutReleases)
    .set({
      reviewRequired: true,
      reviewClearedAt: null,
      accountConfirmedAt: new Date(),
    })
    .where(eq(payoutReleases.id, id));
const invited = async (c: C) =>
  (
    await db
      .select({ t: payoutEmailLog.template })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, c.id))
  ).filter((x: { t: string }) => x.t === 'E1R').length;
/** Invoices Lexware has made. */
const issued = async (c: C) =>
  (await db.select().from(invoices).where(eq(invoices.claimId, c.id))).filter(
    (i: { invoiceNumber: string | null }) => i.invoiceNumber
  );
const open = (c: C, kind: string) =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.claimId, c.id),
        eq(payoutTasks.kind, kind as never),
        eq(payoutTasks.status, 'open')
      )
    );
const state = (id: string) =>
  db.transaction((tx: any) => lockForTransfer(tx, id)) as ReturnType<
    typeof lockForTransfer
  >;
const shown = async (c: C) =>
  (await PayoutEscrowService.adminView(c.id)).releases[0];
const publish = (c: C, decisionId: string) =>
  PayoutFlowService.publishDecision(
    c.id,
    decisionId,
    { confirmRefundDecision: true, conflictReason: 'Checked' },
    w.actor()
  );

/** Matched, but the withdrawal came before the invoice and invitation. */
async function withdrawnBeforeInvitation() {
  setInvoiceProviderForTests(null);
  const m = await matched();
  connect();
  expect(m.r.invitedAt).toBeNull();
  await withdraw(m.c);
  await PayoutEmailService.run(m.c.id);
  return m;
}

describe('"Invite anyway"', () => {
  it('is refused while a newer decision waits for its check', async () => {
    const { c, r, amount: old } = await withdrawnBeforeInvitation();
    const newer = await w.decide(c.id, old, { publish: false });
    const no = await invite(r.id);
    expect(no.status).toBe(409);
    expect(no.body.error).toContain('waits for its check');
    expect(no.body.error).toContain('Verify and publish it, or reject it');
    expect((await shown(c)).readiness.decisionHold).toBe(no.body.error);
    // Nothing was decided, invoiced or sent; staff still have their task.
    expect(await issued(c)).toHaveLength(0);
    expect(await invited(c)).toBe(0);
    expect(await open(c, 'ended_claim_payout')).toHaveLength(1);

    await PayoutFlowService.rejectUpload(
      c.id,
      newer.id,
      'The same letter',
      w.actor()
    );
    expect((await invite(r.id)).status).toBe(200);
    expect(await issued(c)).toHaveLength(1);
    expect(await invited(c)).toBe(1);
    expect(await open(c, 'ended_claim_payout')).toHaveLength(0);
  });

  it('is refused until the payment is matched again', async () => {
    const { c, r, amount: old } = await withdrawnBeforeInvitation();
    const newer = await w.decide(c.id, old - 5000, { publish: false });
    await publish(c, newer.id);
    const no = await invite(r.id);
    expect(no.status).toBe(409);
    expect(no.body.error).toContain(
      'A newer decision with another amount was published'
    );
    expect(no.body.error).toContain('match the payment again first');
    expect((await shown(c)).readiness.decisionHold).toBe(no.body.error);
    expect(await open(c, 'award_mismatch')).toHaveLength(1);

    // Matched again, the withdrawal still stops the invitation.
    expect((await again(r.id)).status).toBe(200);
    expect(await invited(c)).toBe(0);
    expect(await open(c, 'award_mismatch')).toHaveLength(0);
    expect(await open(c, 'ended_claim_payout')).toHaveLength(1);
    expect((await invite(r.id)).status).toBe(200);
    expect(await invited(c)).toBe(1);
  });
});

describe('"You can continue"', () => {
  it('is refused while a newer decision waits for its check', async () => {
    const { c, r, amount: old } = await matched();
    await underReview(r.id);
    const newer = await w.decide(c.id, old, { publish: false });
    const no = await review(r.id);
    expect(no.status).toBe(409);
    expect(no.body.error).toContain('waits for its check');
    expect(await release(c)).toMatchObject({ reviewRequired: true });
    // Neither by another way in.
    await PayoutFlowService.notifyCanContinue(c.id, r.id, 'other');
    expect(told()).toBe(0);

    await publish(c, newer.id);
    expect((await review(r.id)).status).toBe(200);
    expect(told()).toBe(1);
  });

  it('is refused until the payment is matched again', async () => {
    const { c, r, amount: old } = await matched();
    await underReview(r.id);
    await w.decide(c.id, old + 700);
    const no = await review(r.id);
    expect(no.status).toBe(409);
    expect(no.body.error).toContain('match the payment again first');
    await PayoutFlowService.notifyCanContinue(c.id, r.id, 'other');
    expect(told()).toBe(0);

    expect((await again(r.id)).status).toBe(200);
    expect((await review(r.id)).status).toBe(200);
    expect(told()).toBe(1);
  });

  it('the check of the conversion waits as well', async () => {
    const {
      c,
      r,
      amount: old,
    } = await matched({
      currentCountry: 'Philippines',
      bankCountry: 'Philippines',
      preferredCurrency: 'PHP',
    });
    await PayoutFlowService.chooseDestination(c.userId, r.id, {
      country: 'PH',
      currency: 'PHP',
    });
    const clear = () =>
      w.call(
        'manager',
        'POST',
        `/admin/payout/releases/${r.id}/clear-destination`
      );
    const newer = await w.decide(c.id, old, { publish: false });
    const no = await clear();
    expect(no.status).toBe(409);
    expect(no.body.error).toContain('waits for its check');
    expect(told()).toBe(0);
    await publish(c, newer.id);
    expect((await clear()).status).toBe(200);
    expect(told()).toBe(1);
  });

  it('a match by hand made after the newer one arrived is enough', async () => {
    const c = await w.newCase();
    amount += 10;
    await w.decide(c.id, amount);
    await w.decide(c.id, amount + 2000, { publish: false });
    await w.credits([[c.text, amount]]);
    await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
    const r = await release(c);
    expect(r.matchedAt).toBeNull();
    await underReview(r.id);
    expect((await review(r.id)).status).toBe(409);
    expect((await again(r.id)).status).toBe(200);
    expect((await shown(c)).readiness.decisionHold).toBeNull();
    expect((await review(r.id)).status).toBe(200);
    expect(told()).toBe(1);
  });
});

describe('both holds on a signed payout', () => {
  async function both() {
    const { c, r, amount: old } = await matched();
    await w.sign(c, r.id);
    await withdraw(c);
    await w.decide(c.id, old - 300);
    await PayoutEmailService.run(c.id);
    return { c, r };
  }
  const clientLines = (id: string) =>
    db
      .select()
      .from(payoutLines)
      .where(
        and(eq(payoutLines.payoutReleaseId, id), eq(payoutLines.kind, 'client'))
      );

  it('one task each; matching again leaves the withdrawal', async () => {
    const { c, r } = await both();
    await PayoutEmailService.run(c.id, new Date(), true);
    const [amounts, ...a] = await open(c, 'award_mismatch');
    const [ended, ...e] = await open(c, 'ended_claim_payout');
    expect([a, e]).toEqual([[], []]);
    expect(amounts.detail).toContain('A newer decision with another amount');
    expect(ended.detail).toContain('the client withdrew from the contract');
    expect(await state(r.id)).toMatchObject({ held: true, withdrawn: true });

    const no = await invite(r.id);
    expect(no.status).toBe(409);
    expect(no.body.error).toContain('match the payment again first');
    expect(await state(r.id)).toMatchObject({ held: true, withdrawn: true });

    expect((await again(r.id)).status).toBe(200);
    expect(await state(r.id)).toMatchObject({ held: false, withdrawn: true });
    expect(isTransferStopped(await state(r.id))).toBe(true);
    expect(await open(c, 'award_mismatch')).toHaveLength(0);
    expect(await open(c, 'ended_claim_payout')).toHaveLength(1);
    expect((await shown(c)).withdrawalOpen).toBe(true);

    expect((await invite(r.id)).status).toBe(200);
    expect(isTransferStopped(await state(r.id))).toBe(false);
    expect(await clientLines(r.id)).toHaveLength(1);
    expect(await open(c, 'ended_claim_payout')).toHaveLength(0);
  });

  it('the end of the withdrawal leaves the newer decision', async () => {
    const { c, r } = await both();
    await db
      .delete(contractWithdrawals)
      .where(eq(contractWithdrawals.claimId, c.id));
    await PayoutFlowService.recheckOpenRelease(c.id, w.actor());
    await PayoutEmailService.run(c.id);
    expect(await state(r.id)).toMatchObject({ held: true, withdrawn: false });
    expect(await open(c, 'ended_claim_payout')).toHaveLength(0);
    expect(await open(c, 'award_mismatch')).toHaveLength(1);
  });
});

describe('the release is locked before the claim', () => {
  /** A transfer has the release and only then asks for the claim. */
  async function against(c: C, id: string, change: () => Promise<unknown>) {
    let running: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx: any) => {
      await tx
        .select({ id: payoutReleases.id })
        .from(payoutReleases)
        .where(eq(payoutReleases.id, id))
        .for('share');
      running = change();
      running.catch(() => undefined);
      await new Promise((done) => setTimeout(done, 700));
      await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, c.id))
        .for('share');
    });
    return running;
  }

  it('when a manager matches again, signed or not', async () => {
    const signed = await matched();
    await w.sign(signed.c, signed.r.id);
    await w.decide(signed.c.id, signed.amount - 300);
    expect(
      await against(signed.c, signed.r.id, () => again(signed.r.id))
    ).toMatchObject({ status: 200 });
    const waiting = await matched();
    await w.decide(waiting.c.id, waiting.amount - 300);
    expect(
      await against(waiting.c, waiting.r.id, () => again(waiting.r.id))
    ).toMatchObject({ status: 200 });
  });

  it('when a newer decision is published and when it is rechecked', async () => {
    const { c, r, amount: old } = await matched();
    const newer = await w.decide(c.id, old - 300, { publish: false });
    await against(c, r.id, () => publish(c, newer.id));
    expect((await release(c)).matchedAt).toBeNull();
    await against(c, r.id, () =>
      PayoutFlowService.recheckOpenRelease(c.id, w.actor())
    );
    expect((await release(c)).matchedAt).toBeNull();
  });
});
