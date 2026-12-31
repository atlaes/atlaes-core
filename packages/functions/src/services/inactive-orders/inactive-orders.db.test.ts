/**
 * Orders without an answer for 24 months (launch task 144), against
 * PostgreSQL. The days are played with `now`; mails are stubbed.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { clientReminderMessages } from '../../drizzle/schema/document-reminders';
import { inactiveOrderReviews } from '../../drizzle/schema/inactive-orders';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { scheduledRuns } from '../../drizzle/schema/scheduled-runs';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { auditLogs } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { handler } from '../../inactive-orders-cron.handler';
import inactiveOrders from '../../routes/inactive-orders-admin';
import {
  claimRow,
  gprOrders,
  requestsAs,
  type TestClaim,
} from '../../test/gpr-order';
import { db } from '../../utils/db';
import { runDocumentReminders } from '../client-reminders';
import { openRequest } from '../client-requests/store';
import * as mail from '../email';
import {
  DEFAULT_DOCUMENT_REMINDERS,
  OpsSettingsService,
} from '../ops-settings';
import * as rawMail from '../payout-emails/send';
import { scheduledJobs } from '../scheduled-runs';
import { StaffRolesService } from '../staff-roles';
import { StaffTaskSources } from '../staff-tasks/sources';
import * as facts from './facts';
import {
  decideInactiveOrder,
  listInactiveOrders,
  openReviewByHand,
  runInactiveOrders,
} from './index';

const g = gprOrders('inactive');
const at = (day: string) => new Date(`${day}T07:45:00Z`);
let mails = 0;

const setting = (startsOn: string | null, months = 24) =>
  vi
    .spyOn(OpsSettingsService, 'inactiveOrders')
    .mockResolvedValue({ startsOn, months });

beforeEach(() => {
  mails = 0;
  vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockResolvedValue(true as never);
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(
    true as never
  );
  vi.spyOn(rawMail, 'sendRawPayoutEmail').mockImplementation((async () => {
    mails++;
    return true;
  }) as never);
  const startsOn = '2027-01-01';
  vi.spyOn(OpsSettingsService, 'documentReminders').mockResolvedValue({
    ...DEFAULT_DOCUMENT_REMINDERS,
    a1002: { ...DEFAULT_DOCUMENT_REMINDERS.a1002, startsOn },
    evidence: { ...DEFAULT_DOCUMENT_REMINDERS.evidence, startsOn },
  });
  setting('2027-01-01');
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => g.cleanUp());

const change = (c: TestClaim, values: object) =>
  db
    .update(claimsTable)
    .set(values as never)
    .where(eq(claimsTable.id, c.claimId));

/** Ordered on 15 February 2027, the certificate never came. */
async function ordered(reminded = true): Promise<TestClaim> {
  const c = await g.readyToOrder();
  await g.order(c);
  await db
    .update(refundOrders)
    .set({ placedAt: at('2027-02-15') })
    .where(eq(refundOrders.claimId, c.claimId));
  await change(c, { lastCustomerActivityAt: at('2027-02-15') });
  if (reminded) {
    await runDocumentReminders(at('2027-02-22'), [c.claimId]);
    expect(mails).toBe(1);
    mails = 0;
  }
  return c;
}
const run = (c: TestClaim, day: string) =>
  runInactiveOrders(at(day), [c.claimId]);
const taskOf = async (c: TestClaim) => {
  const rows = await db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, c.claimId),
        eq(staffTasks.type, 'inactive_order')
      )
    );
  expect(rows.length).toBeLessThan(2);
  return rows[0];
};
const reviewOf = async (c: TestClaim) =>
  (
    await db
      .select()
      .from(inactiveOrderReviews)
      .where(eq(inactiveOrderReviews.claimId, c.claimId))
  )[0];
const listed = async (c: TestClaim, day: string) =>
  (await listInactiveOrders(at(day))).orders.find(
    (o) => o.claimId === c.claimId
  );
const audit = (c: TestClaim, action: string, day: string, details: object) =>
  db.insert(auditLogs).values({
    userId: c.user.id,
    action,
    resource: 'claim',
    resourceId: c.claimId,
    details,
    createdAt: at(day),
  });
const END = {
  decision: 'end' as const,
  reason: 'No answer to three reminders',
  effectiveOn: '2029-04-01',
  termsBasis: 'Clause 1 of the test terms',
};

it('one task after 24 months, however often the job runs', async () => {
  const c = await ordered();
  const before = await claimRow(c.claimId);
  expect(await run(c, '2029-02-14')).toMatchObject({ opened: 0 });
  expect(await taskOf(c)).toBeUndefined();
  const [a, b] = await Promise.all([
    run(c, '2029-02-15'),
    run(c, '2029-02-15'),
  ]);
  expect(a.opened + b.opened).toBe(1);
  expect((await run(c, '2029-02-16')).opened).toBe(0);
  const task = await taskOf(c);
  expect(task).toMatchObject({
    status: 'open',
    title: 'Review inactive order',
    ownerId: null,
  });
  expect(task.detail).toContain('No answer since 15 February 2027.');
  expect(task.detail).toContain('Reminders sent: 22 February 2027.');
  // Nothing is ended and nobody is written to.
  expect(await claimRow(c.claimId)).toEqual(before);
  expect(mails).toBe(0);
});

it('opens nothing before the start date, but lists the order', async () => {
  const c = await ordered();
  for (const startsOn of [null, '2029-06-01']) {
    setting(startsOn);
    expect(await run(c, '2029-03-01')).toEqual({
      checked: 0,
      opened: 0,
      problems: [],
    });
  }
  expect(await taskOf(c)).toBeUndefined();
  expect(await listed(c, '2029-03-01')).toMatchObject({
    state: 'due',
    owedSince: '2027-02-15',
    orderedOn: '2027-02-15',
    review: null,
  });
  // An order older than the start date is reviewed from that day on.
  expect((await run(c, '2029-06-01')).opened).toBe(1);
});

it('the number of months is a setting', async () => {
  const c = await ordered();
  setting('2027-01-01', 12);
  expect((await run(c, '2028-02-14')).opened).toBe(0);
  expect((await run(c, '2028-02-15')).opened).toBe(1);
  expect((await reviewOf(c)).months).toBe(12);
});

it('no reminder on record: a manager opens it and says why', async () => {
  const c = await ordered(false);
  expect((await run(c, '2029-03-01')).opened).toBe(0);
  expect((await listed(c, '2029-03-01'))?.state).toBe('no_reminder');
  const manager = await g.newUser('admin');
  const byHand = () =>
    openReviewByHand(
      c.claimId,
      'E-mails before this platform',
      manager.id,
      at('2029-03-01')
    );
  await byHand();
  expect((await taskOf(c)).detail).toContain('E-mails before this platform');
  await expect(byHand()).rejects.toMatchObject({ status: 409 });
});

it('an e-mail the mail service never confirmed is no reminder', async () => {
  const c = await ordered();
  await db
    .update(clientReminderMessages)
    .set({ sentAt: null })
    .where(eq(clientReminderMessages.claimId, c.claimId));
  expect((await run(c, '2029-03-01')).opened).toBe(0);
});

it('counts a request of staff without reminders too', async () => {
  const c = await ordered();
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
  await change(c, { lastCustomerActivityAt: at('2027-02-20') });
  expect(await listed(c, '2029-06-01')).toBeUndefined();
  // Made today, on the real clock.
  await db.transaction((tx: any) =>
    openRequest(
      tx,
      {
        claimId: c.claimId,
        kind: 'correction',
        title: 'Passport page',
        text: 'Please upload the page again.',
        documentRole: 'passport',
      },
      { actorId: null }
    )
  );
  expect(await listed(c, '2030-06-01')).toMatchObject({
    state: 'no_reminder',
    countedFrom: '2027-02-20',
    owed: [expect.stringContaining('Passport page')],
  });
});

it('holds and pauses are not counted', async () => {
  const c = await ordered();
  // Ten days on hold and, later, twenty days of a pause ended early.
  for (const [action, day] of [
    ['submission_hold_set', '2027-05-01'],
    ['submission_hold_cleared', '2027-05-11'],
  ])
    await db.insert(claimWorkflowStates).values({
      claimId: c.claimId,
      state: 'submitted',
      metadata: { action },
      createdAt: at(day),
    });
  const pause = (day: string, until: string | null) =>
    audit(c, 'document_reminder_pause', day, { subjectKey: 'a1002', until });
  await pause('2027-06-01', '2027-08-01');
  await pause('2027-06-21', null);
  expect((await run(c, '2029-03-16')).opened).toBe(0);
  // On hold today: listed, no review.
  await change(c, { submissionHold: 'manual_submission_required' });
  expect((await run(c, '2029-03-17')).opened).toBe(0);
  expect(await listed(c, '2029-03-17')).toMatchObject({
    state: 'stopped',
    stoppedDays: 30,
    standsStill: 'The claim is on hold',
  });
  await expect(
    openReviewByHand(c.claimId, 'Test', c.user.id, at('2029-03-17'))
  ).rejects.toMatchObject({ status: 409 });
  await change(c, { submissionHold: null });
  expect((await run(c, '2029-03-17')).opened).toBe(1);
});

it('a contact pause without an end counts until it is lifted', async () => {
  const c = await ordered();
  await audit(c, 'payout_contact_paused', '2027-05-01', {
    reason: 'x',
    nextContactDate: null,
  });
  expect((await run(c, '2029-03-17')).opened).toBe(0);
  await audit(c, 'payout_contact_resumed', '2027-05-11', {});
  expect((await run(c, '2029-02-24')).opened).toBe(0);
  expect((await run(c, '2029-02-25')).opened).toBe(1);
});

it('closes when the client answers, and opens again after 24 more', async () => {
  const c = await ordered();
  await run(c, '2029-02-15');
  // Still silent: the daily check leaves it open.
  await StaffTaskSources.refresh(db, await taskOf(c));
  expect((await taskOf(c)).status).toBe('open');
  await change(c, { lastCustomerActivityAt: at('2029-02-20') });
  await StaffTaskSources.refresh(db, await taskOf(c));
  expect(await taskOf(c)).toMatchObject({ status: 'done' });
  expect((await reviewOf(c)).state).toBe('answered');
  // The reminder before the answer does not count for the next review.
  expect((await run(c, '2031-02-20')).opened).toBe(0);
  await db
    .update(clientReminderMessages)
    .set({ sentOn: '2029-03-10' })
    .where(eq(clientReminderMessages.claimId, c.claimId));
  expect((await run(c, '2031-02-20')).opened).toBe(1);
  expect((await taskOf(c)).status).toBe('open');
});

it('an ended claim has no review', async () => {
  const c = await ordered();
  await run(c, '2029-02-15');
  await change(c, { status: 'rejected' });
  await StaffTaskSources.refresh(db, await taskOf(c));
  expect((await taskOf(c)).status).toBe('cancelled');
  expect((await reviewOf(c)).state).toBe('ended');
  expect((await run(c, '2029-02-16')).checked).toBe(0);
});

it('a decision is recorded with its reason and ends nothing', async () => {
  const c = await ordered();
  const manager = await g.newUser('admin');
  await run(c, '2029-02-15');
  const before = await claimRow(c.claimId);
  const decide = (over: object, day = '2029-03-01') =>
    decideInactiveOrder(
      c.claimId,
      { ...END, version: 1, ...over },
      manager.id,
      at(day)
    );
  await expect(decide({ termsBasis: null })).rejects.toMatchObject({
    status: 400,
  });
  await expect(decide({ version: 7 })).rejects.toMatchObject({ status: 409 });
  await decide({});
  expect(await reviewOf(c)).toMatchObject({
    ...END,
    state: 'decided',
    decidedBy: manager.id,
  });
  const task = await taskOf(c);
  expect(task).toMatchObject({ status: 'done', closedBy: manager.id });
  expect(task.closeReason).toContain(END.reason);
  expect(await claimRow(c.claimId)).toEqual(before);
  expect(mails).toBe(0);
  // Never opened a second time; a manager can replace the decision.
  expect((await run(c, '2032-01-01')).opened).toBe(0);
  await decide({ version: 2, decision: 'continue', reason: 'They called' });
  expect(await reviewOf(c)).toMatchObject({
    decision: 'continue',
    termsBasis: null,
  });
  const log = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, c.claimId),
        eq(auditLogs.action, 'inactive_order_decided')
      )
    );
  expect(log).toHaveLength(2);
  expect(log.some((l: any) => l.details.before?.reason === END.reason)).toBe(
    true
  );
  // What the client does afterwards is shown.
  await change(c, { lastCustomerActivityAt: at('2029-03-05') });
  expect((await listed(c, '2029-03-06'))?.review?.answeredSince).toBe(true);
});

it('no decision once the client has answered', async () => {
  const c = await ordered();
  await run(c, '2029-02-15');
  await change(c, { lastCustomerActivityAt: at('2029-02-28') });
  await expect(
    decideInactiveOrder(
      c.claimId,
      { ...END, version: 1 },
      c.user.id,
      at('2029-03-01')
    )
  ).rejects.toMatchObject({ status: 409 });
  expect((await reviewOf(c)).state).toBe('answered');
  expect((await taskOf(c)).status).toBe('done');
});

it('one claim that fails does not stop the others', async () => {
  const broken = await ordered();
  const c = await ordered();
  const real = facts.factsOf;
  vi.spyOn(facts, 'factsOf').mockImplementation(async (claim, now) => {
    if (claim.id === broken.claimId) throw new Error('unreadable');
    return real(claim, now);
  });
  const result = await runInactiveOrders(at('2029-02-15'), [
    broken.claimId,
    c.claimId,
  ]);
  expect(result).toEqual({
    checked: 2,
    opened: 1,
    problems: [broken.claimId],
  });
  expect((await listInactiveOrders(at('2029-02-15'))).unreadable).toContain(
    broken.claimId
  );
});

it('managers only', async () => {
  const c = await ordered(false);
  const staff = await g.newUser('admin');
  const role = vi.spyOn(StaffRolesService, 'roleOf');
  const call = requestsAs('/inactive', inactiveOrders, staff, 'admin');
  const decision = `/claims/${c.claimId}/decision`;
  for (const as of ['case_manager', 'caller'] as const) {
    role.mockResolvedValue(as);
    expect((await call('')).status).toBe(403);
    expect((await call(decision, { ...END, version: 1 })).status).toBe(403);
    expect(
      (await call(`/claims/${c.claimId}/open`, { note: 'Test' })).status
    ).toBe(403);
  }
  role.mockResolvedValue('manager');
  const list = await call('');
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({ success: true, months: 24 });
  const bad = await call(decision, { decision: 'end', version: 1 });
  expect(bad.status).toBe(400);
  expect(await bad.json()).toMatchObject({ error: 'Give the reason' });
  const client = requestsAs('/inactive', inactiveOrders, c.user);
  expect((await client('')).status).toBe(403);
});

it('the job is recorded, and off without a start date', async () => {
  const jobNow = async () =>
    (await scheduledJobs()).find((j) => j.job === 'inactive_orders');
  setting(null);
  expect((await jobNow())?.state).toBe('off');
  const response = await handler({});
  expect(JSON.parse(response.body)).toMatchObject({ opened: 0 });
  await db
    .delete(scheduledRuns)
    .where(eq(scheduledRuns.job, 'inactive_orders'));
});

it('a new start date in the past is refused', async () => {
  const actor = { id: (await g.newUser('admin')).id };
  const save = (startsOn: string | null) =>
    OpsSettingsService.set('inactive_orders', { months: 24, startsOn }, actor);
  await expect(save('2020-01-01')).rejects.toThrow('in the past');
  expect((await save('2090-01-01')).value).toEqual({
    months: 24,
    startsOn: '2090-01-01',
  });
  await db.delete(opsSettings).where(eq(opsSettings.key, 'inactive_orders'));
});
