/**
 * Home (migration 0072) against PostgreSQL: who may open which list, the
 * counts and the tasks behind them, the visits, and bulk assignment.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { Hono } from 'hono';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { auditLogs, lawFirms, profiles, users } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { leads } from '../drizzle/schema/leads';
import { staffAbsences } from '../drizzle/schema/staff-cover';
import { staffHomeState } from '../drizzle/schema/staff-home';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTaskEvents, staffTasks } from '../drizzle/schema/staff-tasks';
import {
  leadListQuerySchema,
  listEligibilityLeads,
} from '../services/leads/eligibility-list';
import { GPR_ELIG_LEAD_TYPES } from '../services/leads/gpr-eligibility';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { StaffHomeStateService } from '../services/staff-tasks/home-state';
import { insertTask, type NewTask } from '../services/staff-tasks/store';
import type { StaffRole } from '../utils/staff-roles';
import admin from './admin';
import staffHomeAdmin from './staff-home-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/staff-home', staffHomeAdmin);
app.route('/api/admin', admin);

const PEOPLE = {
  manager: 'manager',
  anna: 'manager',
  trixie: 'case_manager',
  second: 'case_manager',
  caller: 'caller',
  client: null,
} as const satisfies Record<string, StaffRole | null>;
type Who = keyof typeof PEOPLE;
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const today = todayBerlin();
const day = (n: number) => addDaysIso(today, n);
let claimId = '';
let vblClaimId = '';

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
const home = (who: Who, method: string, path: string, body?: unknown) =>
  call(who, method, `/staff-home${path}`, body);

const created: string[] = [];
const make = async (over: Partial<NewTask> = {}) => {
  const row = (await insertTask(db, {
    claimId,
    type: 'general',
    title: 'Check something',
    ownerId: null,
    dueDate: day(0),
    createdBy: null,
    ...over,
  }))!;
  created.push(row.id);
  return row;
};
const away = (
  who: Who,
  substitute: Who | null,
  scope: 'all' | 'calls' = 'all'
) =>
  db.insert(staffAbsences).values({
    userId: ids[who],
    substituteId: substitute && ids[substitute],
    scope,
    startsOn: day(-1),
    endsOn: scope === 'all' ? day(1) : null,
    createdBy: ids.manager,
  });
const rowOf = async (id: string) =>
  (await db.select().from(staffTasks).where(eq(staffTasks.id, id)))[0];
const eventsOf = async (id: string): Promise<any[]> =>
  db
    .select()
    .from(staffTaskEvents)
    .where(eq(staffTaskEvents.taskId, id))
    .orderBy(staffTaskEvents.createdAt);
const idsOf = (tasks: { id: string }[]) => tasks.map((t) => t.id);

beforeAll(async () => {
  for (const who of Object.keys(PEOPLE) as Who[]) {
    const staffRole = PEOPLE[who];
    const role = staffRole ? 'admin' : 'user';
    const [u] = await db
      .insert(users)
      .values({
        email: `home-${who}-${tag}@example.com`,
        emailVerified: true,
        role,
      })
      .returning();
    await db
      .insert(profiles)
      .values({ userId: u.id, firstName: 'Home', lastName: who });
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
  const claims = await db
    .insert(claimsTable)
    .values(
      (['drv_refund', 'vbl_refund'] as const).map((caseType) => ({
        userId: ids.client,
        caseType,
        status: 'submitted',
        workflowState: 'submitted' as const,
        // Oldest first: at the top of the overview's lists.
        submittedAt: new Date('2001-01-01T00:00:00Z'),
        firstName: 'Mei',
        lastName: 'Tanaka',
      }))
    )
    .returning();
  [claimId, vblClaimId] = claims.map((c: { id: string }) => c.id);
});

// The lists cover all open tasks, so each test starts without any.
beforeEach(async () => {
  await db.delete(staffTasks);
  await db.delete(staffHomeState);
  await db.delete(staffAbsences);
});

afterAll(async () => {
  await db.delete(staffTasks);
  await db.delete(staffAbsences);
  await db
    .delete(claimsTable)
    .where(inArray(claimsTable.id, [claimId, vblClaimId]));
  const all = Object.values(ids);
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(profiles).where(inArray(profiles.userId, all));
  await db.delete(users).where(inArray(users.id, all));
});

describe('who may open what', () => {
  it('keeps the team lists for managers', async () => {
    for (const path of [
      '/team',
      '/team/tasks?owner=all',
      `/team/tasks?owner=${ids.second}`,
      '/interventions',
    ]) {
      expect((await home('manager', 'GET', path)).status, path).toBe(200);
      for (const who of ['trixie', 'caller', 'client'] as const)
        expect((await home(who, 'GET', path)).status, path).toBe(403);
    }
  });

  it('gives everyone My Work, the caller only their own calls', async () => {
    const own = await make({
      type: 'pension_office_call',
      ownerId: ids.caller,
    });
    await make();
    const { status, body } = await home('caller', 'GET', '/my-work');
    expect(status).toBe(200);
    expect(idsOf(body.tasks)).toEqual([own.id]);
    expect(body.unassigned).toBe(0);
    // Unassigned: calls only, not the other work nobody owns.
    const free = await home('caller', 'GET', '/my-work?scope=unassigned');
    expect(free.body.tasks).toEqual([]);
    expect((await home('caller', 'POST', '/visit')).status).toBe(200);
    const assign = await home('caller', 'POST', '/assign', {
      ownerId: 'me',
      tasks: [{ id: own.id, expectedOwnerId: ids.caller }],
    });
    expect(assign.status).toBe(403);
  });

  it('keeps the overview of all services for managers and case managers', async () => {
    for (const who of ['manager', 'trixie'] as const) {
      const { status, body } = await call(who, 'GET', '/overview');
      expect(status).toBe(200);
      const submitted = idsOf(body.attention.submitted);
      expect(submitted).toContain(claimId);
      expect(submitted).toContain(vblClaimId);
    }
    expect((await call('caller', 'GET', '/overview')).status).toBe(403);
  });
});

describe('My Work', () => {
  it('groups, sorts and counts the own tasks', async () => {
    const mine = { ownerId: ids.trixie };
    const upcoming = await make({ ...mine, dueDate: day(3) });
    const due = await make(mine);
    const overdue = await make({
      ...mine,
      dueDate: day(-2),
      receivedAt: new Date(`${day(-4)}T12:00:00Z`),
    });
    const urgent = await make({
      ...mine,
      priority: 'urgent',
      dueDate: day(-1),
      type: 'payout_alert',
    });
    await make({ ownerId: ids.second });
    const free = await make();

    const { body } = await home('trixie', 'GET', '/my-work');
    expect(idsOf(body.tasks)).toEqual([
      urgent.id,
      overdue.id,
      due.id,
      upcoming.id,
    ]);
    expect(body.counts).toEqual({
      urgent: 1,
      overdue: 1,
      today: 1,
      current: 3,
      upcoming: 1,
    });
    expect(body.tasks[0]).toMatchObject({
      group: 'urgent',
      overdue: true,
      filters: ['payments'],
      clientName: 'Mei Tanaka',
    });
    expect(body.tasks[1].ageDays).toBe(4);
    expect(body.unassigned).toBe(1);
    const other = await home('trixie', 'GET', '/my-work?scope=unassigned');
    expect(idsOf(other.body.tasks)).toEqual([free.id]);
  });

  it('is complete beyond one page of the list', async () => {
    await db.insert(staffTasks).values(
      Array.from({ length: 205 }, () => ({
        type: 'general',
        title: 'Many',
        ownerId: ids.trixie,
        dueDate: today,
      }))
    );
    const { body } = await home('trixie', 'GET', '/my-work');
    expect(body.tasks).toHaveLength(205);
    expect(body.counts.today).toBe(205);
    const team = await home('manager', 'GET', '/team/tasks?owner=all');
    expect(team.body.tasks).toHaveLength(205);
  });

  it('includes what they cover today, marked and counted', async () => {
    await away('trixie', 'second');
    const covered = await make({ ownerId: ids.trixie });
    const own = await make({ ownerId: ids.second, dueDate: day(3) });
    const { body } = await home('second', 'GET', '/my-work');
    expect(idsOf(body.tasks)).toEqual([covered.id, own.id]);
    expect(body.counts).toMatchObject({ today: 1, current: 1, upcoming: 1 });
    expect(body.tasks[0]).toMatchObject({
      owner: { id: ids.trixie },
      cover: { forUserId: ids.trixie, forName: 'Home trixie' },
      filters: ['cover'],
    });
    expect(body.tasks[1].cover).toBeNull();
    expect((await rowOf(covered.id)).ownerId).toBe(ids.trixie);
  });

  it('offers managers the cover and internal review filters', async () => {
    const keys = async (who: Who) =>
      (await home(who, 'GET', '/my-work')).body.filters.map((f: any) => f.key);
    expect(await keys('manager')).toEqual(
      expect.arrayContaining(['internal_reviews', 'cover'])
    );
    expect(await keys('trixie')).not.toContain('internal_reviews');
  });

  it('finds rejections by the type of the letter', async () => {
    const [firm] = await db
      .insert(lawFirms)
      .values({ name: `Home Test ${tag}` })
      .returning();
    const letters: { id: string }[] = await db
      .insert(lawFirmLetters)
      .values(
        (['rejection', 'other'] as const).map((letterType) => ({
          lawFirmId: firm.id,
          s3Key: `test/${randomUUID()}.pdf`,
          fileName: 'letter.pdf',
          fileType: 'application/pdf',
          fileSize: 1,
          fileSha256: randomUUID(),
          ocrStatus: 'done',
          letterType,
          status: 'needs_review' as const,
          matchReason: 'none' as const,
        }))
      )
      .returning();
    const tasks: { id: string }[] = [];
    for (const l of letters)
      tasks.push(
        await make({
          type: 'drv_letter',
          ownerId: ids.anna,
          source: { type: 'drv_letter', id: l.id },
        })
      );
    const { body } = await home('anna', 'GET', '/my-work');
    const filters = Object.fromEntries(
      body.tasks.map((t: any) => [t.id, t.filters])
    );
    expect(filters[tasks[0].id]).toEqual(['drv_letters', 'rejections']);
    expect(filters[tasks[1].id]).toEqual(['drv_letters']);
    await db
      .delete(lawFirmLetters)
      .where(eq(lawFirmLetters.lawFirmId, firm.id));
    await db.delete(lawFirms).where(eq(lawFirms.id, firm.id));
  });
});

describe('Team Overview', () => {
  it('counts every person, unassigned and the total, and lists exactly those', async () => {
    const urgent = await make({ ownerId: ids.trixie, priority: 'urgent' });
    const overdue = await make({ ownerId: ids.trixie, dueDate: day(-1) });
    const later = await make({ ownerId: ids.trixie, dueDate: day(9) });
    await make({ ownerId: ids.second });
    const free = await make({ dueDate: day(2) });

    const { body } = await home('manager', 'GET', '/team');
    const of = (who: Who) =>
      body.rows.find((r: any) => r.person.id === ids[who]).counts;
    expect(of('trixie')).toEqual({
      urgent: 1,
      overdue: 1,
      today: 0,
      current: 2,
      upcoming: 1,
    });
    expect(of('second').current).toBe(1);
    expect(of('caller').current).toBe(0);
    expect(body.unassigned).toMatchObject({ current: 0, upcoming: 1 });
    expect(body.total).toMatchObject({ current: 3, upcoming: 2 });

    const list = await home(
      'manager',
      'GET',
      `/team/tasks?owner=${ids.trixie}`
    );
    expect(list.body.tasks.map((t: any) => [t.id, t.group])).toEqual([
      [urgent.id, 'urgent'],
      [overdue.id, 'overdue'],
      [later.id, 'upcoming'],
    ]);
    const none = await home('manager', 'GET', '/team/tasks?owner=unassigned');
    expect(idsOf(none.body.tasks)).toEqual([free.id]);
  });

  it('follows cover, and puts work nobody covers under Unassigned', async () => {
    await away('trixie', 'second');
    await away('anna', null);
    const covered = await make({ ownerId: ids.trixie });
    const usual = await make({ ownerId: ids.second });
    const uncovered = await make({ ownerId: ids.anna, dueDate: day(4) });

    const { body } = await home('manager', 'GET', '/team');
    const of = (who: Who) =>
      body.rows.find((r: any) => r.person.id === ids[who]);
    expect(of('second')).toMatchObject({
      counts: { current: 2 },
      cover: 1,
      absent: null,
    });
    expect(of('trixie')).toMatchObject({
      counts: { current: 0, upcoming: 0 },
      absent: { until: day(1), substituteId: ids.second },
    });
    expect(of('anna').absent).toEqual({ until: day(1), substituteId: null });
    expect(body.unassigned).toMatchObject({ current: 0, upcoming: 1 });
    expect(body.total).toMatchObject({ current: 2, upcoming: 1 });

    const list = async (owner: string) =>
      (await home('manager', 'GET', `/team/tasks?owner=${owner}`)).body.tasks;
    const byId = Object.fromEntries(
      (await list(ids.second)).map((t: any) => [t.id, t.coveredBy])
    );
    expect(byId).toEqual({ [covered.id]: 'Home second', [usual.id]: null });
    expect(await list(ids.trixie)).toEqual([]);
    expect(await list('unassigned')).toMatchObject([
      { id: uncovered.id, uncovered: true, owner: { id: ids.anna } },
    ]);
    const { body: needs } = await home('manager', 'GET', '/interventions');
    expect(needs.tasks.map((t: any) => [t.id, t.reasons])).toEqual([
      [uncovered.id, ['uncovered']],
    ]);
  });

  it('says who covers the calls of someone who is not away', async () => {
    await away('caller', 'second', 'calls');
    await make({ ownerId: ids.caller, type: 'pension_office_call' });
    const { rows } = (await home('manager', 'GET', '/team')).body;
    const of = (who: Who) => rows.find((r: any) => r.person.id === ids[who]);
    expect(of('caller')).toMatchObject({
      counts: { current: 0 },
      absent: null,
      callCover: { byId: ids.second },
    });
    expect(of('second')).toMatchObject({ cover: 1, callCover: null });
  });

  it('shows every manager all escalated work', async () => {
    const longAgo = day(-20);
    const theirs = await make({ ownerId: ids.trixie, dueDate: longAgo });
    const own = await make({ ownerId: ids.anna, dueDate: longAgo });
    await make({ ownerId: ids.trixie, dueDate: longAgo });
    await db
      .update(staffTasks)
      .set({ overdueAlertedAt: new Date() })
      .where(inArray(staffTasks.id, [theirs.id, own.id]));
    for (const who of ['manager', 'anna'] as const) {
      const { body } = await home(who, 'GET', '/interventions');
      expect(idsOf(body.tasks).sort()).toEqual([theirs.id, own.id].sort());
      expect(body.tasks[0].reasons).toEqual(['escalated']);
    }
  });

  it('changes nothing by looking', async () => {
    const t = await make({ ownerId: ids.trixie, dueDate: day(-1) });
    const before = [await rowOf(t.id), await eventsOf(t.id)];
    await home('manager', 'GET', '/team');
    await home('manager', 'GET', `/team/tasks?owner=${ids.trixie}`);
    await home('manager', 'GET', '/interventions');
    expect([await rowOf(t.id), await eventsOf(t.id)]).toEqual(before);
    // Nor does it count as a visit of the person.
    expect(await db.select().from(staffHomeState)).toEqual([]);
  });

  it('lists each task that needs a manager once, with the reasons', async () => {
    const both = await make({ priority: 'urgent' });
    const free = await make({ dueDate: day(5) });
    await make({ ownerId: ids.trixie, dueDate: day(-1) });
    for (const who of ['manager', 'anna'] as const) {
      const { body } = await home(who, 'GET', '/interventions');
      expect(body.tasks.map((t: any) => [t.id, t.reasons])).toEqual([
        [both.id, ['urgent', 'unassigned']],
        [free.id, ['unassigned']],
      ]);
    }
  });

  it('lists a formal deadline in danger, whatever the due date', async () => {
    const mine = { ownerId: ids.trixie, dueDate: day(5) };
    const passed = await make({ ...mine, hardDeadline: day(-1) });
    await make({ ...mine, hardDeadline: day(30) });
    const { body } = await home('manager', 'GET', '/interventions');
    expect(body.tasks.map((t: any) => [t.id, t.reasons])).toEqual([
      [passed.id, ['deadline']],
    ]);
  });
});

describe('what Home remembers', () => {
  const at = (iso: string) => new Date(`2027-01-${iso}Z`);

  it('keeps the marker over a reload and moves it with the next visit', async () => {
    const trixie = { id: ids.trixie, role: 'case_manager' as const };
    const visit = async (iso: string) =>
      (await StaffHomeStateService.visit(trixie, at(iso))).newSince;
    expect(await visit('12T08:00:00')).toBeNull();
    expect(await visit('12T11:30:00')).toBeNull();
    // The next morning: new is what came after the last look.
    const marker = at('12T11:30:00').toISOString();
    expect(await visit('13T08:00:00')).toBe(marker);
    expect(await visit('13T08:00:05')).toBe(marker);
    expect(await visit('13T11:00:00')).toBe(marker);
    expect(await visit('13T15:00:00')).toBe(at('13T11:00:00').toISOString());
  });

  it('marks what others brought in since, on the own list', async () => {
    const old = await make({ ownerId: ids.trixie });
    await db
      .update(staffTaskEvents)
      .set({ createdAt: new Date(Date.now() - 86_400_000) })
      .where(eq(staffTaskEvents.taskId, old.id));
    await db.insert(staffHomeState).values({
      userId: ids.trixie,
      lastSeenAt: new Date(Date.now() - 6 * 3_600_000),
    });
    const fresh = await make({ ownerId: ids.trixie });
    const own = await make({ ownerId: ids.trixie, createdBy: ids.trixie });

    // Opening Home again does not clear it.
    for (let i = 0; i < 2; i++) {
      await home('trixie', 'POST', '/visit');
      const { body } = await home('trixie', 'GET', '/my-work');
      const isNew = Object.fromEntries(
        body.tasks.map((t: any) => [t.id, t.isNew])
      );
      expect(isNew).toEqual({
        [old.id]: false,
        [fresh.id]: true,
        [own.id]: false,
      });
    }
  });

  it('remembers the tab per person; manager tabs need a manager', async () => {
    const landing = async (who: Who) =>
      (await home(who, 'POST', '/visit')).body.landingTab;
    expect(await landing('manager')).toBe('my_work');
    const set = await home('manager', 'PUT', '/landing', { tab: 'management' });
    expect(set.body.landingTab).toBe('management');
    expect(await landing('manager')).toBe('management');
    expect(await landing('anna')).toBe('my_work');
    const refused = await home('trixie', 'PUT', '/landing', { tab: 'team' });
    expect(refused.status).toBe(403);
    const unknown = await home('manager', 'PUT', '/landing', { tab: 'else' });
    expect(unknown.status).toBe(400);
    // A manager who became a case manager.
    await db
      .insert(staffHomeState)
      .values({ userId: ids.trixie, landingTab: 'team' });
    expect(await landing('trixie')).toBe('my_work');
  });

  it('has a migration that can run twice', async () => {
    const url = new URL(
      '../drizzle/migrations/0072_staff_home_state.sql',
      import.meta.url
    );
    const file = await readFile(fileURLToPath(url), 'utf8');
    for (const part of file.split('--> statement-breakpoint'))
      await db.execute(sql.raw(part));
  });
});

describe('assigning several', () => {
  const expected = (t: { id: string; ownerId: string | null }) => ({
    id: t.id,
    expectedOwnerId: t.ownerId,
  });

  it('moves what it can and says what it could not', async () => {
    const free = await make({ priority: 'urgent', hardDeadline: day(20) });
    const owned = await make({ ownerId: ids.trixie });
    const moved = await make({ ownerId: ids.trixie });
    const closed = await make();
    await db
      .update(staffTasks)
      .set({ ownerId: ids.anna })
      .where(eq(staffTasks.id, moved.id));
    await db
      .update(staffTasks)
      .set({ status: 'done' })
      .where(eq(staffTasks.id, closed.id));

    const missing = randomUUID();
    const { status, body } = await home('manager', 'POST', '/assign', {
      ownerId: ids.second,
      reason: 'Holiday',
      tasks: [
        ...[free, owned, moved, closed].map(expected),
        { id: missing, expectedOwnerId: null },
      ],
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ assigned: 2, refused: 3 });
    expect(body.results.map((r: any) => [r.id, r.result, r.code])).toEqual([
      [free.id, 'assigned', undefined],
      [owned.id, 'assigned', undefined],
      [moved.id, 'refused', 'owner_changed'],
      [closed.id, 'refused', 'closed'],
      [missing, 'refused', undefined],
    ]);
    // Only the owner changed.
    const after = await rowOf(free.id);
    expect(after).toEqual({
      ...free,
      ownerId: ids.second,
      updatedAt: after.updatedAt,
    });
    expect((await rowOf(moved.id)).ownerId).toBe(ids.anna);
    expect((await eventsOf(owned.id)).at(-1)).toMatchObject({
      action: 'reassigned',
      actorId: ids.manager,
      fromValue: ids.trixie,
      toValue: ids.second,
      reason: 'Holiday',
    });
  });

  it('gives a task to someone who is away, with one more history entry', async () => {
    await away('second', 'trixie');
    const task = await make({ ownerId: ids.anna });
    const { body } = await home('manager', 'POST', '/assign', {
      ownerId: ids.second,
      reason: 'Back tomorrow',
      tasks: [expected(task)],
    });
    expect(body).toMatchObject({ assigned: 1, refused: 0 });
    expect((await eventsOf(task.id)).map((e) => e.action)).toEqual([
      'created',
      'assigned',
      'reassigned',
    ]);
    const mine = await home('trixie', 'GET', '/my-work');
    expect(idsOf(mine.body.tasks)).toEqual([task.id]);
  });

  it('needs a reason to take one from its owner; else nothing is saved', async () => {
    const free = await make();
    const owned = await make({ ownerId: ids.trixie });
    const input = {
      ownerId: 'me',
      reason: '  ',
      tasks: [free, owned].map(expected),
    };
    const res = await home('manager', 'POST', '/assign', input);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('reason_required');
    expect((await rowOf(free.id)).ownerId).toBeNull();
    // Nobody had the one and the other is theirs already.
    const mine = await home('trixie', 'POST', '/assign', input);
    expect(mine.body).toMatchObject({ assigned: 1, refused: 0 });
    expect(mine.body.results[1].result).toBe('unchanged');
    expect((await rowOf(free.id)).ownerId).toBe(ids.trixie);
  });

  it('keeps to the rights of the actor and of the new owner', async () => {
    const theirs = await make({ ownerId: ids.second });
    const taken = await home('trixie', 'POST', '/assign', {
      ownerId: 'me',
      reason: 'I can do it',
      tasks: [expected(theirs)],
    });
    expect(taken.body.results[0]).toMatchObject({
      result: 'refused',
      code: 'role_forbidden',
    });
    // The caller may own calls, not a payment check.
    const payment = await make({ type: 'payout_alert' });
    const office = await make({ type: 'pension_office_call' });
    const { body } = await home('manager', 'POST', '/assign', {
      ownerId: ids.caller,
      tasks: [payment, office].map(expected),
    });
    expect(body.results.map((r: any) => r.result)).toEqual([
      'refused',
      'assigned',
    ]);
    const client = await home('manager', 'POST', '/assign', {
      ownerId: ids.client,
      tasks: [expected(payment)],
    });
    expect(client.body.refused).toBe(1);
    expect((await rowOf(payment.id)).ownerId).toBeNull();
  });
});

it('finds the one enquiry a task links to', async () => {
  const rows: { id: string }[] = await db
    .insert(leads)
    .values(
      [1, 2].map((n) => ({
        email: `home-lead-${n}-${tag}@example.com`,
        type: GPR_ELIG_LEAD_TYPES.review,
      }))
    )
    .returning();
  const { leads: found } = await listEligibilityLeads(
    leadListQuerySchema.parse({ type: 'review', id: rows[0].id })
  );
  expect(idsOf(found)).toEqual([rows[0].id]);
  await db.delete(leads).where(inArray(leads.id, idsOf(rows)));
});
