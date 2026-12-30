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
import { ClaimHoldService } from '../services/claim-holds';
import { ClaimReviewService } from '../services/claim-review';
import { ClaimsApplicationService } from '../services/claims-application';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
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
import { StaffRolesService } from '../services/staff-roles';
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
      allowed: {
        change: true,
        assign: true,
        close: true,
        reopen: false,
        raise: true,
        lower: false,
        edit: false,
      },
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
      ['hard-deadline', { hardDeadline: nextWeek, reason: 'x' }],
      ['edit', { title: 'y' }],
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
      raise: true,
      lower: false,
      edit: false,
    });
    expect(await actionsOf(id)).toEqual(['created', 'assigned']);
  });

  it('a caller sees and works their own calls and those nobody owns', async () => {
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
    // Nobody owns it: open to every caller, so that it is not lost.
    const free = await make({});
    const others = [
      await make({ ownerId: ids.case_manager }),
      await make({ type: 'general', ownerId: ids.case_manager }),
    ];
    for (const [q, found] of [
      ['', [mine, free]],
      ['&owner=me', [mine]],
      ['&owner=unassigned', [free]],
      [`&owner=${ids.case_manager}`, []],
    ] as const) {
      const list = await call('caller', 'GET', `?claimId=${claimId}${q}`);
      expect(list.status).toBe(200);
      expect(list.body.tasks.map((t: { id: string }) => t.id).sort()).toEqual(
        [...found].sort()
      );
      expect(list.body.total).toBe(found.length);
    }
    for (const id of others) {
      expect((await call('caller', 'GET', `/${id}`)).status).toBe(404);
      expect(
        (await call('caller', 'POST', `/${id}/close`, { note: 'x' })).status
      ).toBe(404);
    }
    expect((await create('caller', { claimId, title: 'x' })).status).toBe(403);
    for (const action of [
      'assign',
      'priority',
      'reopen',
      'hard-deadline',
      'edit',
    ])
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
      (
        await call('caller', 'POST', `/${mine}/close`, {
          note: 'Letter arrived',
          outcome: 'cancelled',
        })
      ).status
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
  const name = `letter-${tag}-${letterNo++}.pdf`;
  const file = new File([name], name, { type: 'application/pdf' });
  await LawFirmLettersService.upload({
    firmId,
    userId: ids.client,
    file,
  });
  const [letter] = await db
    .select({ id: lawFirmLetters.id })
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.fileName, name));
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

async function askReview() {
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
  return lead;
}

describe('automatic: free eligibility reviews', () => {
  it('is the same task when the enquiry is answered and reopened', async () => {
    const lead = await askReview();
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

async function openAlert(claimId: string, caseType = 'drv_refund') {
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
}

describe('automatic: payout alerts', () => {
  it('closes with the alert, and opens and escalates with it', async () => {
    const claimId = await makeClaim();
    const alert = await openAlert(claimId);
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
    await openAlert(claimId, 'bav_cashout');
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

const dropTasks = (where: any) => db.delete(staffTasks).where(where);
const withdraw = (claimId: string) =>
  ContractWithdrawalService.confirm({ claimId, actorUserId: ids.client });

describe('clocks and owners', () => {
  it('the overdue alert of the task survives a sync and ends with its clock', async () => {
    const claimId = await makeClaim();
    const alert = await openAlert(claimId);
    const at = new Date();
    await db
      .update(staffTasks)
      .set({ overdueAlertedAt: at })
      .where(eq(staffTasks.claimId, claimId));
    await db
      .update(payoutTasks)
      .set({ detail: 'Checked again' })
      .where(eq(payoutTasks.id, alert.id));
    await StaffTaskSources.payoutAlertsChanged(db, claimId);
    expect((await rowsOf(claimId))[0]).toMatchObject({
      detail: 'Checked again',
      overdueAlertedAt: at,
      escalatedAt: null,
    });

    const { id } = (await create('manager', { claimId, title: 'Clock' })).body
      .task;
    await db
      .update(staffTasks)
      .set({ overdueAlertedAt: at })
      .where(eq(staffTasks.id, id));
    await call('manager', 'POST', `/${id}/close`, { note: 'x' });
    await call('manager', 'POST', `/${id}/reopen`, { reason: 'x' });
    const row = (await rowsOf(claimId)).find((r) => r.id === id);
    expect(row).toMatchObject({ status: 'open', overdueAlertedAt: null });
  });

  it('an owner without the right lets go, on a role change and on reopening', async () => {
    await makeUser('changing' as Who, 'case_manager');
    const person = ids['changing' as Who];
    const claimId = await makeClaim();
    const make = async (type: string): Promise<string> =>
      (await create('manager', { claimId, type, title: type, ownerId: person }))
        .body.task.id;
    const general = await make('general');
    const officeCall = await make('pension_office_call');
    const closed = await make('customer_update');
    await call('manager', 'POST', `/${closed}/close`, { note: 'x' });
    const ownerOf = async (id: string) =>
      (await rowsOf(claimId)).find((r) => r.id === id).ownerId;

    await StaffRolesService.setRole(person, 'caller', { id: ids.manager });
    expect(await ownerOf(general)).toBeNull();
    expect(await ownerOf(officeCall)).toBe(person);
    expect(await ownerOf(closed)).toBe(person);
    const { body } = await call('manager', 'GET', `/${general}`);
    expect(body.history.at(-1)).toMatchObject({
      action: 'unassigned',
      from: 'Task changing',
      actor: { id: ids.manager },
      reason: 'The role of the owner no longer covers this kind of task',
    });

    await call('manager', 'POST', `/${closed}/reopen`, { reason: 'Again' });
    expect(await ownerOf(closed)).toBeNull();
    expect((await actionsOf(closed)).sort()).toEqual(
      ['created', 'assigned', 'closed', 'reopened', 'unassigned'].sort()
    );

    // No longer staff at all: no hook sees that, the daily check does.
    await db.update(users).set({ role: 'user' }).where(eq(users.id, person));
    expect((await StaffTaskSources.daily()).released).toBeGreaterThanOrEqual(1);
    expect(await ownerOf(officeCall)).toBeNull();
  });
});

describe('withdrawal', () => {
  const notEffective = (claimId: string) =>
    ContractWithdrawalService.markNotEffective(
      claimId,
      { id: ids.manager },
      'Sent by mistake'
    );
  // The withdrawal of a submitted claim also sets this hold.
  const clearHold = (claimId: string) =>
    ClaimHoldService.clearHold(claimId, {
      triggeredBy: 'admin',
      userId: ids.manager,
    });

  it.each([
    ['not effective, then the hold', [notEffective, clearHold]],
    ['the hold, then not effective', [clearHold, notEffective]],
  ])('cancels the check and brings it back: %s', async (_, steps) => {
    const claimId = await makeClaim();
    await startReview(claimId);
    const [before] = await rowsOf(claimId);
    await withdraw(claimId);
    const cancelled = {
      id: before.id,
      status: 'cancelled',
      closeReason: 'The client withdrew from the contract',
    };
    expect(await rowsOf(claimId)).toMatchObject([cancelled]);
    await steps[0](claimId);
    expect(await rowsOf(claimId)).toMatchObject([cancelled]);
    await steps[1](claimId);
    expect(await rowsOf(claimId)).toMatchObject([
      { id: before.id, status: 'open', dueDate: before.dueDate },
    ]);
  });
});

describe('work from before the tasks', () => {
  const old = new Date('2026-12-14T09:00:00Z');

  it('gets its tasks once, with the time it was received', async () => {
    const check = await makeClaim();
    const correction = await makeClaim();
    const customerTaskId = randomUUID();
    for (const id of [check, correction]) await startReview(id);
    const uploaded = JSON.stringify({
      action: 'review_correction_received',
      taskId: customerTaskId,
    });
    await db.execute(sql`insert into claims.claim_workflow_states
      (claim_id, state, triggered_by, metadata, created_at) values
      (${correction}, 'submitted', 'user', ${uploaded}::text::jsonb,
       now() + interval '1 second')`);
    await db
      .update(claimsTable)
      .set({ reviewStatusAt: old })
      .where(inArray(claimsTable.id, [check, correction]));
    const withdrawn = await makeClaim();
    await startReview(withdrawn);
    await withdraw(withdrawn);
    const bav = await makeClaim({
      caseType: 'bav_cashout',
      reviewStatus: 'pending',
    });

    const unmatched = await uploadLetter();
    const matched = await uploadLetter();
    const handled = await uploadLetter();
    const actor = { id: ids.manager, email: 'm@example.com' };
    await LawFirmLettersService.assign(matched, check, actor, null);
    await LawFirmLettersService.dismiss(handled, actor, 'General notice');
    await db
      .update(lawFirmLetters)
      .set({ createdAt: old })
      .where(inArray(lawFirmLetters.id, [unmatched, matched]));
    const lead = await askReview();
    const answered = await askReview();
    await setEligibilityLeadStatus(answered.id, 'replied', ids.manager);
    const alert = await openAlert(check);

    const claims = [check, correction, withdrawn];
    const sources = [unmatched, matched, handled, lead.id, answered.id];
    await dropTasks(inArray(staffTasks.claimId, claims));
    await dropTasks(inArray(staffTasks.sourceId, sources));
    const mine = async () =>
      (
        await db
          .select()
          .from(staffTasks)
          .where(
            inArray(staffTasks.sourceId, [...claims, bav, ...sources, alert.id])
          )
      ).sort((a: any, b: any) => a.dedupeKey.localeCompare(b.dedupeKey));

    const dry = await call('manager', 'POST', '/backfill', {});
    expect(dry.status).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    for (const [type, n] of [
      ['application_review', 1],
      ['correction_review', 1],
      ['drv_letter', 2],
      ['eligibility_review', 1],
      ['payout_alert', 1],
    ] as const)
      expect(dry.body.missing[type], type).toBeGreaterThanOrEqual(n);
    expect(await mine()).toEqual([]);

    const run = await call('manager', 'POST', '/backfill', { dryRun: false });
    expect(run.body.missing).toEqual(dry.body.missing);
    expect(Object.values(run.body.stillMissing)).toEqual([0, 0, 0, 0, 0, 0]);
    const rows = await mine();
    expect(rows.map((r: any) => r.dedupeKey)).toEqual(
      [
        `application_review:${check}`,
        `correction_review:${customerTaskId}`,
        `drv_letter:${unmatched}`,
        `drv_letter:${matched}`,
        `eligibility_review:${lead.id}`,
        `payout_task:${alert.id}`,
      ].sort((a, b) => a.localeCompare(b))
    );
    expect(
      rows.find((r: any) => r.type === 'application_review')
    ).toMatchObject({ receivedAt: old, dueDate: '2026-12-16' });
    for (const r of rows.filter((r: any) => r.type === 'drv_letter'))
      expect(r).toMatchObject({ receivedAt: old, dueDate: '2026-12-15' });

    const again = await call('manager', 'POST', '/backfill', { dryRun: false });
    expect(Object.values(again.body.missing)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await mine()).toEqual(rows);
  });

  it('is for managers', async () => {
    for (const who of ['case_manager', 'caller', 'client'] as const)
      expect((await call(who, 'POST', '/backfill', {})).status, who).toBe(403);
  });

  it('a letter without a task gets one when it is filed', async () => {
    const id = await uploadLetter();
    await dropTasks(eq(staffTasks.sourceId, id));
    const claimId = await makeClaim();
    await LawFirmLettersService.assign(
      id,
      claimId,
      { id: ids.manager, email: 'm@example.com' },
      null
    );
    expect(await letterTask(id)).toMatchObject({ status: 'open', claimId });
  });

  it('the daily check opens a missing enquiry or alert, but nothing older', async () => {
    const claimId = await makeClaim();
    await create('manager', { claimId, title: 'There are tasks' });
    const lead = await askReview();
    const older = await askReview();
    const alert = await openAlert(claimId);
    await db
      .update(leads)
      .set({ createdAt: old })
      .where(eq(leads.id, older.id));
    const three = inArray(staffTasks.sourceId, [lead.id, older.id, alert.id]);
    await dropTasks(three);
    expect((await StaffTaskSources.daily()).opened).toBeGreaterThanOrEqual(2);
    const found = await db
      .select({ id: staffTasks.sourceId })
      .from(staffTasks)
      .where(three);
    expect(found.map((f: any) => f.id).sort()).toEqual(
      [lead.id, alert.id].sort()
    );
  });
});

describe('limits', () => {
  it('refuses a task on a claim of another service', async () => {
    const claimId = await makeClaim({ caseType: 'bav_cashout' });
    const res = await create('manager', { claimId, title: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('not_gpr');
    expect(await rowsOf(claimId)).toHaveLength(0);
  });

  it('a caller gets no task of an ended claim', async () => {
    for (const end of ['completed', 'rejected', 'withdrawal'] as const) {
      const claimId = await makeClaim();
      const { id } = (
        await create('manager', {
          claimId,
          type: 'pension_office_call',
          title: 'Call',
          ownerId: ids.caller,
        })
      ).body.task;
      const list = async (who: Who) =>
        (await call(who, 'GET', `?claimId=${claimId}`)).body;
      expect((await list('caller')).total, end).toBe(1);
      if (end === 'withdrawal') await withdraw(claimId);
      else
        await db
          .update(claimsTable)
          .set({ status: end })
          .where(eq(claimsTable.id, claimId));
      expect(await list('caller'), end).toMatchObject({ tasks: [], total: 0 });
      // The closed-case rule of the admin API answers first (403); the
      // task service on its own would say 404.
      expect((await call('caller', 'GET', `/${id}`)).status, end).toBe(403);
      expect(
        (await call('caller', 'POST', `/${id}/close`, { note: 'x' })).status
      ).toBe(403);
      expect((await list('case_manager')).total, end).toBe(1);
    }
  });
});

describe('changes after creation', () => {
  it('raising is for all case staff, lowering for the owner or a manager', async () => {
    const claimId = await makeClaim();
    const { id } = (
      await create('manager', { claimId, title: 'x', ownerId: ids.manager })
    ).body.task;
    const set = (who: Who, priority: string) =>
      call(who, 'POST', `/${id}/priority`, { priority });
    expect((await set('case_manager', 'urgent')).status).toBe(200);
    expect((await set('case_manager', 'normal')).status).toBe(403);
    expect((await set('manager', 'normal')).status).toBe(200);
  });

  it('formal deadline: at creation, later with a reason, and removed', async () => {
    const claimId = await makeClaim();
    const { task } = (
      await create('case_manager', {
        claimId,
        title: 'x',
        hardDeadline: nextWeek,
      })
    ).body;
    expect(task.hardDeadline).toBe(nextWeek);
    const set = (body: object) =>
      call('case_manager', 'POST', `/${task.id}/hard-deadline`, body);
    expect((await set({ hardDeadline: tomorrow })).status).toBe(400);
    expect(
      (await set({ hardDeadline: '2027-02-31', reason: 'x' })).status
    ).toBe(400);
    const moved = await set({ hardDeadline: tomorrow, reason: 'New letter' });
    expect(moved.body.task).toMatchObject({
      hardDeadline: tomorrow,
      dueDate: task.dueDate,
    });
    await set({ hardDeadline: null, reason: 'Withdrawn by the office' });
    const { body } = await call('manager', 'GET', `/${task.id}`);
    expect(body.task.hardDeadline).toBeNull();
    expect(
      body.history.slice(1).map((h: any) => [h.action, h.from, h.to, h.reason])
    ).toEqual([
      ['hard_deadline_changed', nextWeek, tomorrow, 'New letter'],
      ['hard_deadline_changed', tomorrow, null, 'Withdrawn by the office'],
    ]);
  });

  it('the owner or a manager edits the text of a task someone created', async () => {
    const claimId = await makeClaim();
    const { id } = (
      await create('manager', {
        claimId,
        title: 'Old',
        ownerId: ids.case_manager,
      })
    ).body.task;
    const edit = (who: Who, body: object) =>
      call(who, 'POST', `/${id}/edit`, body);
    expect((await edit('second_case_manager', { title: 'No' })).status).toBe(
      403
    );
    expect((await edit('case_manager', { title: ' ' })).status).toBe(400);
    const res = await edit('case_manager', { title: 'New', detail: 'More' });
    expect(res.body.task).toMatchObject({ title: 'New', detail: 'More' });
    await edit('manager', { title: 'New' }); // details left out: kept
    const { body } = await call('manager', 'GET', `/${id}`);
    expect(body.task.detail).toBe('More');
    expect(
      body.history.slice(2).map((h: any) => [h.action, h.from, h.to])
    ).toEqual([
      ['title_changed', 'Old', 'New'],
      ['detail_changed', null, 'More'],
    ]);

    await startReview(claimId);
    const auto = (await rowsOf(claimId)).find((r) => r.sourceType);
    expect(
      (await call('manager', 'POST', `/${auto.id}/edit`, { title: 'x' })).status
    ).toBe(409);
  });

  it('a lowered payout task stays normal until the alert gets worse', async () => {
    const claimId = await makeClaim();
    const alert = await openAlert(claimId);
    const change = async (over: object) => {
      await db
        .update(payoutTasks)
        .set(over)
        .where(eq(payoutTasks.id, alert.id));
      await StaffTaskSources.payoutAlertsChanged(db, claimId);
      return (await rowsOf(claimId))[0].priority;
    };
    expect(await change({ urgent: true })).toBe('urgent');
    const [task] = await rowsOf(claimId);
    await call('manager', 'POST', `/${task.id}/priority`, {
      priority: 'normal',
    });
    expect(await change({ detail: 'Still none' })).toBe('normal');
    expect(await change({ escalatedAt: new Date() })).toBe('urgent');
  });
});
