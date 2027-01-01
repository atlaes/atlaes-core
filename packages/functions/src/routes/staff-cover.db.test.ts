/**
 * Targets, the overdue alert, and absence and cover (migration 0073)
 * against PostgreSQL. The record of the scheduled runs:
 * scheduled-runs.db.test.ts.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { auditLogs, profiles, users } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffAbsences, staffSubstitutes } from '../drizzle/schema/staff-cover';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTaskEvents, staffTasks } from '../drizzle/schema/staff-tasks';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { StaffTaskSources } from '../services/staff-tasks';
import { effectiveOwnerSql } from '../services/staff-tasks/cover';
import {
  alertOverdue,
  overdueToAlert,
  teamAlertsFor,
} from '../services/staff-tasks/overdue';
import {
  insertTask,
  lockTask,
  openForSource,
  setReopened,
} from '../services/staff-tasks/store';
import type { StaffRole } from '../utils/staff-roles';
import type { StaffTaskType } from '../utils/staff-tasks';
import integrationsAdmin from './integrations-admin';
import staffAlertsAdmin from './staff-alerts-admin';
import staffCoverAdmin from './staff-cover-admin';
import staffTasksAdmin from './staff-tasks-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/integrations', integrationsAdmin);
app.route('/api/admin/staff-tasks', staffTasksAdmin);
app.route('/api/admin/staff-alerts', staffAlertsAdmin);
app.route('/api/admin/staff-cover', staffCoverAdmin);

const PEOPLE = {
  manager: 'manager',
  second_manager: 'manager',
  case_manager: 'case_manager',
  colleague: 'case_manager',
  caller: 'caller',
  second_caller: 'caller',
} as const satisfies Record<string, StaffRole>;
type Who = keyof typeof PEOPLE;
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
let claimId = '';
const today = todayBerlin();
const tomorrow = addDaysIso(today, 1);
const longAgo = addDaysIso(today, -20);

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

/** Straight into the table: the routes take no due date in the past. */
async function task(
  owner: Who | null,
  over: { type?: StaffTaskType; dueDate?: string } = {}
): Promise<string> {
  const row = await insertTask(db, {
    claimId,
    type: over.type ?? 'general',
    title: 'Test',
    ownerId: owner && ids[owner],
    dueDate: over.dueDate ?? tomorrow,
    createdBy: null,
  });
  return row!.id;
}
const rowOf = async (id: string) =>
  (await db.select().from(staffTasks).where(eq(staffTasks.id, id)))[0];
const alertsOf = async (id: string) =>
  db
    .select()
    .from(staffTaskEvents)
    .where(
      and(
        eq(staffTaskEvents.taskId, id),
        eq(staffTaskEvents.action, 'overdue_alerted')
      )
    );
// Without duplicates nobody owns: every manager has those, also the ones that
// other test files leave in this database.
const idsOf = (res: { body: any }): string[] =>
  res.body.tasks
    .filter((t: any) => t.type !== 'possible_duplicate' || t.ownerId)
    .map((t: any) => t.id);
const mine = (who: Who) => call(who, 'GET', '/staff-tasks?owner=me&limit=200');
const away = (who: Who, substitute: Who | null, over: object = {}) =>
  call('manager', 'POST', '/staff-cover/absences', {
    userId: ids[who],
    startsOn: today,
    endsOn: tomorrow,
    substituteId: substitute && ids[substitute],
    ...over,
  });

const KEYS = ['staff_task_targets', 'staff_overdue_alert'];
async function dropSettings() {
  await db.delete(opsSettings).where(inArray(opsSettings.key, KEYS));
  clearOpsSettingsCache();
}
const setting = (who: Who, key: string, value: object) =>
  call(who, 'PUT', `/integrations/ops-settings/${key}`, value);

beforeAll(async () => {
  for (const [who, role] of Object.entries(PEOPLE) as [Who, StaffRole][]) {
    const [u] = await db
      .insert(users)
      .values({
        email: `cover-${who}-${tag}@example.com`,
        emailVerified: true,
        role: 'admin',
      })
      .returning();
    await db
      .insert(profiles)
      .values({ userId: u.id, firstName: 'Cover', lastName: who });
    await db.insert(staffRoles).values({ userId: u.id, role });
    ids[who] = u.id;
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role: 'admin',
    }).accessToken;
  }
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: ids.colleague,
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      status: 'submitted',
      workflowState: 'submitted',
      firstName: 'Mei',
      lastName: 'Tanaka',
    })
    .returning();
  claimId = claim.id;
});

beforeEach(async () => {
  const all = Object.values(ids);
  await db.delete(staffTasks).where(eq(staffTasks.claimId, claimId));
  await db.delete(staffAbsences).where(inArray(staffAbsences.userId, all));
  await db
    .delete(staffSubstitutes)
    .where(inArray(staffSubstitutes.userId, all));
  await dropSettings();
});

afterAll(async () => {
  const all = Object.values(ids);
  await dropSettings();
  await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(profiles).where(inArray(profiles.userId, all));
  await db.delete(users).where(inArray(users.id, all));
});

describe('targets', () => {
  /** A letter received on a Monday without a holiday near it. */
  const letter = async () => {
    const key = `drv_letter:${randomUUID()}`;
    await openForSource(db, {
      type: 'drv_letter',
      dedupeKey: key,
      source: { type: 'drv_letter', id: randomUUID() },
      claimId,
      receivedAt: new Date('2027-01-11T10:00:00Z'),
      rule: 'test',
    });
    const [row] = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.dedupeKey, key));
    return row;
  };

  it('a change counts for new tasks and leaves the open ones alone', async () => {
    const before = await letter();
    expect(before.dueDate).toBe('2027-01-12');
    const saved = await setting('manager', 'staff_task_targets', {
      drv_letter: 3,
    });
    expect(saved.status).toBe(200);
    // The others keep their defaults.
    expect(saved.body.setting.value).toEqual({
      application_review: 2,
      correction_review: 2,
      upload_check: 2,
      eligibility_review: 1,
      drv_letter: 3,
      letter_original: 1,
      letter_action: 2,
      payout_alert: 0,
      possible_duplicate: 1,
      internal_review: 1,
      senior_review: 1,
      client_request: 0,
      document_follow_up: 0,
      identity_change_review: 1,
      firm_release: 1,
      additional_service_check: 2,
    });
    expect((await letter()).dueDate).toBe('2027-01-14');
    expect((await rowOf(before.id)).dueDate).toBe('2027-01-12');
  });

  it('only a manager changes them, within limits', async () => {
    for (const key of KEYS)
      for (const who of ['case_manager', 'caller'] as const)
        expect((await setting(who, key, {})).status, key).toBe(403);
    const refused = async (key: string, value: object) =>
      expect((await setting('manager', key, value)).status).toBe(400);
    await refused('staff_task_targets', { drv_letter: 31 });
    await refused('staff_overdue_alert', {
      managerId: ids.manager,
      otherManagerId: ids.manager,
    });
  });
});

describe('the overdue alert', () => {
  const choose = (over: object = {}) =>
    setting('manager', 'staff_overdue_alert', {
      managerId: ids.manager,
      otherManagerId: ids.second_manager,
      ...over,
    });
  const teamAlerts = async (who: Who) =>
    idsOf(await call(who, 'GET', '/staff-alerts?limit=200'));
  const recipient = async (id: string) => (await alertsOf(id))[0].toValue;

  it('due Tuesday, overdue Wednesday, flagged once on Thursday', async () => {
    await choose();
    const id = await task('case_manager', { dueDate: '2027-01-12' });
    const flagged = async (day: string) => {
      await alertOverdue(day);
      return !!(await rowOf(id)).overdueAlertedAt;
    };
    expect(await flagged('2027-01-12')).toBe(false);
    expect(await flagged('2027-01-13')).toBe(false);
    expect(await flagged('2027-01-14')).toBe(true);
    const first = (await rowOf(id)).overdueAlertedAt;
    await alertOverdue('2027-01-15');
    expect((await rowOf(id)).overdueAlertedAt).toEqual(first);
    const events = await alertsOf(id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: null, toValue: ids.manager });
  });

  it('a holiday in between is no working day', async () => {
    // Due Friday 5 March; Monday 8 March is a holiday in Berlin.
    const id = await task('case_manager', { dueDate: '2027-03-05' });
    await alertOverdue('2027-03-09');
    expect((await rowOf(id)).overdueAlertedAt).toBeNull();
    await alertOverdue('2027-03-10');
    expect((await rowOf(id)).overdueAlertedAt).not.toBeNull();
  });

  it('the delay is a setting of its own', async () => {
    await choose({ afterWorkingDays: 0 });
    const id = await task('case_manager', { dueDate: '2027-01-12' });
    await alertOverdue('2027-01-13');
    expect((await rowOf(id)).overdueAlertedAt).not.toBeNull();
  });

  it('goes to the other manager for a task the first one has or covers', async () => {
    await choose();
    const staffs = await task('case_manager', { dueDate: longAgo });
    const own = await task('manager', { dueDate: longAgo });
    const nobodys = await task(null, { dueDate: longAgo });
    await alertOverdue();
    expect(await recipient(staffs)).toBe(ids.manager);
    expect(await recipient(own)).toBe(ids.second_manager);
    expect(await recipient(nobodys)).toBe(ids.manager);
    expect((await teamAlerts('manager')).sort()).toEqual(
      [staffs, nobodys].sort()
    );
    expect(await teamAlerts('second_manager')).toEqual([own]);

    await away('case_manager', 'manager');
    const covered = await task('case_manager', { dueDate: longAgo });
    await alertOverdue();
    expect(await recipient(covered)).toBe(ids.second_manager);
  });

  it('an absent manager’s alerts are shown to their stand-in', async () => {
    await choose();
    const id = await task('case_manager', { dueDate: longAgo });
    await alertOverdue();
    expect(await teamAlerts('second_manager')).toEqual([]);
    await away('manager', 'second_manager');
    expect(await teamAlerts('second_manager')).toEqual([id]);
    // Nobody stands in: every manager sees it.
    await db.delete(staffAbsences).where(eq(staffAbsences.userId, ids.manager));
    await away('manager', null);
    expect(await teamAlerts('second_manager')).toEqual([id]);
  });

  it('without a chosen manager every manager sees it, and nobody else', async () => {
    const id = await task('case_manager', { dueDate: longAgo });
    await alertOverdue();
    expect(await recipient(id)).toBeNull();
    for (const who of ['manager', 'second_manager'] as const)
      expect(await teamAlerts(who)).toEqual([id]);
    for (const who of ['case_manager', 'caller'] as const)
      for (const path of ['', '/preview'])
        expect((await call(who, 'GET', `/staff-alerts${path}`)).status).toBe(
          403
        );
  });

  it('a new due date hides it until missed again, without a second alert', async () => {
    const id = await task('case_manager', { dueDate: longAgo });
    await alertOverdue();
    const moved = await call(
      'case_manager',
      'POST',
      `/staff-tasks/${id}/due-date`,
      { dueDate: tomorrow, reason: 'Waiting for the office' }
    );
    expect(moved.body.task.overdueAlertedAt).not.toBeNull();
    expect(await teamAlerts('manager')).toEqual([]);
    // Moved to Tuesday 12 January: back on Thursday, like a first alert.
    await db
      .update(staffTasks)
      .set({ dueDate: '2027-01-12' })
      .where(eq(staffTasks.id, id));
    const listed = async (day: string) => {
      await alertOverdue(day);
      const rows = await db
        .select({ id: staffTasks.id })
        .from(staffTasks)
        .where(
          and(eq(staffTasks.id, id), await teamAlertsFor(ids.manager, day))
        );
      return rows.length === 1;
    };
    expect(await listed('2027-01-13')).toBe(false);
    expect(await listed('2027-01-14')).toBe(true);
    expect(await alertsOf(id)).toHaveLength(1);
  });

  it('opening and reassigning do not reset it, reopening starts over', async () => {
    const id = await task('case_manager', { dueDate: '2027-01-12' });
    await call('case_manager', 'GET', `/staff-tasks/${id}`);
    await call('manager', 'POST', `/staff-tasks/${id}/assign`, {
      ownerId: ids.colleague,
      reason: 'Busy',
    });
    await alertOverdue('2027-01-14');
    expect(await alertsOf(id)).toHaveLength(1);
    await db.transaction(async (tx: any) =>
      setReopened(tx, (await lockTask(tx, id))!, null, 'Again')
    );
    expect((await rowOf(id)).overdueAlertedAt).toBeNull();
    await alertOverdue('2027-01-14');
    expect(await alertsOf(id)).toHaveLength(2);
  });

  it('first run with many old tasks: counted before, one flag each', async () => {
    const many: string[] = [];
    for (let i = 0; i < 60; i++)
      many.push(
        await task(i % 2 ? 'case_manager' : null, {
          dueDate: addDaysIso(today, -60),
        })
      );
    const preview = await call('manager', 'GET', '/staff-alerts/preview');
    const before = preview.body.wouldAlert;
    expect(before).toBeGreaterThanOrEqual(60);
    // Two passes at the same time, as after a retry.
    const [a, b] = await Promise.all([alertOverdue(), alertOverdue()]);
    expect(a + b).toBe(before);
    expect(await overdueToAlert()).toBe(0);
    const events = await db
      .select()
      .from(staffTaskEvents)
      .where(
        and(
          inArray(staffTaskEvents.taskId, many),
          eq(staffTaskEvents.action, 'overdue_alerted')
        )
      );
    expect(events).toHaveLength(60);
    expect(await teamAlerts('manager')).toEqual(expect.arrayContaining(many));
  });

  it('runs also when an earlier step of the daily check failed', async () => {
    for (const step of ['closeStale', 'missing'] as const) {
      const id = await task('case_manager', { dueDate: longAgo });
      const broken = vi
        .spyOn(StaffTaskSources, step)
        .mockRejectedValueOnce(new Error(`${step} is down`));
      try {
        await expect(StaffTaskSources.daily()).rejects.toThrow(
          `${step} is down`
        );
      } finally {
        broken.mockRestore();
      }
      expect((await rowOf(id)).overdueAlertedAt, step).not.toBeNull();
    }
  });

  it('is part of the daily check', async () => {
    const id = await task('case_manager', { dueDate: longAgo });
    const { alerted } = await StaffTaskSources.daily();
    expect(alerted).toBeGreaterThanOrEqual(1);
    expect((await rowOf(id)).overdueAlertedAt).not.toBeNull();
    const { body } = await call('manager', 'GET', `/staff-tasks/${id}`);
    expect(body.history.at(-1)).toMatchObject({
      action: 'overdue_alerted',
      actor: null,
      to: null,
    });
  });
});

describe('absence and cover', () => {
  it('owner=me: own tasks and those covered, open and incoming', async () => {
    const own = await task('colleague');
    const covered = await task('case_manager');
    expect(idsOf(await mine('colleague'))).toEqual([own]);
    expect((await away('case_manager', 'colleague')).status).toBe(200);
    const incoming = await task('case_manager');
    const list = await mine('colleague');
    expect(idsOf(list).sort()).toEqual([own, covered, incoming].sort());
    expect(list.body.total).toBe(3);
    const seen = list.body.tasks.find((t: any) => t.id === covered);
    expect(seen).toMatchObject({
      owner: { id: ids.case_manager },
      cover: { forUserId: ids.case_manager, forName: 'Cover case_manager' },
      uncovered: false,
      allowed: { change: true, close: true },
    });
    expect(list.body.tasks.find((t: any) => t.id === own).cover).toBeNull();
    // The person who is away still finds their work.
    expect(idsOf(await mine('case_manager'))).toHaveLength(2);
    expect((await rowOf(covered)).ownerId).toBe(ids.case_manager);
  });

  it('the substitute acts under their own name; the end returns the rest', async () => {
    const done = await task('case_manager');
    const left = await task('case_manager');
    const act = (id: string, action: string, body: object) =>
      call('colleague', 'POST', `/staff-tasks/${id}/${action}`, body);
    expect((await act(done, 'close', { note: 'x' })).status).toBe(403);
    const { absence } = (await away('case_manager', 'colleague')).body;
    expect((await act(done, 'close', { note: 'Done' })).status).toBe(200);
    const later = addDaysIso(today, 5);
    await act(left, 'due-date', { dueDate: later, reason: 'Called' });
    expect((await rowOf(done)).closedBy).toBe(ids.colleague);
    const end = `/staff-cover/absences/${absence.id}/end`;
    expect((await call('manager', 'POST', end)).status).toBe(200);
    expect((await call('manager', 'POST', end)).status).toBe(404);
    expect(idsOf(await mine('colleague'))).toEqual([]);
    expect(await rowOf(left)).toMatchObject({
      ownerId: ids.case_manager,
      dueDate: later,
    });
    expect((await act(left, 'close', { note: 'x' })).status).toBe(403);
    expect((await rowOf(done)).status).toBe('done');
  });

  it('cover does not reach finished work, except to read it', async () => {
    const finished = await task('case_manager');
    const phone = await task('caller', { type: 'pension_office_call' });
    const close = (who: Who, id: string) =>
      call(who, 'POST', `/staff-tasks/${id}/close`, {
        note: 'Done',
        // A call is done by logging it.
        outcome: id === phone ? 'cancelled' : 'done',
      });
    const reopen = (who: Who, id: string) =>
      call(who, 'POST', `/staff-tasks/${id}/reopen`, { reason: 'Again' });
    expect((await close('case_manager', finished)).status).toBe(200);
    await away('case_manager', 'colleague');
    await away('caller', 'second_caller');
    const seen = await call('colleague', 'GET', `/staff-tasks/${finished}`);
    expect(seen.status).toBe(200);
    expect(seen.body.task.allowed.reopen).toBe(false);
    expect((await reopen('colleague', finished)).status).toBe(403);
    expect((await rowOf(finished)).status).toBe('done');
    // A caller sees a closed call only through the cover.
    expect((await close('second_caller', phone)).status).toBe(200);
    const read = await call('second_caller', 'GET', `/staff-tasks/${phone}`);
    expect(read.status).toBe(200);
    expect((await reopen('second_caller', phone)).status).toBe(403);
    // The owner and a manager still can.
    expect((await reopen('case_manager', finished)).status).toBe(200);
    expect((await reopen('manager', phone)).status).toBe(200);
  });

  it('counts from the first to the last day', async () => {
    const id = await task('case_manager');
    await away('case_manager', 'colleague', { startsOn: tomorrow });
    expect(idsOf(await mine('colleague'))).toEqual([]);
    const move = (endsOn: string) =>
      db
        .update(staffAbsences)
        .set({ startsOn: addDaysIso(today, -3), endsOn })
        .where(eq(staffAbsences.userId, ids.case_manager));
    await move(today);
    expect(idsOf(await mine('colleague'))).toEqual([id]);
    await move(addDaysIso(today, -1));
    expect(idsOf(await mine('colleague'))).toEqual([]);
  });

  it('the usual substitute, a chain and a loop', async () => {
    const usual = (who: Who, substitute: Who) =>
      call('manager', 'PUT', `/staff-cover/substitutes/${ids[who]}`, {
        substituteId: ids[substitute],
      });
    expect((await usual('case_manager', 'manager')).status).toBe(200);
    await usual('manager', 'second_manager');
    await usual('second_manager', 'manager');
    const id = await task('case_manager');
    await away('case_manager', null);
    expect(idsOf(await mine('manager'))).toEqual([id]);
    await away('manager', null);
    expect(idsOf(await mine('second_manager'))).toEqual([id]);
    await away('second_manager', null);
    // Nobody is left: like unassigned work, for managers.
    const unassigned = (who: Who) =>
      call(who, 'GET', `/staff-tasks?owner=unassigned&claimId=${claimId}`);
    const { body } = await unassigned('manager');
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0]).toMatchObject({
      id,
      owner: { id: ids.case_manager },
      cover: null,
      uncovered: true,
    });
    expect(idsOf(await unassigned('colleague'))).toEqual([]);
  });

  it('a substitute needs the right to the work, also later', async () => {
    const refused = await away('case_manager', 'caller');
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('does not cover all the work');
    expect((await away('case_manager', 'case_manager')).status).toBe(400);

    const letter = await task('case_manager', { type: 'drv_letter' });
    const phone = await task('case_manager', { type: 'pension_office_call' });
    await away('case_manager', 'colleague');
    const role = (value: StaffRole) =>
      db
        .update(staffRoles)
        .set({ role: value })
        .where(eq(staffRoles.userId, ids.colleague));
    await role('caller');
    try {
      // Now a caller: the call only.
      expect(idsOf(await mine('colleague'))).toEqual([phone]);
      const direct = await call('colleague', 'GET', `/staff-tasks/${letter}`);
      expect(direct.status).toBe(404);
      const left = await call(
        'manager',
        'GET',
        `/staff-tasks?owner=unassigned&claimId=${claimId}`
      );
      expect(idsOf(left)).toEqual([letter]);
    } finally {
      await role('case_manager');
    }
  });

  it('a caller who covers is still a caller', async () => {
    const id = await task('caller', { type: 'pension_office_call' });
    await away('caller', 'second_caller');
    expect(idsOf(await mine('second_caller'))).toEqual([id]);
    const act = (action: string, body: object) =>
      call('second_caller', 'POST', `/staff-tasks/${id}/${action}`, body);
    const take = { ownerId: ids.second_caller, reason: 'x' };
    expect((await act('assign', take)).status).toBe(403);
    const closed = await act('close', {
      note: 'Letter arrived',
      outcome: 'cancelled',
    });
    expect(closed.status).toBe(200);
    expect(closed.body.task.closedBy.id).toBe(ids.second_caller);
  });

  it('call cover: at once, calls only, until ended', async () => {
    const phone = await task('caller', { type: 'pension_office_call' });
    const kept = await task('case_manager', { type: 'pension_office_call' });
    await task('case_manager', { type: 'drv_letter' });
    const cover = (who: Who) =>
      call('manager', 'POST', '/staff-cover/calls', { userId: ids[who] });
    expect((await cover('caller')).body.absence).toMatchObject({
      substituteId: ids.manager,
      scope: 'calls',
      endsOn: null,
      active: true,
    });
    expect((await cover('caller')).status).toBe(409);
    await cover('case_manager');
    // Not the letter.
    expect(idsOf(await mine('manager')).sort()).toEqual([phone, kept].sort());
    // Taken for good during the cover: stays after it.
    await call('manager', 'POST', `/staff-tasks/${kept}/assign`, {
      ownerId: ids.manager,
      reason: 'I keep this one',
    });
    const { absences } = (await call('manager', 'GET', '/staff-cover')).body;
    for (const a of absences.filter((x: any) => x.scope === 'calls'))
      await call('manager', 'POST', `/staff-cover/absences/${a.id}/end`);
    expect(idsOf(await mine('manager'))).toEqual([kept]);
    expect(idsOf(await mine('caller'))).toEqual([phone]);
  });

  it('dates: no overlap, no past absence, a change replaces them', async () => {
    const first = await away('case_manager', 'colleague');
    expect((await away('case_manager', 'manager')).status).toBe(409);
    for (const endsOn of ['2027-02-31', addDaysIso(today, -1)])
      expect((await away('colleague', null, { endsOn })).status).toBe(400);
    const until = addDaysIso(today, 9);
    const changed = await call(
      'manager',
      'PUT',
      `/staff-cover/absences/${first.body.absence.id}`,
      { startsOn: today, endsOn: until, substituteId: ids.manager }
    );
    expect(changed.body.absence).toMatchObject({ endsOn: until });
    const { assignees } = (
      await call('manager', 'GET', '/staff-tasks/assignees?type=general')
    ).body;
    const absent = (who: Who) =>
      assignees.find((p: any) => p.id === ids[who]).absent;
    expect(absent('case_manager')).toEqual({
      until,
      substituteId: ids.manager,
    });
    expect(absent('colleague')).toBeNull();
  });

  it('is for managers only, and a change is audited', async () => {
    const id = randomUUID();
    for (const who of ['case_manager', 'caller'] as const)
      for (const [method, path] of [
        ['GET', ''],
        ['PUT', `/substitutes/${ids.case_manager}`],
        ['POST', '/absences'],
        ['PUT', `/absences/${id}`],
        ['POST', `/absences/${id}/end`],
        ['POST', '/calls'],
      ]) {
        const body = method === 'GET' ? undefined : {};
        const res = await call(who, method, `/staff-cover${path}`, body);
        expect(res.status, `${who} ${method} ${path}`).toBe(403);
      }
    const { absence } = (await away('case_manager', 'colleague')).body;
    const logs = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, ids.manager),
          eq(auditLogs.action, 'staff_absence_added')
        )
      );
    expect(logs.map((l: any) => l.details.absenceId)).toContain(absence.id);
  });

  it('counts per person can be grouped by who does the work', async () => {
    await task('case_manager');
    await task('case_manager');
    await task('colleague');
    await task('caller', { type: 'pension_office_call' });
    await away('case_manager', 'colleague');
    await away('caller', null);
    const owner = await effectiveOwnerSql();
    const rows = await db
      .select({ owner, n: sql<number>`count(*)::int` })
      .from(staffTasks)
      .where(eq(staffTasks.claimId, claimId))
      .groupBy(owner);
    expect(new Map(rows.map((r: any) => [r.owner, r.n]))).toEqual(
      new Map([
        [ids.colleague, 3],
        [null, 1],
      ])
    );
  });

  it('nobody counts as away while the tables are missing', async () => {
    const id = await task('case_manager');
    const rename = (from: string, to: string) =>
      db.execute(sql.raw(`alter table shared.${from} rename to ${to}`));
    await rename('staff_absences', 'staff_absences_gone');
    try {
      expect(idsOf(await mine('case_manager'))).toEqual([id]);
    } finally {
      await rename('staff_absences_gone', 'staff_absences');
    }
  });
});
