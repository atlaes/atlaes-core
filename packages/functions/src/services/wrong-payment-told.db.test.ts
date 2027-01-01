/** The task to tell a wrongly informed client opens at the stop (S8). */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { payoutReleases } from '../drizzle/schema/payout';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { moneyWorld } from '../test/money';
import { setInvoiceProviderForTests } from './invoicing';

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

const told = (claimId: string) =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.claimId, claimId),
        eq(payoutTasks.kind, 'wrong_payment_told')
      )
    );
async function booked(amount: number, invited: boolean) {
  const c = await w.newCase();
  const { lines } = await w.credits([[`Erstattung ${c.vsnr}`, amount]]);
  await w.assign(lines[0], c.id);
  const [r] = await w.releases(c.id);
  if (invited)
    await db
      .update(payoutReleases)
      .set({ invitedAt: new Date() })
      .where(eq(payoutReleases.id, r.id));
  const post = (
    what: 'stop' | 'undo' | 'resume',
    who: 'manager' | 'case_manager' = 'manager'
  ) =>
    w.call(
      who,
      'POST',
      `/admin/payout/claims/${c.id}/releases/${r.id}/assignment/${what}`,
      { reason: 'Another name in the letter', evidence: 'Letter' }
    );
  return { c, post };
}

it('opens at the stop, and stays one task when the payment is taken back', async () => {
  const { c, post } = await booked(3101, true);
  expect((await post('stop', 'case_manager')).body).toMatchObject({
    stopped: true,
  });
  const [t] = await told(c.id);
  expect(t).toMatchObject({ status: 'open', urgent: true });
  expect(t.detail).toMatch(/EUR 3101\.00 that may not belong to them/);
  // On the list of the staff as well.
  expect(
    await db.select().from(staffTasks).where(eq(staffTasks.sourceId, t.id))
  ).toMatchObject([{ status: 'open', claimId: c.id }]);
  await post('stop', 'case_manager');
  expect(await told(c.id)).toHaveLength(1);

  // Done meanwhile: what the client has to hear now is something else.
  await db
    .update(payoutTasks)
    .set({ status: 'done', resolvedAt: new Date() })
    .where(eq(payoutTasks.id, t.id));
  expect((await post('undo')).body).toMatchObject({ undone: true });
  expect(await told(c.id)).toMatchObject([
    { id: t.id, status: 'open', detail: expect.stringMatching(/taken back/) },
  ]);
});

it('nobody told, no task; the payout goes on, the task ends', async () => {
  const quiet = await booked(3102, false);
  await quiet.post('stop');
  expect(await told(quiet.c.id)).toHaveLength(0);

  const { c, post } = await booked(3103, true);
  await post('stop');
  expect((await post('resume')).body).toMatchObject({ resumed: true });
  expect(await told(c.id)).toMatchObject([{ status: 'done' }]);
  await post('stop');
  expect(await told(c.id)).toMatchObject([{ status: 'open' }]);
});
