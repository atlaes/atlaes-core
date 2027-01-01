/**
 * Reminders for the A1002 (to-do 47) and for other documents of the first
 * application (48), against PostgreSQL. The days are played with `now`;
 * mails and S3 are stubbed.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimDocuments,
  claimsTable,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
} from '../../drizzle/schema/client-requests';
import {
  clientFormDeliveries,
  clientReminderItems,
  clientReminderMessages,
} from '../../drizzle/schema/document-reminders';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { privacyRequests } from '../../drizzle/schema/privacy';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { scheduledRuns } from '../../drizzle/schema/scheduled-runs';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { handler } from '../../document-reminders-cron.handler';
import claimsRouter from '../../routes/claims';
import remindersAdmin from '../../routes/document-reminders';
import { gprOrders, requestsAs, type TestClaim } from '../../test/gpr-order';
import { ClaimReviewService } from '../claim-review';
import { ContractWithdrawalService } from '../contract-withdrawal';
import { StaffRolesService } from '../staff-roles';
import {
  answerRequest,
  askForHelp,
  askForMoreTime,
} from '../client-requests/client';
import {
  closeRequest,
  openRequest,
  reopenRequest,
  type NewRequest,
} from '../client-requests/store';
import * as mail from '../email';
import * as identityState from '../identity-window/state';
import {
  DEFAULT_DOCUMENT_REMINDERS,
  OpsSettingsService,
} from '../ops-settings';
import * as rawMail from '../payout-emails/send';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { StaffTaskSources } from '../staff-tasks/sources';
import { a1002Kind } from './a1002';
import { runDocumentReminders } from './index';
import { remindersView } from './staff';
import * as stops from './stops';

const g = gprOrders('reminders');
let sent: { to: string; subject: string; text: string }[] = [];
let sending: ReturnType<typeof vi.spyOn>;

const at = (day: string) => new Date(`${day}T07:30:00Z`);
const switchOn = (startsOn: string | null) =>
  vi.spyOn(OpsSettingsService, 'documentReminders').mockResolvedValue({
    a1002: { ...DEFAULT_DOCUMENT_REMINDERS.a1002, startsOn },
    evidence: { ...DEFAULT_DOCUMENT_REMINDERS.evidence, startsOn },
  });

beforeEach(() => {
  sent = [];
  vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockResolvedValue(true as never);
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(
    true as never
  );
  sending = vi.spyOn(rawMail, 'sendRawPayoutEmail').mockImplementation((async (
    m: any
  ) => {
    sent.push(m);
    return true;
  }) as never);
  switchOn('2027-01-01');
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => g.cleanUp());

async function ordered(day = '2027-02-15'): Promise<TestClaim> {
  const c = await g.readyToOrder();
  await g.order(c);
  await db
    .update(refundOrders)
    .set({ placedAt: at(day) })
    .where(eq(refundOrders.claimId, c.claimId));
  return c;
}
/** Runs the job on each of these days; returns "day: what happened". */
async function play(c: TestClaim, from: string, days: number) {
  const log: string[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDaysIso(from, i);
    const before = sent.length;
    const r = await runDocumentReminders(at(day), [c.claimId]);
    for (const m of sent.slice(before)) log.push(`${day} ${m.subject}`);
    if (r.followUps) log.push(`${day} task`);
  }
  return log;
}
const tasks = (c: TestClaim) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, c.claimId),
        eq(staffTasks.type, 'document_follow_up')
      )
    );
const openTasks = async (c: TestClaim) =>
  (await tasks(c)).filter((t: any) => t.status === 'open');
const itemsIn = (c: TestClaim) =>
  db
    .select()
    .from(clientReminderItems)
    .where(eq(clientReminderItems.claimId, c.claimId));
const client = (c: TestClaim) => requestsAs('/claims', claimsRouter, c.user);

const SUBJECTS = {
  d7before: 'One more step before we can file your pension refund claim',
  d7: 'A quick reminder about your identity certificate',
  d14: 'Do you need help confirming your identity?',
  d28: 'Do you need more time to complete your identity confirmation?',
  o3: 'A few more steps to complete your pension refund application',
  o7: 'Do you need help with your documents?',
  o14: 'Do you need a little more time?',
};

/** Asked for by staff on this day. */
async function ask(c: TestClaim, day: string, over: Partial<NewRequest> = {}) {
  return db.transaction(async (tx: any) => {
    const { request } = await openRequest(
      tx,
      {
        claimId: c.claimId,
        kind: 'evidence',
        title: 'Payslip 2019',
        text: 'Please upload one payslip from 2019.',
        ...over,
      },
      { actorId: null }
    );
    await tx
      .update(clientRequestEvents)
      .set({ createdAt: at(day) })
      .where(eq(clientRequestEvents.requestId, request.id));
    return request.id as string;
  });
}
/** Leaves only the other documents: the certificate is on file. */
const withCertificate = async (c: TestClaim) => {
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
};

// ------------------------------------------------------------- the A1002

it('the example of the handover: 22 Feb, 1 Mar, 15 Mar and one task', async () => {
  const c = await ordered();
  expect(await play(c, '2027-02-15', 45)).toEqual([
    `2027-02-22 ${SUBJECTS.d7before}`,
    `2027-03-01 ${SUBJECTS.d14}`,
    `2027-03-15 ${SUBJECTS.d28}`,
    '2027-03-22 task',
  ]);
  expect(sent[0].to).toBe(c.user.email);
  expect(sent[0].text).toContain('Hi Juan,');
  expect(sent[0].text).toContain(`/claims/${c.claimId}`);
  expect(sent[0].text).not.toContain('undefined');
  const [task, ...more] = await openTasks(c);
  expect(more).toEqual([]);
  expect(task.title).toBe(
    'Follow up on incomplete application: identity confirmation'
  );
  expect(task.detail).toContain('(since 15 February 2027)');
  expect(task.detail).toContain(
    'Reminders sent: 22 February 2027, 1 March 2027, 15 March 2027.'
  );
});

it('switched off: nothing is written, sent or opened', async () => {
  switchOn(null);
  const c = await ordered();
  expect(await play(c, '2027-02-22', 1)).toEqual([]);
  expect(await play(c, '2027-03-22', 1)).toEqual([]);
  expect(await itemsIn(c)).toEqual([]);
});

it('a case past its days at the start gets nothing for them', async () => {
  switchOn('2027-03-02');
  const c = await ordered();
  expect(await play(c, '2027-03-02', 30)).toEqual([
    `2027-03-15 ${SUBJECTS.d28}`,
    '2027-03-22 task',
  ]);
  switchOn('2027-04-10');
  const old = await ordered();
  expect(await play(old, '2027-04-10', 5)).toEqual([]);
  expect(await tasks(old)).toEqual([]);
});

it('two runs at once and a second run send one e-mail', async () => {
  const c = await ordered();
  await Promise.all([
    runDocumentReminders(at('2027-02-22'), [c.claimId]),
    runDocumentReminders(at('2027-02-22'), [c.claimId]),
  ]);
  await runDocumentReminders(at('2027-02-22'), [c.claimId]);
  await runDocumentReminders(at('2027-02-23'), [c.claimId]);
  expect(sent).toHaveLength(1);
});

it('a failed e-mail is tried on the next day, not later', async () => {
  const c = await ordered();
  sending.mockResolvedValue(false as never);
  const r = await runDocumentReminders(at('2027-02-22'), [c.claimId]);
  expect(r).toMatchObject({ due: 1, sent: 0, failed: 1 });
  expect(
    await db
      .select()
      .from(clientReminderMessages)
      .where(eq(clientReminderMessages.claimId, c.claimId))
  ).toEqual([]);
  sending.mockImplementation((async (m: any) => !!sent.push(m)) as never);
  expect(await play(c, '2027-02-23', 1)).toHaveLength(1);
});

it('nothing once the certificate is on file, and the task closes', async () => {
  const c = await ordered();
  await runDocumentReminders(at('2027-03-22'), [c.claimId]);
  expect(await openTasks(c)).toHaveLength(1);
  // The upload itself closes it, through the client's own route.
  const id = await g.upload(c.user.id, c.claimId, 'certified_id_form');
  const { onOrderPaperReceived } = await import('../order-papers');
  await onOrderPaperReceived(c.claimId, 'certified_id_form', {
    userId: c.user.id,
    documentId: id,
    fileName: 'a1002.pdf',
  });
  expect(await openTasks(c)).toEqual([]);
  expect(await play(c, '2027-03-23', 3)).toEqual([]);
  expect((await itemsIn(c))[0].inactiveSince).toBe('2027-03-23');
});

it('an early order counts from the invitation, not from the order', async () => {
  const c = await ordered('2026-12-01');
  await db
    .update(claimsTable)
    .set({ fileFrom: '2027-04-01' })
    .where(eq(claimsTable.id, c.claimId));
  const window = (set: object) =>
    db
      .insert(identityWindows)
      .values({ claimId: c.claimId, waited: true, ...set })
      .onConflictDoUpdate({ target: identityWindows.claimId, set });
  await window({ waited: true });
  // The step is open since 15 February, but nobody has asked the client.
  expect(await play(c, '2027-02-10', 20)).toEqual([]);
  await window({ invitedAt: at('2027-03-02'), invitedFileFrom: '2027-04-01' });
  expect(await play(c, '2027-03-02', 10)).toEqual([
    `2027-03-09 ${SUBJECTS.d7before}`,
  ]);
  // A reported change is with staff: no e-mail until they checked it.
  const changes = { residence: true, citizenship: false, work: false };
  await window({ answeredAt: at('2027-03-12'), changes });
  expect(await play(c, '2027-03-12', 10)).toEqual([]);
  await window({ checkedAt: at('2027-03-22') });
  expect(await play(c, '2027-03-22', 40)).toEqual([
    `2027-04-05 ${SUBJECTS.d14}`,
    `2027-04-19 ${SUBJECTS.d28}`,
    '2027-04-26 task',
  ]);
});

it('held, on a break or with a privacy request: no e-mail', async () => {
  const set = (c: TestClaim, values: object) =>
    db
      .update(claimsTable)
      .set(values as never)
      .where(eq(claimsTable.id, c.claimId));
  const c = await ordered();
  await set(c, { submissionHold: 'manual_submission_required' });
  expect(await play(c, '2027-02-22', 1)).toEqual([]);
  expect(await play(c, '2027-03-22', 1)).toEqual([]);
  // The task follows once the hold ends.
  await set(c, { submissionHold: null });
  expect(await play(c, '2027-03-25', 1)).toEqual(['2027-03-25 task']);

  const p = await ordered();
  await db.insert(privacyRequests).values({
    kind: 'access',
    claimId: p.claimId,
    userId: p.user.id,
    personEmail: p.user.email,
    receivedOn: '2027-02-01',
    receivedVia: 'email',
    responseDueOn: '2027-03-01',
  } as never);
  expect(await play(p, '2027-02-22', 1)).toEqual([]);
  expect(await play(p, '2027-03-22', 1)).toEqual(['2027-03-22 task']);
  await db
    .delete(privacyRequests)
    .where(eq(privacyRequests.claimId, p.claimId));
});

it('the wording follows what the client really downloaded', async () => {
  const deliveries = (c: TestClaim) =>
    db
      .select()
      .from(clientFormDeliveries)
      .where(eq(clientFormDeliveries.claimId, c.claimId));
  // Asked for, never confirmed: neutral.
  const c = await ordered();
  expect((await client(c)(`/${c.claimId}/forms/a1002`)).status).toBe(200);
  expect((await deliveries(c))[0].confirmedAt).toBeNull();
  await play(c, '2027-02-22', 1);
  expect(sent[0].subject).toBe(SUBJECTS.d7);
  expect(sent[0].text).toContain('If you still need the form');
  // Received by the browser: "already had it confirmed?".
  const posted = await client(c)(`/${c.claimId}/identity-form-downloaded`, {});
  expect(posted.status).toBe(200);
  expect((await deliveries(c))[0].confirmedAt).not.toBeNull();
  await play(c, '2027-03-01', 1);
  expect(sent[1].text).toContain('View instructions and upload certificate');
  // The details changed: the client has an old version.
  const d = await ordered();
  await client(d)(`/${d.claimId}/forms/a1002`);
  await client(d)(`/${d.claimId}/identity-form-downloaded`, {});
  await play(d, '2027-02-22', 1);
  expect(sent[2].text).toContain('leave section A3 unsigned');
  await db
    .update(claimsTable)
    .set({ currentCity: 'Another City' })
    .where(eq(claimsTable.id, d.claimId));
  await play(d, '2027-03-01', 1);
  expect(sent[3].text).toContain('If you still need the form');
});

// ------------------------------------------- help and more time (A1002)

it('"I need help" opens one task at once, also when switched off', async () => {
  switchOn(null);
  const c = await ordered(addDaysIso(todayBerlin(), -2));
  const other = await g.newUser();
  const stranger = requestsAs('/claims', claimsRouter, other);
  const path = `/${c.claimId}/identity`;
  expect((await stranger(`${path}/help`, {})).status).toBe(404);
  expect((await stranger(`${path}/questions`)).status).toBe(404);

  const r = await client(c)(`${path}/help`, { message: 'No notary here' });
  expect(r.status).toBe(200);
  expect(((await r.json()) as any).questions.helpAskedAt).toBeTruthy();
  await client(c)(`${path}/help`, { message: 'No notary here' });
  await client(c)(`${path}/help`, { message: 'The consulate is closed' });
  const open = await openTasks(c);
  expect(open).toHaveLength(1);
  expect(open[0].detail).toContain('The client asked for help.');
  expect((await itemsIn(c))[0].helpMessage).toBe(
    'No notary here\n\nThe consulate is closed'
  );
  // The daily check leaves it open.
  await StaffTaskSources.refresh(db, open[0]);
  expect(await openTasks(c)).toHaveLength(1);

  // Before the step is open there is nothing to ask.
  const early = await ordered();
  await db
    .update(claimsTable)
    .set({ fileFrom: addDaysIso(todayBerlin(), 200) })
    .where(eq(claimsTable.id, early.claimId));
  await db
    .update(identityWindows)
    .set({ waited: true })
    .where(eq(identityWindows.claimId, early.claimId));
  expect(
    (await client(early)(`/${early.claimId}/identity/help`, {})).status
  ).toBe(409);
});

it('"I need more time": quiet until the day, no backlog', async () => {
  const today = todayBerlin();
  const c = await ordered(today);
  const day = (n: number) => addDaysIso(today, n);
  switchOn(day(-1));
  const post = (expectedDate: string) =>
    client(c)(`/${c.claimId}/identity/more-time`, { expectedDate });
  expect((await post(today)).status).toBe(400);
  expect((await post(day(400))).status).toBe(400);
  expect((await post(day(20))).status).toBe(200);
  expect(await play(c, today, 45)).toEqual([
    `${day(28)} ${SUBJECTS.d28}`,
    `${day(35)} task`,
  ]);
  // Asked again while the task is open: it waits for the new day.
  await db
    .update(clientReminderItems)
    .set({ expectedDate: day(60) })
    .where(eq(clientReminderItems.claimId, c.claimId));
  expect(await play(c, day(46), 5)).toEqual([]);
  expect(await openTasks(c)).toEqual([]);
  await play(c, day(60), 1);
  const [task] = await openTasks(c);
  expect(task.dueDate >= day(60)).toBe(true);
});

// ------------------------------------------------------- other documents

it('other documents: days 3, 7 and 14, one task on day 21', async () => {
  const c = await ordered();
  await withCertificate(c);
  const id = await ask(c, '2027-02-01');
  expect(await play(c, '2027-02-01', 30)).toEqual([
    `2027-02-04 ${SUBJECTS.o3}`,
    `2027-02-08 ${SUBJECTS.o7}`,
    `2027-02-15 ${SUBJECTS.o14}`,
    '2027-02-22 task',
  ]);
  expect(sent[0].text).toContain('Payslip 2019');
  expect(sent[0].text).toContain(`/account/tasks/${id}`);
  expect(sent[1].text).toContain('Please upload one payslip from 2019.');
  expect(await openTasks(c)).toHaveLength(1);
  // The answer closes it at once.
  await db
    .update(clientRequests)
    .set({ accepts: 'both' })
    .where(eq(clientRequests.id, id));
  await answerRequest(c.user.id, id, 'I do not have it any more.');
  expect(await openTasks(c)).toEqual([]);
});

it('the A1002 and the other documents run side by side', async () => {
  const c = await ordered('2027-02-01');
  await ask(c, '2027-02-01');
  // Asked for as a document too: still only in its own sequence.
  await ask(c, '2027-02-01', {
    title: 'Certificate',
    documentRole: 'certified_id_form',
  });
  expect(await play(c, '2027-02-01', 10)).toEqual([
    `2027-02-04 ${SUBJECTS.o3}`,
    `2027-02-08 ${SUBJECTS.d7before}`,
    `2027-02-08 ${SUBJECTS.o7}`,
  ]);
  expect(sent.map((m) => m.text).join()).not.toContain('Certificate\n');
});

it('one e-mail lists what is still missing and nothing else', async () => {
  const c = await ordered();
  await withCertificate(c);
  const first = await ask(c, '2027-02-01');
  await ask(c, '2027-02-02', { title: 'Marriage certificate' });
  await play(c, '2027-02-04', 1);
  expect(sent[0].text).toContain('Payslip 2019');
  expect(sent[0].text).toContain('Marriage certificate');
  expect(sent[0].text).toContain('/account/open-items');
  // The day-3 e-mail of the second one was the same e-mail.
  expect(await play(c, '2027-02-05', 3)).toEqual([]);
  // Settled just before the next one: not in it, and nothing begins again.
  await db.transaction((tx: any) =>
    closeRequest(tx, first, { actorId: null }, 'Found elsewhere')
  );
  expect(await play(c, '2027-02-08', 14)).toEqual([
    `2027-02-09 ${SUBJECTS.o7}`,
    `2027-02-16 ${SUBJECTS.o14}`,
  ]);
  expect(sent[1].text).not.toContain('Payslip 2019');
});

it('everything received: no empty e-mail', async () => {
  const c = await ordered();
  await withCertificate(c);
  const id = await ask(c, '2027-02-01');
  await play(c, '2027-02-04', 1);
  await db.transaction((tx: any) =>
    closeRequest(tx, id, { actorId: null }, 'Settled')
  );
  expect(await play(c, '2027-02-08', 20)).toEqual([]);
});

it('staff ask again: a new sequence of its own', async () => {
  const c = await ordered();
  await withCertificate(c);
  const id = await ask(c, '2027-02-01');
  await play(c, '2027-02-01', 23);
  await db.transaction(async (tx: any) => {
    await closeRequest(tx, id, { actorId: null }, 'Settled');
    await reopenRequest(tx, id, { actorId: null }, { reason: 'Page 2 please' });
    await tx
      .update(clientRequestEvents)
      .set({ createdAt: at('2027-03-01') })
      .where(
        and(
          eq(clientRequestEvents.requestId, id),
          eq(clientRequestEvents.action, 'reopened')
        )
      );
  });
  expect(await play(c, '2027-03-01', 5)).toEqual([`2027-03-04 ${SUBJECTS.o3}`]);
});

it('more time for one document leaves the others alone', async () => {
  const today = todayBerlin();
  const day = (n: number) => addDaysIso(today, n);
  switchOn(day(-10));
  const c = await ordered(today);
  await withCertificate(c);
  const first = await ask(c, today);
  await ask(c, today, { title: 'Marriage certificate' });
  await askForMoreTime(c.user.id, first, day(10));
  await play(c, day(3), 1);
  expect(sent[0].text).toContain('Marriage certificate');
  expect(sent[0].text).not.toContain('Payslip 2019');
  await play(c, day(14), 1);
  expect(sent[1].text).toContain('Payslip 2019');
  // Somebody helps with it already: no second task for that one.
  await askForHelp(c.user.id, first, null);
  await play(c, day(21), 1);
  const [task] = await openTasks(c);
  expect(task.detail).toContain('Marriage certificate');
  expect(task.detail).not.toContain('Payslip 2019');
});

it('not here: office requests, corrections and claims already filed', async () => {
  const c = await ordered();
  await withCertificate(c);
  await ask(c, '2027-02-01', { officeDeadline: '2027-04-01' });
  await ask(c, '2027-02-01', { kind: 'correction' });
  await ask(c, '2027-02-01', { kind: 'drv_request' });
  expect(await play(c, '2027-02-01', 25)).toEqual([]);
  const filed = await ordered();
  await withCertificate(filed);
  await ask(filed, '2027-02-01');
  await db
    .update(claimsTable)
    .set({ lawFirmSubmittedAt: at('2027-01-20') })
    .where(eq(claimsTable.id, filed.claimId));
  expect(await play(filed, '2027-02-01', 25)).toEqual([]);
});

// --------------------------------------------------------------- staff

it('staff see, pause, follow up and settle help; others may not', async () => {
  const today = todayBerlin();
  const day = (n: number) => addDaysIso(today, n);
  switchOn(day(-60));
  const c = await ordered(day(-35));
  const worker = await g.newUser('admin');
  const staff = requestsAs('/reminders', remindersAdmin, worker, 'admin');
  vi.spyOn(StaffRolesService, 'roleOf').mockResolvedValue('case_manager');
  const path = `/claims/${c.claimId}`;
  const change = async (body: object) => {
    const r = await staff(path, {
      kind: 'a1002',
      subjectKey: 'a1002',
      ...body,
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  expect(
    (await requestsAs('/reminders', remindersAdmin, c.user)(path)).status
  ).toBe(403);

  await runDocumentReminders(new Date(), [c.claimId]);
  expect(await openTasks(c)).toHaveLength(1);
  const view = ((await (await staff(path)).json()) as any).reminders;
  expect(view.status).toEqual(['Identity confirmation pending']);
  expect(view.formDownload).toBe('none');
  expect(view.sequences[0].items[0]).toMatchObject({
    dayZero: day(-35),
    ageDays: 35,
    next: null,
    followUp: { doneAt: null },
  });

  const done = { action: 'followed_up', note: 'Called the client' };
  expect((await change({ ...done, againOn: today })).status).toBe(400);
  expect((await change({ ...done, note: ' ', againOn: day(7) })).status).toBe(
    400
  );
  expect((await change({ ...done, againOn: day(7) })).status).toBe(200);
  expect(await openTasks(c)).toEqual([]);
  expect((await change({ ...done, againOn: day(7) })).status).toBe(409);
  // Still missing a week later: the same task opens again, no e-mail.
  sent = [];
  expect(await play(c, day(1), 9)).toEqual([`${day(7)} task`]);
  expect(await openTasks(c)).toHaveLength(1);
  expect(await tasks(c)).toHaveLength(1);

  await change({ action: 'pause', until: day(30) });
  expect(await openTasks(c)).toEqual([]);
  const resumed = await change({ action: 'pause', until: null });
  expect(resumed.body.reminders.sequences[0].items[0].pausedUntil).toBeNull();
  expect(await openTasks(c)).toHaveLength(1);

  expect((await change({ action: 'help_done' })).status).toBe(409);
  await client(c)(`/${c.claimId}/identity/help`, {});
  expect((await change({ action: 'help_done' })).status).toBe(200);
  expect((await change({ subjectKey: 'x', action: 'help_done' })).status).toBe(
    409
  );
});

// ------------------------------------------------- found in the review

/** Reading the identity step of this claim fails. */
const breakStep = (claimId: string, message = 'broken') => {
  const real = identityState.identityStepState;
  return vi
    .spyOn(identityState, 'identityStepState')
    .mockImplementation(async (claim, now) => {
      if (claim.id === claimId) throw new Error(message);
      return real(claim, now);
    });
};

it('one claim that fails does not stop the others', async () => {
  const broken = await ordered();
  const fine = await ordered();
  await withCertificate(fine);
  await ask(fine, '2027-02-19');
  const beside = await ordered();
  // Once found by its order, once by what is stored about it.
  await runDocumentReminders(at('2027-02-16'), [broken.claimId]);
  const broke = breakStep(broken.claimId);
  const ids = [broken.claimId, fine.claimId, beside.claimId];
  const r = await runDocumentReminders(at('2027-02-22'), ids);
  expect(sent.map((m) => m.to).sort()).toEqual(
    [fine.user.email, beside.user.email].sort()
  );
  expect(r.problems).toEqual([{ kind: 'a1002', claimId: broken.claimId }]);
  // Not taken for settled: it goes on once it can be read again.
  broke.mockRestore();
  expect((await itemsIn(broken))[0].inactiveSince).toBeNull();
  expect(await play(broken, '2027-02-23', 1)).toHaveLength(1);
});

it('a sequence that fails does not stop the next one', async () => {
  const c = await ordered();
  await withCertificate(c);
  await ask(c, '2027-02-19');
  vi.spyOn(a1002Kind, 'config').mockRejectedValue(new Error('broken'));
  const r = await runDocumentReminders(at('2027-02-22'), [c.claimId]);
  expect(r).toMatchObject({ sent: 1, problems: [{ kind: 'a1002' }] });
});

it('the run names the claim that failed, and nothing about the person', async () => {
  const c = await ordered();
  breakStep(c.claimId, 'invalid date for Juan juan@example.com');
  const res = await handler({});
  expect(res.statusCode).toBe(200);
  const [run] = await db
    .select()
    .from(scheduledRuns)
    .where(eq(scheduledRuns.job, 'document_reminders'))
    .orderBy(desc(scheduledRuns.startedAt))
    .limit(1);
  expect(run.status).toBe('ok');
  expect(run.error).toContain(`Claim ${c.claimId} could not be checked`);
  expect(run.error).not.toMatch(/juan/i);
  await db.delete(scheduledRuns).where(eq(scheduledRuns.id, run.id));
});

it('what is handed to staff today is not in the e-mail of that day', async () => {
  const c = await ordered();
  await withCertificate(c);
  await ask(c, '2027-02-01');
  await ask(c, '2027-02-19', { title: 'Marriage certificate' });
  expect(await play(c, '2027-02-22', 1)).toEqual([
    `2027-02-22 ${SUBJECTS.o3}`,
    '2027-02-22 task',
  ]);
  expect(sent[0].text).toContain('Marriage certificate');
  expect(sent[0].text).not.toContain('Payslip 2019');
  // The same when a person helps with it already: no second task.
  const h = await ordered();
  await withCertificate(h);
  const helped = await ask(h, '2027-02-01');
  await ask(h, '2027-02-19', { title: 'Marriage certificate' });
  await askForHelp(h.user.id, helped, null);
  await play(h, '2027-02-22', 1);
  expect(sent[1].text).not.toContain('Payslip 2019');
});

const setClaim = (c: TestClaim, values: object) =>
  db
    .update(claimsTable)
    .set(values as never)
    .where(eq(claimsTable.id, c.claimId));
const setWindow = (c: TestClaim, values: object) =>
  db
    .insert(identityWindows)
    .values({ claimId: c.claimId, waited: true, ...values })
    .onConflictDoUpdate({
      target: identityWindows.claimId,
      set: { waited: true, ...values },
    });
/** The check of the staff tasks, as the daily job runs it. */
const dailyCheck = async (c: TestClaim) => {
  for (const task of await openTasks(c))
    await StaffTaskSources.refresh(db, task);
};
/** Both follow-up tasks are open. */
async function withBothTasks(): Promise<TestClaim> {
  const c = await ordered();
  await ask(c, '2027-03-01');
  await runDocumentReminders(at('2027-03-22'), [c.claimId]);
  expect(await openTasks(c)).toHaveLength(2);
  return c;
}

it('a withdrawal closes the tasks at once and ends the reminders', async () => {
  const c = await withBothTasks();
  await ContractWithdrawalService.confirm({
    claimId: c.claimId,
    actorUserId: c.user.id,
  });
  expect((await tasks(c)).map((t: any) => t.status)).toEqual([
    'cancelled',
    'cancelled',
  ]);
  sent = [];
  expect(await play(c, '2027-03-23', 30)).toEqual([]);
});

it('withdrawn, closed or deleted: the daily check closes what is open', async () => {
  const withdrawn = await withBothTasks();
  await db.insert(contractWithdrawals).values({
    claimId: withdrawn.claimId,
    userId: withdrawn.user.id,
    email: withdrawn.user.email,
    policyVersion: 'test',
    declarationText: 'test',
    receivedAt: new Date(),
  } as never);
  const closed = await withBothTasks();
  await setClaim(closed, { status: 'rejected' });
  const deleted = await withBothTasks();
  await db
    .update(users)
    .set({ deletedAt: new Date() })
    .where(eq(users.id, deleted.user.id));
  for (const c of [withdrawn, closed, deleted]) {
    await dailyCheck(c);
    expect(await openTasks(c)).toEqual([]);
    expect(await play(c, '2027-04-20', 1)).toEqual([]);
  }
});

it('a call for help is closed by the withdrawal, reminders off', async () => {
  switchOn(null);
  const c = await ordered(addDaysIso(todayBerlin(), -2));
  await client(c)(`/${c.claimId}/identity/help`, {});
  expect(await openTasks(c)).toHaveLength(1);
  await ContractWithdrawalService.confirm({
    claimId: c.claimId,
    actorUserId: c.user.id,
  });
  expect(await openTasks(c)).toEqual([]);
});

it('a deleted account gets neither an e-mail nor a task', async () => {
  const c = await ordered();
  await ask(c, '2027-02-15');
  await db
    .update(users)
    .set({ deletedAt: new Date() })
    .where(eq(users.id, c.user.id));
  expect(await play(c, '2027-02-15', 45)).toEqual([]);
  expect(await tasks(c)).toEqual([]);
});

it('a document is named in three e-mails at most', async () => {
  const c = await ordered();
  await withCertificate(c);
  await ask(c, '2027-02-01');
  await ask(c, '2027-02-15', { title: 'Marriage certificate' });
  await play(c, '2027-02-01', 40);
  const naming = (what: string) => sent.filter((m) => m.text.includes(what));
  expect(naming('Payslip 2019')).toHaveLength(3);
  expect(naming('Marriage certificate')).toHaveLength(3);

  // Also when the e-mails that named it were those of others.
  sent = [];
  const d = await ordered();
  await withCertificate(d);
  await ask(d, '2027-02-01');
  await ask(d, '2027-02-06', { title: 'Marriage certificate' });
  await ask(d, '2027-02-10', { title: 'Birth certificate' });
  const log = await play(d, '2027-02-01', 40);
  for (const what of ['Payslip 2019', 'Marriage cert', 'Birth cert'])
    expect(naming(what).length).toBeLessThanOrEqual(3);
  // Each still ends with staff.
  expect(log.filter((l) => l.endsWith('task'))).toHaveLength(3);
});

it('the order waits again or a change is checked: the task closes', async () => {
  const today = todayBerlin();
  const day = (n: number) => addDaysIso(today, n);
  switchOn(day(-60));
  const c = await ordered(day(-35));
  const manager = await g.newUser('admin');
  await runDocumentReminders(new Date(), [c.claimId]);
  expect(await openTasks(c)).toHaveLength(1);
  // At the event …
  await ClaimReviewService.setFileFrom(c.claimId, manager.id, day(200));
  expect(await openTasks(c)).toEqual([]);

  // … and in the daily check, for both.
  const waiting = await ordered(day(-35));
  const checked = await ordered(day(-35));
  await runDocumentReminders(new Date(), [waiting.claimId, checked.claimId]);
  await setClaim(waiting, { fileFrom: day(200) });
  await setWindow(waiting, {});
  const changes = { residence: true, citizenship: false, work: false };
  await setWindow(checked, { answeredAt: new Date(), changes });
  for (const x of [waiting, checked]) {
    expect(await openTasks(x)).toHaveLength(1);
    await dailyCheck(x);
    expect(await openTasks(x)).toEqual([]);
  }
});

it('a start date in the past is refused, one that stands may stay', async () => {
  const manager = await g.newUser('admin');
  const actor = { id: manager.id, email: manager.email };
  const today = todayBerlin();
  const [before] = await db
    .select()
    .from(opsSettings)
    .where(eq(opsSettings.key, 'document_reminders'));
  const save = (startsOn: string | null, days = [7, 14, 28]) =>
    OpsSettingsService.set(
      'document_reminders',
      { a1002: { startsOn, days }, evidence: { startsOn: null } },
      actor as never
    );
  await expect(save(addDaysIso(today, -1))).rejects.toThrow(
    'The start date cannot be in the past'
  );
  await save(today);
  // Later on the day has passed; the days can still be changed.
  const old = addDaysIso(today, -90);
  await db
    .update(opsSettings)
    .set({ value: { a1002: { startsOn: old } } })
    .where(eq(opsSettings.key, 'document_reminders'));
  await save(old, [7, 14, 21]);
  // Off and on again: a new decision.
  await save(null);
  await expect(save(old)).rejects.toThrow('cannot be in the past');
  await db.delete(opsSettings).where(eq(opsSettings.key, 'document_reminders'));
  if (before) await db.insert(opsSettings).values(before);
});

it('a shorter window setting keeps the dates of client and staff', async () => {
  const c = await ordered('2026-12-01');
  await setClaim(c, { fileFrom: '2027-04-01' });
  await setWindow(c, {
    invitedAt: at('2027-02-15'),
    invitedFileFrom: '2027-04-01',
  });
  await runDocumentReminders(at('2027-02-20'), [c.claimId]);
  const dates = { expectedDate: '2027-03-20', pausedUntil: '2027-03-25' };
  await db
    .update(clientReminderItems)
    .set(dates)
    .where(eq(clientReminderItems.claimId, c.claimId));
  vi.spyOn(OpsSettingsService, 'identityWindow').mockResolvedValue({
    windowDays: 30,
    invitationStartsOn: null,
  } as never);
  expect(await play(c, '2027-03-02', 23)).toEqual([]);
  expect((await itemsIn(c))[0]).toMatchObject({
    ...dates,
    dayZero: '2027-02-15',
  });
});

it('a date after the new day zero survives a new round', async () => {
  const c = await ordered('2026-12-01');
  await setClaim(c, { fileFrom: '2027-04-01' });
  await setWindow(c, {
    invitedAt: at('2027-02-15'),
    invitedFileFrom: '2027-04-01',
  });
  await runDocumentReminders(at('2027-02-20'), [c.claimId]);
  await db
    .update(clientReminderItems)
    .set({ expectedDate: '2027-04-10', pausedUntil: '2027-02-28' })
    .where(eq(clientReminderItems.claimId, c.claimId));
  await setWindow(c, { invitedAt: at('2027-03-10') });
  await runDocumentReminders(at('2027-03-11'), [c.claimId]);
  expect((await itemsIn(c))[0]).toMatchObject({
    dayZero: '2027-03-10',
    expectedDate: '2027-04-10',
    pausedUntil: null,
  });
});

it('asked for again: the e-mail says what is wrong now', async () => {
  const c = await ordered();
  await withCertificate(c);
  const id = await ask(c, '2027-02-01');
  await db.transaction(async (tx: any) => {
    await closeRequest(tx, id, { actorId: null }, 'Settled');
    await reopenRequest(
      tx,
      id,
      { actorId: null },
      { reason: 'Page 2 is missing.' }
    );
    await tx
      .update(clientRequestEvents)
      .set({ createdAt: at('2027-03-01') })
      .where(
        and(
          eq(clientRequestEvents.requestId, id),
          eq(clientRequestEvents.action, 'reopened')
        )
      );
  });
  await play(c, '2027-03-08', 1);
  expect(sent[0].text).toContain('Page 2 is missing.');
  expect(sent[0].text).not.toContain('Please upload one payslip from 2019.');
});

it('an early order that was never invited ends with staff', async () => {
  const c = await ordered('2026-12-01');
  await setClaim(c, { fileFrom: '2027-04-01' });
  await setWindow(c, {});
  // Open since 15 February.
  expect(await play(c, '2027-02-10', 60)).toEqual(['2027-03-22 task']);
  const [task] = await openTasks(c);
  expect(task.detail).toContain('client not invited yet');
  // Invited after all: the reminders begin, and the task is settled.
  await setWindow(c, {
    invitedAt: at('2027-04-12'),
    invitedFileFrom: '2027-04-01',
  });
  expect(await play(c, '2027-04-12', 10)).toEqual([
    `2027-04-19 ${SUBJECTS.d7before}`,
  ]);
  expect(await openTasks(c)).toEqual([]);
});

it('no A1002 reminder for a claim that is filed already', async () => {
  const c = await ordered();
  await runDocumentReminders(at('2027-03-22'), [c.claimId]);
  await setClaim(c, { lawFirmSubmittedAt: at('2027-03-23') });
  await dailyCheck(c);
  expect(await openTasks(c)).toEqual([]);
  const d = await ordered();
  await db.execute(
    sql`update ${claimsTable} set submission_date = '2027-02-16' where id = ${d.claimId}`
  );
  expect(await play(d, '2027-02-15', 45)).toEqual([]);
});

it('the same date again changes nothing, and the log has a limit', async () => {
  switchOn(null);
  const c = await ordered(todayBerlin());
  const day = (n: number) => addDaysIso(todayBerlin(), n);
  const logged = async (action: string) =>
    (
      await db
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(
          and(eq(auditLogs.resourceId, c.claimId), eq(auditLogs.action, action))
        )
    ).length;
  const press = async (path: string, body: object) =>
    (await client(c)(`/${c.claimId}/identity/${path}`, body)).status;
  for (let i = 0; i < 15; i++)
    expect(await press('more-time', { expectedDate: day(10) })).toBe(200);
  expect(await logged('client_form_more_time')).toBe(1);
  for (let i = 0; i < 15; i++)
    expect(await press('more-time', { expectedDate: day(11 + i) })).toBe(200);
  expect(await logged('client_form_more_time')).toBe(10);
  expect((await itemsIn(c))[0].expectedDate).toBe(day(25));

  // Half an hour past midnight in Berlin is still the day before in UTC.
  await db
    .update(auditLogs)
    .set({
      createdAt: new Date(
        Date.parse(`${todayBerlin()}T00:00:00Z`) - 30 * 60_000
      ),
    })
    .where(eq(auditLogs.resourceId, c.claimId));
  expect(await press('more-time', { expectedDate: day(12) })).toBe(200);
  expect(await logged('client_form_more_time')).toBe(10);

  const help = [];
  for (let i = 0; i < 12; i++)
    help.push(await press('help', { message: `Question ${i}` }));
  expect(help).toEqual([...Array(10).fill(200), 409, 409]);
  expect(await logged('client_form_help_asked')).toBe(10);
});

it('a caller neither sees nor changes the reminders', async () => {
  const c = await ordered();
  const caller = await g.newUser('admin');
  const staff = requestsAs('/reminders', remindersAdmin, caller, 'admin');
  const role = vi.spyOn(StaffRolesService, 'roleOf');
  const path = `/claims/${c.claimId}`;
  const body = { kind: 'a1002', subjectKey: 'a1002', action: 'help_done' };
  role.mockResolvedValue('caller');
  expect((await staff(path)).status).toBe(403);
  expect((await staff(path, body)).status).toBe(403);
  role.mockResolvedValue('case_manager');
  expect((await staff(path)).status).toBe(200);
});

it('nothing goes out while an objection is pending', async () => {
  const pending = vi.spyOn(stops, 'objectionPending').mockResolvedValue(true);
  const c = await ordered();
  expect(await play(c, '2027-02-15', 45)).toEqual([]);
  expect(await tasks(c)).toEqual([]);
  expect((await remindersView(c.claimId, at('2027-02-22'))).onHold).toBe(true);
  pending.mockRestore();
  expect(await play(c, '2027-04-01', 1)).toEqual(['2027-04-01 task']);
});

it('an objection filed with the pension office stops them', async () => {
  const c = await ordered();
  await db.insert(drvRejections).values({
    claimId: c.claimId,
    state: 'recorded',
    disposition: 'objection_submitted',
  });
  expect(await play(c, '2027-02-15', 45)).toEqual([]);
});

it('knows the form of a client with an ID card as the current one', async () => {
  const c = await ordered();
  // The form leaves the passport line empty then (intake checks).
  const [passport] = await db
    .select({ id: claimDocuments.documentId })
    .from(claimDocuments)
    .where(
      and(
        eq(claimDocuments.claimId, c.claimId),
        eq(claimDocuments.documentRole, 'passport')
      )
    );
  await db
    .update(documents)
    .set({ ocrData: { documentType: 'national_id' } })
    .where(eq(documents.id, passport.id!));
  expect((await client(c)(`/${c.claimId}/forms/a1002`)).status).toBe(200);
  await client(c)(`/${c.claimId}/identity-form-downloaded`, {});
  const view = await remindersView(c.claimId, at('2027-02-16'));
  expect(view.formDownload).toBe('current');
});

it('a request to sign again is not chased as a missing document', async () => {
  const c = await ordered();
  await withCertificate(c);
  await db
    .update(claimsTable)
    .set({ handlingRoute: 'direct' })
    .where(eq(claimsTable.id, c.claimId));
  // As services/document-signing opens it on the direct route.
  await ask(c, '2027-02-01', {
    title: null,
    text: 'Your street was corrected. Please sign the form again.',
    accepts: 'signature',
  });
  // Days 3, 7 and 14: no e-mail; staff follow up on day 21.
  expect(await play(c, '2027-02-01', 23)).toEqual(['2027-02-22 task']);
  // A file asked for on the same claim still has its three e-mails.
  await ask(c, '2027-03-01');
  expect(
    (await play(c, '2027-03-01', 16)).filter((l) => !l.endsWith('task'))
  ).toEqual([
    `2027-03-04 ${SUBJECTS.o3}`,
    `2027-03-08 ${SUBJECTS.o7}`,
    `2027-03-15 ${SUBJECTS.o14}`,
  ]);
  for (const m of sent) expect(m.text).not.toContain('sign the form again');
});
