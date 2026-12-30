/**
 * Working day 12 of a missing Bescheid, against PostgreSQL: the same task
 * goes to the chosen person once, and that person is told once.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { staffTaskEvents, staffTasks } from '../../drizzle/schema/staff-tasks';
import { moneyWorld } from '../../test/money';
import * as notices from '../client-updates/emails/send';
import { OpsSettingsService } from '../ops-settings';
import { PayoutEmailService } from '../payout-emails';
import { PayoutFlowService } from '../payout-flow';
import { RefundDocumentsService } from '../payout-flow/refund-documents';
import { StaffTasksService } from '.';

const w = moneyWorld();
const mails: { to: string | null | undefined; subject: string }[] = [];
let before: unknown = null;
const on = (day: string) => new Date(`${day}T06:00:00Z`);

const setting = (escalateTo: object, teamLead: object | null = null) =>
  OpsSettingsService.set(
    'refund_documents',
    { escalateTo, teamLead },
    { id: w.ids.manager }
  );

beforeAll(async () => {
  await w.start();
  const [row] = await db
    .select()
    .from(opsSettings)
    .where(eq(opsSettings.key, 'refund_documents'));
  before = row?.value ?? null;
  vi.spyOn(notices, 'sendTaskNoticeEmail').mockImplementation(async (m) => {
    mails.push(m);
    return true;
  });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(opsSettings).where(eq(opsSettings.key, 'refund_documents'));
  if (before)
    await db
      .insert(opsSettings)
      .values({ key: 'refund_documents', value: before } as never);
  await w.stop();
});

/** A credit of 2 November without a decision, with its task of day 8. */
async function waiting(owner: string | null) {
  const c = await w.newCase();
  await PayoutFlowService.onFundsRecorded(c.id, {
    amountEur: 4250,
    valueDate: '2026-11-02',
  });
  // Recorded late: start again on day 8.
  await db.delete(staffTasks).where(eq(staffTasks.claimId, c.id));
  await db.delete(payoutTasks).where(eq(payoutTasks.claimId, c.id));
  await PayoutEmailService.run(c.id, on('2026-11-12'));
  const task = async () =>
    (
      await db
        .select()
        .from(staffTasks)
        .where(
          and(eq(staffTasks.claimId, c.id), eq(staffTasks.type, 'payout_alert'))
        )
    )[0];
  const t = await task();
  if (owner)
    await StaffTasksService.assign(t.id, { ownerId: owner, reason: 'Test' }, {
      id: w.ids.manager,
      role: 'manager',
    } as never);
  mails.length = 0;
  const escalate = () => PayoutEmailService.run(c.id, on('2026-11-18'));
  const changes = async () =>
    (
      await db
        .select()
        .from(staffTaskEvents)
        .where(eq(staffTaskEvents.taskId, t.id))
    ).filter((e) => e.reason === 'Escalated: still missing');
  return { c, t, task, escalate, changes };
}

describe('day 12', () => {
  it('goes to the first person once, urgent, with the history kept', async () => {
    await setting({ first: w.ids.manager, second: w.ids.case_manager });
    const x = await waiting(w.ids.case_manager);
    await Promise.all([x.escalate(), x.escalate()]);
    await x.escalate();
    const t = await x.task();
    expect(t).toMatchObject({
      id: x.t.id,
      ownerId: w.ids.manager,
      priority: 'urgent',
      dueDate: x.t.dueDate,
      status: 'open',
    });
    expect(await x.changes()).toMatchObject([
      {
        action: 'reassigned',
        fromValue: w.ids.case_manager,
        toValue: w.ids.manager,
        actorId: null,
      },
    ]);
    expect(mails).toMatchObject([
      {
        to: `money-manager-${w.tag}@example.com`,
        subject: expect.stringMatching(/^Escalated/),
      },
    ]);
    const { items } = await RefundDocumentsService.list(
      on('2026-11-18'),
      x.c.id
    );
    expect(items[0].owner).toBe(`money-manager-${w.tag}@example.com`);
    // A manager gives it back: the next run leaves it there.
    await StaffTasksService.assign(
      t.id,
      { ownerId: w.ids.case_manager, reason: 'Continues' },
      { id: w.ids.manager, role: 'manager' } as never
    );
    await PayoutEmailService.run(x.c.id, on('2026-11-19'));
    expect((await x.task()).ownerId).toBe(w.ids.case_manager);
    expect(mails).toHaveLength(1);
  });

  it('goes to the second person when the first had it', async () => {
    await setting({ first: w.ids.manager, second: w.ids.case_manager });
    const x = await waiting(w.ids.manager);
    await x.escalate();
    expect((await x.task()).ownerId).toBe(w.ids.case_manager);
  });

  it('nobody has the task, but the list names the first person: the second gets it', async () => {
    await setting({ first: w.ids.manager, second: w.ids.case_manager });
    const x = await waiting(null);
    await db
      .update(staffTasks)
      .set({ ownerId: null })
      .where(eq(staffTasks.id, x.t.id));
    const { items } = await RefundDocumentsService.list(
      on('2026-11-12'),
      x.c.id
    );
    await RefundDocumentsService.record(
      x.c.id,
      { key: items[0].key, owner: `money-manager-${w.tag}@example.com` },
      { id: w.ids.manager },
      on('2026-11-12')
    );
    await x.escalate();
    expect((await x.task()).ownerId).toBe(w.ids.case_manager);
  });

  it('nobody chosen, or somebody without the right: the owner stays, the team lead is told', async () => {
    const lead = { name: 'Lead', email: `lead-${w.tag}@example.com` };
    for (const first of [null, w.ids.caller]) {
      await setting({ first, second: null }, lead);
      const x = await waiting(w.ids.case_manager);
      await x.escalate();
      expect(await x.task()).toMatchObject({
        ownerId: w.ids.case_manager,
        priority: 'urgent',
      });
      expect(await x.changes()).toHaveLength(0);
      expect(mails.map((m) => m.to)).toEqual([lead.email]);
    }
  });
});
