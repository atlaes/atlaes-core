/**
 * The notice before an inactive account is deleted (migration 0161),
 * against PostgreSQL. The mail service is replaced: nothing is sent.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Hono } from 'hono';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import {
  accountSignIns,
  privacyPeriods,
  privacyRequests,
  retentionBatchItems,
  retentionBatches,
} from '../../drizzle/schema/privacy';
import {
  retentionDeletions,
  retentionNotices,
  retentionSettings,
} from '../../drizzle/schema/retention-deletion';
import { applications } from '../../drizzle/schema/gpr';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import privacyAdmin from '../../routes/privacy-admin';
import type { TaskViewer } from '../../utils/staff-tasks';
import { sendGprMail, type GprMail } from '../client-mails/gpr-mail';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { scheduledJobs } from '../scheduled-runs';
import { DeletionNoticeService } from './deletion-notices';
import { DeletionSettingsService } from './deletion-settings';
import { PrivacyPeriodsService } from './periods';
import { RetentionService } from './retention';
import { deleteItem } from './retention-delete';
import { recordSignIn } from './sign-ins';

vi.mock('../client-mails/gpr-mail', async (original) => ({
  ...(await original<typeof import('../client-mails/gpr-mail')>()),
  sendGprMail: vi.fn(),
}));
const send = vi.mocked(sendGprMail);

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/privacy', privacyAdmin);
const today = todayBerlin();
const in30 = addDaysIso(today, 30);
const long = new Date('2020-03-04T10:00:00Z');
let userIds: string[] = [];
let staff: string[] = [];
let manager: TaskViewer;
let managerToken: string;
let caseToken: string;

async function call(
  method: string,
  path: string,
  body?: object,
  token = managerToken
) {
  const res = await app.request(`/api/admin/privacy/deletion${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

let n = 0;
async function makeUser(role = 'user') {
  const [u] = await db
    .insert(users)
    .values({
      email: `notice-${++n}-${tag}@example.com`,
      emailVerified: true,
      role,
      createdAt: long,
    })
    .returning();
  (role === 'user' ? userIds : staff).push(u.id);
  return { id: u.id as string, email: u.email as string };
}

/** An inactive account in an approved run. */
async function approved(
  signIn: Partial<typeof accountSignIns.$inferInsert> = { lastSignInAt: long }
) {
  const user = await makeUser();
  await db
    .insert(profiles)
    .values({ userId: user.id, firstName: 'Mei', lastName: 'Tanaka' });
  await db.insert(applications).values({ userId: user.id } as never);
  await db
    .insert(accountSignIns)
    .values({ userId: user.id, recordedSince: long, ...signIn });
  const batchId = (await RetentionService.prepare('annual', manager))!;
  const rows = await db
    .select()
    .from(retentionBatchItems)
    .where(
      and(
        eq(retentionBatchItems.batchId, batchId),
        eq(retentionBatchItems.state, 'eligible')
      )
    );
  for (const r of rows)
    if (r.subjectId !== user.id || r.class !== 'account_data')
      await RetentionService.setAside(r.id, 'Not in this test', manager);
  const { eligibleIds } = await RetentionService.batch(batchId);
  expect(eligibleIds).toHaveLength(1);
  await RetentionService.approve(batchId, { expected: eligibleIds! }, manager);
  const item = rows.find(
    (r: any) => r.subjectId === user.id && r.class === 'account_data'
  )!;
  return { ...user, batchId, itemId: item.id as string };
}

const noticeOf = async (itemId: string) =>
  (
    await db
      .select()
      .from(retentionNotices)
      .where(eq(retentionNotices.itemId, itemId))
  )[0];
const tasks = async (key: string) =>
  db
    .select()
    .from(staffTasks)
    .where(like(staffTasks.dedupeKey, `${key}%`));
const exists = async (id: string) =>
  (await db.select().from(users).where(eq(users.id, id))).length === 1;
const run = (day = today) => DeletionNoticeService.runDaily(day);
/** The result of one try, as the log has it. */
async function tryDelete(itemId: string, day = today) {
  await deleteItem(itemId, manager, day);
  const [log] = await db
    .select()
    .from(retentionDeletions)
    .where(eq(retentionDeletions.itemId, itemId));
  return [log.result, ...log.reasons];
}

beforeAll(async () => {
  const make = async (role: 'manager' | 'case_manager') => {
    const { id } = await makeUser('admin');
    await db.insert(staffRoles).values({ userId: id, role });
    return {
      id,
      token: AuthService.generateTokens({
        userId: id,
        email: 'x@example.com',
        emailVerified: true,
        role: 'admin',
      }).accessToken,
    };
  };
  const m = await make('manager');
  manager = { id: m.id, role: 'manager' };
  managerToken = m.token;
  caseToken = (await make('case_manager')).token;
});

beforeEach(async () => {
  send.mockReset().mockResolvedValue(true);
  const save = (key: any, amount: number) =>
    PrivacyPeriodsService.save(
      key,
      { amount, confirm: true, note: 'Test' },
      manager
    );
  await save('account_data', 3);
  await save('deletion_notice', 30);
  await DeletionSettingsService.setLive(
    {
      kind: 'retention',
      on: true,
      reason: 'Test',
      confirm: 'TURN ON DELETION',
    },
    manager
  );
  await DeletionSettingsService.setNoticesStart(today, manager);
});

afterEach(async () => {
  await db.delete(retentionNotices);
  await db.delete(retentionDeletions);
  await db.delete(retentionSettings);
  await db.delete(staffTasks).where(eq(staffTasks.type, 'retention_review'));
  await db.delete(retentionBatches);
  await db.delete(privacyPeriods);
  await db
    .delete(privacyRequests)
    .where(inArray(privacyRequests.createdBy, staff));
  if (userIds.length) {
    for (const t of [applications, profiles])
      await db.delete(t).where(inArray(t.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  }
  userIds = [];
});

afterAll(async () => {
  await db.delete(auditLogs).where(inArray(auditLogs.userId, staff));
  await db.delete(users).where(inArray(users.id, staff));
  staff = [];
});

describe('the e-mail', () => {
  it('goes once, says the day, and the account waits for it', async () => {
    const a = await approved();
    expect(await tryDelete(a.itemId)).toEqual(['skipped', 'notice_missing']);
    expect(await run()).toEqual({
      noticesOn: true,
      noticesSent: 1,
      noticesFailed: 0,
    });
    expect(send).toHaveBeenCalledTimes(1);
    const [to, mail] = send.mock.calls[0] as [string, GprMail];
    expect(to).toBe(a.email);
    expect(mail.subject).toBe(
      'Your Germany Pension Refund account is scheduled for deletion'
    );
    expect(JSON.stringify(mail.blocks)).toContain('on 4 March 2020.');
    expect(await noticeOf(a.itemId)).toMatchObject({
      state: 'sent',
      deleteOn: in30,
    });
    await run();
    await run(addDaysIso(today, 1));
    expect(send).toHaveBeenCalledTimes(1);

    const before = addDaysIso(today, 29);
    expect(await tryDelete(a.itemId, before)).toEqual([
      'skipped',
      'notice_waiting',
    ]);
    // On the day a manager is reminded, once; nothing goes by itself.
    await run(before);
    expect(await tasks('deletion_due')).toHaveLength(0);
    await run(in30);
    await run(addDaysIso(in30, 1));
    expect(await tasks('deletion_due')).toHaveLength(1);
    expect(await exists(a.id)).toBe(true);
    expect(await tryDelete(a.itemId, in30)).toEqual(['deleted']);
    expect(await exists(a.id)).toBe(false);
    // The proof stays with the log, without the person.
    expect(await noticeOf(a.itemId)).toBeUndefined();
    const { log } = (await call('GET', `/batches/${a.batchId}`)).body.deletion;
    expect(log[0].notice).toEqual({
      how: 'sent',
      toldOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      deleteOn: in30,
    });
    const [row] = await db
      .select()
      .from(retentionDeletions)
      .where(eq(retentionDeletions.itemId, a.itemId));
    expect(JSON.stringify(row)).not.toMatch(
      new RegExp(`${a.id}|${a.email}|Tanaka|Mei`)
    );
  });

  it('is not sent while a task about the account is open', async () => {
    const a = await approved();
    const [task] = await db
      .insert(staffTasks)
      .values({
        type: 'drv_letter',
        title: 'Test',
        sourceType: 'user',
        sourceId: a.id,
        dueDate: '2020-01-01',
      } as never)
      .returning();
    expect((await run()).noticesSent).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(await tryDelete(a.itemId)).toEqual(['skipped', 'staff_task_open']);
    await db.delete(staffTasks).where(eq(staffTasks.id, task.id));
    expect((await run()).noticesSent).toBe(1);
  });

  it('is off without a start date, before it, and without deletion', async () => {
    await approved();
    const off = { noticesOn: false, noticesSent: 0, noticesFailed: 0 };
    await DeletionSettingsService.setNoticesStart(null, manager);
    expect(await run()).toEqual(off);
    await DeletionSettingsService.setNoticesStart(
      addDaysIso(today, 1),
      manager
    );
    expect(await run()).toEqual(off);
    await DeletionSettingsService.setNoticesStart(today, manager);
    await DeletionSettingsService.setLive(
      { kind: 'retention', on: false, reason: 'x' },
      manager
    );
    expect(await run()).toEqual(off);
    expect(send).not.toHaveBeenCalled();
    expect(await db.select().from(retentionNotices)).toEqual([]);
  });

  it('checks everything again: hold, request, sign-in, period', async () => {
    const a = await approved();
    const none = async () => {
      expect((await run()).noticesSent).toBe(0);
      expect(await noticeOf(a.itemId)).toBeUndefined();
    };
    const hold = await RetentionService.placeHold(
      { subject: { type: 'user', id: a.id }, kind: 'legal', reason: 'Test' },
      manager
    );
    await none();
    await RetentionService.releaseHold(hold.id, 'Done', manager);
    const [request] = await db
      .insert(privacyRequests)
      .values({
        kind: 'access',
        userId: a.id,
        receivedOn: '2026-01-01',
        receivedVia: 'phone',
        responseDueOn: '2026-02-01',
        createdBy: manager.id,
      } as never)
      .returning();
    await none();
    await db.delete(privacyRequests).where(eq(privacyRequests.id, request.id));
    await PrivacyPeriodsService.save(
      'account_data',
      { amount: 4, confirm: true, note: 'Test' },
      manager
    );
    await none();
    await PrivacyPeriodsService.save(
      'account_data',
      { amount: 3, confirm: true, note: 'Test' },
      manager
    );
    await recordSignIn({ id: a.id });
    await none();
    expect(send).not.toHaveBeenCalled();
  });

  it('a sign-in after it keeps the account', async () => {
    const a = await approved();
    await run();
    await recordSignIn({ id: a.id }, 'session');
    expect((await tryDelete(a.itemId, in30))[0]).toBe('skipped');
    // Also if the clock alone would let it go.
    expect(await tryDelete(a.itemId, addDaysIso(today, 5 * 366))).toEqual([
      'skipped',
      'signed_in',
    ]);
    await run(in30);
    expect(await tasks('deletion_due')).toHaveLength(0);
    expect(await exists(a.id)).toBe(true);
  });

  it('says since when sign-ins are recorded if none is known', async () => {
    await approved({ lastSignInAt: null });
    await run();
    expect(JSON.stringify(send.mock.calls[0][1])).toContain(
      "You haven't accessed your Germany Pension Refund account since at least 4 March 2020."
    );
  });
});

describe('a notice that does not arrive', () => {
  it.each([
    ['false', () => send.mockResolvedValue(false)],
    ['an error', () => send.mockRejectedValue(new Error('down'))],
  ])('sending ends with %s: one task, no repeat', async (_name, fail) => {
    const a = await approved();
    fail();
    expect(await run()).toMatchObject({ noticesSent: 0, noticesFailed: 1 });
    send.mockReset().mockResolvedValue(true);
    expect(await run()).toMatchObject({ noticesSent: 0, noticesFailed: 0 });
    expect(send).not.toHaveBeenCalled();
    const [task, ...more] = await tasks('deletion_notice');
    expect(more).toEqual([]);
    expect(task).toMatchObject({ status: 'open', sourceId: a.batchId });
    expect(`${task.title}${task.detail}`).not.toMatch(/Mei|Tanaka|@/);
    expect(await tryDelete(a.itemId, in30)).toEqual([
      'skipped',
      'notice_failed',
    ]);
  });

  it('a bounce opens a task; told another way, the period starts anew', async () => {
    const a = await approved();
    await run();
    const { id } = await noticeOf(a.itemId);
    const path = `/notices/${id}`;
    expect((await call('POST', `${path}/returned`, {}, caseToken)).status).toBe(
      403
    );
    expect((await call('POST', `${path}/returned`, {})).status).toBe(200);
    expect((await call('POST', `${path}/returned`, {})).status).toBe(409);
    expect((await tasks(`deletion_notice:${id}`))[0].status).toBe('open');
    expect(await tryDelete(a.itemId, in30)).toEqual([
      'skipped',
      'notice_failed',
    ]);
    const decide = (note: string) =>
      call('POST', `${path}/resolve`, { decision: 'informed', note });
    expect((await decide(' ')).status).toBe(400);
    expect((await decide('By phone')).status).toBe(200);
    expect((await decide('By phone')).status).toBe(409);
    expect((await tasks(`deletion_notice:${id}`))[0].status).not.toBe('open');
    const list = await call('GET', `/batches/${a.batchId}/notices`);
    expect(list.body.notices).toMatchObject([
      { state: 'informed', deleteOn: in30, handled: { note: 'By phone' } },
    ]);
    expect(await tryDelete(a.itemId)).toEqual(['skipped', 'notice_waiting']);
    expect(await tryDelete(a.itemId, in30)).toEqual(['deleted']);
  });

  it('a person can keep the account', async () => {
    const a = await approved();
    await run();
    const { id } = await noticeOf(a.itemId);
    await call('POST', `/notices/${id}/returned`, {});
    await call('POST', `/notices/${id}/resolve`, {
      decision: 'kept',
      note: 'Address is wrong',
    });
    expect(await tryDelete(a.itemId, in30)).toEqual(['skipped', 'notice_kept']);
  });

  it('a job that was cut off is not repeated: a person looks', async () => {
    const a = await approved();
    await db.insert(retentionNotices).values({
      itemId: a.itemId,
      userId: a.id,
      state: 'sending',
      createdAt: sql`now() - interval '2 hours'`,
    } as never);
    expect(await run()).toMatchObject({ noticesSent: 0, noticesFailed: 1 });
    expect(await noticeOf(a.itemId)).toMatchObject({
      state: 'problem',
      problem: 'unknown',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('no e-mail after a finished deletion request: a person decides', async () => {
    const a = await approved();
    await db.insert(privacyRequests).values({
      kind: 'consent_withdrawal',
      userId: a.id,
      status: 'completed',
      outcome: 'fulfilled',
      completedAt: new Date(),
      receivedOn: '2026-01-01',
      receivedVia: 'phone',
      responseDueOn: '2026-02-01',
      createdBy: manager.id,
    } as never);
    expect(await run()).toMatchObject({ noticesSent: 0, noticesFailed: 1 });
    expect(send).not.toHaveBeenCalled();
    expect((await noticeOf(a.itemId)).problem).toBe('no_mail');
  });
});

describe('the start date', () => {
  it('is for managers, not in the past, with a confirmed period', async () => {
    const put = (startOn: string | null, token?: string) =>
      call('PUT', '/notices', { startOn }, token);
    expect((await put(today, caseToken)).status).toBe(403);
    expect((await put('2020-01-01')).status).toBe(400);
    expect((await put('soon')).status).toBe(400);
    expect((await put(in30)).body.noticesStartOn).toBe(in30);
    expect((await call('GET', '/settings')).body.noticesStartOn).toBe(in30);
    expect((await put(null)).body.noticesStartOn).toBeNull();
    await db
      .delete(privacyPeriods)
      .where(eq(privacyPeriods.key, 'deletion_notice'));
    expect((await put(today)).body.code).toBe('period_not_confirmed');
    // Turning the notices off leaves the other switch alone.
    expect((await call('GET', '/settings')).body.live.on).toBe(true);
  });

  it('the job counts as on while notices are on', async () => {
    const state = async () =>
      (await scheduledJobs()).find((j) => j.job === 'retention')!.state;
    expect(await state()).not.toBe('off');
    await DeletionSettingsService.setNoticesStart(null, manager);
    expect(await state()).toBe('off');
  });
});
