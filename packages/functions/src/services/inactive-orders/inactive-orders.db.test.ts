/**
 * Orders without an answer for 24 months (launch task 144), against
 * PostgreSQL. The days are played with `now`; mails are stubbed.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
} from '../../drizzle/schema/client-requests';
import { correctionHolds } from '../../drizzle/schema/correction-holds';
import {
  clientReminderItems,
  clientReminderMessageItems,
  clientReminderMessages,
} from '../../drizzle/schema/document-reminders';
import { drvObjections } from '../../drizzle/schema/drv-objections';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { eligibilityDecisions } from '../../drizzle/schema/eligibility-decisions';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import { inactiveOrderReviews } from '../../drizzle/schema/inactive-orders';
import { payoutReleases } from '../../drizzle/schema/payout';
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
import { askFormHelp } from '../client-reminders/client';
import { subjectOf } from '../client-reminders/evidence';
import {
  REMIND_OF_CHILD_RAISING,
  REMIND_OF_CLARIFICATION,
} from '../client-reminders/request-kinds';
import { openRequest } from '../client-requests/store';
import * as mail from '../email';
import {
  clearOpsSettingsCache,
  DEFAULT_DOCUMENT_REMINDERS,
  OpsSettingsService,
} from '../ops-settings';
import { addDaysIso } from '../payout-flow/deadlines';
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
  expect(task.detail).toContain(
    'No answer recorded in the platform since 15 February 2027'
  );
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

it('questions and the V0800 questionnaire are owed, but no e-mail asks for them', async () => {
  expect([REMIND_OF_CLARIFICATION, REMIND_OF_CHILD_RAISING]).toEqual([
    false,
    false,
  ]);
  const c = await ordered();
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
  await change(c, { lastCustomerActivityAt: at('2027-02-20') });
  const ASKED = {
    questions: 'Your insurance record',
    children: 'Raising children',
    files: 'Payslip',
  } as const;
  const requests: Record<string, string> = {};
  for (const [accepts, title] of Object.entries(ASKED)) {
    const { request } = await db.transaction((tx: any) =>
      openRequest(
        tx,
        {
          claimId: c.claimId,
          kind: 'evidence',
          title,
          text: 'Please answer.',
          accepts: accepts as keyof typeof ASKED,
        },
        { actorId: null }
      )
    );
    requests[accepts] = request.id;
  }
  await db
    .update(clientRequestEvents)
    .set({ createdAt: at('2027-03-01') })
    .where(inArray(clientRequestEvents.requestId, Object.values(requests)));

  const item = await listed(c, '2030-06-01');
  expect(item?.owed).toHaveLength(3);
  for (const title of Object.values(ASKED))
    expect(item?.owed).toContainEqual(expect.stringContaining(title));

  for (let day = '2027-03-02'; day < '2027-08-01'; day = addDaysIso(day, 1))
    await runDocumentReminders(at(day), [c.claimId]);
  const mailed = await db
    .select({ key: clientReminderItems.subjectKey })
    .from(clientReminderMessageItems)
    .innerJoin(
      clientReminderItems,
      eq(clientReminderItems.id, clientReminderMessageItems.itemId)
    )
    .innerJoin(
      clientReminderMessages,
      eq(clientReminderMessages.id, clientReminderMessageItems.messageId)
    )
    .where(eq(clientReminderMessages.claimId, c.claimId));
  const has = (id: string) =>
    mailed.some((m: { key: string }) => m.key.includes(id));
  // The engine did run: the ordinary request was in an e-mail.
  expect([
    has(requests.files),
    has(requests.questions),
    has(requests.children),
  ]).toEqual([true, false, false]);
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
  // It stands: not opened again, and not changed.
  expect((await run(c, '2032-01-01')).opened).toBe(0);
  await expect(
    decide({ version: 2, decision: 'continue', reason: 'They called' })
  ).rejects.toMatchObject({ status: 409 });
  // What the client does afterwards is shown, and changes nothing either.
  await change(c, { lastCustomerActivityAt: at('2029-03-05') });
  expect((await listed(c, '2029-03-06'))?.review?.answeredSince).toBe(true);
  await expect(decide({ version: 2 }, '2029-03-06')).rejects.toMatchObject({
    status: 409,
  });
  expect(await reviewOf(c)).toMatchObject({ ...END, version: 2 });
});

it('"goes on" cannot become "end" after an answer; the next period can', async () => {
  const c = await ordered();
  await run(c, '2029-02-15');
  const decide = (over: object, day: string) =>
    decideInactiveOrder(
      c.claimId,
      { ...END, ...over } as never,
      c.user.id,
      at(day)
    );
  await decide(
    { decision: 'continue', effectiveOn: null, version: 1 },
    '2029-03-01'
  );
  await change(c, { lastCustomerActivityAt: at('2029-03-05') });
  await expect(decide({ version: 2 }, '2029-03-06')).rejects.toMatchObject({
    status: 409,
  });
  expect((await reviewOf(c)).decision).toBe('continue');
});

it('after "goes on" a new review opens after another whole period', async () => {
  const c = await ordered();
  await run(c, '2029-02-15');
  await decideInactiveOrder(
    c.claimId,
    {
      decision: 'continue',
      reason: 'They called',
      effectiveOn: null,
      termsBasis: null,
      version: 1,
    },
    c.user.id,
    at('2029-03-01')
  );
  // Only with a reminder in the new period too.
  expect((await run(c, '2031-03-01')).opened).toBe(0);
  expect(await listed(c, '2031-02-28')).toMatchObject({ state: 'decided' });
  expect(await listed(c, '2031-03-01')).toMatchObject({
    state: 'no_reminder',
    countedFrom: '2029-03-01',
  });
  await db
    .update(clientReminderMessages)
    .set({ sentOn: '2029-03-10' })
    .where(eq(clientReminderMessages.claimId, c.claimId));
  expect((await run(c, '2031-02-28')).opened).toBe(0);
  expect((await run(c, '2031-03-01')).opened).toBe(1);
  expect((await run(c, '2031-03-02')).opened).toBe(0);
  expect((await taskOf(c)).status).toBe('open');
  // Still silent: the daily check leaves it open, and it can be decided.
  await StaffTaskSources.refresh(db, await taskOf(c));
  const review = await reviewOf(c);
  expect(review).toMatchObject({ state: 'open', countedFrom: '2029-03-01' });
  await decideInactiveOrder(
    c.claimId,
    { ...END, effectiveOn: '2031-04-01', version: review.version },
    c.user.id,
    at('2031-03-02')
  );
  const log = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, c.claimId),
        eq(auditLogs.action, 'inactive_order_decided')
      )
    );
  expect(log.some((l: any) => l.details.before?.reason === 'They called')).toBe(
    true
  );
});

/** Opened by the pension route, as of that day. */
async function requested(
  c: TestClaim,
  day: string,
  kind: 'evidence' | 'correction' = 'evidence'
) {
  const { request } = await db.transaction((tx: any) =>
    openRequest(
      tx,
      {
        claimId: c.claimId,
        kind,
        title: 'Payslip',
        text: 'Please upload the payslip.',
      },
      { actorId: null }
    )
  );
  await db
    .update(clientRequestEvents)
    .set({ createdAt: at(day) })
    .where(eq(clientRequestEvents.requestId, request.id));
  return request;
}

it('a call for help stops the clock until staff answer it', async () => {
  const c = await ordered();
  await askFormHelp(c.claimId, c.user.id, 'What do I sign?', at('2027-03-01'));
  // Logged on the real clock.
  await db
    .update(auditLogs)
    .set({ createdAt: at('2027-03-01') })
    .where(
      and(
        eq(auditLogs.resourceId, c.claimId),
        eq(auditLogs.action, 'client_form_help_asked')
      )
    );
  await change(c, { lastCustomerActivityAt: at('2027-03-01') });
  await db
    .update(clientReminderMessages)
    .set({ sentOn: '2027-06-01' })
    .where(eq(clientReminderMessages.claimId, c.claimId));
  // Four years without an answer from us: never the client's fault.
  expect((await run(c, '2031-03-01')).opened).toBe(0);
  expect(await listed(c, '2031-03-01')).toBeUndefined();
  // Settled after 100 days: those are not counted.
  await db
    .update(clientReminderItems)
    .set({ helpAskedAt: null })
    .where(eq(clientReminderItems.claimId, c.claimId));
  await audit(c, 'document_reminder_help_done', '2027-06-09', {
    kind: 'a1002',
    subjectKey: 'a1002',
    action: 'help_done',
  });
  expect((await run(c, '2029-06-08')).opened).toBe(0);
  expect((await run(c, '2029-06-09')).opened).toBe(1);
});

it('a call for help with a request stops the clock too', async () => {
  const c = await ordered();
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
  const request = await requested(c, '2027-02-15', 'correction');
  const asked = (on: string | null) =>
    db
      .update(clientRequests)
      .set({ helpAskedAt: on ? at(on) : null })
      .where(eq(clientRequests.id, request.id));
  const event = (action: string, day: string) =>
    db.insert(clientRequestEvents).values({
      requestId: request.id,
      round: request.round,
      action,
      byClient: action === 'help_asked',
      createdAt: at(day),
    } as never);
  await change(c, { lastCustomerActivityAt: at('2027-03-01') });
  await asked('2027-03-01');
  await event('help_asked', '2027-03-01');
  expect(await listed(c, '2031-03-01')).toBeUndefined();
  await asked(null);
  await event('help_done', '2027-03-11');
  expect(await listed(c, '2029-03-10')).toBeUndefined();
  expect(await listed(c, '2029-03-11')).toMatchObject({ stoppedDays: 10 });
});

it('closed time does not count: a reopening starts the clock again', async () => {
  const c = await ordered();
  const moved = (from: string, to: string, day: string) =>
    db.insert(claimWorkflowStates).values({
      claimId: c.claimId,
      previousState: from,
      state: to,
      createdAt: at(day),
    });
  await moved('submitted', 'rejected', '2027-03-15');
  await moved('rejected', 'submitted', '2029-01-15');
  // Reminded before the closing only: not the next day, nor any time soon.
  expect((await run(c, '2029-02-15')).opened).toBe(0);
  expect(await listed(c, '2029-02-15')).toBeUndefined();
  expect(await listed(c, '2031-01-14')).toBeUndefined();
  expect(await listed(c, '2031-01-15')).toMatchObject({
    state: 'no_reminder',
    countedFrom: '2029-01-15',
  });
});

it('a review that is open closes when the claim was reopened meanwhile', async () => {
  const c = await ordered();
  await run(c, '2029-02-15');
  await db.insert(claimWorkflowStates).values({
    claimId: c.claimId,
    previousState: 'rejected',
    state: 'submitted',
    createdAt: at('2029-02-20'),
  });
  await StaffTaskSources.refresh(db, await taskOf(c));
  expect((await taskOf(c)).status).toBe('done');
});

it('a reminder counts only for the item it names', async () => {
  const c = await ordered();
  const request = await requested(c, '2028-12-01');
  const [other] = await db
    .insert(clientReminderItems)
    .values({
      claimId: c.claimId,
      kind: 'evidence',
      subjectKey: subjectOf(request),
      requestId: request.id,
      label: 'Payslip',
      dayZero: '2028-12-01',
    })
    .returning();
  // The only e-mail named the payslip, not the certificate.
  const [message] = await db
    .update(clientReminderMessages)
    .set({ sentOn: '2028-12-10' })
    .where(eq(clientReminderMessages.claimId, c.claimId))
    .returning();
  await db
    .update(clientReminderMessageItems)
    .set({ itemId: other.id })
    .where(eq(clientReminderMessageItems.messageId, message.id));
  expect((await run(c, '2029-02-15')).opened).toBe(0);
  expect((await listed(c, '2029-02-15'))?.state).toBe('no_reminder');
});

it("the client's steps of the payout start the clock again", async () => {
  const c = await ordered();
  const staff = await g.newUser('admin');
  await db.insert(auditLogs).values({
    userId: staff.id,
    action: 'payout_decision_recorded',
    resource: 'claim',
    resourceId: c.claimId,
    createdAt: at('2028-06-01'),
  });
  // Recorded by staff: no sign of the client.
  expect((await listed(c, '2029-02-15'))?.state).toBe('due');
  for (const [action, day] of [
    ['payout_bank_details_confirmed', '2028-07-01'],
    ['payout_ze_signed', '2028-08-01'],
    ['payout_report_documents_added', '2028-09-01'],
  ]) {
    await audit(c, action, day, {});
    const until = `${Number(day.slice(0, 4)) + 2}${day.slice(4)}`;
    expect(await listed(c, '2029-02-15')).toBeUndefined();
    expect((await listed(c, until))?.countedFrom, action).toBe(day);
  }
  expect((await run(c, '2029-02-15')).opened).toBe(0);
});

/** Everything that stops the clock: 30 days, then the same thing again. */
const STOPS: Record<
  string,
  {
    says: RegExp;
    stop: (c: TestClaim, from: string, to: string | null) => Promise<unknown>;
  }
> = {
  'an eligibility check': {
    says: /eligibility/,
    stop: async (c, from, to) => {
      const add = (kind: 'requested' | 'eligible', day: string) =>
        db.insert(eligibilityDecisions).values({
          claimId: c.claimId,
          kind,
          reason: 'Test',
          createdAt: at(day),
        });
      await add('requested', from);
      if (to) await add('eligible', to);
    },
  },
  'a correction hold': {
    says: /hold for a correction/,
    stop: (c, from, to) =>
      db.insert(correctionHolds).values({
        claimId: c.claimId,
        reason: 'Test',
        filingState: 'released',
        openedAt: at(from),
        endedAt: to ? at(to) : null,
        endKind: to ? 'resumed' : null,
      }),
  },
  'an objection': {
    says: /objection/,
    stop: async (c, from, to) => {
      const [rejection] = await db
        .insert(drvRejections)
        .values({
          claimId: c.claimId,
          state: 'recorded',
          disposition: 'objection_submitted',
        } as never)
        .returning();
      await db.insert(drvObjections).values({
        rejectionId: rejection.id,
        filedOn: from,
        state: to ? 'resolved' : 'pending',
        ...(to ? { outcome: 'withdrawn', outcomeOn: to } : {}),
      } as never);
    },
  },
};
for (const [name, { says, stop }] of Object.entries(STOPS))
  it(`${name} is not counted, and nothing can be ended meanwhile`, async () => {
    const c = await ordered();
    await stop(c, '2027-05-01', '2027-05-31');
    expect((await run(c, '2029-03-16')).opened).toBe(0);
    expect((await run(c, '2029-03-17')).opened).toBe(1);
    // It begins again while the review is open.
    await stop(c, '2029-03-18', null);
    const day = '2029-03-20';
    const row = await listed(c, day);
    expect(row).toMatchObject({ state: 'open' });
    expect(row?.review?.blocksEnding).toMatch(says);
    const decide = (over: object) =>
      decideInactiveOrder(
        c.claimId,
        { ...END, version: 1, ...over } as never,
        c.user.id,
        at(day)
      );
    await expect(decide({})).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(says),
    });
    expect((await reviewOf(c)).state).toBe('open');
    await decide({ decision: 'continue' });
    expect((await reviewOf(c)).decision).toBe('continue');
  });

it('a claim hold and an open payout refuse "to be ended" too', async () => {
  const c = await ordered();
  await run(c, '2029-02-15');
  const end = () =>
    decideInactiveOrder(
      c.claimId,
      { ...END, version: 1 },
      c.user.id,
      at('2029-03-01')
    );
  await change(c, { submissionHold: 'manual_submission_required' });
  await expect(end()).rejects.toMatchObject({
    code: 'ending_blocked',
    message: expect.stringContaining('on hold'),
  });
  await change(c, { submissionHold: null });
  await db.insert(payoutReleases).values({
    claimId: c.claimId,
    amountReceivedEur: '100.00',
    valueDate: '2029-02-01',
    feeEur: '10.00',
    lawFirmFeeEur: '5.00',
    atlaesShareEur: '5.00',
    clientAmountEur: '90.00',
  });
  expect((await listed(c, '2029-03-01'))?.review?.blocksEnding).toMatch(
    /payout/
  );
  await expect(end()).rejects.toMatchObject({
    message: expect.stringContaining('payout'),
  });
  await db
    .update(payoutReleases)
    .set({ completedAt: at('2029-02-20') })
    .where(eq(payoutReleases.claimId, c.claimId));
  await end();
  expect((await reviewOf(c)).decision).toBe('end');
});

it('the wait for the filing date is not counted', async () => {
  const c = await ordered();
  const request = await requested(c, '2027-02-15', 'correction');
  const { windowDays } = await OpsSettingsService.identityWindow();
  // Opens on 26 May 2027, a hundred days after the order.
  await change(c, { fileFrom: addDaysIso('2027-05-26', windowDays) });
  await db
    .insert(identityWindows)
    .values({ claimId: c.claimId, waited: true })
    .onConflictDoUpdate({
      target: identityWindows.claimId,
      set: { waited: true },
    });
  expect(await listed(c, '2029-05-25')).toBeUndefined();
  const row = await listed(c, '2029-05-26');
  expect(row).toMatchObject({ countedFrom: '2027-02-15', stoppedDays: 100 });
  expect(row?.owed.join()).toContain(request.title);
});

it('a claim whose period is not over costs one query, not twenty', async () => {
  const queries = async (claims: TestClaim[]) => {
    clearOpsSettingsCache();
    const spy = vi.spyOn((db as any).session.client, 'unsafe');
    try {
      const found = await facts.basicsOf(
        await facts.ongoingClaims(claims.map((c) => c.claimId)),
        at('2029-02-01')
      );
      expect(found.size).toBe(claims.length);
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  };
  // The certificate's sequence asks once per claim; the rest is shared.
  const claims: TestClaim[] = [];
  for (let i = 0; i < 6; i++) {
    const c = await ordered(false);
    await g.upload(c.user.id, c.claimId, 'certified_id_form');
    await requested(c, '2027-02-15');
    claims.push(c);
  }
  const two = await queries(claims.slice(0, 2));
  expect(await queries(claims)).toBe(two + 4);
  const detailed = vi.spyOn(facts, 'factsOf');
  await runInactiveOrders(
    at('2029-02-14'),
    claims.map((c) => c.claimId)
  );
  expect(detailed).not.toHaveBeenCalled();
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
  vi.spyOn(facts, 'factsOf').mockImplementation(async (claim, ...rest) => {
    if (claim.id === broken.claimId) throw new Error('unreadable');
    return real(claim, ...rest);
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
