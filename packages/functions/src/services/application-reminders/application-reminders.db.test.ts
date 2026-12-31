/**
 * The two reminders for an application without an order (to-do 43), against
 * PostgreSQL. Mails are stubbed.
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientReminderSends } from '../../drizzle/schema/client-reminders';
import { leads } from '../../drizzle/schema/leads';
import { privacyRequests } from '../../drizzle/schema/privacy';
import { scheduledRuns } from '../../drizzle/schema/scheduled-runs';
import { users } from '../../drizzle/schema/shared';
import { handler } from '../../application-reminders-cron.handler';
import router, {
  applicationRemindersAdmin,
} from '../../routes/application-reminders';
import {
  claimRow,
  gprOrders,
  requestsAs,
  type TestClaim,
} from '../../test/gpr-order';
import { ClaimsApplicationService } from '../claims-application';
import * as mail from '../email';
import { listEligibilityLeads } from '../leads/eligibility-list';
import { OpsSettingsService } from '../ops-settings';
import * as rawMail from '../payout-emails/send';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { reminderFigures, sendApplicationReminders } from './index';

const g = gprOrders('reminder');
const HOUR = 3_600_000;
let sent: { to: string; subject: string; text: string; html: string }[] = [];
let sending: ReturnType<typeof vi.spyOn>;
const startOn = (startsOn: string | null) =>
  vi
    .spyOn(OpsSettingsService, 'applicationReminders')
    .mockResolvedValue({ firstHours: 24, secondDays: 7, startsOn });

beforeEach(() => {
  sent = [];
  vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockResolvedValue(true as never);
  sending = vi.spyOn(rawMail, 'sendRawPayoutEmail').mockImplementation((async (
    m: any
  ) => {
    sent.push(m);
    return true;
  }) as never);
  startOn(addDaysIso(todayBerlin(), -30));
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => g.cleanUp());

const to = (c: TestClaim) => sent.filter((m) => m.to === c.user.email);
/** Began the application; the last own step was this long ago. */
async function begun(hoursAgo: number): Promise<TestClaim> {
  const c = await g.draft();
  await ClaimsApplicationService.updateClaim(c.claimId, c.user.id, {
    claimType: 'own_refund',
    firstName: 'Juan',
  } as never);
  await lastStep(c, hoursAgo);
  return c;
}
const lastStep = (c: TestClaim, hoursAgo: number) =>
  db
    .update(claimsTable)
    .set({ lastCustomerActivityAt: new Date(Date.now() - hoursAgo * HOUR) })
    .where(eq(claimsTable.id, c.claimId));
const later = (hours: number) => new Date(Date.now() + hours * HOUR);

it('two e-mails with the texts of the handover, never a third', async () => {
  const c = await begun(24.2);
  await Promise.all([sendApplicationReminders(), sendApplicationReminders()]);
  await sendApplicationReminders();
  expect(to(c)).toHaveLength(1);
  const [first] = to(c);
  expect(first.subject).toBe('Your German pension refund application is saved');
  expect(first.text).toContain('Hi Juan,');
  expect(first.text).toContain(`Continue my application: `);
  expect(first.text).toContain(`/claims/${c.claimId}`);
  expect(first.text).toContain('Best regards,\nGermany Pension Refund Team');
  expect(first.text).toMatch(
    /Stop application reminders: \S+\/stop-reminders\?token=[0-9a-f]{48}\n/
  );
  await sendApplicationReminders(later(6 * 24));
  expect(to(c)).toHaveLength(2);
  expect(to(c)[1].subject).toBe(
    'Any questions about your German pension refund?'
  );
  // Progress afterwards gives no new allowance.
  await lastStep(c, 0);
  for (const h of [24.5, 7 * 24 + 0.5])
    await sendApplicationReminders(later(h));
  expect(to(c)).toHaveLength(2);
});

it('opening the application moves nothing; a new answer does', async () => {
  const c = await begun(30);
  const before = (await claimRow(c.claimId)).lastCustomerActivityAt!;
  await ClaimsApplicationService.getClaim(c.claimId, c.user.id);
  await ClaimsApplicationService.updateClaim(c.claimId, c.user.id, {
    firstName: 'Juan',
  } as never);
  expect((await claimRow(c.claimId)).lastCustomerActivityAt).toEqual(before);
  await ClaimsApplicationService.updateClaim(c.claimId, c.user.id, {
    lastName: 'Specimen',
  } as never);
  await sendApplicationReminders();
  expect(to(c)).toHaveLength(0);
});

it('off until a start date is set', async () => {
  const c = await begun(24.2);
  startOn(null);
  expect(await sendApplicationReminders()).toEqual({
    due: 0,
    sent: 0,
    failed: 0,
  });
  startOn(addDaysIso(todayBerlin(), 1));
  await sendApplicationReminders();
  expect(to(c)).toHaveLength(0);
});

it('not to someone who ordered, stopped, cannot apply or has not begun', async () => {
  const empty = await g.draft();
  const ordered = await g.readyToOrder();
  await g.order(ordered);
  await lastStep(ordered, 24.2);
  const ended = await begun(24.2);
  await db
    .update(claimsTable)
    .set({ status: 'rejected' })
    .where(eq(claimsTable.id, ended.claimId));
  const notNow = await begun(24.2);
  await db.insert(leads).values({
    type: 'gpr-elig-review',
    email: notNow.user.email.toUpperCase(),
    result: 'NOT_NOW',
  } as never);
  const contact = await begun(24.2);
  await db
    .update(claimsTable)
    .set({ contactPausedAt: new Date() })
    .where(eq(claimsTable.id, contact.claimId));
  const closed = await begun(24.2);
  await db
    .update(users)
    .set({ emailVerified: false })
    .where(eq(users.id, closed.user.id));
  await sendApplicationReminders();
  for (const c of [empty, ordered, ended, notNow, contact, closed])
    expect(to(c)).toHaveLength(0);
  await db
    .delete(leads)
    .where(eq(leads.email, notNow.user.email.toUpperCase()));
});

it('two applications of one person: only the one used last', async () => {
  const c = await begun(26);
  const { id } = await ClaimsApplicationService.createClaim(
    c.user.id,
    undefined,
    'drv_refund'
  );
  await lastStep({ ...c, claimId: id }, 24.2);
  await sendApplicationReminders();
  expect(to(c)).toHaveLength(1);
  expect(to(c)[0].text).toContain(`/claims/${id}`);
});

it('a failed e-mail is tried again', async () => {
  const c = await begun(24.2);
  sending.mockResolvedValueOnce(false as never);
  expect(await sendApplicationReminders()).toMatchObject({ failed: 1 });
  await sendApplicationReminders();
  expect(to(c)).toHaveLength(1);
});

it('the stop link stops, by its button only, and safely twice', async () => {
  const c = await begun(24.2);
  await sendApplicationReminders();
  const token = /token=([0-9a-f]+)/.exec(to(c)[0].text)![1];
  const call = requestsAs('/r', router, c.user);
  expect((await call('/stop')).status).toBe(404);
  expect((await call('/stop', { token: 'x' })).status).toBe(404);
  expect((await call('/stop', { token: '0'.repeat(48) })).status).toBe(404);
  expect((await call('/stop', { token })).status).toBe(200);
  expect((await call('/stop', { token })).status).toBe(200);
  await sendApplicationReminders(later(6 * 24));
  expect(to(c)).toHaveLength(1);
});

it('staff pause and resume; what fell due meanwhile is dropped', async () => {
  const c = await begun(24.2);
  await g.signUp(c, addDaysIso(todayBerlin(), 100));
  const admin = await g.newUser('admin');
  const staff = requestsAs('/a', applicationRemindersAdmin, admin, 'admin');
  const path = `/claims/${c.claimId}/pause`;
  const asClient = requestsAs('/a', applicationRemindersAdmin, c.user);
  expect((await asClient(path, { paused: true })).status).toBe(403);
  expect((await staff(path, {})).status).toBe(400);
  const row = async () =>
    (
      await listEligibilityLeads({
        type: 'signup',
        search: c.user.email,
        page: 1,
        limit: 25,
      })
    ).leads[0].signup!.reminders!;
  expect(await row()).toMatchObject({
    pausedAt: null,
    next: { kind: 'application_first' },
  });
  expect((await staff(path, { paused: true })).status).toBe(200);
  await sendApplicationReminders();
  expect(await row()).toMatchObject({ next: null, sent: [] });
  await staff(path, { paused: false });
  await sendApplicationReminders();
  expect(to(c)).toHaveLength(0);
  expect(await row()).toMatchObject({
    pausedAt: null,
    next: { kind: 'application_second' },
  });
});

it('counts who came back and who ordered after each e-mail', async () => {
  const before = await reminderFigures();
  const c = await g.readyToOrder();
  await lastStep(c, 24.2);
  await sendApplicationReminders(new Date(Date.now() - 60_000));
  expect(to(c)).toHaveLength(1);
  await g.order(c);
  const after = await reminderFigures();
  expect(after.application_first.sent).toBe(before.application_first.sent + 1);
  expect(after.application_first.returned).toBe(
    before.application_first.returned + 1
  );
  expect(after.application_first.ordered).toBe(
    before.application_first.ordered + 1
  );
  expect(after.application_second).toEqual(before.application_second);
});

it('the job records its run; both migrations can run twice', async () => {
  const response = await handler({});
  expect(response.statusCode).toBe(200);
  const runs = await db
    .select()
    .from(scheduledRuns)
    .where(eq(scheduledRuns.job, 'application_reminders'));
  expect(runs[0]).toMatchObject({ status: 'ok' });
  const n = (await db.select().from(clientReminderSends)).length;
  for (const name of ['0097_identity_windows', '0098_client_reminders']) {
    const text = readFileSync(
      fileURLToPath(
        new URL(`../../drizzle/migrations/${name}.sql`, import.meta.url)
      ),
      'utf8'
    );
    for (const part of text.split('--> statement-breakpoint'))
      await db.execute(sql.raw(part));
  }
  expect((await db.select().from(clientReminderSends)).length).toBe(n);
  const began = await db
    .select()
    .from(scheduledRuns)
    .where(eq(scheduledRuns.job, '_recording_began:application_reminders'));
  expect(began).toHaveLength(1);
});

it('the stop outlives the deleted application and counts for the next', async () => {
  const c = await begun(24.2);
  await sendApplicationReminders();
  const token = /token=([0-9a-f]+)/.exec(to(c)[0].text)![1];
  const call = requestsAs('/r', router, c.user);
  expect((await call('/stop', { token })).status).toBe(200);
  await ClaimsApplicationService.deleteClaim(c.claimId, c.user.id);
  const next = await ClaimsApplicationService.createClaim(
    c.user.id,
    undefined,
    'drv_refund'
  );
  await lastStep({ ...c, claimId: next.id }, 24.2);
  await sendApplicationReminders();
  expect(to(c)).toHaveLength(1);
  expect((await call('/stop', { token })).status).toBe(200);
});

it('not after a privacy request, open or done, also by address', async () => {
  const cases = [
    { kind: 'deletion' },
    { kind: 'deletion', status: 'completed', outcome: 'fulfilled' },
    { kind: 'correction' },
  ];
  for (const over of cases) {
    const c = await begun(24.2);
    const [row] = await db
      .insert(privacyRequests)
      .values({
        personEmail: c.user.email,
        receivedOn: todayBerlin(),
        receivedVia: 'email',
        responseDueOn: addDaysIso(todayBerlin(), 30),
        ...over,
      } as never)
      .returning();
    await sendApplicationReminders();
    expect(to(c)).toHaveLength(0);
    await db.delete(privacyRequests).where(eq(privacyRequests.id, row.id));
  }
});
