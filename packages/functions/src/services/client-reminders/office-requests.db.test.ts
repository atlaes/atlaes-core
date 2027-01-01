/**
 * Requests with a date (to-do 85), against PostgreSQL. The clock is set to
 * the day of the case; mails are stubbed.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { clientReminderStops } from '../../drizzle/schema/client-reminders';
import { clientRequests } from '../../drizzle/schema/client-requests';
import {
  clientContactLog,
  clientTaskDocuments,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';
import {
  clientReminderItems,
  clientReminderMessages,
} from '../../drizzle/schema/document-reminders';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import requestsAdmin from '../../routes/client-requests-admin';
import remindersAdmin from '../../routes/document-reminders';
import { gprOrders, requestsAs, type TestClaim } from '../../test/gpr-order';
import { StaffRolesService } from '../staff-roles';
import {
  accountRequests,
  answerRequest,
  askForHelp,
  askForMoreTime,
  uploadForRequest,
} from '../client-requests/client';
import { StaffRequests } from '../client-requests/staff';
import {
  claimEmail,
  closeRequest,
  openRequest,
  reopenRequest,
  type NewRequest,
} from '../client-requests/store';
import { ClientUpdatesService } from '../client-updates';
import * as mail from '../email';
import {
  documentRemindersSettingSchema,
  OpsSettingsService,
} from '../ops-settings';
import * as orders from '../orders';
import * as rawMail from '../payout-emails/send';
import { addDaysIso } from '../payout-flow/deadlines';
import { StaffTaskSources } from '../staff-tasks/sources';
import { a1002Kind } from './a1002';
import { evidenceKind } from './evidence';
import { runDocumentReminders } from './index';
import { mayBeReminded, REMIND_OF_CLARIFICATION } from './request-kinds';
import { officeRequestKind } from './office-requests';
import { remindersView } from './staff';
import * as stops from './stops';

const g = gprOrders('due-dates');
let sent: { to: string; subject: string; text: string }[] = [];
let sending: ReturnType<typeof vi.spyOn>;
let savedSetting: any[] = [];

const at = (day: string) => new Date(`${day}T07:30:00Z`);
const today = (day: string) => vi.setSystemTime(at(day));

/** Stored: the hook reads the setting through its own transaction. */
async function switchOn(
  startsOn: string | null,
  evidence: string | null = null,
  numbers: object = {},
  certificate: string | null = null
) {
  const value = documentRemindersSettingSchema.parse({
    a1002: { startsOn: certificate },
    evidence: { startsOn: evidence },
    officeRequests: { ...numbers, startsOn },
  });
  await db
    .insert(opsSettings)
    .values({ key: 'document_reminders', value } as never)
    .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
  // The other sequences read through a cache.
  vi.spyOn(OpsSettingsService, 'documentReminders').mockResolvedValue(value);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: at('2027-01-04') });
  savedSetting = await db
    .select()
    .from(opsSettings)
    .where(eq(opsSettings.key, 'document_reminders'));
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
  await switchOn('2027-01-01');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db.delete(opsSettings).where(eq(opsSettings.key, 'document_reminders'));
  if (savedSetting.length) await db.insert(opsSettings).values(savedSetting);
});
afterAll(() => g.cleanUp());

const set = (c: TestClaim, values: object) =>
  db
    .update(claimsTable)
    .set(values as never)
    .where(eq(claimsTable.id, c.claimId));

async function ordered(certificate = true): Promise<TestClaim> {
  const c = await g.readyToOrder();
  await g.order(c);
  if (certificate) await g.upload(c.user.id, c.claimId, 'certified_id_form');
  return c;
}
async function filed(): Promise<TestClaim> {
  const c = await ordered();
  await set(c, {
    lawFirmSubmittedAt: at('2026-12-10'),
    submissionDate: '2026-12-10',
  });
  return c;
}

/** Asked today, with an e-mail unless told otherwise. */
async function ask(
  c: TestClaim,
  over: Partial<NewRequest> = {},
  emailed = true
): Promise<string> {
  const id = await db.transaction(async (tx: any) => {
    const { request } = await openRequest(
      tx,
      {
        claimId: c.claimId,
        kind: 'evidence',
        title: 'Payslip 2019',
        text: 'Please upload one payslip from 2019.',
        dueDate: '2027-01-18',
        ...over,
      },
      { actorId: null }
    );
    return request.id as string;
  });
  if (emailed) await claimEmail([id]);
  return id;
}

/** Runs the job on each of these days; returns "day: what happened". */
async function play(c: TestClaim, from: string, days: number) {
  const log: string[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDaysIso(from, i);
    today(day);
    const before = sent.length;
    const r = await runDocumentReminders(at(day), [c.claimId]);
    for (const m of sent.slice(before)) log.push(`${day} ${m.subject}`);
    if (r.followUps) log.push(`${day} task`);
  }
  return log;
}
const followUps = (c: TestClaim) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, c.claimId),
        like(staffTasks.dedupeKey, 'client_due_date:%')
      )
    );
const openFollowUps = async (c: TestClaim) =>
  (await followUps(c)).filter((t: any) => t.status === 'open');
/** Every open task beside a request, by what it is for. */
const openTasks = async (c: TestClaim) =>
  (
    await db
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, c.claimId),
          eq(staffTasks.type, 'client_request'),
          eq(staffTasks.status, 'open')
        )
      )
  ).map((t: any) => t.dedupeKey.split(':')[0]);
const items = (c: TestClaim) =>
  db
    .select()
    .from(clientReminderItems)
    .where(
      and(
        eq(clientReminderItems.claimId, c.claimId),
        eq(clientReminderItems.kind, 'office_request')
      )
    );

const R1 = 'A quick reminder: we still need something from you';
const r2 = (day: string) => `Please send us the missing information by ${day}`;

// ---------------------------------------------------- the handover's cases

it('asked on 4 January: 11 and 16 January, one task on the 19th', async () => {
  const c = await filed();
  const id = await ask(c);
  expect(await play(c, '2027-01-04', 30)).toEqual([
    `2027-01-11 ${R1}`,
    `2027-01-16 ${r2('18 January 2027')}`,
    '2027-01-19 task',
  ]);
  expect(sent[0].to).toBe(c.user.email);
  expect(sent[0].text).toContain('Payslip 2019: by 18 January 2027');
  expect(sent[0].text).toContain(
    'Please provide the requested information by 18 January 2027, so we have sufficient time to review everything and respond to the pension office on your behalf.'
  );
  expect(sent[1].text).toContain('may delay');
  expect(sent[1].text).toContain(`/account/tasks/${id}`);
  const [task, ...more] = await openFollowUps(c);
  expect(more).toEqual([]);
  expect(task).toMatchObject({
    type: 'client_request',
    sourceType: 'client_request',
    sourceId: id,
    dueDate: '2027-01-19',
  });
  expect(task.detail).toContain('The client’s date: 18 January 2027.');
  expect(task.detail).toContain(
    'Reminders sent: 11 January 2027, 16 January 2027.'
  );
});

it('questions of a Kontenklärung: no e-mail until approved, staff follow up', async () => {
  const c = await filed();
  await ask(c, {
    title: 'Questions about your insurance record',
    accepts: 'questions',
    officeDeadline: '2027-02-26',
  });
  expect(await play(c, '2027-01-04', 30)).toEqual(['2027-01-19 task']);
  expect(sent).toEqual([]);
  // Another request of the client is reminded of without naming this one.
  today('2027-01-04');
  const both = await filed();
  await ask(both);
  await ask(both, { title: 'Record questions', accepts: 'questions' });
  expect((await play(both, '2027-01-04', 9)).length).toBe(1);
  expect(sent[0].text).toContain('Payslip 2019');
  expect(sent[0].text).not.toContain('Record questions');
  expect(REMIND_OF_CLARIFICATION).toBe(false);
  expect(mayBeReminded({ accepts: 'questions' }, true)).toBe(true);
  expect(mayBeReminded({ accepts: 'both' })).toBe(true);
});

it('office deadline 21 January: one e-mail, never that deadline', async () => {
  const c = await filed();
  await ask(c, { dueDate: '2027-01-14', officeDeadline: '2027-01-21' });
  expect(await play(c, '2027-01-04', 20)).toEqual([
    `2027-01-12 ${r2('14 January 2027')}`,
    '2027-01-15 task',
  ]);
  expect(JSON.stringify(sent)).not.toContain('21 January');
  const [task] = await openFollowUps(c);
  expect(task.hardDeadline).toBe('2027-01-21');
  expect(task.detail).toContain('Office deadline: 21 January 2027.');
});

it('fewer than five days: a task at once and no e-mail', async () => {
  const c = await filed();
  await ask(c, { dueDate: '2027-01-08' });
  // Before any run of the job.
  expect(await openFollowUps(c)).toHaveLength(1);
  expect(await play(c, '2027-01-04', 15)).toEqual([]);
  expect(await followUps(c)).toHaveLength(1);
});

// -------------------------------------------------------- off by default

it('switched off: nothing is stored, sent or opened', async () => {
  await switchOn(null);
  const c = await filed();
  await ask(c, { dueDate: '2027-01-08' });
  await ask(c, { text: 'Another one' });
  expect(await play(c, '2027-01-04', 20)).toEqual([]);
  expect(await items(c)).toEqual([]);
  expect(await followUps(c)).toEqual([]);
});

it('what fell due before the start date is never made up for', async () => {
  await switchOn(null);
  const c = await filed();
  await ask(c);
  const old = await filed();
  await ask(old);
  await switchOn('2027-01-15');
  expect(await play(c, '2027-01-15', 10)).toEqual([
    `2027-01-16 ${r2('18 January 2027')}`,
    '2027-01-19 task',
  ]);
  await switchOn('2027-02-01');
  expect(await play(old, '2027-01-31', 5)).toEqual([]);
  expect(await followUps(old)).toEqual([]);
});

// ---------------------------------------------------- never in two sequences

it('every open request is in exactly one sequence', async () => {
  await switchOn('2027-01-01', '2027-01-01');
  const claims = {
    plain: await ordered(),
    noCertificate: await ordered(false),
    filed: await filed(),
  };
  const expected: Record<string, string[]> = {};
  const watched: string[] = [];
  let n = 0;
  for (const [name, c] of Object.entries(claims))
    for (const kind of ['evidence', 'drv_request', 'correction'] as const)
      for (const officeDeadline of [null, '2027-03-01'])
        for (const dueDate of [null, '2027-01-18'])
          for (const documentRole of [null, 'certified_id_form']) {
            const id = await ask(c, {
              kind,
              officeDeadline,
              dueDate,
              documentRole,
              text: `Request ${n++}`,
            });
            const certificate = documentRole && name === 'noCertificate';
            if (certificate && officeDeadline && kind !== 'correction')
              watched.push(id);
            // Corrections have their own path, a missing certificate the
            // sequence of the A1002; only its office deadline is watched.
            if (kind === 'correction' || (certificate && !officeDeadline))
              expected[id] = [];
            else if (
              kind === 'evidence' &&
              !officeDeadline &&
              !documentRole &&
              name !== 'filed'
            )
              expected[id] = ['evidence'];
            else expected[id] = ['office_request'];
          }
  const found: Record<string, string[]> = Object.fromEntries(
    Object.keys(expected).map((id) => [id, []])
  );
  for (const c of Object.values(claims))
    for (const kind of [evidenceKind, officeRequestKind]) {
      const list = await kind.collect(at('2027-01-05'), c.claimId);
      expect((await kind.owed(db, c.claimId)).sort()).toEqual(
        list.map((i) => i.subjectKey).sort()
      );
      for (const i of list) {
        found[i.requestId!].push(kind.key);
        if (watched.includes(i.requestId!)) expect(i.mailable).toBe(false);
      }
    }
  expect(found).toEqual(expected);
  expect(await a1002Kind.owed(db, claims.noCertificate.claimId)).toEqual([
    'a1002',
  ]);
  expect(await a1002Kind.owed(db, claims.plain.claimId)).toEqual([]);
});

it('an office deadline added later: no second set, and no way back', async () => {
  await switchOn('2027-01-01', '2027-01-01');
  const by = await g.newUser('admin');
  const c = await ordered();
  const id = await ask(c, { dueDate: '2027-01-25' });
  expect(await play(c, '2027-01-04', 5)).toHaveLength(1);
  await StaffRequests.setDates(
    id,
    { officeDeadline: '2027-02-26', reason: 'Letter came' },
    by
  );
  // Reminded before: only the staff task is left.
  expect(await play(c, '2027-01-09', 25)).toEqual(['2027-01-26 task']);
  await StaffRequests.setDates(
    id,
    { officeDeadline: null, reason: 'Wrong letter' },
    by
  );
  expect(await evidenceKind.owed(db, c.claimId)).toEqual([]);
  expect(await officeRequestKind.owed(db, c.claimId)).toHaveLength(1);
});

// ------------------------------------------------------------ the daily job

it('a second run and two at once change nothing', async () => {
  const c = await filed();
  await ask(c);
  const run = (day: string) => runDocumentReminders(at(day), [c.claimId]);
  today('2027-01-11');
  await Promise.all([run('2027-01-11'), run('2027-01-11')]);
  await run('2027-01-11');
  expect(sent).toHaveLength(1);
  today('2027-01-19');
  await run('2027-01-19');
  const state = async () =>
    [...(await followUps(c)), ...(await items(c))].map(
      ({ updatedAt: _, ...rest }: any) => rest
    );
  const before = await state();
  expect(await run('2027-01-19')).toEqual({
    due: 0,
    sent: 0,
    failed: 0,
    followUps: 0,
    problems: [],
  });
  expect(await state()).toEqual(before);
});

it('a failed e-mail is tried again the next day, once', async () => {
  const c = await filed();
  await ask(c);
  sending.mockResolvedValue(false as never);
  today('2027-01-11');
  expect(
    await runDocumentReminders(at('2027-01-11'), [c.claimId])
  ).toMatchObject({ due: 1, sent: 0, failed: 1 });
  sending.mockImplementation((async (m: any) => !!sent.push(m)) as never);
  expect(await play(c, '2027-01-12', 4)).toEqual([`2027-01-12 ${R1}`]);
  expect(
    await db
      .select()
      .from(clientReminderMessages)
      .where(eq(clientReminderMessages.claimId, c.claimId))
  ).toHaveLength(1);
});

it('one e-mail for all, each with its date; the later step decides', async () => {
  const c = await filed();
  today('2027-01-05');
  // Its first reminder is due on the day of the other one's only one.
  await ask(c, { title: 'Payslip 2019', dueDate: '2027-01-29' });
  await ask(c, { title: 'Marriage certificate', dueDate: '2027-01-14' });
  expect(await play(c, '2027-01-12', 1)).toEqual([
    `2027-01-12 ${r2('14 January 2027')}`,
  ]);
  expect(sent[0].text).toContain('Marriage certificate: by 14 January 2027');
  expect(sent[0].text).toContain('Payslip 2019: by 29 January 2027');
  expect(sent[0].text).toContain('information by these dates, so');
  expect(sent[0].text).toContain('/account/open-items');
  // Staff have the first one now: the next e-mail names the other only.
  expect(await play(c, '2027-01-13', 18)).toEqual([
    '2027-01-15 task',
    `2027-01-27 ${r2('29 January 2027')}`,
    '2027-01-30 task',
  ]);
  expect(sent[1].text).not.toContain('Marriage certificate');
  expect(await openFollowUps(c)).toHaveLength(2);
});

it('not named in another e-mail on the day staff take it over', async () => {
  const c = await filed();
  // The task of the first and the reminder of the second: 19 January.
  await ask(c, { title: 'Marriage certificate', dueDate: '2027-01-18' });
  today('2027-01-12');
  await ask(c, { title: 'Payslip 2019', dueDate: '2027-01-31' });
  expect(await play(c, '2027-01-19', 1)).toEqual([
    `2027-01-19 ${R1}`,
    '2027-01-19 task',
  ]);
  expect(sent[0].text).not.toContain('Marriage certificate');
});

// ------------------------------------------------------------- moved dates

it('a later date with an open task: closed, then the rest follows', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  const id = await ask(c, { dueDate: '2027-01-08' });
  expect(await openFollowUps(c)).toHaveLength(1);
  today('2027-01-07');
  await StaffRequests.setDates(
    id,
    { dueDate: '2027-01-25', reason: 'Agreed by phone' },
    by
  );
  expect(await openFollowUps(c)).toEqual([]);
  expect(await play(c, '2027-01-07', 21)).toEqual([
    `2027-01-11 ${R1}`,
    `2027-01-23 ${r2('25 January 2027')}`,
    '2027-01-26 task',
  ]);
  // The same task again, not a second one.
  expect(await followUps(c)).toHaveLength(1);

  // Both sent already: one more for the new date, then the task.
  today('2027-01-28');
  await StaffRequests.setDates(
    id,
    { dueDate: '2027-02-10', reason: 'More time' },
    by
  );
  expect(await openFollowUps(c)).toEqual([]);
  expect(await play(c, '2027-01-28', 20)).toEqual([
    `2027-02-08 ${r2('10 February 2027')}`,
    '2027-02-11 task',
  ]);
});

it('an earlier date: the next step moves, or staff have it at once', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  const id = await ask(c, { dueDate: '2027-02-10' });
  expect(await play(c, '2027-01-04', 9)).toEqual([`2027-01-11 ${R1}`]);
  await StaffRequests.setDates(
    id,
    { dueDate: '2027-01-20', reason: 'The office called' },
    by
  );
  expect(await play(c, '2027-01-13', 6)).toEqual([
    `2027-01-18 ${r2('20 January 2027')}`,
  ]);
  await StaffRequests.setDates(
    id,
    { dueDate: '2027-01-19', reason: 'Even earlier' },
    by
  );
  expect(await openFollowUps(c)).toHaveLength(1);
});

it('new numbers in the settings leave what staff noted alone', async () => {
  const c = await filed();
  const id = await ask(c);
  await play(c, '2027-01-19', 1);
  await db
    .update(clientReminderItems)
    .set({ followUpNote: 'Called', pausedUntil: '2027-02-20' })
    .where(eq(clientReminderItems.requestId, id));
  await switchOn('2027-01-01', null, { followUpAfterDays: 20 });
  await askForHelp(c.user.id, id, null);
  const [item] = await items(c);
  expect(item).toMatchObject({
    followUpNote: 'Called',
    pausedUntil: '2027-02-20',
  });
  expect(item.followUpAt).not.toBeNull();
});

// --------------------------------------------------- what the client can do

it('an answer stops the reminders and closes the task at once', async () => {
  const c = await filed();
  const id = await ask(c, { accepts: 'text' });
  expect(await play(c, '2027-01-11', 1)).toHaveLength(1);
  await play(c, '2027-01-19', 1);
  expect(await openFollowUps(c)).toHaveLength(1);
  await answerRequest(c.user.id, id, 'I worked there until 2019.');
  expect(await openFollowUps(c)).toEqual([]);
  expect(await play(c, '2027-01-20', 10)).toEqual([]);
  // Asked again: a sequence of its own, and the client reads why.
  today('2027-02-01');
  await db.transaction((tx: any) =>
    reopenRequest(
      tx,
      id,
      { actorId: null },
      { reason: 'Page 2 is missing', dueDate: '2027-02-15' }
    )
  );
  await claimEmail([id]);
  expect(await play(c, '2027-02-01', 20)).toEqual([
    `2027-02-08 ${R1}`,
    `2027-02-13 ${r2('15 February 2027')}`,
    '2027-02-16 task',
  ]);
  expect(sent[sent.length - 1].text).toContain('Page 2 is missing');
});

it('help: the person who helps has the only task', async () => {
  const c = await filed();
  const by = await g.newUser('admin');
  const id = await ask(c);
  today('2027-01-15');
  await askForHelp(c.user.id, id, 'Which payslip?');
  expect(await openTasks(c)).toEqual(['client_help']);
  // Nor a reminder while they wait for us.
  expect(await play(c, '2027-01-15', 6)).toEqual([]);
  expect(await openTasks(c)).toEqual(['client_help']);
  await StaffRequests.settle(id, { what: 'help', note: 'Explained' }, by);
  expect(await openTasks(c)).toEqual(['client_due_date']);
});

it('more time: quiet until that day, then its own task, no backlog', async () => {
  const c = await filed();
  const by = await g.newUser('admin');
  const id = await ask(c);
  today('2027-01-10');
  await askForMoreTime(c.user.id, id, '2027-02-05');
  expect(await play(c, '2027-01-10', 30)).toEqual([]);
  expect(await openTasks(c)).toEqual(['client_more_time']);
  await StaffRequests.settle(id, { what: 'more_time', note: 'Looked' }, by);
  // Its own date is long past.
  expect(await openTasks(c)).toEqual(['client_due_date']);
  // Asked while the follow-up is open: one task again.
  await askForMoreTime(c.user.id, id, '2027-02-25');
  expect(await openTasks(c)).toEqual(['client_more_time']);
});

// -------------------------------------------------------- stopped and held

it('taken back or ended: nothing more, and the task closes', async () => {
  const c = await filed();
  const id = await ask(c, { dueDate: '2027-01-08' });
  await db.transaction((tx: any) =>
    closeRequest(tx, id, { actorId: null }, 'Not needed any more')
  );
  expect(await openFollowUps(c)).toEqual([]);
  const e = await filed();
  await ask(e, { dueDate: '2027-01-08' });
  await ask(e, { text: 'And this' });
  expect(await openFollowUps(e)).toHaveLength(1);
  await set(e, { status: 'rejected' });
  await StaffTaskSources.reviewChanged(db, e.claimId, {
    actorId: null,
    reason: 'Ended',
  });
  expect(await openFollowUps(e)).toEqual([]);
  expect(await play(c, '2027-01-05', 20)).toEqual([]);
  expect(await play(e, '2027-01-05', 20)).toEqual([]);
});

it('held: neither e-mail nor task until the hold ends', async () => {
  const c = await filed();
  await set(c, { submissionHold: 'manual_submission_required' });
  await ask(c, { dueDate: '2027-01-08' });
  await ask(c, { text: 'And this' });
  expect(await openFollowUps(c)).toEqual([]);
  expect(await play(c, '2027-01-05', 15)).toEqual([]);
  await set(c, { submissionHold: null });
  expect(await play(c, '2027-01-20', 1)).toEqual(['2027-01-20 task']);
  expect(await openFollowUps(c)).toHaveLength(2);
});

it('no e-mail to a client who stopped them or was never written to', async () => {
  const c = await filed();
  const d = await filed();
  await db.insert(clientReminderStops).values({
    userId: c.user.id,
    stopToken: `due-${c.claimId}`,
    stoppedAt: at('2027-01-02'),
  });
  await ask(c);
  await ask(d, {}, false);
  expect(await play(c, '2027-01-04', 20)).toEqual(['2027-01-19 task']);
  expect(await play(d, '2027-01-04', 20)).toEqual(['2027-01-19 task']);
});

it('a request of the office counts from the day its e-mail went out', async () => {
  const c = await filed();
  const [contact] = await db
    .insert(clientContactLog)
    .values({
      claimId: c.claimId,
      contactDate: '2027-01-04',
      channel: 'written',
      type: 'info_request',
      outcome: 'Letter',
    })
    .returning();
  await ask(
    c,
    { kind: 'drv_request', contactLogId: contact.id, dueDate: '2027-01-25' },
    false
  );
  expect(await play(c, '2027-01-04', 3)).toEqual([]);
  await db.insert(clientUpdateTasks).values({
    claimId: c.claimId,
    kind: 'draft',
    templateKey: 'E2A',
    trigger: 'contact',
    contactLogId: contact.id,
    assignedTo: 'Team',
    dueDate: '2027-01-07',
    status: 'sent',
    sentAt: at('2027-01-07'),
  });
  expect(await play(c, '2027-01-07', 25)).toEqual([
    `2027-01-14 ${R1}`,
    `2027-01-23 ${r2('25 January 2027')}`,
    '2027-01-26 task',
  ]);
});

// -------------------------------------------------------- dates and rights

it('the client is never given a date after the office deadline', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  await expect(
    StaffRequests.ask(
      c.claimId,
      {
        items: [{ text: 'Payslip', accepts: 'files' }],
        dueDate: '2027-02-02',
        officeDeadline: '2027-02-01',
      },
      by
    )
  ).rejects.toMatchObject({ status: 400, code: 'after_office_deadline' });
  const id = await ask(c, {
    dueDate: '2027-01-29',
    officeDeadline: '2027-02-15',
  });
  for (const dates of [
    { dueDate: '2027-02-16' },
    { dueDate: '2027-01-30', officeDeadline: '2027-01-28' },
  ])
    await expect(
      StaffRequests.setDates(id, { ...dates, reason: 'x' }, by)
    ).rejects.toMatchObject({ status: 400 });
  await expect(
    ClientUpdatesService.logContact(
      c.claimId,
      {
        contactDate: '2027-01-04',
        channel: 'written',
        type: 'info_request',
        customerAction: 'Payslip',
        customerActionDue: '2027-02-16',
        details: { officeDeadline: '2027-02-15' },
      } as never,
      by
    )
  ).rejects.toThrow('Invalid date');
  // The office's date alone can always be put right; the client's stays.
  await StaffRequests.setDates(
    id,
    { officeDeadline: '2027-01-28', reason: 'Misread' },
    by
  );
  const [mine] = await accountRequests({ id: c.claimId, status: 'processing' });
  expect(mine.dueDate).toBe('2027-01-29');
  expect(Object.keys(mine)).not.toContain('officeDeadline');
});

it('only staff who may contact clients set dates and follow up', async () => {
  const c = await filed();
  const id = await ask(c, { dueDate: '2027-01-08' });
  const boss = await g.newUser('admin');
  const requests = requestsAs('/r', requestsAdmin, boss, 'admin');
  const reminders = requestsAs('/r', remindersAdmin, boss, 'admin');
  const role = vi.spyOn(StaffRolesService, 'roleOf');
  const suggest = `/claims/${c.claimId}/suggested-date?officeDeadline=`;
  const [{ subjectKey }] = await items(c);
  const done = {
    kind: 'office_request',
    subjectKey,
    action: 'followed_up',
    note: 'Called',
    againOn: '2027-01-12',
  };
  role.mockResolvedValue('caller' as never);
  const dates = { dueDate: '2027-01-20', reason: 'x' };
  expect((await requests(`/${id}/dates`, dates)).status).toBe(403);
  expect((await requests(suggest)).status).toBe(403);
  expect((await reminders(`/claims/${c.claimId}`, done)).status).toBe(403);
  role.mockResolvedValue('manager' as never);
  expect(await (await requests(`${suggest}2027-01-21`)).json()).toMatchObject({
    suggestedDate: '2027-01-14',
    staffFirst: false,
  });
  expect(await (await requests(`${suggest}2027-01-11`)).json()).toMatchObject({
    suggestedDate: null,
    staffFirst: true,
  });
  // Followed up: closed, and open again on the day staff named.
  expect((await reminders(`/claims/${c.claimId}`, done)).status).toBe(200);
  expect(await openFollowUps(c)).toEqual([]);
  expect(await play(c, '2027-01-11', 3)).toEqual(['2027-01-12 task']);
  expect(await openFollowUps(c)).toHaveLength(1);
});

// ---------------------------------------------- the rules of the engine

it('one claim that cannot be read does not stop the others', async () => {
  const bad = await ordered();
  const good = await filed();
  await ask(bad, { kind: 'drv_request', documentRole: 'certified_id_form' });
  await ask(good);
  const real = orders.missingPapersOf;
  vi.spyOn(orders, 'missingPapersOf').mockImplementation((async (
    claim: any,
    exec: any
  ) => {
    if (claim.id === bad.claimId) throw new Error('Unreadable');
    return real(claim, exec);
  }) as never);
  today('2027-01-11');
  const r = await runDocumentReminders(at('2027-01-11'), [
    bad.claimId,
    good.claimId,
  ]);
  expect(r).toMatchObject({ sent: 1 });
  expect(r.problems).toContainEqual({
    kind: 'office_request',
    claimId: bad.claimId,
  });
  expect(sent.map((m) => m.to)).toEqual([good.user.email]);
});

/**
 * The types of all open staff tasks of the claim, without the check of the
 * whole claim: the order page always starts it with the last paper.
 */
const openTypes = async (c: TestClaim): Promise<string[]> =>
  (
    await db
      .select({ type: staffTasks.type })
      .from(staffTasks)
      .where(
        and(eq(staffTasks.claimId, c.claimId), eq(staffTasks.status, 'open'))
      )
  )
    .map((t: any) => t.type)
    .filter((type: string) => type !== 'application_review')
    .sort();

it('the certificate sent on the order page answers its request', async () => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  const result = async (
    kind: 'evidence' | 'drv_request' | 'correction',
    send: (c: TestClaim, id: string) => Promise<unknown>
  ) => {
    today('2027-01-04');
    const c = await ordered(false);
    const id = await ask(c, {
      kind,
      documentRole: 'certified_id_form',
      officeDeadline: '2027-02-26',
    });
    today('2027-01-08');
    await send(c, id);
    const [r] = await db
      .select()
      .from(clientRequests)
      .where(eq(clientRequests.id, id));
    const files = await db
      .select()
      .from(clientTaskDocuments)
      .where(eq(clientTaskDocuments.customerTaskId, id));
    return {
      state: r.state,
      receivedAt: r.receivedAt,
      files: files.length,
      tasks: await openTypes(c),
      log: await play(c, '2027-01-09', 50),
      followUps: (await openFollowUps(c)).length,
      stillOpen: (await openTasks(c)).length,
    };
  };
  for (const kind of ['evidence', 'drv_request', 'correction'] as const) {
    const onRequest = await result(kind, (c, id) =>
      uploadForRequest(
        c.user.id,
        id,
        new File(['x'], 'a1002.pdf', { type: 'application/pdf' })
      )
    );
    const onOrderPage = await result(kind, (c) =>
      g.upload(c.user.id, c.claimId, 'certified_id_form')
    );
    expect(onOrderPage, kind).toEqual(onRequest);
    // Staff check what came back.
    expect(onOrderPage.tasks, kind).toContain('correction_review');
    expect(onOrderPage, kind).toMatchObject({
      state: 'received',
      files: 1,
      log: [],
      followUps: 0,
    });
  }
});

it('a request for another document stays open', async () => {
  const c = await ordered(false);
  const other = await ask(c, { documentRole: 'passport' });
  const none = await ask(c, { text: 'One payslip from 2019' });
  const written = await ask(c, {
    documentRole: 'certified_id_form',
    accepts: 'text',
    text: 'Who certified it?',
  });
  const signature = await ask(c, {
    documentRole: 'certified_id_form',
    accepts: 'signature',
    text: 'Please sign again',
  });
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
  const rows = await db
    .select()
    .from(clientRequests)
    .where(eq(clientRequests.claimId, c.claimId));
  expect(rows.map((r: any) => r.id).sort()).toEqual(
    [other, none, written, signature].sort()
  );
  expect(rows.map((r: any) => r.state)).toEqual(Array(4).fill('open'));
  expect(await play(c, '2027-01-11', 1)).toEqual([`2027-01-11 ${R1}`]);
});

it('a certificate request stays out while that sequence rests', async () => {
  const c = await ordered(false);
  await ask(c, { documentRole: 'certified_id_form', dueDate: '2027-01-08' });
  // The order waits or a change is checked: nothing owed there for now.
  vi.spyOn(a1002Kind, 'owed').mockResolvedValue([]);
  expect(await officeRequestKind.owed(db, c.claimId)).toEqual([]);
  expect(await play(c, '2027-01-04', 2)).toEqual([]);
  expect(await followUps(c)).toEqual([]);
});

it('withdrawn or account deleted: no e-mail, the task closes', async () => {
  const withdrawn = await filed();
  const deleted = await filed();
  for (const c of [withdrawn, deleted]) {
    await ask(c, { dueDate: '2027-01-08' });
    await ask(c, { text: 'And this' });
    expect(await openFollowUps(c)).toHaveLength(1);
  }
  await db.insert(contractWithdrawals).values({
    claimId: withdrawn.claimId,
    userId: withdrawn.user.id,
    email: withdrawn.user.email,
    declarationText: 'test',
    receivedAt: at('2027-01-04'),
    policyVersion: 'test',
  } as never);
  await StaffTaskSources.reviewChanged(db, withdrawn.claimId, {
    actorId: null,
    reason: 'Withdrawn',
  });
  expect((await followUps(withdrawn))[0].status).toBe('cancelled');
  await db
    .update(users)
    .set({ deletedAt: at('2027-01-05') })
    .where(eq(users.id, deleted.user.id));
  for (const c of [withdrawn, deleted]) {
    expect(await play(c, '2027-01-05', 16)).toEqual([]);
    expect(await openFollowUps(c)).toEqual([]);
  }
});

it('named in two e-mails at most: its own go before those of others', async () => {
  const c = await filed();
  today('2027-01-04');
  await ask(c, { title: 'The first', dueDate: '2027-03-10' });
  const log = await play(c, '2027-01-11', 1);
  // Three more, a week apart: their first reminders name it too.
  for (const [i, day] of ['2027-01-12', '2027-01-19', '2027-01-26'].entries()) {
    today(day);
    await ask(c, { title: `Another ${i}`, dueDate: '2027-03-20' });
    log.push(...(await play(c, day, i < 2 ? 7 : 45)));
  }
  expect(log.filter((x) => x.endsWith(R1))).toHaveLength(4);
  const naming = sent.filter((m) => m.text.includes('The first'));
  expect(naming.map((m) => m.subject)).toEqual([R1, r2('10 March 2027')]);
  // Staff follow up on it all the same.
  expect(log).toContain('2027-03-11 task');
});

it('a start date in the past is refused, one that stands is kept', async () => {
  const by = await g.newUser('admin');
  const save = (startsOn: string, windowDays: number) =>
    OpsSettingsService.set(
      'document_reminders',
      { officeRequests: { startsOn, windowDays } },
      by
    );
  await expect(save('2027-01-02', 14)).rejects.toThrow('cannot be in the past');
  await expect(save('2027-01-01', 21)).resolves.toBeTruthy();
});

it('new numbers do not wipe the date the client gave', async () => {
  const c = await filed();
  const id = await ask(c);
  await askForMoreTime(c.user.id, id, '2027-02-05');
  await switchOn('2027-01-01', null, { windowDays: 30, firstAfterDays: 10 });
  await play(c, '2027-01-05', 3);
  expect((await items(c))[0].expectedDate).toBe('2027-02-05');
});

it('a pending objection: no e-mail and no new task', async () => {
  const pending = vi.spyOn(stops, 'objectionPending').mockResolvedValue(true);
  const c = await filed();
  await ask(c, { dueDate: '2027-01-08' });
  await ask(c, { text: 'And this' });
  expect(await openFollowUps(c)).toEqual([]);
  expect(await play(c, '2027-01-05', 15)).toEqual([]);
  pending.mockResolvedValue(false);
  expect(await play(c, '2027-01-20', 1)).toEqual(['2027-01-20 task']);
});

// ---------------------------------- the cases of the review (W8-X17-review)

it('no reminder names a date that has passed', async () => {
  await switchOn(null);
  const c = await filed();
  await ask(c, {
    title: 'The old one',
    dueDate: '2027-01-18',
    officeDeadline: '2027-02-26',
  });
  today('2027-01-25');
  await ask(c, { title: 'The new one', dueDate: '2027-02-12' });
  await switchOn('2027-01-30');
  expect(await play(c, '2027-01-30', 23)).toEqual([
    `2027-02-01 ${R1}`,
    `2027-02-10 ${r2('12 February 2027')}`,
    '2027-02-13 task',
    // Five working days before the office's deadline.
    '2027-02-20 task',
  ]);
  expect(JSON.stringify(sent)).not.toContain('The old one');
  expect(JSON.stringify(sent)).not.toContain('18 January');
});

it('nor while the staff task waits a few days more', async () => {
  await switchOn('2027-01-01', null, { followUpAfterDays: 5 });
  const c = await filed();
  await ask(c, { title: 'The old one' });
  today('2027-01-14');
  await ask(c, { title: 'The new one', dueDate: '2027-02-12' });
  expect(await play(c, '2027-01-19', 5)).toEqual([
    `2027-01-21 ${R1}`,
    '2027-01-23 task',
  ]);
  expect(sent[0].text).not.toContain('The old one');
});

it('a date put in the draft is the date of the request', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  const { taskId } = await ClientUpdatesService.logContact(
    c.claimId,
    {
      contactDate: '2027-01-04',
      channel: 'written',
      type: 'info_request',
      outcome: 'Letter',
      infoRequestSource: 'customer',
      updateWarranted: true,
      customerAction: 'Payslip',
      customerActionDue: '2027-01-18',
      details: { officeDeadline: '2027-02-15' },
    } as never,
    by
  );
  const dates = async () => {
    const [r] = await db
      .select()
      .from(clientRequests)
      .where(eq(clientRequests.claimId, c.claimId));
    return [r.dueDate, r.officeDeadline];
  };
  const put = (customerActionDue: string) =>
    ClientUpdatesService.updateTaskDraft(taskId!, { customerActionDue }, by);
  await expect(put('2027-02-20')).rejects.toThrow('after the office deadline');
  await expect(put('2027-01-02')).rejects.toThrow('in the past');
  expect(await dates()).toEqual(['2027-01-18', '2027-02-15']);
  expect((await put('2027-02-05')).draftBody).toContain('5 February 2027');
  expect(await dates()).toEqual(['2027-02-05', '2027-02-15']);

  // Another date in the text, or a request moved since: not sent.
  const draftBody = 'Dear client, please answer by 9 February 2027.';
  await ClientUpdatesService.updateTaskDraft(taskId!, { draftBody }, by);
  const refused = await ClientUpdatesService.sendTask(taskId!, by);
  expect(refused.sent).toBe(false);
  expect(refused.problems.join()).toContain('5 February 2027');
  expect(await dates()).toEqual(['2027-02-05', '2027-02-15']);
});

it('two e-mails name one request, one more only for a moved date', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  const id = await ask(c, { title: 'The first', dueDate: '2027-01-25' });
  await play(c, '2027-01-04', 20);
  expect(sent).toHaveLength(2);
  today('2027-01-24');
  for (const dueDate of ['2027-02-10', '2027-03-10']) {
    await StaffRequests.setDates(id, { dueDate, reason: 'Moved' }, by);
    await play(c, dueDate === '2027-02-10' ? '2027-01-24' : '2027-02-09', 16);
    today('2027-02-09');
  }
  await play(c, '2027-02-25', 16);
  expect(sent.map((m) => m.subject)).toEqual([
    R1,
    r2('25 January 2027'),
    r2('10 February 2027'),
  ]);
  // The date after that is staff's.
  expect(await openFollowUps(c)).toHaveLength(1);
});

it('one e-mail a day to one client, over all sequences and claims', async () => {
  await switchOn('2027-01-01', '2027-01-01');
  const c = await ordered();
  await ask(c, { text: 'Before filing' });
  await ask(c, {
    text: 'For the office',
    title: 'For the office',
    dueDate: '2027-01-13',
    officeDeadline: '2027-02-26',
  });
  const log = await play(c, '2027-01-04', 25);
  const days = log
    .filter((x) => !x.endsWith('task'))
    .map((x) => x.slice(0, 10));
  expect(new Set(days).size).toBe(days.length);
  expect(log).toContain(`2027-01-11 ${r2('13 January 2027')}`);
  // The other sequence is not lost, only a day later at most.
  expect(sent.some((m) => !m.text.includes('For the office'))).toBe(true);
  const kinds = await db
    .select({ kind: clientReminderMessages.kind })
    .from(clientReminderMessages)
    .where(eq(clientReminderMessages.claimId, c.claimId));
  expect(new Set(kinds.map((k: any) => k.kind)).size).toBe(2);
});

it('a pause never hides the office deadline', async () => {
  const boss = await g.newUser('admin');
  vi.spyOn(StaffRolesService, 'roleOf').mockResolvedValue('manager' as never);
  const c = await filed();
  const id = await ask(c, {
    dueDate: '2027-01-20',
    officeDeadline: '2027-02-26',
  });
  await play(c, '2027-01-04', 1);
  const [{ subjectKey }] = await items(c);
  // Signed in anew each time: a month passes.
  const pause = (until: string) =>
    requestsAs(
      '/r',
      remindersAdmin,
      boss,
      'admin'
    )(`/claims/${c.claimId}`, {
      kind: 'office_request',
      subjectKey,
      action: 'pause',
      until,
    });
  expect((await pause('2027-02-26')).status).toBe(400);
  expect((await pause('2027-02-25')).status).toBe(200);
  // The day staff look at the deadline is the last of the pause, and shown.
  const card = await remindersView(c.claimId, at('2027-01-05'));
  expect(
    card.sequences.find((s) => s.kind === 'office_request')!.items[0]
      .pausedUntil
  ).toBe('2027-02-20');
  // The deadline comes forward after that: 1 February, five days before it.
  await StaffRequests.setDates(
    id,
    { officeDeadline: '2027-02-01', reason: 'New letter' },
    boss
  );
  expect(await play(c, '2027-01-05', 30)).toEqual(['2027-01-26 task']);
  expect(await openFollowUps(c)).toHaveLength(1);
  // Set once the deadline has passed, a pause counts as it is.
  expect((await pause('2027-02-20')).status).toBe(200);
  expect(await openFollowUps(c)).toEqual([]);
});

it('a pause to the day before the deadline: the task in time', async () => {
  const boss = await g.newUser('admin');
  vi.spyOn(StaffRolesService, 'roleOf').mockResolvedValue('manager' as never);
  const c = await filed();
  await ask(c, { dueDate: '2027-01-20', officeDeadline: '2027-02-26' });
  await play(c, '2027-01-04', 1);
  const [{ subjectKey }] = await items(c);
  const change = (body: object) =>
    requestsAs(
      '/r',
      remindersAdmin,
      boss,
      'admin'
    )(`/claims/${c.claimId}`, {
      kind: 'office_request',
      subjectKey,
      ...body,
    });
  const pause = { action: 'pause', until: '2027-02-25' };
  expect((await change(pause)).status).toBe(200);
  // Five working days before 26 February, not one.
  expect(await play(c, '2027-01-05', 47)).toEqual(['2027-02-20 task']);
  expect(await openFollowUps(c)).toHaveLength(1);
  // From then on no pause, but staff may look again before the deadline.
  expect((await change(pause)).status).toBe(400);
  const followedUp = {
    action: 'followed_up',
    note: 'Called',
    againOn: '2027-02-24',
  };
  expect((await change(followedUp)).status).toBe(200);
  expect(await play(c, '2027-02-21', 5)).toEqual(['2027-02-24 task']);
});

it('“again on” chosen early ends in time as well', async () => {
  const boss = await g.newUser('admin');
  vi.spyOn(StaffRolesService, 'roleOf').mockResolvedValue('manager' as never);
  const c = await filed();
  await ask(c, { dueDate: '2027-01-08', officeDeadline: '2027-02-26' });
  const [{ subjectKey }] = await items(c);
  const res = await requestsAs(
    '/r',
    remindersAdmin,
    boss,
    'admin'
  )(`/claims/${c.claimId}`, {
    kind: 'office_request',
    subjectKey,
    action: 'followed_up',
    note: 'Called',
    againOn: '2027-02-25',
  });
  expect(res.status).toBe(200);
  expect(await play(c, '2027-01-05', 50)).toEqual(['2027-02-20 task']);
});

it.each([
  ['off', null],
  ['on', '2027-01-01'],
])(
  'certificate asked for before filing, its sequence %s: the office deadline is watched',
  async (_, certificate) => {
    await switchOn('2027-01-01', null, {}, certificate);
    const c = await ordered(false);
    await ask(c, {
      documentRole: 'certified_id_form',
      dueDate: '2027-01-18',
      officeDeadline: '2027-01-29',
    });
    await play(c, '2027-01-04', 19);
    expect(await followUps(c)).toEqual([]);
    // Five working days before 29 January.
    expect(await play(c, '2027-01-23', 1)).toContain('2027-01-23 task');
    const [task] = await openFollowUps(c);
    expect(task.hardDeadline).toBe('2027-01-29');
    await play(c, '2027-01-24', 20);
    // Every e-mail is one of the certificate's own sequence.
    const mails = await db
      .select({ kind: clientReminderMessages.kind })
      .from(clientReminderMessages)
      .where(eq(clientReminderMessages.claimId, c.claimId));
    expect(mails.map((m: any) => m.kind)).toEqual(
      certificate ? ['a1002', 'a1002', 'a1002'] : []
    );
    expect(sent).toHaveLength(mails.length);
  }
);

it('a client date in the past is refused wherever it is set', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  const past = { status: 400, code: 'past_date' };
  await expect(
    StaffRequests.ask(
      c.claimId,
      { items: [{ text: 'x', accepts: 'files' }], dueDate: '2026-12-20' },
      by
    )
  ).rejects.toMatchObject(past);
  const id = await ask(c);
  await expect(
    StaffRequests.setDates(id, { dueDate: '2027-01-03', reason: 'x' }, by)
  ).rejects.toMatchObject(past);
  await expect(
    ClientUpdatesService.logContact(
      c.claimId,
      {
        contactDate: '2027-01-04',
        channel: 'written',
        type: 'info_request',
        customerAction: 'Payslip',
        customerActionDue: '2027-01-03',
      } as never,
      by
    )
  ).rejects.toThrow('Invalid date');
  // One that has passed since stays: the office's date can be corrected.
  today('2027-01-25');
  await StaffRequests.setDates(
    id,
    { dueDate: '2027-01-18', officeDeadline: '2027-03-01', reason: 'x' },
    by
  );
  await db.transaction((tx: any) =>
    tx
      .update(clientRequests)
      .set({ state: 'received' })
      .where(eq(clientRequests.id, id))
  );
  await expect(
    StaffRequests.reopen(id, { reason: 'Page 2', dueDate: '2027-01-24' }, by)
  ).rejects.toMatchObject(past);
});

it('moved to within five days: no e-mail, the task at once', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  const id = await ask(c, { dueDate: '2027-01-30' });
  await play(c, '2027-01-04', 11);
  expect(sent).toHaveLength(1);
  await StaffRequests.setDates(
    id,
    { dueDate: '2027-01-17', reason: 'The office called' },
    by
  );
  expect(await openFollowUps(c)).toHaveLength(1);
  expect(await play(c, '2027-01-14', 10)).toEqual([]);
  expect(sent).toHaveLength(1);
});

it('never sent: staff are told that, not that the client is silent', async () => {
  const c = await filed();
  const id = await ask(c, { dueDate: '2027-01-08' }, false);
  const [task] = await openFollowUps(c);
  expect(task.title).toBe('The e-mail to the client has not been sent');
  await claimEmail([id]);
  await play(c, '2027-01-05', 1);
  const [now] = await openFollowUps(c);
  expect(now.id).toBe(task.id);
  expect(now.title).toBe('Follow up: the client has not answered a request');
});

it('switched off again: nothing new, an open task stays', async () => {
  const c = await filed();
  const id = await ask(c, { dueDate: '2027-01-08' });
  await ask(c, { text: 'And this' });
  await switchOn(null);
  expect(await play(c, '2027-01-05', 20)).toEqual([]);
  expect(await openFollowUps(c)).toHaveLength(1);
  await ask(c, { text: 'Third', dueDate: '2027-01-26' });
  expect(await openFollowUps(c)).toHaveLength(1);
  await db.transaction((tx: any) =>
    closeRequest(tx, id, { actorId: null }, 'Not needed any more')
  );
  expect(await openFollowUps(c)).toEqual([]);
});

it('a deleted account: no task at the event either', async () => {
  const c = await filed();
  await db
    .update(users)
    .set({ deletedAt: at('2027-01-03') })
    .where(eq(users.id, c.user.id));
  await ask(c, { dueDate: '2027-01-08' });
  await ask(c, { text: 'And this' });
  expect(await followUps(c)).toEqual([]);
});

it('the office deadline moves before the date the client was told', async () => {
  const by = await g.newUser('admin');
  const c = await filed();
  const id = await ask(c, {
    dueDate: '2027-02-10',
    officeDeadline: '2027-02-26',
  });
  expect(await play(c, '2027-01-04', 9)).toEqual([`2027-01-11 ${R1}`]);
  await StaffRequests.setDates(
    id,
    { officeDeadline: '2027-02-05', reason: 'New letter' },
    by
  );
  const told = async () =>
    (await accountRequests({ id: c.claimId, status: 'processing' }))[0].dueDate;
  // Nothing is sent because of it, and the client still reads their date.
  expect(sent).toHaveLength(1);
  expect(await told()).toBe('2027-02-10');
  await play(c, '2027-01-13', 8);
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent)).not.toContain('5 February');
  // Staff set the new date: the client reads it, and one reminder names it.
  await StaffRequests.setDates(
    id,
    { dueDate: '2027-01-29', reason: 'Told by phone' },
    by
  );
  expect(await told()).toBe('2027-01-29');
  expect(await play(c, '2027-01-20', 12)).toEqual([
    `2027-01-27 ${r2('29 January 2027')}`,
    '2027-01-30 task',
  ]);
});

it('an objection filed with the office stops requests with a date', async () => {
  const c = await filed();
  await db.insert(drvRejections).values({
    claimId: c.claimId,
    state: 'recorded',
    disposition: 'objection_submitted',
  });
  await ask(c, { dueDate: '2027-01-08' });
  await ask(c, { text: 'And this' });
  expect(await openFollowUps(c)).toEqual([]);
  expect(await play(c, '2027-01-05', 20)).toEqual([]);
});
