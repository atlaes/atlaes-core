/**
 * What follows a pension office call (migration 0103, launch tasks 64, 65
 * and 71): failed tries in a row, what the caller proposes for the client,
 * and the one place the promised date is kept.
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
import { readFileSync } from 'fs';
import { Hono } from 'hono';
import { eq, inArray, sql } from 'drizzle-orm';

const mails = vi.hoisted(() => ({ ok: true }));
vi.mock('../services/client-updates/emails/send', async (original) => ({
  ...(await original<object>()),
  sendClientUpdateEmail: vi.fn(async () => mails.ok),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));

vi.mock('../services/email', async (original) => ({
  ...(await original<object>()),
  sendClientMessageEmail: vi.fn(async () => true),
}));

import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  documents,
  lawFirms,
  profiles,
  users,
} from '../drizzle/schema/shared';
import {
  claimsTable,
  claimWorkflowStates,
  contractWithdrawals,
} from '../drizzle/schema/claims';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import { identityWindows } from '../drizzle/schema/identity-windows';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { officeCallLog, pensionOffices } from '../drizzle/schema/office-calls';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { shownUpdateDates } from '../drizzle/schema/shown-update-dates';
import { staffAbsences } from '../drizzle/schema/staff-cover';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClientMessagesService } from '../services/client-messages';
import { ClientUpdatesService } from '../services/client-updates';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { claimCase } from '../services/client-updates/case-columns';
import { berlinClosures, taskDueDate } from '../utils/staff-tasks';
import {
  addDays,
  formatLongDate,
  latestNextUpdate,
} from '../services/client-updates/schedule';
import { sendClientUpdateEmail } from '../services/client-updates/emails/send';
import { syncIdentityTask } from '../services/identity-window';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import type { StaffRole } from '../utils/staff-roles';
import admin from './admin';
import clientUpdatesAdmin from './client-updates-admin';
import officeCallsAdmin, { pensionOfficesAdmin } from './office-calls-admin';
import staffHomeAdmin from './staff-home-admin';
import staffTasksAdmin from './staff-tasks-admin';
import { sendDraft } from '../test/send-draft';
import { sendClientMessageEmail } from '../services/email';
import { StaffRequests } from '../services/client-requests/staff';
import { activeRequests } from '../services/client-requests/store';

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

const businessDay = (from: string, n: number) =>
  taskDueDate(
    'general',
    from,
    berlinClosures(addDays(from, -1), addDays(from, 40)),
    n
  );
const suggest = async (claimId: string, itemKey: string, reached = false) =>
  (
    await call(
      'caller',
      'GET',
      `/office-calls/claims/${claimId}/suggestion?itemKey=${itemKey}&contactDate=${today}&reached=${reached}`
    )
  ).body;
const failedCall = (itemKey: string, over: object = {}) => ({
  itemKey,
  reached: false,
  outcome: 'No answer',
  next: { dueDate: businessDay(today, 2), label: 'Try again', reason: 'None' },
  ...over,
});
const openTasks = async (claimId: string, start: string) =>
  (await tasksOf(claimId)).filter(
    (t) => t.status === 'open' && t.dedupeKey?.startsWith(start)
  );
const letterTasks = (claimId: string) =>
  openTasks(claimId, 'office_call_letter:');
const drafts = async (claimId: string, status = 'open') =>
  (
    await db
      .select()
      .from(clientUpdateTasks)
      .where(eq(clientUpdateTasks.claimId, claimId))
  ).filter((t: any) => t.kind === 'client_update_draft' && t.status === status);
const due = async (claimId: string) =>
  (await ClientUpdatesService.getCase(claimId))!.nextClientUpdateDue;
const setCase = (claimId: string, set: object) =>
  db.update(claimCase).set(set).where(eq(claimCase.id, claimId));
/** Filed 40 days ago, with a client of their own and a planned call. */
async function running(nextDue = day(12)) {
  const claimId = await makeClaim();
  const [u] = await db
    .insert(users)
    .values({ email: `call-${randomUUID()}@example.com`, role: 'user' })
    .returning();
  ids[u.id as Who] = u.id;
  await db
    .update(claimsTable)
    .set({ userId: u.id })
    .where(eq(claimsTable.id, claimId));
  await ClientUpdatesService.onSubmitted(claimId, day(-40));
  await setCase(claimId, { nextClientUpdateDue: nextDue });
  // M0 went out with that date.
  await db
    .update(clientUpdateTasks)
    .set({
      status: 'sent',
      sentAt: new Date(Date.now() - 40 * 86_400_000),
      sentSubject: 'Your application was submitted',
      promisedUpdateDate: nextDue,
    })
    .where(eq(clientUpdateTasks.claimId, claimId));
  const { id } = await actionOf(claimId);
  return { claimId, userId: u.id as string, key: `action:${id}` };
}

describe('failed calls in a row', () => {
  it('the third one asks the case manager about a letter, once', async () => {
    const { claimId, key } = await running();
    expect(await suggest(claimId, key)).toMatchObject({
      suggestion: { kind: 'retry', dueDate: businessDay(today, 2) },
    });
    const first = { requestId: randomUUID(), ...failedCall(key) };
    await log('caller', claimId, first);
    // Saved twice: one try.
    await log('caller', claimId, first);
    await log('caller', claimId, failedCall(key));
    expect(await letterTasks(claimId)).toEqual([]);
    expect(await suggest(claimId, key)).toMatchObject({
      suggestion: { kind: 'letter', dueDate: businessDay(today, 2) },
    });
    const before = await due(claimId);
    const third = await log('caller', claimId, failedCall(key));
    expect(third.status).toBe(201);
    const [task, ...more] = await letterTasks(claimId);
    expect(more).toEqual([]);
    expect(task).toMatchObject({
      type: 'general',
      dueDate: businessDay(today, 1),
    });
    expect(third.body.call.letterTaskId).toBe(task.id);
    await log('caller', claimId, failedCall(key));
    expect(await letterTasks(claimId)).toHaveLength(1);
    // Nothing for the client, and the promise stands.
    expect(await drafts(claimId)).toEqual([]);
    expect(await due(claimId)).toBe(before);
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
  });

  it('reaching the office ends the run', async () => {
    const { claimId, key } = await running();
    for (let i = 0; i < 3; i++) await log('caller', claimId, failedCall(key));
    expect(await letterTasks(claimId)).toHaveLength(1);
    await log('caller', claimId, {
      itemKey: key,
      next: { dueDate: day(20), label: 'Ask again', reason: 'Agreed' },
    });
    expect(await letterTasks(claimId)).toEqual([]);
    const rows = await db
      .select()
      .from(officeCallLog)
      .where(eq(officeCallLog.claimId, claimId));
    expect(rows.map((r: any) => r.failedInRow).sort()).toEqual([1, 2, 3, null]);
  });

  it('another service gets no letter suggestion and no task', async () => {
    const claimId = await makeClaim({ caseType: 'bav_cashout' });
    const key = `action:${await plan(claimId)}`;
    for (let i = 0; i < 3; i++) {
      expect((await suggest(claimId, key)).suggestion.kind).toBe('retry');
      const res = await log('caller', claimId, failedCall(key));
      expect(res.status).toBe(201);
    }
    expect(await letterTasks(claimId)).toEqual([]);
  });

  it('calls from before the deploy do not count', async () => {
    const { claimId, key } = await running();
    for (let i = 0; i < 2; i++) await log('caller', claimId, failedCall(key));
    await db
      .update(officeCallLog)
      .set({ enquiryKey: null, failedInRow: null })
      .where(eq(officeCallLog.claimId, claimId));
    await log('caller', claimId, failedCall(key));
    expect(await letterTasks(claimId)).toEqual([]);
  });

  it('the caller can leave the letter out, and a written enquiry settles it', async () => {
    const { claimId, key } = await running();
    for (let i = 0; i < 3; i++)
      await log('caller', claimId, failedCall(key, { askForLetter: false }));
    expect(await letterTasks(claimId)).toEqual([]);
    await log('caller', claimId, failedCall(key));
    expect(await letterTasks(claimId)).toHaveLength(1);
    const res = await call(
      'case_manager',
      'POST',
      `/client-updates/claims/${claimId}/contacts`,
      {
        contactDate: today,
        channel: 'written',
        type: 'status_enquiry',
        outcome: 'Sent the enquiry',
        updateWarranted: false,
      }
    );
    expect(res.status).toBeLessThan(300);
    expect(await letterTasks(claimId)).toEqual([]);
  });
});

describe('what the caller proposes for the client', () => {
  const answer = (itemKey: string, over: object = {}) => ({
    itemKey,
    outcome: 'INTERNAL the clerk was annoyed',
    clientNote: 'The office expects to decide in March.',
    next: { dueDate: day(20), label: 'Ask again', reason: 'Agreed' },
    ...over,
  });

  it('a sent update leaves a change the client reported open, and the reverse', async () => {
    const { claimId, key } = await running();
    const by = { actorId: ids.case_manager, reason: 'test' };
    await db.insert(identityWindows).values({
      claimId,
      waited: true,
      answeredAt: new Date(),
      changes: { residence: true, citizenship: false, work: false, note: null },
    });
    await syncIdentityTask(db, claimId, by);
    await log('caller', claimId, answer(key, { clientUpdate: 'now' }));
    const open = async () => [
      (await openTasks(claimId, 'office_call_update:')).length,
      (await openTasks(claimId, 'identity_change:')).length,
    ];
    expect(await open()).toEqual([1, 1]);
    const [draft] = await drafts(claimId);
    const manager = { id: ids.case_manager, email: 'x@example.com' };
    expect(await sendDraft(draft.id, manager)).toMatchObject({ sent: true });
    expect(await open()).toEqual([0, 1]);

    const { id } = await actionOf(claimId);
    await log(
      'caller',
      claimId,
      answer(`action:${id}`, { clientUpdate: 'now' })
    );
    expect(await open()).toEqual([1, 1]);
    await db
      .update(identityWindows)
      .set({ checkedAt: new Date() })
      .where(eq(identityWindows.claimId, claimId));
    await syncIdentityTask(db, claimId, by);
    expect(await open()).toEqual([1, 0]);
    vi.mocked(sendClientUpdateEmail).mockClear();
  });

  it('"now" during a contract withdrawal: the draft follows after it', async () => {
    const { claimId, userId, key } = await running();
    await db.insert(contractWithdrawals).values({
      claimId,
      userId,
      policyVersion: 'test',
      declarationText: 'I withdraw from the contract.',
    });
    const logged = await log(
      'manager',
      claimId,
      answer(key, { clientUpdate: 'now' })
    );
    expect(logged).toMatchObject({ status: 201 });
    expect(await drafts(claimId)).toEqual([]);
    const shown = (await ClientUpdatesService.getAdminCase(claimId))!.case;
    expect(shown.newsWaiting).toHaveLength(1);
    await ContractWithdrawalService.markNotEffective(
      claimId,
      { id: ids.manager },
      'Outside the 14 days'
    );
    const made = await drafts(claimId);
    expect(made).toHaveLength(1);
    expect(made[0].draftBody).toContain('expects to decide in March');
    expect(await openTasks(claimId, 'after_withdrawal:')).toEqual([]);
  });

  it('"now": one task and one draft with the sentence, nothing sent', async () => {
    const { claimId, userId, key } = await running();
    const before = await due(claimId);
    const save = {
      requestId: randomUUID(),
      ...answer(key, { clientUpdate: 'now' }),
    };
    const res = await log('caller', claimId, save);
    expect(res.status).toBe(201);
    await log('caller', claimId, save);
    expect(await openTasks(claimId, 'office_call_update:')).toHaveLength(1);
    const [draft, ...more] = await drafts(claimId);
    expect(more).toEqual([]);
    expect(draft.templateKey).toBe('M3A');
    expect(draft.draftBody).toContain('The office expects to decide in March.');
    expect(JSON.stringify(draft)).not.toContain('INTERNAL');
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
    // The client sees neither the draft nor the note, and the old date.
    const shown = (await ClientUpdatesService.getAccountCase(userId))!;
    expect(JSON.stringify(shown)).not.toMatch(/INTERNAL|March/);
    expect(shown.nextUpdate.date).toBe(before);
    // Beside the draft, for staff.
    const admin = await ClientUpdatesService.getAdminCase(claimId);
    expect(admin.latestCall).toMatchObject({
      note: 'INTERNAL the clerk was annoyed',
      sentence: 'The office expects to decide in March.',
      clientUpdate: 'now',
      told: false,
    });

    // Sent by the case manager: settled, and the sentence is used once.
    const sent = await sendDraft(draft.id, {
      id: ids.case_manager,
      email: 'x@example.com',
    });
    expect(sent).toMatchObject({ sent: true, problems: [] });
    expect(await openTasks(claimId, 'office_call_update:')).toEqual([]);
    expect(
      (await ClientUpdatesService.getAdminCase(claimId)).latestCall
    ).toMatchObject({ told: true });
    vi.mocked(sendClientUpdateEmail).mockClear();
  });

  it('a caller cannot send, nor read the drafts', async () => {
    const { claimId, key } = await running();
    await log('caller', claimId, answer(key, { clientUpdate: 'now' }));
    const [draft] = await drafts(claimId);
    const res = await call(
      'caller',
      'POST',
      `/client-updates/tasks/${draft.id}/send`,
      {}
    );
    expect(res.status).toBe(403);
    const view = await call(
      'caller',
      'GET',
      `/client-updates/claims/${claimId}`
    );
    expect(JSON.stringify(view.body)).not.toContain('latestCall');
  });

  it('"next": waits for the scheduled update and goes into its draft', async () => {
    const { claimId, key } = await running(day(1));
    await log('caller', claimId, answer(key, { clientUpdate: 'next' }));
    expect(await drafts(claimId)).toEqual([]);
    expect(await openTasks(claimId, 'office_call_update:')).toEqual([]);
    await setCase(claimId, { nextClientUpdateDue: today });
    await ClientUpdatesService.runDaily();
    const [draft] = await drafts(claimId);
    expect(draft.trigger).toBe('scheduled');
    expect(draft.draftBody).toContain('The office expects to decide in March.');
    expect(draft.draftBody).not.toContain('INTERNAL');
  });

  it('a text staff changed is not replaced', async () => {
    const { claimId, key } = await running(today);
    await ClientUpdatesService.runDaily();
    const [draft] = await drafts(claimId);
    await ClientUpdatesService.updateTaskDraft(
      draft.id,
      { draftBody: 'Hi Mei,\n\nMy own words.' },
      { id: ids.case_manager, email: 'x@example.com' }
    );
    await log('caller', claimId, answer(key, { clientUpdate: 'now' }));
    const open = await drafts(claimId);
    expect(open.map((d: any) => d.draftBody)).toEqual([
      'Hi Mei,\n\nMy own words.',
    ]);
    expect(await openTasks(claimId, 'office_call_update:')).toHaveLength(1);
  });

  it('an uncertain answer and a failed try never write to the client', async () => {
    const { claimId, key } = await running();
    await log(
      'caller',
      claimId,
      answer(key, { clientUpdate: 'now', uncertain: true })
    );
    expect(await openTasks(claimId, 'office_call_update:')).toHaveLength(1);
    expect(await drafts(claimId)).toEqual([]);
    const other = await running();
    await log(
      'caller',
      other.claimId,
      failedCall(other.key, { clientUpdate: 'now', clientNote: 'x' })
    );
    expect(await openTasks(other.claimId, 'office_call_update:')).toEqual([]);
    expect(await drafts(other.claimId)).toEqual([]);
  });

  it('the task speaks of a draft only where there can be one', async () => {
    const { claimId, key } = await running();
    await log(
      'caller',
      claimId,
      answer(key, { clientUpdate: 'now', uncertain: true })
    );
    const [task] = await openTasks(claimId, 'office_call_update:');
    expect(task.detail).toContain('no draft was prepared');
    // A certain answer later: the same task tells the newest news.
    await log('case_manager', claimId, {
      clientUpdate: 'now',
      clientNote: 'The file is complete.',
    });
    const [later, ...more] = await openTasks(claimId, 'office_call_update:');
    expect(more).toEqual([]);
    expect(later.id).toBe(task.id);
    expect(later.detail).toContain('The file is complete.');
    expect(later.detail).not.toContain('March');
    expect((await drafts(claimId))[0].draftBody).toContain(
      'The file is complete.'
    );
  });

  it('a newer answer takes an older sentence out of the drafts', async () => {
    const { claimId, key } = await running(today);
    await log('caller', claimId, answer(key, { clientUpdate: 'next' }));
    await ClientUpdatesService.runDaily();
    expect((await drafts(claimId))[0].draftBody).toContain('in March');
    // A failed try is no answer.
    await log('case_manager', claimId, {
      reached: false,
      outcome: 'No answer',
    });
    expect((await drafts(claimId))[0].draftBody).toContain('in March');
    await log('case_manager', claimId, {
      outcome: 'File lost, no date any more',
      clientUpdate: 'none',
    });
    expect((await drafts(claimId))[0].draftBody).not.toContain('March');

    // Nor does it come back in a draft made later.
    const other = await running(day(1));
    await log(
      'caller',
      other.claimId,
      answer(other.key, { clientUpdate: 'next' })
    );
    await log('case_manager', other.claimId, { clientUpdate: 'none' });
    await setCase(other.claimId, { nextClientUpdateDue: today });
    await ClientUpdatesService.runDaily();
    const [draft] = await drafts(other.claimId);
    expect(draft.trigger).toBe('scheduled');
    expect(draft.draftBody).not.toContain('March');
  });

  it('without a choice (a form still open at the deploy) nothing starts', async () => {
    const { claimId, key } = await running();
    await log('caller', claimId, answer(key));
    expect(await drafts(claimId)).toEqual([]);
    expect(await openTasks(claimId, 'office_call_update:')).toEqual([]);
  });
});

describe('the promised date', () => {
  const actor = () => ({ id: ids.case_manager, email: 'x@example.com' });

  it('only a sent promise moves it, the same everywhere', async () => {
    const { claimId, userId } = await running(day(8));
    const office = (await actionOf(claimId)).dueDate;
    const logged = await log('case_manager', claimId, {
      itemKey: null,
      clientUpdate: 'now',
      clientNote: 'The office expects to decide in March.',
    });
    expect(logged.status).toBe(201);
    const [draft] = await drafts(claimId);
    const next = latestNextUpdate(day(-40), today);
    const seen = async () => ({
      stored: await due(claimId),
      account: (await ClientUpdatesService.getAccountCase(userId))!.nextUpdate
        .date,
    });
    await ClientUpdatesService.updateTaskDraft(
      draft.id,
      {
        draftBody: `Hi Mei,\n\nThe office expects to decide in March. I'll be in touch again by ${formatLongDate(next)}.`,
      },
      actor()
    );
    // A draft changes nothing, nor does a failed delivery.
    expect(await seen()).toEqual({ stored: day(8), account: day(8) });
    mails.ok = false;
    expect((await sendDraft(draft.id, actor())).sent).toBe(false);
    mails.ok = true;
    expect(await seen()).toEqual({ stored: day(8), account: day(8) });

    // Another date in the field is refused, and so is an empty field.
    const other = await ClientUpdatesService.sendTask(draft.id, actor(), {
      promisedUpdateDate: day(5),
    });
    expect(other.problems.join()).toContain(
      `does not name ${formatLongDate(day(5))}`
    );
    const silent = await ClientUpdatesService.sendTask(draft.id, actor());
    expect(silent.problems.join()).toContain('Next update promised by');

    const sent = await ClientUpdatesService.sendTask(draft.id, actor(), {
      promisedUpdateDate: next,
    });
    expect(sent).toMatchObject({ sent: true, nextClientUpdateDue: next });
    expect(await seen()).toEqual({ stored: next, account: next });
    expect((await ClientUpdatesService.getTask(draft.id))!).toMatchObject({
      promisedUpdateDate: next,
    });
    // The call to the office keeps its own date.
    expect((await actionOf(claimId)).dueDate).toBe(office);
    vi.mocked(sendClientUpdateEmail).mockClear();
  });

  /** The case, and the client's account. */
  const shownOf = async (claimId: string, userId: string) => [
    await due(claimId),
    (await ClientUpdatesService.getAccountCase(userId))!.nextUpdate.date,
  ];
  const writeTo = (
    claimId: string,
    text: string,
    answer: { promisedUpdateDate?: string | null; otherDates?: string[] } = {}
  ) =>
    call('case_manager', 'POST', `/client-updates/claims/${claimId}/messages`, {
      subject: 'Your application',
      body: `Dear Mei,\n\n${text}`,
      ...answer,
    });
  const by = (n: number) => formatLongDate(day(n));
  beforeEach(() => vi.mocked(sendClientMessageEmail).mockClear());

  it('a free message moves it only by the date in the field', async () => {
    const { claimId, userId } = await running(day(8));
    const seen = () => shownOf(claimId, userId);
    expect((await writeTo(claimId, 'Thank you, we have it.')).status).toBe(200);
    expect(await seen()).toEqual([day(8), day(8)]);
    const far = await writeTo(claimId, `I'll update you by ${by(60)}.`, {
      promisedUpdateDate: day(60),
    });
    expect(far.status).toBe(409);
    expect(await seen()).toEqual([day(8), day(8)]);
    expect(
      (
        await writeTo(claimId, `Next update: ${by(10)}.`, {
          promisedUpdateDate: day(10),
        })
      ).status
    ).toBe(200);
    expect(await seen()).toEqual([day(10), day(10)]);
  });

  it('a promise in any words does not go out unnoticed', async () => {
    const { claimId, userId } = await running(day(8));
    const seen = () => shownOf(claimId, userId);
    for (const text of [
      `By ${by(11)} you'll hear from us again.`,
      `Our team will be in touch by ${by(11)}.`,
      `Next update: ${by(11)}.`,
      `We'll transfer your refund by ${by(11)}.`,
    ]) {
      // Neither without an answer nor with one about another day.
      for (const answer of [{}, { otherDates: [day(12)] }]) {
        const res = await writeTo(claimId, text, answer);
        expect(res.status, text).toBe(409);
        expect(res.body.problems.join()).toContain(by(11));
        expect(res.body.problems.join()).toContain(
          'This date is not our next update'
        );
      }
      expect(await seen()).toEqual([day(8), day(8)]);
    }
    expect(sendClientMessageEmail).not.toHaveBeenCalled();
    // Ticked: it goes out and the client keeps the date they have.
    const ticked = await writeTo(
      claimId,
      `We'll transfer your refund by ${by(11)}.`,
      { otherDates: [day(11)] }
    );
    expect(ticked.status).toBe(200);
    expect(await seen()).toEqual([day(8), day(8)]);
    // Each day needs its own answer.
    const two = `Please reply by ${by(3)}. By ${by(9)} you'll hear from us.`;
    expect(
      (await writeTo(claimId, two, { promisedUpdateDate: day(9) })).status
    ).toBe(409);
    expect(
      (
        await writeTo(claimId, two, {
          promisedUpdateDate: day(9),
          otherDates: [day(3)],
        })
      ).status
    ).toBe(200);
    expect(await seen()).toEqual([day(9), day(9)]);
  });

  it('a weekday or a day of the month needs its tick too', async () => {
    const { claimId, userId } = await running(day(8));
    const text = 'Our team will be in touch by the 14th.';
    const res = await writeTo(claimId, text);
    expect(res.status).toBe(409);
    expect(res.body.problems.join()).toContain('"by the 14th"');
    expect(sendClientMessageEmail).not.toHaveBeenCalled();
    expect(await shownOf(claimId, userId)).toEqual([day(8), day(8)]);
  });

  it('the same message posted twice at once is one e-mail', async () => {
    const { claimId } = await running(day(8));
    vi.mocked(sendClientMessageEmail).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 150));
      return true;
    });
    const answer = { promisedUpdateDate: day(10) };
    const text = `Next update: ${by(10)}.`;
    const all = await Promise.all([
      writeTo(claimId, text, answer),
      writeTo(claimId, text, answer),
      writeTo(claimId, text, answer),
    ]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(1);
    expect(all[0].body.recordedAt).toBeTruthy();
    // One is told that it was sent, the others when that was.
    const [first, ...others] = [...all].sort(
      (a, b) => Number(b.body.sent) - Number(a.body.sent)
    );
    const { sent: _sent, ...rest } = first.body;
    const repeat = { ...rest, sent: false, repeated: true };
    expect(first.body.sent).toBe(true);
    expect(first.body.repeated).toBeUndefined();
    expect(others.map((r) => r.body)).toEqual([repeat, repeat]);
    const entries = async () =>
      (
        await db
          .select({ metadata: claimWorkflowStates.metadata })
          .from(claimWorkflowStates)
          .where(eq(claimWorkflowStates.claimId, claimId))
      ).filter((e) => (e.metadata as any)?.type === 'client_message');
    expect(await entries()).toHaveLength(1);
    // Repeated after the first one was done.
    const late = await writeTo(claimId, text, answer);
    expect(late.status).toBe(200);
    expect(late.body).toEqual(repeat);
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(1);
    // Another text is another message, and so is the same one later.
    await writeTo(claimId, 'Thank you.');
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(2);
    await db
      .update(claimWorkflowStates)
      .set({ createdAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(claimWorkflowStates.claimId, claimId));
    await writeTo(claimId, 'Thank you.');
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(3);
  });

  it('waits for the same message from another server process', async () => {
    const { claimId, userId } = await running(day(8));
    const [{ email }] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    const subject = 'Your application';
    const body = 'Dear Mei,\n\nThank you.';
    const key = JSON.stringify([claimId, email, subject, body, null]);
    const recordedAt = new Date().toISOString();
    let mine: ReturnType<typeof writeTo> | undefined;
    await db.transaction(async (tx: any) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`client-message:${key}`}, 0))`
      );
      mine = writeTo(claimId, 'Thank you.');
      await new Promise((r) => setTimeout(r, 400));
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: 'submitted',
        triggeredBy: 'admin',
        metadata: {
          type: 'client_message',
          subject,
          body,
          freeMessage: true,
          to: email,
          replyTo: 'reply@example.com',
          recordedAt,
        },
      });
    });
    expect((await mine)?.body).toMatchObject({
      sent: false,
      repeated: true,
      to: email,
      recordedAt,
    });
    expect(sendClientMessageEmail).not.toHaveBeenCalled();
  });

  it('a corrected address gets the message, inside the window too', async () => {
    const { claimId, userId } = await running(day(8));
    expect((await writeTo(claimId, 'Thank you.')).body.sent).toBe(true);
    const email = `right-${randomUUID()}@example.com`;
    await db.update(users).set({ email }).where(eq(users.id, userId));
    expect((await writeTo(claimId, 'Thank you.')).body).toMatchObject({
      sent: true,
      to: email,
    });
    expect(
      vi.mocked(sendClientMessageEmail).mock.calls.map((c) => c[0])[1]
    ).toBe(email);
    expect((await writeTo(claimId, 'Thank you.')).body.repeated).toBe(true);
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(2);
  });

  it('the words of a request just sent are no repeat', async () => {
    const { claimId } = await running(day(8));
    const { emailed } = await StaffRequests.ask(
      claimId,
      {
        items: [{ text: 'Your passport', accepts: 'files' }],
        message: {
          subject: 'Your application',
          body: 'Dear Mei,\n\nThank you.',
        },
      },
      { id: ids.case_manager, email: 'cm@example.com' }
    );
    expect(emailed).toBe(true);
    expect((await writeTo(claimId, 'Thank you.')).body.sent).toBe(true);
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(2);
    // The free one can be repeated by accident.
    expect((await writeTo(claimId, 'Thank you.')).body.repeated).toBe(true);
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(2);
  });

  it('a failed delivery can be sent again at once', async () => {
    const { claimId } = await running(day(8));
    vi.mocked(sendClientMessageEmail).mockResolvedValueOnce(false);
    expect((await writeTo(claimId, 'Thank you.')).status).toBe(409);
    expect((await writeTo(claimId, 'Thank you.')).status).toBe(200);
    expect(sendClientMessageEmail).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['closed', () => ({ status: 'completed' })],
    ['stopped', () => ({ clientUpdateStoppedAt: new Date() })],
  ])('a %s case cannot be promised a next update', async (_name, change) => {
    const { claimId } = await running(day(8));
    await setCase(claimId, change());
    const text = `You'll hear from us again by ${by(11)}.`;
    const refused = await writeTo(claimId, text, {
      promisedUpdateDate: day(11),
    });
    expect(refused.status).toBe(409);
    expect(refused.body.problems.join()).toContain('has no next update');
    expect((await writeTo(claimId, text)).status).toBe(409);
    expect(sendClientMessageEmail).not.toHaveBeenCalled();
    expect(
      (
        await writeTo(claimId, `Your bank needs it by ${by(11)}.`, {
          otherDates: [day(11)],
        })
      ).status
    ).toBe(200);
    expect(await due(claimId)).toBe(day(8));
    expect(
      (await ClientMessagesService.getContext(claimId))!.nextUpdate
    ).toEqual({ current: null, ended: true });
  });

  // Every correction hold sets lawFirmStoppedAt (services/firm-stop.ts).
  it('a case held at the law firm can be promised a next update', async () => {
    const { claimId, userId } = await running(day(8));
    await setCase(claimId, { lawFirmStoppedAt: new Date() });
    expect(
      (await ClientMessagesService.getContext(claimId))!.nextUpdate
    ).toEqual({ current: day(8), ended: false });
    const text = `You'll hear from us again by ${by(11)}.`;
    const sent = await writeTo(claimId, text, { promisedUpdateDate: day(11) });
    expect(sent.status).toBe(200);
    expect(await shownOf(claimId, userId)).toEqual([day(11), day(11)]);
  });

  it('the daily job prepares the update of a held case once', async () => {
    const { claimId } = await running(day(-1));
    await setCase(claimId, { lawFirmStoppedAt: new Date() });
    for (let run = 0; run < 2; run += 1) {
      const { warnings } = await ClientUpdatesService.runDaily();
      expect(
        warnings.filter(
          (w) => w.claimId === claimId && w.kind === 'customer_update_overdue'
        )
      ).toHaveLength(1);
      expect(await drafts(claimId)).toHaveLength(1);
    }
    expect(await due(claimId)).toBe(day(-1));
    expect(sendClientMessageEmail).not.toHaveBeenCalled();
  });

  it('a draft goes out while the case is held', async () => {
    const { claimId } = await running(day(8));
    await log('case_manager', claimId, {
      clientUpdate: 'now',
      clientNote: 'The office expects to decide in March.',
    });
    const [draft] = await drafts(claimId);
    await setCase(claimId, { lawFirmStoppedAt: new Date() });
    expect(await sendDraft(draft.id, actor())).toMatchObject({ sent: true });
  });

  it('a request to the client is not saved before its e-mail may go', async () => {
    const { claimId } = await running(day(8));
    const ask = (otherDates: string[]) =>
      StaffRequests.ask(
        claimId,
        {
          items: [{ text: 'Your passport', accepts: 'files' }],
          dueDate: day(5),
          message: {
            subject: 'Your passport',
            body: `Please answer by ${by(5)}.`,
            otherDates,
          },
        },
        actor()
      );
    await expect(ask([])).rejects.toThrow(by(5));
    expect(await activeRequests(claimId)).toEqual([]);
    expect(await ask([day(5)])).toMatchObject({ emailed: true });
    expect(await activeRequests(claimId)).toHaveLength(1);
  });

  it('an old receipt does not move the promise back', async () => {
    const { claimId } = await running(day(14));
    const [contact] = await db
      .insert(clientContactLog)
      .values({
        claimId,
        type: 'documents_forwarded',
        channel: 'post',
        contactDate: today,
        outcome: 'Forwarded',
        createdAt: new Date(Date.now() - 1000),
      } as typeof clientContactLog.$inferInsert)
      .returning();
    const receipt = (n: number) =>
      `Hi Mei,\n\nThank you for sending your passport.\n\nYour next update from me is due by ${formatLongDate(day(n))}, or sooner if there's news.`;
    const [task] = await db
      .insert(clientUpdateTasks)
      .values({
        claimId,
        kind: 'client_update_draft',
        trigger: 'contact',
        templateKey: 'E3',
        assignedTo: 'Team',
        dueDate: today,
        status: 'open',
        contactLogId: contact.id,
        draftSubject: 'We forwarded your documents',
        draftBody: receipt(7),
      } as typeof clientUpdateTasks.$inferInsert)
      .returning();
    const refused = await sendDraft(task.id, actor());
    expect(refused.sent).toBe(false);
    expect(refused.problems.join()).toContain(formatLongDate(day(14)));
    expect(await due(claimId)).toBe(day(14));
    await ClientUpdatesService.updateTaskDraft(
      task.id,
      { draftBody: receipt(14) },
      actor()
    );
    expect(await sendDraft(task.id, actor())).toMatchObject({
      sent: true,
      problems: [],
    });
    expect(await due(claimId)).toBe(day(14));
  });

  it('a date the client saw before the deploy stays visible', async () => {
    const { claimId, userId } = await running(day(8));
    const shown = async () =>
      (await ClientUpdatesService.getAccountCase(userId))!.nextUpdate.date;
    // Its M0 never went out.
    await db
      .update(clientUpdateTasks)
      .set({ status: 'open', sentAt: null, promisedUpdateDate: null })
      .where(eq(clientUpdateTasks.claimId, claimId));
    expect(await shown()).toBeNull();

    // The migration itself, on a database that has the case.
    const migration = readFileSync(
      new URL(
        '../drizzle/migrations/0103_office_call_follow_up.sql',
        import.meta.url
      ),
      'utf8'
    );
    const undo = new Error('undo');
    const kept = await db
      .transaction(async (tx: any) => {
        await tx.execute(sql`drop table claims.shown_update_dates`);
        for (const part of migration.split('--> statement-breakpoint'))
          await tx.execute(sql.raw(part));
        const rows = await tx.select().from(shownUpdateDates);
        await tx.update(claimCase).set({ nextClientUpdateDue: day(9) });
        for (const part of migration.split('--> statement-breakpoint'))
          await tx.execute(sql.raw(part));
        expect(await tx.select().from(shownUpdateDates)).toEqual(rows);
        throw Object.assign(undo, { rows });
      })
      .catch((e: any) => {
        if (e !== undo) throw e;
        return e.rows as { claimId: string; nextUpdateDate: string }[];
      });
    const mine = kept.filter((r) => r.claimId === claimId);
    expect(mine).toEqual([{ claimId, nextUpdateDate: day(8) }]);

    await db.insert(shownUpdateDates).values(mine);
    expect(await shown()).toBe(day(8));
    // A date planned from now on waits for its e-mail.
    await setCase(claimId, { nextClientUpdateDue: day(10) });
    expect(await shown()).toBeNull();
  });

  it('a date sent before the posting stands until M0 is sent', async () => {
    const claimId = await makeClaim();
    await setCase(claimId, { nextClientUpdateDue: day(9) });
    await db.insert(clientUpdateTasks).values({
      claimId,
      kind: 'client_update_draft',
      trigger: 'handover',
      templateKey: 'T1',
      assignedTo: 'Team',
      dueDate: today,
      status: 'sent',
      sentAt: new Date(),
      promisedUpdateDate: day(9),
    } as typeof clientUpdateTasks.$inferInsert);
    await ClientUpdatesService.onSubmitted(claimId, today);
    expect(await due(claimId)).toBe(day(9));
  });
});
