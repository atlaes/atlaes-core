/**
 * Internal reviews (migration 0074) against PostgreSQL: who may ask and
 * answer, what is kept, and that nothing else on the claim moves.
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
import { randomUUID } from 'crypto';
import { SESClient } from '@aws-sdk/client-ses';
import { Hono } from 'hono';
import { asc, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { logger } from '../utils/logger';
import { auditLogs, lawFirms, profiles, users } from '../drizzle/schema/shared';
import {
  claimCorrespondence,
  claimsTable,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import {
  internalReviewAnswers,
  internalReviews,
} from '../drizzle/schema/internal-reviews';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { staffAbsences } from '../drizzle/schema/staff-cover';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTaskEvents, staffTasks } from '../drizzle/schema/staff-tasks';
import { sendClaimStoppedEmail } from '../services/email';
import { LawFirmLettersService } from '../services/law-firm-letters';
import {
  OpsSettingsService,
  clearOpsSettingsCache,
} from '../services/ops-settings';
import { formatLongDate } from '../services/client-updates/schedule';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { StaffRolesService } from '../services/staff-roles';
import { taskDueDate } from '../utils/staff-tasks';
import type { StaffRole } from '../utils/staff-roles';
import internalReviewsAdmin from './internal-reviews-admin';
import staffHomeAdmin from './staff-home-admin';
import staffTasksAdmin from './staff-tasks-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/internal-reviews', internalReviewsAdmin);
app.route('/api/admin/staff-tasks', staffTasksAdmin);
app.route('/api/admin/staff-home', staffHomeAdmin);

const WHO = {
  manager: 'manager',
  second_manager: 'manager',
  third_manager: 'manager',
  case_manager: 'case_manager',
  second_case_manager: 'case_manager',
  caller: 'caller',
  client: null,
} as const satisfies Record<string, StaffRole | null>;
type Who = keyof typeof WHO;
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const claimIds: string[] = [];
let firmId = '';
const today = todayBerlin();

async function makeClaim(
  over: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      status: 'submitted',
      workflowState: 'submitted',
      firstName: 'Mei',
      lastName: 'Tanaka',
      lawFirmId: firmId,
      ...over,
    })
    .returning();
  claimIds.push(row.id);
  return row.id;
}

async function makeLetter(claimId: string | null): Promise<string> {
  const [row] = await db
    .insert(lawFirmLetters)
    .values({
      lawFirmId: firmId,
      fileName: 'bescheid.pdf',
      fileType: 'application/pdf',
      fileSize: 4,
      fileSha256: randomUUID().replace(/-/g, '').padEnd(64, '0'),
      s3Key: `test/${tag}/${randomUUID()}.pdf`,
      status: claimId ? 'matched' : 'needs_review',
      ocrStatus: 'done',
      ocrText: 'Ihr Antrag wird abgelehnt.',
      letterType: 'rejection',
      matchReason: claimId ? 'vsnr_name' : 'none',
      claimId,
      nextStepStatus: claimId ? 'pending' : null,
    })
    .returning();
  return row.id;
}

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const ask = (who: Who, claimId: string, body: Record<string, unknown> = {}) =>
  call(who, 'POST', `/internal-reviews/claims/${claimId}/requests`, {
    question: 'Should we object?',
    reviewerId: ids.manager,
    ...body,
  });
const answer = (who: Who, id: string, text = 'Yes, within the deadline.') =>
  call(who, 'POST', `/internal-reviews/${id}/answer`, { answer: text });
const correct = (who: Who, id: string, text = 'No, wait.') =>
  call(who, 'POST', `/internal-reviews/${id}/corrections`, { answer: text });
const record = (who: Who, claimId: string, body: object = {}) =>
  call(who, 'POST', `/internal-reviews/claims/${claimId}/decisions`, {
    decision: 'We do not object.',
    adviceFrom: 'Tax adviser',
    adviceOn: addDaysIso(today, -1),
    adviceChannel: 'phone',
    ...body,
  });
const listed = async (who: Who, claimId: string): Promise<any[]> =>
  (await call(who, 'GET', `/internal-reviews/claims/${claimId}`)).body.reviews;

async function tasksOf(claimId: string, type?: string): Promise<any[]> {
  const rows: any[] = await db
    .select()
    .from(staffTasks)
    .where(eq(staffTasks.claimId, claimId))
    .orderBy(asc(staffTasks.createdAt), asc(staffTasks.id));
  return rows.filter((t) => !type || t.type === type);
}

async function setDefaultReviewer(id: string | null) {
  const value = { internal_review: id };
  await db
    .insert(opsSettings)
    .values({ key: 'staff_task_owners', value })
    .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
  clearOpsSettingsCache();
}

/** Everything on a claim that a question must leave alone. */
async function snapshot(claimId: string, taskIds?: string[]) {
  const byClaim = (table: any) =>
    db
      .select()
      .from(table)
      .where(eq(table.claimId, claimId))
      .orderBy(asc(table.id));
  const tasks = (await tasksOf(claimId)).filter(
    (t) => !taskIds || taskIds.includes(t.id)
  );
  return {
    claim: await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId)),
    tasks,
    events: await db
      .select()
      .from(staffTaskEvents)
      .where(
        inArray(
          staffTaskEvents.taskId,
          tasks.map((t) => t.id)
        )
      )
      .orderBy(asc(staffTaskEvents.id)),
    letters: await byClaim(lawFirmLetters),
    timeline: await byClaim(claimWorkflowStates),
    correspondence: await byClaim(claimCorrespondence),
    contacts: await byClaim(clientContactLog),
    clientUpdates: await byClaim(clientUpdateTasks),
    payoutAlerts: await byClaim(payoutTasks),
  };
}

beforeAll(async () => {
  for (const who of Object.keys(WHO) as Who[]) {
    const staffRole: StaffRole | null = WHO[who];
    const role = staffRole ? 'admin' : 'user';
    const [u] = await db
      .insert(users)
      .values({
        email: `review-${who}-${tag}@example.com`,
        emailVerified: true,
        role,
      })
      .returning();
    await db
      .insert(profiles)
      .values({ userId: u.id, firstName: 'Review', lastName: who });
    if (staffRole)
      await db.insert(staffRoles).values({ userId: u.id, role: staffRole });
    ids[who] = u.id;
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
    }).accessToken;
  }
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Review Test ${tag}` })
    .returning();
  firmId = firm.id;
});

afterAll(async () => {
  const all = Object.values(ids);
  await db.delete(opsSettings).where(eq(opsSettings.key, 'staff_task_owners'));
  clearOpsSettingsCache();
  await db.delete(lawFirmLetters).where(eq(lawFirmLetters.lawFirmId, firmId));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(profiles).where(inArray(profiles.userId, all));
  await db.delete(users).where(inArray(users.id, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

// No flow in this file may send anything. Every mail sender ends at SES or,
// where SES is not linked (tests), logs "[Email] Would send …"; everything
// else goes out by fetch.
let sent: () => unknown[];
beforeEach(() => {
  const info = vi.spyOn(logger, 'info');
  const ses = vi
    .spyOn(SESClient.prototype, 'send')
    .mockImplementation(() => Promise.reject(new Error('sent')));
  const http = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no'));
  sent = () => [
    ...info.mock.calls.filter(([m]) => String(m).startsWith('[Email]')),
    ...ses.mock.calls,
    ...http.mock.calls,
  ];
});
afterEach(() => {
  const calls = sent();
  vi.restoreAllMocks();
  expect(calls).toEqual([]);
});

it('the check above notices a mail', async () => {
  await sendClaimStoppedEmail(`nobody-${tag}@example.com`);
  expect(sent()).toHaveLength(1);
  vi.clearAllMocks();
});

describe('asking', () => {
  it('is due after the target in Settings', async () => {
    const key = 'staff_task_targets';
    await db.delete(opsSettings).where(eq(opsSettings.key, key));
    await db.insert(opsSettings).values({ key, value: { internal_review: 4 } });
    try {
      const claimId = await makeClaim();
      const { body } = await ask('case_manager', claimId);
      const { closures } = await OpsSettingsService.forStaffTasks(db);
      expect(body.review.dueDate).toBe(
        taskDueDate('internal_review', today, closures, 4)
      );
    } finally {
      await db.delete(opsSettings).where(eq(opsSettings.key, key));
    }
  });

  it('is one task of the reviewer; question and passage are kept', async () => {
    const claimId = await makeClaim();
    const res = await ask('case_manager', claimId, {
      passage: ' § 210 SGB VI ',
    });
    expect(res.status).toBe(201);
    expect(res.body.review).toMatchObject({
      claimId,
      state: 'open',
      question: 'Should we object?',
      passage: '§ 210 SGB VI',
      letter: null,
      requestedBy: { id: ids.case_manager },
      reviewer: { id: ids.manager },
      answers: [],
      allowed: { answer: false, correct: false },
    });
    const { closures } = await OpsSettingsService.forStaffTasks(db);
    const mine = await call(
      'manager',
      'GET',
      `/staff-tasks?owner=me&type=internal_review&claimId=${claimId}`
    );
    expect(mine.body.total).toBe(1);
    expect(mine.body.tasks[0]).toMatchObject({
      typeLabel: 'Internal review',
      detail: 'Should we object?',
      dueDate: taskDueDate('internal_review', today, closures),
      hardDeadline: null,
      source: { type: 'internal_review', id: res.body.review.id },
      createdBy: { id: ids.case_manager },
      allowed: { close: false, edit: false },
    });
  });

  it('is for case staff, not for the caller or a client', async () => {
    const claimId = await makeClaim();
    for (const who of ['caller', 'client'] as const) {
      expect((await ask(who, claimId)).status, who).toBe(403);
      expect((await record(who, claimId)).status, who).toBe(403);
      for (const path of [`claims/${claimId}`, 'options']) {
        const res = await call(who, 'GET', `/internal-reviews/${path}`);
        expect(res.status, `${who} ${path}`).toBe(403);
      }
    }
    const byManager = await ask('manager', claimId, {
      reviewerId: ids.second_manager,
    });
    expect(byManager.status).toBe(201);
  });

  it('takes only a manager as the reviewer, and never oneself', async () => {
    const claimId = await makeClaim();
    for (const reviewerId of [
      ids.second_case_manager,
      ids.caller,
      ids.client,
      randomUUID(),
    ]) {
      const res = await ask('case_manager', claimId, { reviewerId });
      expect(res.status).toBe(400);
    }
    expect((await ask('manager', claimId)).status).toBe(400);
    const { body } = await call('manager', 'GET', '/internal-reviews/options');
    const offered = body.reviewers.map((p: { id: string }) => p.id);
    expect(offered).toContain(ids.second_manager);
    for (const who of ['manager', 'case_manager', 'caller'] as const)
      expect(offered, who).not.toContain(ids[who]);
    expect(await tasksOf(claimId)).toEqual([]);
    expect(await listed('manager', claimId)).toEqual([]);
  });

  it('needs a choice until Settings name a manager', async () => {
    const claimId = await makeClaim();
    const without = () => ask('case_manager', claimId, { reviewerId: null });
    expect((await without()).body.error).toBe('Choose who should answer');
    // Someone who may not answer is no default.
    await setDefaultReviewer(ids.second_case_manager);
    expect((await without()).status).toBe(400);
    await setDefaultReviewer(ids.second_manager);
    const options = await call(
      'case_manager',
      'GET',
      '/internal-reviews/options'
    );
    expect(options.body.defaultReviewerId).toBe(ids.second_manager);
    expect((await without()).body.review.reviewer.id).toBe(ids.second_manager);
    await setDefaultReviewer(null);
  });

  it('refuses another service, an unknown claim and an empty question', async () => {
    const bav = await makeClaim({ caseType: 'bav_cashout' });
    for (const res of [
      await ask('case_manager', bav),
      await record('case_manager', bav),
    ])
      expect(res).toMatchObject({ status: 400, body: { code: 'not_gpr' } });
    expect((await ask('case_manager', randomUUID())).status).toBe(404);
    const claimId = await makeClaim();
    const empty = await ask('case_manager', claimId, { question: ' ' });
    expect(empty.status).toBe(400);
  });

  it('sent twice asks once; two questions are two tasks', async () => {
    const claimId = await makeClaim();
    const requestId = randomUUID();
    const [a, b] = await Promise.all([
      ask('case_manager', claimId, { requestId }),
      ask('case_manager', claimId, { requestId }),
    ]);
    expect(a.body.review.id).toBe(b.body.review.id);
    expect(await tasksOf(claimId)).toHaveLength(1);
    await ask('case_manager', claimId, { requestId: randomUUID() });
    expect(await tasksOf(claimId)).toHaveLength(2);
  });

  it('cannot be created or closed as an ordinary task', async () => {
    const claimId = await makeClaim();
    const byHand = await call('manager', 'POST', '/staff-tasks', {
      claimId,
      type: 'internal_review',
      title: 'x',
      dueDate: today,
    });
    expect(byHand.status).toBe(400);
    await ask('case_manager', claimId);
    const [task] = await tasksOf(claimId);
    const path = `/staff-tasks/${task.id}/close`;
    expect(await call('manager', 'POST', path, { note: 'x' })).toMatchObject({
      status: 409,
      body: { code: 'closes_with_source' },
    });
  });
});

describe('nothing else moves', () => {
  it('with a question, its answer, a correction or a decision', async () => {
    const claimId = await makeClaim({
      status: 'processing',
      reviewStatus: 'pending',
      reviewStatusAt: new Date(),
    });
    const letterId = await makeLetter(claimId);
    for (const task of [
      {
        type: 'pension_office_call',
        title: 'Call',
        ownerId: ids.caller,
        hardDeadline: addDaysIso(today, 20),
        priority: 'urgent',
      },
      { type: 'customer_update', title: 'Promise', ownerId: ids.case_manager },
      { type: 'general', title: 'Unassigned' },
    ]) {
      const made = await call('case_manager', 'POST', '/staff-tasks', {
        claimId,
        dueDate: addDaysIso(today, 5),
        ...task,
      });
      expect(made.status).toBe(201);
    }
    const before = await snapshot(claimId);
    expect(before.tasks).toHaveLength(3);
    const known = before.tasks.map((t) => t.id);

    const asked = await ask('case_manager', claimId, { letterId });
    expect(asked.status).toBe(201);
    expect(await snapshot(claimId, known)).toEqual(before);
    const { id } = asked.body.review;
    expect((await answer('manager', id)).status).toBe(200);
    expect(await snapshot(claimId, known)).toEqual(before);
    expect((await correct('manager', id)).status).toBe(200);
    expect(await snapshot(claimId, known)).toEqual(before);
    expect((await record('case_manager', claimId)).status).toBe(201);
    expect(await snapshot(claimId, known)).toEqual(before);
    // The request and the asker's task to read the answer, nothing more.
    expect(await tasksOf(claimId)).toHaveLength(5);
  });
});

describe('answering', () => {
  it('is for managers, also one who was not chosen', async () => {
    const claimId = await makeClaim();
    const { id } = (await ask('case_manager', claimId)).body.review;
    for (const who of [
      'case_manager',
      'second_case_manager',
      'caller',
    ] as const)
      expect((await answer(who, id)).status, who).toBe(403);
    expect((await answer('manager', id, ' ')).status).toBe(400);
    expect((await correct('manager', id)).status).toBe(409);
    expect((await answer('second_manager', id)).body.review).toMatchObject({
      state: 'answered',
      reviewer: { id: ids.manager },
      answers: [{ by: { id: ids.second_manager } }],
    });
    expect((await answer('manager', randomUUID())).status).toBe(404);
  });

  it('cannot be given to the manager who asked', async () => {
    const claimId = await makeClaim();
    const { id } = (
      await ask('manager', claimId, { reviewerId: ids.second_manager })
    ).body.review;
    const [task] = await tasksOf(claimId, 'internal_review');
    const assign = (who: Who, ownerId: string | null) =>
      call(who, 'POST', `/staff-tasks/${task.id}/assign`, {
        ownerId,
        reason: 'Holiday',
      });
    const bulk = async (tasks: { id: string; expectedOwnerId: null }[]) =>
      (
        await call('manager', 'POST', '/staff-home/assign', {
          ownerId: ids.manager,
          tasks,
        })
      ).body;
    const refused = {
      code: 'own_question',
      error: 'You asked this question, so another manager has to answer it.',
    };
    expect(await assign('manager', ids.manager)).toMatchObject({
      status: 403,
      body: refused,
    });
    // Nor by somebody else, nor once nobody has it.
    expect(await assign('third_manager', ids.manager)).toMatchObject({
      status: 403,
      body: {
        code: 'own_question',
        error:
          'This person asked this question, so another manager has to answer it.',
      },
    });
    expect((await assign('manager', null)).status).toBe(200);
    expect((await assign('manager', ids.manager)).body).toMatchObject(refused);

    // Together with somebody else's question, which goes through.
    await ask('case_manager', claimId, { reviewerId: ids.second_manager });
    const other = (await tasksOf(claimId, 'internal_review')).find(
      (t) => t.id !== task.id
    );
    await db
      .update(staffTasks)
      .set({ ownerId: null })
      .where(eq(staffTasks.id, other.id));
    const result = await bulk(
      [task.id, other.id].map((x) => ({ id: x, expectedOwnerId: null }))
    );
    expect(result).toMatchObject({ assigned: 1, refused: 1 });
    expect(result.results).toEqual([
      { id: task.id, result: 'refused', ...refused },
      { id: other.id, result: 'assigned' },
    ]);
    const after = await tasksOf(claimId, 'internal_review');
    expect(after.find((t) => t.id === task.id).ownerId).toBeNull();

    // Any other manager can still be given it.
    expect((await assign('manager', ids.third_manager)).status).toBe(200);
    expect((await answer('third_manager', id)).status).toBe(200);
  });

  it('is not covered by the manager who asked', async () => {
    const claimId = await makeClaim();
    const reviewerId = ids.second_manager;
    const { id } = (await ask('manager', claimId, { reviewerId })).body.review;
    const theirs = (await ask('case_manager', claimId, { reviewerId })).body
      .review.id;
    const taskOf = async (reviewId: string) =>
      (await tasksOf(claimId)).find((t) => t.sourceId === reviewId).id;
    const [own, other] = [await taskOf(id), await taskOf(theirs)];
    await db.insert(staffAbsences).values({
      userId: reviewerId,
      substituteId: ids.manager,
      scope: 'all',
      startsOn: today,
      endsOn: addDaysIso(today, 1),
      createdBy: ids.manager,
    });
    // Of the two questions, in this order.
    const shown = async (who: Who, path: string) => {
      const { body } = await call(who, 'GET', path);
      const found = body.tasks.map((t: any) => t.id);
      return [found.includes(own), found.includes(other)];
    };
    try {
      expect(await shown('manager', '/staff-home/my-work')).toEqual([
        false,
        true,
      ]);
      const team = '/staff-home/team/tasks?owner=';
      expect(await shown('manager', team + ids.manager)).toEqual([false, true]);
      expect(await shown('manager', `${team}unassigned`)).toEqual([
        true,
        false,
      ]);
      expect(
        await shown('third_manager', '/staff-home/my-work?scope=unassigned')
      ).toEqual([true, false]);
      const { tasks } = (
        await call('manager', 'GET', '/staff-home/interventions')
      ).body;
      expect(tasks.find((t: any) => t.id === own)).toMatchObject({
        reasons: ['uncovered'],
        uncovered: true,
        cover: null,
      });
      // The question stays readable, and is still not theirs to answer.
      expect((await call('manager', 'GET', `/staff-tasks/${own}`)).status).toBe(
        200
      );
      expect(await answer('manager', id)).toMatchObject({
        status: 403,
        body: { code: 'own_question' },
      });

      const taken = await call(
        'third_manager',
        'POST',
        `/staff-tasks/${own}/assign`,
        { ownerId: ids.third_manager, reason: 'Nobody covers' }
      );
      expect(taken.status).toBe(200);
      expect(await shown('third_manager', '/staff-home/my-work')).toEqual([
        true,
        false,
      ]);
      expect((await answer('third_manager', id)).body.review.state).toBe(
        'answered'
      );
    } finally {
      await db
        .delete(staffAbsences)
        .where(eq(staffAbsences.userId, reviewerId));
    }
  });

  it('is not for the manager who asked', async () => {
    const claimId = await makeClaim();
    const asked = await ask('manager', claimId, {
      reviewerId: ids.second_manager,
    });
    const { id, allowed } = asked.body.review;
    expect(allowed.answer).toBe(false);
    const refused = await answer('manager', id);
    expect(refused).toMatchObject({
      status: 403,
      body: { code: 'own_question' },
    });
    expect(refused.body.error).toContain('“Record internal decision”');
    const [review] = await listed('second_manager', claimId);
    expect(review).toMatchObject({
      state: 'open',
      answers: [],
      allowed: { answer: true },
    });
    expect((await answer('second_manager', id)).status).toBe(200);
  });

  it('closes the task and puts the answer into the work of the asker', async () => {
    const claimId = await makeClaim();
    const { id } = (await ask('case_manager', claimId, { passage: 'Text' }))
      .body.review;
    await answer('manager', id);
    const [task] = await tasksOf(claimId, 'internal_review');
    expect(task).toMatchObject({ status: 'done', closedBy: ids.manager });
    expect((await listed('case_manager', claimId))[0]).toMatchObject({
      question: 'Should we object?',
      passage: 'Text',
      state: 'answered',
      answers: [{ text: 'Yes, within the deadline.', by: { id: ids.manager } }],
    });
    const mine = await call(
      'case_manager',
      'GET',
      `/staff-tasks?owner=me&claimId=${claimId}`
    );
    expect(mine.body.tasks).toHaveLength(1);
    expect(mine.body.tasks[0]).toMatchObject({
      type: 'general',
      title: 'Read the answer to your internal review',
      allowed: { close: true },
    });
    expect(mine.body.tasks[0].dueDate > today).toBe(true);
  });

  it('keeps the first text: no second answer, corrections are added', async () => {
    const claimId = await makeClaim();
    const { id } = (await ask('case_manager', claimId)).body.review;
    await answer('manager', id, 'First');
    expect(await answer('manager', id, 'Second')).toMatchObject({
      status: 409,
      body: { code: 'answered' },
    });
    expect((await correct('case_manager', id)).status).toBe(403);
    const [read] = await tasksOf(claimId, 'general');
    const done = await call(
      'case_manager',
      'POST',
      `/staff-tasks/${read.id}/close`,
      { note: 'Read' }
    );
    expect(done.status).toBe(200);
    const res = await correct('second_manager', id, 'Better');
    expect(res.body.review.answers.map((a: any) => [a.text, a.by.id])).toEqual([
      ['First', ids.manager],
      ['Better', ids.second_manager],
    ]);
    // The same task again, not a second one.
    expect(await tasksOf(claimId, 'general')).toMatchObject([
      { id: read.id, status: 'open', ownerId: ids.case_manager },
    ]);
    const saved = await db
      .select()
      .from(internalReviewAnswers)
      .where(eq(internalReviewAnswers.reviewId, id));
    expect(saved).toHaveLength(2);
  });

  it('two answers at the same moment: one wins', async () => {
    const claimId = await makeClaim();
    const { id } = (await ask('case_manager', claimId)).body.review;
    const both = await Promise.all([
      answer('manager', id, 'A'),
      answer('second_manager', id, 'B'),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await tasksOf(claimId, 'general')).toHaveLength(1);
  });

  it('a reviewer who is no manager any more lets go of the task', async () => {
    const claimId = await makeClaim();
    const { id } = (
      await ask('case_manager', claimId, { reviewerId: ids.second_manager })
    ).body.review;
    const by = { id: ids.manager };
    await StaffRolesService.setRole(ids.second_manager, 'case_manager', by);
    expect((await listed('manager', claimId))[0].reviewer).toBeNull();
    expect((await answer('second_manager', id)).status).toBe(403);
    expect((await answer('manager', id)).status).toBe(200);
    await StaffRolesService.setRole(ids.second_manager, 'manager', by);
    const [row] = await db
      .select()
      .from(internalReviews)
      .where(eq(internalReviews.id, id));
    expect(row.reviewerId).toBe(ids.second_manager);
  });
});

describe('a correction while the asker has not closed the task', () => {
  it('shows on the task and in its history', async () => {
    const claimId = await makeClaim();
    const { id } = (await ask('case_manager', claimId)).body.review;
    await answer('manager', id);
    const [read] = await tasksOf(claimId, 'general');
    const path = `/staff-tasks/${read.id}`;
    await correct('manager', id, 'Better');
    await correct('second_manager', id, 'Best');
    const [task, ...more] = await tasksOf(claimId, 'general');
    expect(more).toEqual([]);
    expect(task).toMatchObject({
      id: read.id,
      status: 'open',
      dueDate: read.dueDate,
      detail: read.detail,
      title: `${read.title} (corrected on ${formatLongDate(today)})`,
    });
    const events = await db
      .select()
      .from(staffTaskEvents)
      .where(eq(staffTaskEvents.taskId, read.id))
      .orderBy(asc(staffTaskEvents.createdAt));
    expect(
      events
        .filter((e: any) => e.action === 'answer_corrected')
        .map((e: any) => e.actorId)
    ).toEqual([ids.manager, ids.second_manager]);
    // A title the asker wrote stays, within the length of the column.
    const own = 'x'.repeat(200);
    const edited = await call('case_manager', 'POST', `${path}/edit`, {
      title: own,
    });
    expect(edited.status).toBe(200);
    expect((await correct('manager', id, 'Last')).status).toBe(200);
    const [{ title }] = await tasksOf(claimId, 'general');
    expect(title).toHaveLength(200);
    expect(title).toMatch(/^x+ \(corrected on /);
  });
});

describe('a recorded decision', () => {
  it('keeps its source and creates no task', async () => {
    const claimId = await makeClaim();
    const requestId = randomUUID();
    const res = await record('case_manager', claimId, { requestId });
    await record('case_manager', claimId, { requestId });
    expect(res.body.review).toMatchObject({
      state: 'recorded',
      requestedBy: { id: ids.case_manager },
      advice: {
        from: 'Tax adviser',
        on: addDaysIso(today, -1),
        channel: 'phone',
      },
      answers: [{ text: 'We do not object.' }],
      allowed: { answer: false, correct: true },
    });
    expect(await listed('manager', claimId)).toHaveLength(1);
    // Corrected by who recorded it or a manager; the first text stays.
    const { id } = res.body.review;
    expect((await correct('second_case_manager', id)).status).toBe(403);
    const corrected = await correct('case_manager', id);
    expect(corrected.body.review.answers).toHaveLength(2);
    expect(await tasksOf(claimId)).toEqual([]);
  });

  it('needs who, when and how', async () => {
    const claimId = await makeClaim();
    for (const over of [
      { adviceFrom: ' ' },
      { adviceOn: addDaysIso(today, 1) },
      { adviceOn: '2026-02-31' },
      { adviceChannel: 'pigeon' },
      { decision: '' },
    ]) {
      const res = await record('case_manager', claimId, over);
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
  });
});

describe('from a DRV letter', () => {
  it('links the letter and its claim, and keeps the passage as text', async () => {
    const claimId = await makeClaim();
    const letterId = await makeLetter(claimId);
    const passage = 'Ihr Antrag <b>wird</b> abgelehnt.';
    const res = await ask('case_manager', claimId, { letterId, passage });
    expect(res.body.review).toMatchObject({
      claimId,
      passage,
      letter: { id: letterId, fileName: 'bescheid.pdf' },
    });
  });

  it('needs the letter on this claim', async () => {
    const claimId = await makeClaim();
    const refused = async (letterId: string) => {
      const res = await ask('case_manager', claimId, { letterId });
      return [res.status, res.body.code];
    };
    expect(await refused(await makeLetter(null))).toEqual([
      409,
      'letter_without_claim',
    ]);
    expect(await refused(await makeLetter(await makeClaim()))).toEqual([
      409,
      'letter_moved',
    ]);
    expect((await refused(randomUUID()))[0]).toBe(404);
  });

  it('waits for a move that is under way', async () => {
    const from = await makeClaim();
    const to = await makeClaim();
    const letterId = await makeLetter(from);
    let asked: ReturnType<typeof ask> | undefined;
    await db.transaction(async (tx: any) => {
      await tx
        .update(lawFirmLetters)
        .set({ claimId: to })
        .where(eq(lawFirmLetters.id, letterId));
      asked = ask('case_manager', from, { letterId });
      const first = await Promise.race([
        asked,
        new Promise((done) => setTimeout(() => done('waiting'), 500)),
      ]);
      expect(first).toBe('waiting');
    });
    expect(await asked).toMatchObject({
      status: 409,
      body: { code: 'letter_moved' },
    });
    expect(await listed('manager', from)).toEqual([]);
  });

  it('the letter says which service its claim is from', async () => {
    const gpr = await makeLetter(await makeClaim());
    const bav = await makeLetter(await makeClaim({ caseType: 'bav_cashout' }));
    const open = await makeLetter(null);
    const type = async (id: string) =>
      (await LawFirmLettersService.getAdmin(id)).caseType;
    expect(await type(gpr)).toBe('drv_refund');
    expect(await type(bav)).toBe('bav_cashout');
    expect(await type(open)).toBeNull();
    const [seen] = await LawFirmLettersService.listForFirm(firmId, {
      ids: [gpr],
    });
    expect(seen).not.toHaveProperty('caseType');
  });

  it('follows a letter that was filed to the wrong claim', async () => {
    const wrong = await makeClaim();
    const right = await makeClaim();
    const letterId = await makeLetter(wrong);
    const { id } = (await ask('case_manager', wrong, { letterId })).body.review;
    const other = (await ask('case_manager', wrong)).body.review;
    await LawFirmLettersService.assign(
      letterId,
      right,
      { id: ids.case_manager } as any,
      null
    );
    expect((await listed('manager', right)).map((r) => r.id)).toEqual([id]);
    expect((await listed('manager', wrong)).map((r) => r.id)).toEqual([
      other.id,
    ]);
    expect(await tasksOf(right, 'internal_review')).toHaveLength(1);
    expect(await tasksOf(wrong, 'internal_review')).toHaveLength(1);
  });
});

describe('a closed case', () => {
  // Made up: its check digits are wrong, so no bank has it. It is masked
  // because it is the account saved on the claim.
  const IBAN = 'DE00123456780000001234';

  it('can be asked about and answered; account data stays masked', async () => {
    const claimId = await makeClaim({ status: 'completed', iban: IBAN });
    const claim = () =>
      db.select().from(claimsTable).where(eq(claimsTable.id, claimId));
    const before = await claim();
    const res = await ask('case_manager', claimId, {
      question: 'May we answer the privacy enquiry?',
      passage: `Konto ${IBAN}`,
    });
    expect(res.status).toBe(201);
    expect(res.body.review.passage).toBe('Konto •••• 1234');
    expect((await record('case_manager', claimId)).status).toBe(201);
    expect((await answer('manager', res.body.review.id)).status).toBe(200);
    const text = JSON.stringify(await listed('case_manager', claimId));
    expect(text).not.toContain(IBAN);
    expect(text).toContain('Yes, within the deadline.');
    expect(JSON.stringify(await listed('manager', claimId))).toContain(IBAN);
    expect(await claim()).toEqual(before);
  });

  it('masks the texts in every task list too, except for managers', async () => {
    const claimId = await makeClaim({ status: 'completed', iban: IBAN });
    const spaced = IBAN.replace(/(.{4})/g, '$1 ').trim();
    const question = `Pay to ${IBAN}?`;
    const { id } = (await ask('case_manager', claimId, { question })).body
      .review;
    // Still open: the question is on the reviewer's task.
    const paths = [
      `/staff-tasks?claimId=${claimId}&status=all`,
      `/staff-tasks?owner=me&claimId=${claimId}&status=all`,
      '/staff-tasks?owner=me&status=all&limit=200',
      `/internal-reviews/claims/${claimId}`,
    ];
    const read = async (who: Who, path: string) => {
      const res = await call(who, 'GET', path);
      expect(res.status, path).toBe(200);
      return JSON.stringify(res.body);
    };
    expect(await read('case_manager', paths[0])).toContain('Pay to •••• 1234?');
    await answer('manager', id, `Not to ${IBAN}.`);
    await correct('manager', id, `Yes, to ${spaced}.`);
    for (const path of paths) {
      const text = await read('case_manager', path);
      expect(text, path).toContain('Pay to •••• 1234?');
      expect(text, path).not.toContain(IBAN);
      expect(text, path).not.toContain(spaced);
    }
    for (const path of paths)
      expect(await read('manager', path), path).toContain(question);
    const reviews = await read('manager', paths[3]);
    expect(reviews).toContain(`Not to ${IBAN}.`);
    expect(reviews).toContain(`Yes, to ${spaced}.`);
  });
});
