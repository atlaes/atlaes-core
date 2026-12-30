/**
 * Staff tasks (migration 0068) against PostgreSQL: the routes with their
 * roles, the history, and the automatic tasks with the events that open and
 * close them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  documents,
  lawFirms,
  profiles,
  users,
} from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { leads } from '../drizzle/schema/leads';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTaskEvents, staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimReviewService } from '../services/claim-review';
import { ClaimsApplicationService } from '../services/claims-application';
import {
  createEligibilityReview,
  setEligibilityLeadStatus,
} from '../services/leads/gpr-eligibility';
import {
  LawFirmLettersService,
  deps as letterDeps,
} from '../services/law-firm-letters';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { PayoutEmailService } from '../services/payout-emails';
import { StaffTaskSources } from '../services/staff-tasks';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import type { StaffRole } from '../utils/staff-roles';
import admin from './admin';
import staffTasksAdmin from './staff-tasks-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin', admin);
app.route('/api/admin/staff-tasks', staffTasksAdmin);

type Who = StaffRole | 'second_case_manager' | 'client';
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const claimIds: string[] = [];
const leadIds: string[] = [];
let firmId = '';
const today = todayBerlin();
const tomorrow = addDaysIso(today, 1);
const nextWeek = addDaysIso(today, 7);

async function makeUser(who: Who, staffRole?: StaffRole) {
  const role = who === 'client' ? 'user' : 'admin';
  const [u] = await db
    .insert(users)
    .values({
      email: `task-${who}-${tag}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  await db
    .insert(profiles)
    .values({ userId: u.id, firstName: 'Task', lastName: who });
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

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/admin/staff-tasks${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const create = async (who: Who, body: Record<string, unknown>) =>
  call(who, 'POST', '', { type: 'general', dueDate: tomorrow, ...body });

const rowsOf = async (claimId: string): Promise<any[]> =>
  db
    .select()
    .from(staffTasks)
    .where(eq(staffTasks.claimId, claimId))
    .orderBy(staffTasks.createdAt);
const actionsOf = async (taskId: string) =>
  (
    await db
      .select()
      .from(staffTaskEvents)
      .where(eq(staffTaskEvents.taskId, taskId))
      .orderBy(staffTaskEvents.createdAt)
  ).map((e: { action: string }) => e.action);

async function setOwners(value: Record<string, string | null>) {
  await db
    .insert(opsSettings)
    .values({ key: 'staff_task_owners', value })
    .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
  clearOpsSettingsCache();
}

const realOcr = letterDeps.ocr;

beforeAll(async () => {
  await makeUser('manager', 'manager');
  await makeUser('case_manager', 'case_manager');
  await makeUser('second_case_manager', 'case_manager');
  await makeUser('caller', 'caller');
  await makeUser('client');
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Task Test ${tag}` })
    .returning();
  firmId = firm.id;
  letterDeps.ocr = async () => {
    throw new Error('unreadable');
  };
});

afterAll(async () => {
  letterDeps.ocr = realOcr;
  const all = Object.values(ids);
  await db.delete(opsSettings).where(eq(opsSettings.key, 'staff_task_owners'));
  clearOpsSettingsCache();
  const letterRows = await db
    .delete(lawFirmLetters)
    .where(eq(lawFirmLetters.lawFirmId, firmId))
    .returning({ id: lawFirmLetters.id });
  const sources = [...leadIds, ...letterRows.map((l: { id: string }) => l.id)];
  if (sources.length)
    await db.delete(staffTasks).where(inArray(staffTasks.sourceId, sources));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  if (leadIds.length) await db.delete(leads).where(inArray(leads.id, leadIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db.delete(profiles).where(inArray(profiles.userId, all));
  await db.delete(users).where(inArray(users.id, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('tasks people create', () => {
  it('keeps several open on one claim, two of the same type included', async () => {
    const claimId = await makeClaim();
    for (const [type, title] of [
      ['pension_office_call', 'Ask for the status'],
      ['pension_office_call', 'Ask who handles the transfer'],
      ['customer_update', 'Promised news'],
    ]) {
      const res = await create('case_manager', { claimId, type, title });
      expect(res.status).toBe(201);
    }
    const list = await call('case_manager', 'GET', `?claimId=${claimId}`);
    expect(list.body.total).toBe(3);
    expect(list.body.tasks[0]).toMatchObject({
      status: 'open',
      owner: null,
      dueDate: tomorrow,
      clientName: 'Mei Tanaka',
      createdBy: { name: 'Task case_manager' },
      createdByRule: null,
      allowed: { change: true, assign: true, close: true, reopen: false },
    });
  });

  it('moving a call leaves the promise on the same claim alone', async () => {
    const claimId = await makeClaim();
    const make = async (type: string, ownerId: string) =>
      (await create('case_manager', { claimId, type, title: 'x', ownerId }))
        .body.task.id;
    const callId = await make('pension_office_call', ids.caller);
    const promiseId = await make('customer_update', ids.case_manager);
    const promise = async () =>
      (await rowsOf(claimId)).find((r) => r.id === promiseId);
    const before = await promise();
    const moved = await call('manager', 'POST', `/${callId}/assign`, {
      ownerId: ids.manager,
      reason: 'Cover',
    });
    expect(moved.body.task.owner.id).toBe(ids.manager);
    expect(moved.body.task.dueDate).toBe(tomorrow);
    expect(await promise()).toEqual(before);
  });

  it('a request sent twice creates one task', async () => {
    const claimId = await makeClaim();
    const body = { claimId, title: 'Once', requestId: randomUUID() };
    const [a, b] = await Promise.all([
      create('case_manager', body),
      create('case_manager', body),
    ]);
    expect(a.body.task.id).toBe(b.body.task.id);
    expect(await rowsOf(claimId)).toHaveLength(1);
  });

  it('checks the claim, the date, the type and the owner', async () => {
    const claimId = await makeClaim();
    const status = async (body: Record<string, unknown>) =>
      (await create('manager', { claimId, title: 'x', ...body })).status;
    expect(await status({ claimId: randomUUID() })).toBe(404);
    expect(await status({ dueDate: addDaysIso(today, -1) })).toBe(400);
    expect(await status({ dueDate: '2027-02-31' })).toBe(400);
    expect(await status({ title: ' ' })).toBe(400);
    expect(await status({ type: 'drv_letter' })).toBe(400);
    // Not staff; and a caller, whose role covers calls only.
    expect(await status({ ownerId: ids.client })).toBe(400);
    expect(await status({ ownerId: ids.caller })).toBe(400);
    expect(
      await status({ ownerId: ids.caller, type: 'pension_office_call' })
    ).toBe(201);
    expect(await rowsOf(claimId)).toHaveLength(1);
  });

  it('writes who did what, when and why', async () => {
    const claimId = await makeClaim();
    const { id } = (await create('case_manager', { claimId, title: 'History' }))
      .body.task;
    const post = (who: Who, action: string, body: object) =>
      call(who, 'POST', `/${id}/${action}`, body);

    // Taking an unassigned task needs no reason.
    expect(
      (await post('case_manager', 'assign', { ownerId: ids.case_manager }))
        .status
    ).toBe(200);
    const noReason = await post('manager', 'assign', {
      ownerId: ids.second_case_manager,
    });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error).toMatch(/reason/);
    await post('manager', 'assign', {
      ownerId: ids.second_case_manager,
      reason: 'Holiday',
    });
    expect(
      (await post('manager', 'due-date', { dueDate: nextWeek })).status
    ).toBe(400);
    await post('manager', 'due-date', {
      dueDate: nextWeek,
      reason: 'Office closed',
    });
    await post('manager', 'priority', { priority: 'urgent' });
    expect((await post('manager', 'close', { note: '' })).status).toBe(400);
    await post('manager', 'close', { note: 'Sorted by phone' });
    expect((await post('manager', 'close', { note: 'again' })).status).toBe(
      409
    );
    expect(
      (await post('manager', 'due-date', { dueDate: today, reason: 'x' }))
        .status
    ).toBe(409);
    await post('manager', 'reopen', { reason: 'Office called back' });

    const { body } = await call('manager', 'GET', `/${id}`);
    expect(body.task).toMatchObject({
      status: 'open',
      dueDate: nextWeek,
      priority: 'urgent',
      closedAt: null,
      closeReason: null,
    });
    expect(
      body.history.map((h: any) => [h.action, h.from, h.to, h.reason])
    ).toEqual([
      ['created', null, tomorrow, null],
      ['assigned', null, 'Task case_manager', null],
      [
        'reassigned',
        'Task case_manager',
        'Task second_case_manager',
        'Holiday',
      ],
      ['due_date_changed', tomorrow, nextWeek, 'Office closed'],
      ['priority_changed', 'normal', 'urgent', null],
      ['closed', 'open', 'done', 'Sorted by phone'],
      ['reopened', 'done', 'open', 'Office called back'],
    ]);
    expect(body.history[2].actor.name).toBe('Task manager');
  });

  it('says so when the owner changed in the meantime', async () => {
    const claimId = await makeClaim();
    const { id } = (await create('manager', { claimId, title: 'x' })).body.task;
    const take = (who: 'case_manager' | 'second_case_manager') =>
      call(who, 'POST', `/${id}/assign`, {
        ownerId: ids[who],
        expectedOwnerId: null,
      });
    const results = await Promise.all([
      take('case_manager'),
      take('second_case_manager'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe(
      'owner_changed'
    );
    expect(await actionsOf(id)).toEqual(['created', 'assigned']);
  });

  it('filters by owner, type, status, due and priority', async () => {
    const claimId = await makeClaim();
    const make = async (body: object): Promise<string> =>
      (await create('case_manager', { claimId, title: 'x', ...body })).body.task
        .id;
    const own = await make({ ownerId: ids.case_manager, dueDate: today });
    const late = await make({});
    await db
      .update(staffTasks)
      .set({ dueDate: addDaysIso(today, -3) })
      .where(eq(staffTasks.id, late));
    const urgent = await make({
      type: 'pension_office_call',
      priority: 'urgent',
      dueDate: nextWeek,
    });
    const closed = await make({});
    await call('case_manager', 'POST', `/${closed}/close`, {
      note: 'x',
      outcome: 'cancelled',
    });
    const found = async (q: string) =>
      (
        await call('case_manager', 'GET', `?claimId=${claimId}&${q}`)
      ).body.tasks.map((t: { id: string }) => t.id);
    expect(await found('')).toEqual([late, own, urgent]);
    expect(await found('owner=me')).toEqual([own]);
    expect(await found('owner=unassigned')).toEqual([late, urgent]);
    expect(await found('type=pension_office_call,customer_update')).toEqual([
      urgent,
    ]);
    expect(await found('due=overdue')).toEqual([late]);
    expect(await found('due=today')).toEqual([own]);
    expect(await found('due=upcoming')).toEqual([urgent]);
    expect(await found(`dueTo=${today}`)).toEqual([late, own]);
    expect(await found('priority=urgent')).toEqual([urgent]);
    expect(await found('status=closed')).toEqual([closed]);
    expect(await found('status=all')).toEqual([late, own, urgent, closed]);
    expect(await found('limit=1&offset=1')).toEqual([own]);
    expect((await call('case_manager', 'GET', '?type=nope')).status).toBe(400);
  });
});

describe('roles', () => {
  it('a case manager does not change someone else’s task', async () => {
    const claimId = await makeClaim();
    const { id } = (
      await create('manager', {
        claimId,
        title: 'Decide on the complaint',
        ownerId: ids.manager,
      })
    ).body.task;
    for (const [action, body] of [
      ['assign', { ownerId: ids.case_manager, reason: 'x' }],
      ['due-date', { dueDate: nextWeek, reason: 'x' }],
      ['priority', { priority: 'urgent' }],
      ['close', { note: 'x' }],
      ['reopen', { reason: 'x' }],
    ] as const) {
      const res = await call('case_manager', 'POST', `/${id}/${action}`, body);
      expect(res.status, action).toBe(403);
      expect(res.body.code).toBe('role_forbidden');
    }
    const seen = await call('case_manager', 'GET', `/${id}`);
    expect(seen.body.task.allowed).toEqual({
      change: false,
      assign: false,
      close: false,
      reopen: false,
    });
    expect(await actionsOf(id)).toEqual(['created', 'assigned']);
  });

  it('a caller sees and works the calls assigned to them only', async () => {
    const claimId = await makeClaim();
    const make = async (over: object): Promise<string> =>
      (
        await create('case_manager', {
          claimId,
          title: 'Call',
          type: 'pension_office_call',
          ...over,
        })
      ).body.task.id;
    const mine = await make({ ownerId: ids.caller });
    const others = [
      await make({}),
      await make({ ownerId: ids.case_manager }),
      await make({ type: 'general', ownerId: ids.case_manager }),
    ];
    for (const q of ['', `&owner=${ids.case_manager}`, '&owner=unassigned']) {
      const list = await call('caller', 'GET', `?claimId=${claimId}${q}`);
      expect(list.status).toBe(200);
      expect(list.body.tasks.map((t: { id: string }) => t.id)).toEqual(
        q ? [] : [mine]
      );
      expect(list.body.total).toBe(q ? 0 : 1);
    }
    for (const id of others) {
      expect((await call('caller', 'GET', `/${id}`)).status).toBe(404);
      expect(
        (await call('caller', 'POST', `/${id}/close`, { note: 'x' })).status
      ).toBe(404);
    }
    expect((await create('caller', { claimId, title: 'x' })).status).toBe(403);
    for (const action of ['assign', 'priority', 'reopen'])
      expect(
        (await call('caller', 'POST', `/${mine}/${action}`, {})).status,
        action
      ).toBe(403);
    expect(
      (await call('caller', 'GET', '/assignees?type=general')).status
    ).toBe(403);
    const later = await call('caller', 'POST', `/${mine}/due-date`, {
      dueDate: nextWeek,
      reason: 'Office asked us to call later',
    });
    expect(later.status).toBe(200);
    expect(
      (await call('caller', 'POST', `/${mine}/close`, { note: 'Reached' }))
        .status
    ).toBe(200);
  });

  it('a client gets nothing', async () => {
    expect((await call('client', 'GET', '')).status).toBe(403);
    expect((await create('client', { title: 'x' })).status).toBe(403);
  });

  it('offers only people whose role covers the type', async () => {
    const who = async (type: string) =>
      (
        await call('case_manager', 'GET', `/assignees?type=${type}`)
      ).body.assignees.map((a: { id: string }) => a.id);
    expect(await who('pension_office_call')).toContain(ids.caller);
    expect(await who('general')).not.toContain(ids.caller);
    expect(await who('general')).toContain(ids.case_manager);
  });
});

let letterNo = 0;
async function uploadLetter(): Promise<string> {
  const file = new File([`letter ${tag} ${letterNo++}`], 'letter.pdf', {
    type: 'application/pdf',
  });
  const { letter } = await LawFirmLettersService.upload({
    firmId,
    userId: ids.client,
    file,
  });
  return letter.id;
}
async function letterTask(letterId: string) {
  const rows = await db
    .select()
    .from(staffTasks)
    .where(eq(staffTasks.sourceId, letterId));
  expect(rows).toHaveLength(1);
  return rows[0];
}

const startReview = (claimId: string) =>
  ClaimReviewService.startReview(claimId, {
    triggeredBy: 'user',
    userId: ids.client,
  });

describe('automatic: the ATLAES check', () => {
  it('opens with the check, follows the correction, closes on approval', async () => {
    const claimId = await makeClaim();
    await Promise.all([startReview(claimId), startReview(claimId)]);
    await startReview(claimId);
    let rows = await rowsOf(claimId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'application_review',
      status: 'open',
      ownerId: null,
      createdBy: null,
      createdByRule: 'claim_submitted',
    });
    expect(rows[0].dueDate > today).toBe(true);

    // It closes with the check, not by hand.
    const byHand = await call('manager', 'POST', `/${rows[0].id}/close`, {
      note: 'done',
    });
    expect(byHand.status).toBe(409);
    expect(byHand.body.code).toBe('closes_with_source');

    const { taskId } = await ClaimReviewService.requestCorrection(
      claimId,
      ids.case_manager,
      { message: 'Please upload a better scan' }
    );
    rows = await rowsOf(claimId);
    expect(rows[0]).toMatchObject({
      status: 'done',
      closedBy: ids.case_manager,
      closeReason: 'Correction requested from the client',
    });

    const [doc] = await db
      .insert(documents)
      .values({
        userId: ids.client,
        fileName: 'scan.pdf',
        fileType: 'application/pdf',
        fileSize: 10,
        s3Key: `test/${tag}.pdf`,
        documentType: 'task_document',
        status: 'completed',
      })
      .returning();
    const uploaded = () =>
      ClaimReviewService.onCorrectionUploaded(
        claimId,
        {
          id: taskId,
          text: 'Please upload a better scan',
          dueDate: null,
          button: 'Upload',
          contactLogId: null,
          createdAt: new Date().toISOString(),
          source: 'review',
        } as any,
        doc.id,
        ids.client,
        'scan.pdf'
      );
    await uploaded();
    await uploaded(); // a second file for the same request
    rows = await rowsOf(claimId);
    expect(rows.map((r) => [r.type, r.status])).toEqual([
      ['application_review', 'done'],
      ['correction_review', 'open'],
    ]);

    await ClaimReviewService.approve(claimId, ids.manager);
    rows = await rowsOf(claimId);
    expect(rows[1]).toMatchObject({
      status: 'done',
      closedBy: ids.manager,
      closeReason: 'Claim approved',
    });
  });

  it('opens the same task again when a correction is closed without a file', async () => {
    const claimId = await makeClaim();
    await startReview(claimId);
    await ClaimReviewService.requestCorrection(claimId, ids.manager, {
      message: 'Please send the missing page',
    });
    await ClaimReviewService.closeCorrection(claimId, ids.manager);
    const rows = await rowsOf(claimId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('open');
    expect(await actionsOf(rows[0].id)).toEqual([
      'created',
      'closed',
      'reopened',
    ]);
  });

  it('closes when the claim leaves the law firm route or is closed', async () => {
    const routed = await makeClaim();
    await startReview(routed);
    await ClaimsApplicationService.setHandlingRoute(routed, ids.manager, {
      handlingRoute: 'direct',
    } as any);
    expect((await rowsOf(routed))[0].status).toBe('done');

    const rejected = await makeClaim({ status: 'processing' });
    await startReview(rejected);
    expect((await rowsOf(rejected))[0].status).toBe('open');
    await ClaimsApplicationService.updateClaimStatus(
      rejected,
      'rejected',
      ids.manager
    );
    expect((await rowsOf(rejected))[0]).toMatchObject({
      status: 'done',
      closeReason: 'Claim rejected',
    });
  });

  it('is for GPR claims only', async () => {
    const claimId = await makeClaim({ caseType: 'bav_cashout' });
    await startReview(claimId);
    expect(await rowsOf(claimId)).toHaveLength(0);
  });

  it('gives it to the configured person while their role allows it', async () => {
    await setOwners({
      application_review: ids.case_manager,
      drv_letter: ids.caller,
    });
    const claimId = await makeClaim();
    await startReview(claimId);
    const [row] = await rowsOf(claimId);
    expect(row.ownerId).toBe(ids.case_manager);
    expect(await actionsOf(row.id)).toEqual(['created', 'assigned']);

    // A caller cannot own a letter: it stays unassigned.
    const letter = await uploadLetter();
    expect((await letterTask(letter)).ownerId).toBeNull();
    await setOwners({});
  });

  it('a problem with the task does not stop the event', async () => {
    const claimId = await makeClaim();
    await db.execute(
      sql`alter table shared.staff_tasks rename to staff_tasks_away`
    );
    try {
      await startReview(claimId);
    } finally {
      await db.execute(
        sql`alter table shared.staff_tasks_away rename to staff_tasks`
      );
    }
    const [claim] = await db
      .select({ s: claimsTable.reviewStatus })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(claim.s).toBe('pending');
    expect(await rowsOf(claimId)).toHaveLength(0);
  });
});

describe('automatic: DRV letters', () => {
  const actor = () => ({ id: ids.manager, email: 'm@example.com' });

  it('stays one task from the upload until the letter is handled', async () => {
    const id = await uploadLetter();
    expect(await letterTask(id)).toMatchObject({
      type: 'drv_letter',
      claimId: null,
      title: 'Match DRV letter to a claim',
      status: 'open',
      createdBy: null,
    });
    const claimId = await makeClaim();
    const second = await makeClaim();
    await LawFirmLettersService.assign(id, claimId, actor(), null);
    await LawFirmLettersService.assign(id, second, actor(), 'Wrong client');
    const task = await letterTask(id);
    expect(task).toMatchObject({
      claimId: second,
      title: 'Review DRV letter',
      status: 'open',
    });
    await LawFirmLettersService.complete(
      id,
      { action: 'mark_handled', note: 'Nothing to do' },
      actor()
    );
    expect(await letterTask(id)).toMatchObject({
      status: 'done',
      closedBy: ids.manager,
      closeReason: 'Marked as handled: Nothing to do',
    });
    expect(await actionsOf(task.id)).toEqual([
      'created',
      'claim_changed',
      'claim_changed',
      'closed',
    ]);
  });

  it('closes when the letter is dismissed', async () => {
    const id = await uploadLetter();
    await LawFirmLettersService.dismiss(id, actor(), 'General notice');
    expect((await letterTask(id)).status).toBe('done');
  });

  it('lets go of a letter filed to another service', async () => {
    const id = await uploadLetter();
    const bav = await makeClaim({ caseType: 'bav_cashout' });
    await LawFirmLettersService.assign(id, bav, actor(), null);
    expect(await letterTask(id)).toMatchObject({
      status: 'cancelled',
      claimId: null,
    });
    const gpr = await makeClaim();
    await LawFirmLettersService.assign(id, gpr, actor(), 'Wrong claim');
    expect(await letterTask(id)).toMatchObject({
      status: 'open',
      claimId: gpr,
    });
  });
});

describe('automatic: free eligibility reviews', () => {
  it('is the same task when the enquiry is answered and reopened', async () => {
    const lead = await createEligibilityReview({
      kind: 'review',
      email: `lead-${tag}@example.com`,
      firstName: 'Lee',
      lastName: 'Park',
      message: 'Can I apply?',
      ruleSet: 'GPR-ELIG-2026-11-10',
      result: 'NOT_NOW',
      blockReason: 'residence-eu-uk',
      answers: {
        citizenship: 'IN',
        secondCitizenship: null,
        residence: 'ES',
        lastContributionMonth: '2025-03',
        localPension: 'no',
        localPensionEndMonth: null,
        effectiveLastMonth: '2025-03',
        germanMonths: 'lt60',
      },
    } as any);
    leadIds.push(lead.id);
    const listed = async (status: string) =>
      (
        await call(
          'manager',
          'GET',
          `?type=eligibility_review&status=${status}`
        )
      ).body.tasks.filter((t: any) => t.source.id === lead.id);
    const [task] = await listed('open');
    expect(task).toMatchObject({ claim: null, clientName: 'Lee Park' });

    await setEligibilityLeadStatus(lead.id, 'replied', ids.case_manager);
    const [done] = await listed('done');
    expect(done).toMatchObject({
      id: task.id,
      closedBy: { id: ids.case_manager },
      closeReason: 'Marked as replied',
    });
    await setEligibilityLeadStatus(lead.id, 'open', ids.case_manager);
    const [again] = await listed('open');
    expect(again).toMatchObject({ id: task.id, dueDate: task.dueDate });
  });
});

describe('automatic: payout alerts', () => {
  const open = async (claimId: string, caseType = 'drv_refund') => {
    const key = `test:${randomUUID()}`;
    await (PayoutEmailService as any).openTask(
      {
        claim: { id: claimId, caseType, firstName: 'Mei' },
        managerEmail: null,
      },
      {
        task: 'missing_funds',
        key,
        releaseId: null,
        urgent: false,
        detail: 'No payment yet',
      }
    );
    const [alert] = await db
      .select()
      .from(payoutTasks)
      .where(eq(payoutTasks.dedupeKey, key));
    return alert;
  };

  it('closes with the alert, and opens and escalates with it', async () => {
    const claimId = await makeClaim();
    const alert = await open(claimId);
    const [task] = await rowsOf(claimId);
    expect(task).toMatchObject({
      type: 'payout_alert',
      detail: 'No payment yet',
      priority: 'normal',
      createdByRule: 'payout_missing_funds',
    });
    await PayoutEmailService.resolveTask(alert.id, ids.manager, 'Arrived');
    expect((await rowsOf(claimId))[0]).toMatchObject({
      status: 'done',
      closedBy: ids.manager,
      closeReason: 'Arrived',
    });
    // What the payout section writes when it escalates an alert.
    await db
      .update(payoutTasks)
      .set({
        status: 'open',
        urgent: true,
        escalatedAt: new Date(),
        detail: 'Still none',
        resolvedAt: null,
        resolvedBy: null,
      })
      .where(eq(payoutTasks.id, alert.id));
    await StaffTaskSources.payoutAlertsChanged(db, claimId);
    const rows = await rowsOf(claimId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: task.id,
      status: 'open',
      priority: 'urgent',
      detail: 'Still none',
    });
    expect(rows[0].escalatedAt).not.toBeNull();
  });

  it('is for GPR claims only', async () => {
    const claimId = await makeClaim({ caseType: 'bav_cashout' });
    await open(claimId, 'bav_cashout');
    expect(await rowsOf(claimId)).toHaveLength(0);
  });
});

describe('safety net and migration', () => {
  it('the daily check closes what was settled unseen and creates nothing', async () => {
    const claimId = await makeClaim();
    await startReview(claimId);
    const manual = (await create('manager', { claimId, title: 'Stays' })).body
      .task.id;
    const untouched = await makeClaim({ reviewStatus: 'pending' });
    await StaffTaskSources.closeStale();
    expect((await rowsOf(claimId)).map((r) => r.status)).toEqual([
      'open',
      'open',
    ]);
    await db
      .update(claimsTable)
      .set({ reviewStatus: 'approved' })
      .where(eq(claimsTable.id, claimId));
    expect(await StaffTaskSources.closeStale()).toBeGreaterThanOrEqual(1);
    const rows = await rowsOf(claimId);
    expect(rows.find((r) => r.id === manual).status).toBe('open');
    expect(rows.find((r) => r.id !== manual).status).toBe('done');
    expect(await rowsOf(untouched)).toHaveLength(0);
  });

  it('tasks and their history go with the claim', async () => {
    const claimId = await makeClaim();
    const { id } = (await create('manager', { claimId, title: 'x' })).body.task;
    await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
    expect(await actionsOf(id)).toEqual([]);
  });

  it('migration 0068 can run again', async () => {
    const claimId = await makeClaim();
    await create('manager', { claimId, title: 'Kept' });
    const file = fileURLToPath(
      new URL('../drizzle/migrations/0068_staff_tasks.sql', import.meta.url)
    );
    for (const part of (await readFile(file, 'utf8')).split(
      '--> statement-breakpoint'
    ))
      await db.execute(sql.raw(part));
    expect(await rowsOf(claimId)).toHaveLength(1);
  });
});
