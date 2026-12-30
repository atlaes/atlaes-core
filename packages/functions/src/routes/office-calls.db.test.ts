/**
 * Pension office calls (migrations 0077 and 0078) against PostgreSQL: how
 * office actions and staff tasks meet, who sees which call, saving a result
 * once, the directory and the contacts of a case.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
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
import {
  clientContactLog,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { pensionOffices } from '../drizzle/schema/office-calls';
import { payoutDecisions } from '../drizzle/schema/payout';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffAbsences } from '../drizzle/schema/staff-cover';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClientUpdatesService } from '../services/client-updates';
import { claimCase } from '../services/client-updates/case-columns';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import type { StaffRole } from '../utils/staff-roles';
import admin from './admin';
import clientUpdatesAdmin from './client-updates-admin';
import officeCallsAdmin, { pensionOfficesAdmin } from './office-calls-admin';
import staffHomeAdmin from './staff-home-admin';
import staffTasksAdmin from './staff-tasks-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/client-updates', clientUpdatesAdmin);
app.route('/api/admin/staff-tasks', staffTasksAdmin);
app.route('/api/admin/office-calls', officeCallsAdmin);
app.route('/api/admin/staff-home', staffHomeAdmin);
app.route('/api/admin/pension-offices', pensionOfficesAdmin);
app.route('/api/admin', admin);

type Who = StaffRole | 'second_caller' | 'client';
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const claimIds: string[] = [];
let firmId = '';
const today = todayBerlin();
const day = (n: number) => addDaysIso(today, n);

async function makeUser(who: Who, staffRole?: StaffRole) {
  const role = who === 'client' ? 'user' : 'admin';
  const [u] = await db
    .insert(users)
    .values({
      email: `call-${who}-${tag}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  await db
    .insert(profiles)
    .values({ userId: u.id, firstName: 'Call', lastName: who });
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
  await db
    .update(claimCase)
    .set({ pensionOffice: 'DRV Nord' })
    .where(eq(claimCase.id, row.id));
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

const actionOf = async (claimId: string) =>
  (
    await db
      .select({ a: claimCase.nextOfficeAction })
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
  )[0].a as any;
const plan = async (claimId: string, over: object = {}): Promise<string> => {
  const res = await call(
    'case_manager',
    'PUT',
    `/client-updates/claims/${claimId}/office-action`,
    {
      type: 'status_enquiry',
      label: 'Ask for the status',
      dueDate: today,
      owner: 'Case team',
      ...over,
    }
  );
  expect(res.status).toBe(200);
  return (await actionOf(claimId)).id;
};
const queue = async (who: Who, claimId: string): Promise<any[]> =>
  (await call(who, 'GET', '/office-calls/queue')).body.items.filter(
    (i: any) => i.claimId === claimId
  );
const log = (who: Who, claimId: string, over: object = {}) =>
  call(who, 'POST', `/office-calls/claims/${claimId}/calls`, {
    requestId: randomUUID(),
    itemKey: null,
    contactDate: today,
    channel: 'phone',
    reached: true,
    outcome: 'Final processing',
    ...over,
  });
const tasksOf = async (claimId: string): Promise<any[]> =>
  db
    .select()
    .from(staffTasks)
    .where(eq(staffTasks.claimId, claimId))
    .orderBy(staffTasks.createdAt);
const contactsOf = async (claimId: string): Promise<any[]> =>
  db
    .select()
    .from(clientContactLog)
    .where(eq(clientContactLog.claimId, claimId))
    .orderBy(clientContactLog.createdAt);
const callTask = async (claimId: string, over: object = {}) => {
  const res = await call('case_manager', 'POST', '/staff-tasks', {
    claimId,
    type: 'pension_office_call',
    title: 'Ask who handles it',
    dueDate: day(1),
    ...over,
  });
  expect(res.status).toBe(201);
  return res.body.task;
};

/** Who gets a call nobody was chosen for; null: nobody, as after a deploy. */
async function setCallOwner(id: string | null) {
  const value = { pension_office_call: id };
  await db
    .insert(opsSettings)
    .values({ key: 'staff_task_owners', value })
    .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
  clearOpsSettingsCache();
}

beforeAll(async () => {
  await makeUser('manager', 'manager');
  await makeUser('case_manager', 'case_manager');
  await makeUser('caller', 'caller');
  await makeUser('second_caller', 'caller');
  await makeUser('client');
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Call Test ${tag}` })
    .returning();
  firmId = firm.id;
  await setCallOwner(ids.caller);
});

afterAll(async () => {
  const all = Object.values(ids);
  await db.delete(opsSettings).where(eq(opsSettings.key, 'staff_task_owners'));
  clearOpsSettingsCache();
  await db.delete(staffAbsences).where(inArray(staffAbsences.userId, all));
  await db.delete(lawFirmLetters).where(eq(lawFirmLetters.lawFirmId, firmId));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.update(pensionOffices).set({
    hotline: null,
    phoneHours: null,
    notes: null,
    verifiedAt: null,
    verifiedBy: null,
  });
  await db
    .delete(pensionOffices)
    .where(sql`${pensionOffices.name} like ${`%${tag}%`}`);
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db.delete(profiles).where(inArray(profiles.userId, all));
  await db.delete(users).where(inArray(users.id, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('a planned call and its staff task', () => {
  it('has one task, for the person in Settings, with its date', async () => {
    const claimId = await makeClaim();
    const id = await plan(claimId, { dueDate: day(3) });
    expect(await tasksOf(claimId)).toMatchObject([
      {
        type: 'pension_office_call',
        title: 'Ask for the status',
        dueDate: day(3),
        ownerId: ids.caller,
        sourceType: 'office_action',
        sourceId: id,
        status: 'open',
      },
    ]);
    // Moved on the claim: the same task moves.
    await plan(claimId, {
      dueDate: day(5),
      status: 'rescheduled',
      reason: 'Office closed',
    });
    const [task, ...more] = (await tasksOf(claimId)).filter(
      (t) => t.status === 'open'
    );
    expect(more).toEqual([]);
    expect(task.dueDate).toBe(day(5));
    expect(await queue('caller', claimId)).toMatchObject([
      { taskId: task.id, mine: true, dueDate: day(5), office: 'DRV Nord' },
    ]);
  });

  it('moving the task moves the call, and it cannot be closed by hand', async () => {
    const claimId = await makeClaim();
    await plan(claimId);
    const [task] = await tasksOf(claimId);
    const moved = await call(
      'caller',
      'POST',
      `/staff-tasks/${task.id}/due-date`,
      { dueDate: day(4), reason: 'Asked to call back' }
    );
    expect(moved.status).toBe(200);
    expect(await actionOf(claimId)).toMatchObject({
      dueDate: day(4),
      status: 'rescheduled',
      reason: 'Asked to call back',
    });
    const closed = await call(
      'caller',
      'POST',
      `/staff-tasks/${task.id}/close`,
      { note: 'x' }
    );
    expect(closed.status).toBe(409);
  });

  it('is cancelled with the claim and never made for another service', async () => {
    const claimId = await makeClaim();
    await plan(claimId);
    await db
      .update(claimsTable)
      .set({ status: 'completed' })
      .where(eq(claimsTable.id, claimId));
    await ClientUpdatesService.onStatusChanged(claimId, 'completed');
    expect((await tasksOf(claimId)).map((t) => t.status)).toEqual([
      'cancelled',
    ]);
    const other = await makeClaim({ caseType: 'bav_cashout' });
    await plan(other);
    expect(await tasksOf(other)).toEqual([]);
    // Still a call on the list, as before, for every caller.
    expect(await queue('second_caller', other)).toHaveLength(1);
  });

  it('the posting date starts the three-month enquiry with a task', async () => {
    const claimId = await makeClaim();
    await ClientUpdatesService.onSubmitted(claimId, today);
    const [task] = await tasksOf(claimId);
    const action = await actionOf(claimId);
    expect(task).toMatchObject({
      type: 'pension_office_call',
      sourceId: action.id,
      dueDate: action.dueDate,
    });
  });
});

describe('who sees which call', () => {
  it('not a call that is assigned to someone else', async () => {
    const claimId = await makeClaim();
    await plan(claimId);
    expect(await queue('caller', claimId)).toHaveLength(1);
    expect(await queue('second_caller', claimId)).toEqual([]);
    expect(await queue('case_manager', claimId)).toMatchObject([
      { mine: false, owner: { id: ids.caller } },
    ]);
    const path = `/office-calls/claims/${claimId}`;
    expect((await call('caller', 'GET', path)).status).toBe(200);
    expect((await call('second_caller', 'GET', path)).status).toBe(403);
    expect((await log('second_caller', claimId)).status).toBe(403);
    const list = await call('second_caller', 'GET', '/follow-ups?range=all');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(claimId);
  });

  it('the substitute gets it while the owner is away', async () => {
    const claimId = await makeClaim();
    const id = await plan(claimId);
    const [absence] = await db
      .insert(staffAbsences)
      .values({
        userId: ids.caller,
        substituteId: ids.second_caller,
        scope: 'calls',
        startsOn: today,
        createdBy: ids.manager,
      } as typeof staffAbsences.$inferInsert)
      .returning();
    expect(await queue('second_caller', claimId)).toMatchObject([
      { mine: true, owner: { id: ids.caller } },
    ]);
    const res = await log('second_caller', claimId, {
      itemKey: `action:${id}`,
      next: { dueDate: day(6) },
    });
    expect(res.status).toBe(201);
    // Who really called is on file; the work stays with its owner.
    expect((await contactsOf(claimId))[0].loggedBy).toBe(ids.second_caller);
    expect(
      (await tasksOf(claimId)).map((t) => [t.status, t.ownerId]).sort()
    ).toEqual([
      ['done', ids.caller],
      ['open', ids.caller],
    ]);
    await db.delete(staffAbsences).where(eq(staffAbsences.id, absence.id));
  });

  it('a call task alone opens the case on the call screen, without files', async () => {
    const claimId = await makeClaim();
    const task = await callTask(claimId);
    // Nobody chosen: the person in Settings.
    expect(task.owner.id).toBe(ids.caller);
    const res = await call('caller', 'GET', `/office-calls/claims/${claimId}`);
    expect(res.status).toBe(200);
    expect(res.body.case).toMatchObject({
      clientName: 'Mei Tanaka',
      office: 'DRV Nord',
      directory: { name: 'Deutsche Rentenversicherung Nord' },
      calls: [{ key: `task:${task.id}` }],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/s3Key|iban/i);
    expect(
      (await call('caller', 'GET', `/office-calls/claims/${claimId}/dates`))
        .status
    ).toBe(403);
    expect(
      (
        await call(
          'caller',
          'POST',
          `/office-calls/claims/${claimId}/contacts`,
          {
            name: 'X',
          }
        )
      ).status
    ).toBe(403);
  });

  it('a closed claim is off the caller’s list and shut', async () => {
    const claimId = await makeClaim();
    const id = await plan(claimId);
    await db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, claimId));
    expect(await queue('caller', claimId)).toEqual([]);
    expect(
      (await log('caller', claimId, { itemKey: `action:${id}` })).status
    ).toBe(403);
  });
});

describe('saving a result', () => {
  it('twice, also at the same time, is one entry', async () => {
    const claimId = await makeClaim();
    const id = await plan(claimId);
    const form = {
      requestId: randomUUID(),
      itemKey: `action:${id}`,
      next: {
        dueDate: day(7),
        time: '10:30',
        agreed: true,
      },
      clientTask: { reason: 'Ask for the birth certificate', dueDate: day(2) },
    };
    const both = await Promise.all([
      log('caller', claimId, form),
      log('caller', claimId, form),
    ]);
    const all = [...both, await log('caller', claimId, form)];
    expect(all.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(all.map((r) => r.body.call.contactId)).size).toBe(1);
    expect(all[2].body.call.repeated).toBe(true);
    expect(await contactsOf(claimId)).toHaveLength(1);
    const tasks = await tasksOf(claimId);
    expect(tasks).toHaveLength(3);
    expect(tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'pension_office_call',
          status: 'done',
          ownerId: ids.caller,
        }),
        expect.objectContaining({
          type: 'pension_office_call',
          status: 'open',
          ownerId: ids.caller,
          dueDate: day(7),
        }),
        expect.objectContaining({
          type: 'customer_update',
          status: 'open',
          dueDate: day(2),
        }),
      ])
    );
    expect(await queue('caller', claimId)).toMatchObject([
      { time: '10:30', agreed: true, dueDate: day(7) },
    ]);
  });

  it('nobody reached: the call moves, nothing is sent, the promise stays', async () => {
    const claimId = await makeClaim();
    await ClientUpdatesService.onSubmitted(claimId, day(-30));
    const before = await ClientUpdatesService.getCase(claimId);
    const { id } = await actionOf(claimId);
    const drafts = async () =>
      (
        await db
          .select()
          .from(clientUpdateTasks)
          .where(eq(clientUpdateTasks.claimId, claimId))
      ).length;
    const had = await drafts();
    const attempt = {
      itemKey: `action:${id}`,
      reached: false,
      outcome: 'Line busy',
    };
    expect((await log('caller', claimId, attempt)).status).toBe(400);
    const res = await log('caller', claimId, {
      ...attempt,
      next: { dueDate: day(2) },
    });
    expect(res.status).toBe(201);
    // What the daily run does with every case: the chosen date stays.
    await ClientUpdatesService.ensureOfficeAction(claimId);
    const after = await ClientUpdatesService.getCase(claimId);
    expect(after).toMatchObject({
      nextClientUpdateDue: before!.nextClientUpdateDue,
      lastClientUpdateSent: null,
      nextOfficeAction: { id, status: 'rescheduled', dueDate: day(2) },
    });
    expect(await drafts()).toBe(had);
    expect((await contactsOf(claimId))[0].type).toBe('unsuccessful_attempt');
    expect(await tasksOf(claimId)).toMatchObject([
      { status: 'open', dueDate: day(2) },
    ]);
  });

  it('completes the chosen call only, not the three-month enquiry', async () => {
    const claimId = await makeClaim();
    await ClientUpdatesService.onSubmitted(claimId, today);
    const enquiry = await actionOf(claimId);
    const task = await callTask(claimId, { ownerId: ids.caller });
    const key = `task:${task.id}`;
    const res = await log('caller', claimId, {
      itemKey: key,
      next: { dueDate: day(9) },
    });
    expect(res.status).toBe(201);
    expect(await actionOf(claimId)).toEqual(enquiry);
    const open = (await tasksOf(claimId)).filter((t) => t.status === 'open');
    expect(open.map((t) => t.dueDate).sort()).toEqual(
      [day(9), enquiry.dueDate].sort()
    );
    // Logged already: a second form for the same call is refused.
    expect((await log('caller', claimId, { itemKey: key })).status).toBe(409);
  });

  it('two cases of one conversation are recorded apart', async () => {
    const a = await makeClaim();
    const b = await makeClaim({ firstName: 'Ann' });
    const ia = await plan(a);
    const ib = await plan(b);
    await log('caller', a, { itemKey: `action:${ia}`, outcome: 'For A' });
    await log('caller', b, {
      itemKey: `action:${ib}`,
      outcome: 'For B',
      next: { dueDate: day(3) },
    });
    expect((await contactsOf(a)).map((c) => c.outcome)).toEqual(['For A']);
    expect((await contactsOf(b)).map((c) => c.outcome)).toEqual(['For B']);
    expect(await queue('caller', a)).toEqual([]);
    expect(await queue('caller', b)).toHaveLength(1);
  });

  it('keeps an earlier report beside its correction and names the one that counts', async () => {
    const claimId = await makeClaim();
    const first = await log('manager', claimId, { outcome: 'Decision in May' });
    await log('manager', claimId, { outcome: 'Maybe June', uncertain: true });
    const seen = async (): Promise<any[]> =>
      (await call('manager', 'GET', `/office-calls/claims/${claimId}`)).body
        .case.history;
    const firstId = first.body.call.contactId;
    expect((await seen()).find((h) => h.current).id).toBe(firstId);
    const fix = await log('manager', claimId, {
      outcome: 'Not before July',
      correctsContactId: firstId,
    });
    const history = await seen();
    expect(history).toHaveLength(3);
    expect(history.find((h) => h.current).id).toBe(fix.body.call.contactId);
    expect(history.find((h) => h.id === firstId)).toMatchObject({
      outcome: 'Decision in May',
      correctedById: fix.body.call.contactId,
    });
    const foreign = await makeClaim();
    expect(
      (await log('manager', foreign, { correctsContactId: firstId })).status
    ).toBe(400);
  });

  it('refuses dates that make no sense', async () => {
    const claimId = await makeClaim();
    const status = async (over: object) =>
      (await log('manager', claimId, over)).status;
    expect(await status({ contactDate: day(1) })).toBe(400);
    expect(await status({ next: { dueDate: day(-1) } })).toBe(400);
    expect(await status({ next: { dueDate: day(1), time: '25:00' } })).toBe(
      400
    );
    expect(await status({ outcome: ' ' })).toBe(400);
    expect(await contactsOf(claimId)).toEqual([]);
  });

  it('proposes the next attempt and says why', async () => {
    const claimId = await makeClaim();
    const id = await plan(claimId);
    const res = await call(
      'caller',
      'GET',
      `/office-calls/claims/${claimId}/suggestion?itemKey=action:${id}&reached=false&contactDate=${today}`
    );
    expect(res.body.suggestion).toMatchObject({ kind: 'retry' });
    expect(res.body.suggestion.dueDate > today).toBe(true);
  });
});

describe('pension offices and contacts', () => {
  const nord = async () =>
    (await call('manager', 'GET', '/pension-offices')).body.offices.find(
      (o: any) => o.name === 'Deutsche Rentenversicherung Nord'
    );

  it('starts with the 16 offices, without invented numbers', async () => {
    const { offices } = (await call('caller', 'GET', '/pension-offices')).body;
    expect(offices.length).toBeGreaterThanOrEqual(16);
    expect((await nord()).hotline).toBeNull();
  });

  it('the caller keeps the hotline, a manager the names', async () => {
    const { id } = await nord();
    const path = `/pension-offices/${id}`;
    const saved = await call('caller', 'PATCH', path, {
      hotline: '0451 000000',
      phoneHours: 'Mon to Fri 8-12',
      verified: true,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.office).toMatchObject({
      hotline: '0451 000000',
      verifiedBy: { id: ids.caller },
    });
    // Notes alone leave the check standing, a new number does not.
    const notes = await call('caller', 'PATCH', path, { notes: 'Team 2' });
    expect(notes.body.office.verifiedAt).not.toBeNull();
    const number = await call('manager', 'PATCH', path, { hotline: '0451 1' });
    expect(number.body.office.verifiedAt).toBeNull();
    expect(number.body.office.phoneHours).toBe('Mon to Fri 8-12');
    const status = async (who: Who, method: string, p: string, body: object) =>
      (await call(who, method, p, body)).status;
    expect(await status('caller', 'PATCH', path, { name: 'X' })).toBe(403);
    expect(await status('case_manager', 'PATCH', path, { hotline: '1' })).toBe(
      403
    );
    const all = '/pension-offices';
    expect(await status('caller', 'POST', all, { name: 'X' })).toBe(403);
    const name = `Office ${tag}`;
    expect(await status('manager', 'POST', all, { name })).toBe(201);
    expect(await status('manager', 'POST', all, { name })).toBe(409);
  });

  it('an older transfer letter entered last changes nothing on the case', async () => {
    const claimId = await makeClaim();
    await ClientUpdatesService.onSubmitted(claimId, day(-20));
    const transfer = (newOffice: string, contactDate: string) =>
      call('manager', 'POST', `/client-updates/claims/${claimId}/contacts`, {
        type: 'transfer',
        channel: 'written',
        outcome: `Moved to ${newOffice}`,
        contactDate,
        newOffice,
      });
    expect((await transfer('DRV Bund', day(-3))).status).toBeLessThan(300);
    const now = await ClientUpdatesService.getCase(claimId);
    expect(now!.pensionOffice).toBe('DRV Bund');
    expect((await transfer('DRV Hessen', day(-10))).status).toBeLessThan(300);
    expect(await ClientUpdatesService.getCase(claimId)).toMatchObject({
      pensionOffice: 'DRV Bund',
      submissionDate: now!.submissionDate,
      nextClientUpdateDue: now!.nextClientUpdateDue,
      nextOfficeAction: now!.nextOfficeAction,
    });
    expect(await contactsOf(claimId)).toHaveLength(2);
  });

  it('a transfer keeps a call agreed with the office', async () => {
    const claimId = await makeClaim();
    const id = await plan(claimId);
    await log('caller', claimId, {
      itemKey: `action:${id}`,
      next: { dueDate: day(5), time: '09:00', agreed: true },
    });
    const agreed = await actionOf(claimId);
    expect(agreed.agreed).toBe(true);
    await call(
      'manager',
      'POST',
      `/client-updates/claims/${claimId}/contacts`,
      {
        type: 'transfer',
        channel: 'written',
        outcome: 'Moved',
        contactDate: today,
        newOffice: 'DRV Bund',
      }
    );
    expect(await actionOf(claimId)).toEqual(agreed);
    expect(await queue('caller', claimId)).toHaveLength(2);
  });

  it('a contact heard later stays current; one from a letter needs a yes', async () => {
    const claimId = await makeClaim();
    const id = await plan(claimId);
    await log('caller', claimId, {
      itemKey: `action:${id}`,
      caseContact: { name: 'Frau Neu', extension: '222' },
    });
    const [letter] = await db
      .insert(lawFirmLetters)
      .values({
        lawFirmId: firmId,
        fileName: 'brief.pdf',
        fileType: 'application/pdf',
        fileSize: 1,
        fileSha256: tag.padEnd(64, '0'),
        s3Key: `test/${tag}`,
        status: 'matched',
        ocrStatus: 'done',
        ocrText: 'Auskunft erteilt: Herr Alt\nDurchwahl 111',
        extracted: { vsnr: [], az: [], name: null, letterDate: day(-40) },
        matchReason: 'vsnr_name',
        claimId,
      } as typeof lawFirmLetters.$inferInsert)
      .returning();
    const path = `/office-calls/claims/${claimId}`;
    const { contacts } = (await call('case_manager', 'GET', path)).body.case;
    expect(contacts).toMatchObject({
      current: { name: 'Frau Neu', source: 'call' },
      suggestions: [{ name: 'Herr Alt', extension: '111' }],
    });
    const { name, extension } = contacts.suggestions[0];
    const confirm = () =>
      call('case_manager', 'POST', `${path}/contacts`, {
        name,
        extension,
        letterId: letter.id,
      });
    const done = await confirm();
    expect(done.status).toBe(200);
    expect(done.body.contacts).toMatchObject({
      current: { name: 'Frau Neu' },
      history: [{ name: 'Frau Neu' }, { name: 'Herr Alt', source: 'letter' }],
      suggestions: [],
    });
    expect((await confirm()).status).toBe(409);
  });
});

it('shows all dates of a case with the share of the six months', async () => {
  const claimId = await makeClaim();
  await ClientUpdatesService.onSubmitted(claimId, day(-40));
  await db
    .update(claimCase)
    .set({
      openCustomerTask: {
        id: randomUUID(),
        text: 'Passport copy',
        dueDate: day(200),
        button: 'Upload',
        contactLogId: null,
        createdAt: new Date().toISOString(),
      } as any,
    })
    .where(eq(claimCase.id, claimId));
  const { body } = await call(
    'case_manager',
    'GET',
    `/office-calls/claims/${claimId}/dates`
  );
  expect(body.elapsed).toMatchObject({ postedOn: day(-40), months: 1 });
  expect(body.dates.map((d: any) => [d.kind, d.level]).sort()).toEqual([
    ['client_reply', 'amber'],
    ['client_update', 'normal'],
    ['office_call', 'normal'],
  ]);
});

describe('what a caller writes and the client’s account', () => {
  /** A client of their own: the account shows the latest case of a person. */
  async function ownClient(claimId: string): Promise<string> {
    const [u] = await db
      .insert(users)
      .values({ email: `call-${randomUUID()}@example.com`, role: 'user' })
      .returning();
    ids[u.id as Who] = u.id;
    await db
      .update(claimsTable)
      .set({ userId: u.id })
      .where(eq(claimsTable.id, claimId));
    return u.id;
  }
  const account = async (userId: string) =>
    (await ClientUpdatesService.getAccountCase(userId))!;

  it('nothing typed in the call form is shown to the client', async () => {
    const claimId = await makeClaim();
    const userId = await ownClient(claimId);
    await ClientUpdatesService.onSubmitted(claimId, day(-40));
    const { id } = await actionOf(claimId);
    const res = await log('caller', claimId, {
      itemKey: `action:${id}`,
      outcome: 'TYPED outcome',
      personReached: 'TYPED person',
      clientNote: 'TYPED note',
      // The name before the review: ignored.
      summaryEn: 'TYPED summary',
      newOffice: 'TYPED office',
      caseContact: { name: 'TYPED clerk' },
      next: { dueDate: day(6), label: 'TYPED label', reason: 'TYPED reason' },
      clientTask: { reason: 'TYPED task', dueDate: day(2) },
    });
    expect(res.status).toBe(201);
    const shown = await account(userId);
    expect(JSON.stringify(shown)).not.toContain('TYPED');
    expect(shown.latest.text).toBeNull();
    expect(shown.whatWeAreDoingNext.action?.date).toBe(day(6));
    // The team has the sentence, marked as not sent.
    const { history } = (
      await call('case_manager', 'GET', `/office-calls/claims/${claimId}`)
    ).body.case;
    expect(history[0].clientNote).toBe('TYPED note');
  });

  it('nor what a caller sends to the older routes', async () => {
    const claimId = await makeClaim();
    const userId = await ownClient(claimId);
    await ClientUpdatesService.onSubmitted(claimId, day(-40));
    const url = `/client-updates/claims/${claimId}`;
    const contact = {
      contactDate: today,
      channel: 'phone',
      type: 'status_enquiry',
      outcome: 'Asked',
    };
    expect(
      (
        await call('caller', 'POST', `${url}/contacts`, {
          ...contact,
          summaryEn: 'TYPED',
        })
      ).status
    ).toBe(403);
    const planned = await call('caller', 'PUT', `${url}/office-action`, {
      type: 'follow_up',
      label: 'TYPED label',
      dueDate: day(4),
      owner: 'Caller',
    });
    expect(planned.status).toBe(200);
    expect(await actionOf(claimId)).toMatchObject({
      label: 'Follow up with the pension office',
      reason: 'TYPED label',
      dueDate: day(4),
    });
    expect(JSON.stringify(await account(userId))).not.toContain('TYPED');
  });

  it('nor their label on a call to confirm the receipt', async () => {
    const claimId = await makeClaim();
    const userId = await ownClient(claimId);
    await ClientUpdatesService.onSubmitted(claimId, day(-40));
    const label = 'Confirm that the new office has received the application';
    await plan(claimId, { type: 'confirm_receipt_new_office', label });
    const res = await call(
      'caller',
      'PUT',
      `/client-updates/claims/${claimId}/office-action`,
      {
        type: 'confirm_receipt_new_office',
        label: 'FREE-TEXT',
        dueDate: day(4),
        owner: 'FREE-TEXT',
      }
    );
    expect(res.status).toBe(200);
    expect(await actionOf(claimId)).toMatchObject({
      label,
      reason: 'FREE-TEXT',
      dueDate: day(4),
    });
    const shown = await account(userId);
    expect(shown.whatWeAreDoingNext.action?.label).toBe(label);
    expect(JSON.stringify(shown)).not.toContain('FREE-TEXT');
  });

  it('a corrected entry leaves the account', async () => {
    const claimId = await makeClaim();
    const userId = await ownClient(claimId);
    const first = await call(
      'manager',
      'POST',
      `/client-updates/claims/${claimId}/contacts`,
      {
        contactDate: day(-2),
        channel: 'phone',
        type: 'office_reply',
        outcome: 'x',
        summaryEn: 'A decision in May',
      }
    );
    expect(JSON.stringify(await account(userId))).toContain('in May');
    const fix = await log('manager', claimId, {
      correctsContactId: first.body.contactId,
      clientNote: 'Not before July',
    });
    expect(fix.status).toBe(201);
    const shown = JSON.stringify(await account(userId));
    expect(shown).not.toContain('in May');
    expect(shown).not.toContain('July');
  });
});

describe('with nobody in Settings, as after the deploy', () => {
  beforeAll(() => setCallOwner(null));
  afterAll(() => setCallOwner(ids.caller));

  it('a requested call is on every caller’s list and with the managers', async () => {
    const claimId = await makeClaim();
    const task = await callTask(claimId);
    expect(task.owner).toBeNull();
    const key = `task:${task.id}`;
    for (const who of ['caller', 'second_caller', 'manager'] as const) {
      expect(await queue(who, claimId), who).toMatchObject([
        { key, owner: null },
      ]);
      const free = await call(
        who,
        'GET',
        '/staff-home/my-work?scope=unassigned'
      );
      expect(free.body.unassigned, who).toBeGreaterThan(0);
      expect(
        free.body.tasks.map((t: any) => t.id),
        who
      ).toContain(task.id);
    }
    // Not among a caller's own tasks.
    const mine = await call('caller', 'GET', '/staff-home/my-work');
    expect(mine.body.tasks.map((t: any) => t.id)).not.toContain(task.id);
    const needs = await call('manager', 'GET', '/staff-home/interventions');
    expect(
      needs.body.tasks.find((t: any) => t.id === task.id)?.reasons
    ).toContain('unassigned');
    expect((await log('second_caller', claimId, { itemKey: key })).status).toBe(
      201
    );
    expect((await tasksOf(claimId))[0]).toMatchObject({ status: 'done' });
    expect((await log('caller', claimId, { itemKey: key })).status).toBe(403);
  });

  it('nor does a follow-up vanish that was set beside another action', async () => {
    const claimId = await makeClaim({ handlingRoute: 'direct' });
    await db
      .update(claimCase)
      .set({ fundsReceivedAt: new Date(`${day(-20)}T12:00:00Z`) })
      .where(eq(claimCase.id, claimId));
    await plan(claimId, { type: 'senior_review', label: 'Review' });
    const [missing] = await queue('caller', claimId);
    expect(missing.key).toBe(`decision:${claimId}`);
    const res = await log('caller', claimId, {
      itemKey: missing.key,
      next: { dueDate: day(5) },
    });
    expect(res.status).toBe(201);
    expect(await queue('caller', claimId)).toMatchObject([
      { key: expect.stringMatching(/^task:/), dueDate: day(5), owner: null },
    ]);
  });
});

it('a call planned anew as another kind keeps its owner', async () => {
  const claimId = await makeClaim();
  await plan(claimId);
  const [task] = await tasksOf(claimId);
  const assigned = await call(
    'manager',
    'POST',
    `/staff-tasks/${task.id}/assign`,
    { ownerId: ids.second_caller, reason: 'Knows the case' }
  );
  expect(assigned.status).toBe(200);
  await plan(claimId, { type: 'follow_up', label: 'Ask again' });
  const open = (await tasksOf(claimId)).filter((t) => t.status === 'open');
  expect(open).toMatchObject([
    { title: 'Ask again', ownerId: ids.second_caller },
  ]);
});

it('a requested call ends with a log entry, or as not needed with a reason', async () => {
  const claimId = await makeClaim();
  const task = await callTask(claimId);
  const close = (body: object) =>
    call('caller', 'POST', `/staff-tasks/${task.id}/close`, body);
  const done = await close({ note: 'Reached them', outcome: 'done' });
  expect([done.status, done.body.code]).toEqual([409, 'log_the_call']);
  expect((await close({ note: 'Reached them' })).status).toBe(409);
  expect((await close({ note: ' ', outcome: 'cancelled' })).status).toBe(400);
  expect(
    (await close({ note: 'Letter arrived', outcome: 'cancelled' })).status
  ).toBe(200);
  expect(await tasksOf(claimId)).toMatchObject([
    { status: 'cancelled', closeReason: 'Letter arrived' },
  ]);
});

it('nobody reached: hidden answers are not saved and correct nothing', async () => {
  const claimId = await makeClaim();
  const first = await log('manager', claimId, { outcome: 'In May' });
  await log('manager', claimId, {
    reached: false,
    outcome: 'Line busy',
    clientNote: 'x',
    uncertain: true,
    correctsContactId: first.body.call.contactId,
    caseContact: { name: 'Herr X' },
  });
  const { history, contacts } = (
    await call('manager', 'GET', `/office-calls/claims/${claimId}`)
  ).body.case;
  expect(history.find((h: any) => h.outcome === 'In May')).toMatchObject({
    correctedById: null,
    current: true,
  });
  expect(history.find((h: any) => h.outcome === 'Line busy')).toMatchObject({
    clientNote: null,
    uncertain: false,
  });
  expect(contacts.current).toBeNull();
});

describe('red on a case', () => {
  const datesOf = async (claimId: string) =>
    (await call('case_manager', 'GET', `/office-calls/claims/${claimId}/dates`))
      .body;
  const decide = async (claimId: string, over: object = {}) =>
    (
      await db
        .insert(payoutDecisions)
        .values({
          claimId,
          receivedAt: day(-40),
          clientReviewBy: day(-10),
          objectionDeadline: day(-1),
          deadlineVerifiedAt: new Date(),
          ...over,
        } as typeof payoutDecisions.$inferInsert)
        .returning()
    )[0];

  it('a missed objection deadline stays until it is settled', async () => {
    const claimId = await makeClaim();
    const { id } = await decide(claimId);
    expect((await datesOf(claimId)).dates).toMatchObject([
      {
        kind: 'formal_deadline',
        dueDate: day(-1),
        level: 'red',
        overdue: true,
        note: expect.stringMatching(/missed/),
      },
    ]);
    await db
      .update(payoutDecisions)
      .set({ reviewOutcome: 'confirmed' })
      .where(eq(payoutDecisions.id, id));
    expect((await datesOf(claimId)).dates).toEqual([]);
  });

  it('a rejection letter, until a refund decision follows it', async () => {
    const claimId = await makeClaim();
    expect((await datesOf(claimId)).warnings).toEqual([]);
    await db.insert(lawFirmLetters).values({
      lawFirmId: firmId,
      fileName: 'ablehnung.pdf',
      fileType: 'application/pdf',
      fileSize: 1,
      fileSha256: `${tag}r`.padEnd(64, '0'),
      s3Key: `test/${tag}-r`,
      status: 'matched',
      ocrStatus: 'done',
      letterType: 'rejection',
      nextStepStatus: 'done',
      nextStepAction: 'mark_handled',
      extracted: { vsnr: [], az: [], name: null, letterDate: day(-3) },
      matchReason: 'vsnr_name',
      claimId,
    } as typeof lawFirmLetters.$inferInsert);
    expect((await datesOf(claimId)).warnings).toMatchObject([
      { kind: 'rejection', date: day(-3), note: expect.any(String) },
    ]);
    await decide(claimId, { createdAt: new Date(Date.now() + 1000) });
    expect((await datesOf(claimId)).warnings).toEqual([]);
  });
});

it('the office list can be seeded again after a rename', async () => {
  const sqlText = readFileSync(
    new URL('../drizzle/migrations/0078_pension_offices.sql', import.meta.url),
    'utf8'
  );
  const all = async () => await db.select().from(pensionOffices);
  const before = await all();
  const bund = before.find((o: any) => o.code === 'BUND')!;
  const rename = (name: string) =>
    db
      .update(pensionOffices)
      .set({ name })
      .where(eq(pensionOffices.id, bund.id));
  await rename(`Renamed ${tag}`);
  try {
    for (const statement of sqlText.split('--> statement-breakpoint'))
      await db.execute(sql.raw(statement));
    const after = await all();
    expect(after).toHaveLength(before.length);
    expect(after.find((o: any) => o.code === 'BUND')!.name).toBe(
      `Renamed ${tag}`
    );
  } finally {
    await db
      .delete(pensionOffices)
      .where(
        sql`${pensionOffices.code} = 'BUND' and ${pensionOffices.id} <> ${bund.id}`
      );
    await rename(bund.name);
  }
});
