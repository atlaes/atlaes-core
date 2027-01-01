/** The notification date is never before the decision (S5). */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PayoutFlowService } from '.';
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

it('other services as before', async () => {
  const c = await w.newCase({ caseType: 'vbl_refund' });
  await expect(
    w.decide(c.id, 1000, { decisionDate: day(-4), ...dates })
  ).resolves.toMatchObject({ refundAmountEur: 1000 });
});
