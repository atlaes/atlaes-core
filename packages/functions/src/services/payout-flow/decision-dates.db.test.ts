/** The notification date is never before the decision (S5). */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { PayoutFlowService } from '.';

const read = vi.hoisted(() => ({ decisionDate: '' }));
vi.mock('../drv-refund-decision-extraction', async (original) => ({
  ...(await original<object>()),
  extractDrvRefundDecisionDetails: vi.fn(async () => ({
    details: { isRefundDecision: true, decisionDate: read.decisionDate },
    confidence: {},
    missingFields: [],
    model: 'test',
    rawText: '',
  })),
}));
import { moneyWorld } from '../../test/money';
import { addDaysIso, todayBerlin } from './deadlines';

const w = moneyWorld();
const day = (n: number) => addDaysIso(todayBerlin(), n);
beforeAll(() => w.start());
afterAll(() => w.stop());

const dates = { notificationDate: day(-5), objectionDeadline: day(25) };

it('recording, correcting and publishing a GPR decision', async () => {
  const c = await w.newCase();
  await expect(
    w.decide(c.id, 1000, { decisionDate: day(-4), ...dates })
  ).rejects.toThrow(/before the date of the decision/);
  const d = await w.decide(c.id, 1000, {
    decisionDate: day(-5),
    ...dates,
    publish: false,
  });
  const change = (patch: object) =>
    PayoutFlowService.updateDecision(c.id, d.id, patch, w.actor());
  await expect(change({ decisionDate: day(-4) })).rejects.toThrow(/before/);
  await expect(
    change({ notificationDate: day(-6), objectionDeadline: day(25) })
  ).rejects.toThrow(/before/);
  // Both together are right again.
  await change({
    decisionDate: day(-6),
    notificationDate: day(-6),
    objectionDeadline: day(24),
  });
  await expect(
    PayoutFlowService.publishDecision(
      c.id,
      d.id,
      {
        notificationDate: day(-7),
        objectionDeadline: day(24),
        confirmRefundDecision: true,
      },
      w.actor()
    )
  ).rejects.toThrow(/before/);
});

it('dates on file from before are not published until they are corrected', async () => {
  const c = await w.newCase();
  const d = await w.decide(c.id, 1000, { publish: false });
  const stored = {
    decisionDate: day(-4),
    notificationDate: day(-5),
    objectionDeadline: day(25),
    deadlineVerifiedAt: new Date(),
  };
  await db
    .update(payoutDecisions)
    .set(stored)
    .where(eq(payoutDecisions.id, d.id));
  const row = async () =>
    (
      await db
        .select()
        .from(payoutDecisions)
        .where(eq(payoutDecisions.id, d.id))
    )[0];
  const publish = () =>
    PayoutFlowService.publishDecision(
      c.id,
      d.id,
      { confirmRefundDecision: true },
      w.actor()
    );
  await expect(publish()).rejects.toMatchObject({
    status: 400,
    code: 'deadline_invalid',
    message: expect.stringContaining('Correct them before publishing'),
  });
  // Refused, and nothing else changed.
  expect(await row()).toMatchObject({ ...stored, publishedAt: null });
  await PayoutFlowService.updateDecision(
    c.id,
    d.id,
    { decisionDate: day(-5) },
    w.actor()
  );
  await publish();
  expect((await row()).publishedAt).not.toBeNull();
});

it('without a typed day, the one read from the letter counts', async () => {
  const c = await w.newCase();
  read.decisionDate = day(-4);
  const over = { decisionDate: undefined, runExtraction: true, ...dates };
  await expect(w.decide(c.id, 1000, over)).rejects.toThrow(
    /before the date of the decision/
  );
  read.decisionDate = day(-5);
  await expect(w.decide(c.id, 1000, over)).resolves.toMatchObject({
    decisionDate: day(-5),
  });
});

it('other services as before', async () => {
  const c = await w.newCase({ caseType: 'vbl_refund' });
  await expect(
    w.decide(c.id, 1000, { decisionDate: day(-4), ...dates })
  ).resolves.toMatchObject({ refundAmountEur: 1000 });
});
