/**
 * Requests to a client (migrations 0075 and 0076) against PostgreSQL:
 * the staff routes, the client's account, the staff tasks, earlier
 * versions of a document and the take-over of the single task before it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  claimDocumentVersions,
  clientRequestEvents,
  clientRequests,
} from '../drizzle/schema/client-requests';
import {
  auditLogs,
  documents,
  lawFirms,
  profiles,
  users,
} from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimReviewService } from '../services/claim-review';
import { openRequest } from '../services/client-requests';
import { ClientUpdatesService } from '../services/client-updates';
import { E2eCleanupService } from '../services/e2e-cleanup';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import type { StaffRole } from '../utils/staff-roles';
import { taskDueDate } from '../utils/staff-tasks';
import account from './account';
import admin from './admin';
import claimReviewAdmin from './claim-review-admin';
import clientRequestsAdmin from './client-requests-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/account', account);
app.route('/api/admin', admin);
app.route('/api/admin/review', claimReviewAdmin);
app.route('/api/admin/client-requests', clientRequestsAdmin);

const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};
const claimIds: string[] = [];
let firmId = '';
const today = todayBerlin();
const inDays = (n: number) => addDaysIso(today, n);
/** The day itself, or the next Berlin working day. */
const workday = (day: string) => taskDueDate('client_request', day, [], 0);

async function makeUser(who: string, staffRole?: StaffRole, email?: string) {
  const role = staffRole ? 'admin' : 'user';
  const [u] = await db
    .insert(users)
    .values({
      email: email ?? `request-${who}-${tag}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  await db
    .insert(profiles)
    .values({ userId: u.id, firstName: 'Mei', lastName: who });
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

let n = 0;
/** A client of their own: the account shows one claim. */
async function newCase(
  over: Partial<typeof claimsTable.$inferInsert> = {},
  email?: string
) {
  const who = `client${++n}`;
  await makeUser(who, undefined, email);
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids[who],
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      status: 'submitted',
      workflowState: 'submitted',
      reviewStatus: 'pending',
      firstName: 'Mei',
      lastName: 'Tanaka',
      lawFirmId: firmId,
      ...over,
    })
    .returning();
  claimIds.push(row.id);
  return { who, claimId: row.id as string };
}

async function attach(claimId: string, who: string, role: string) {
  const [d] = await db
    .insert(documents)
    .values({
      userId: ids[who],
      fileName: `${role}-old.pdf`,
      fileType: 'application/pdf',
      fileSize: 10,
      s3Key: `documents/${ids[who]}/${randomUUID()}.pdf`,
      documentType: role,
      status: 'completed',
    })
    .returning();
  await db
    .insert(claimDocuments)
    .values({ claimId, documentId: d.id, documentRole: role });
  return d.id as string;
}

async function send(
  who: string,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const form = body instanceof FormData;
  const res = await app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      ...(form ? {} : { 'Content-Type': 'application/json' }),
    },
    body:
      body === undefined
        ? undefined
        : form
          ? (body as FormData)
          : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const BASE = '/api/admin/client-requests';
const list = async (claimId: string) =>
  (await send('case_manager', 'GET', `${BASE}/claims/${claimId}`)).body;
const act = (id: string, what: string, body: object, who = 'case_manager') =>
  send(who, 'POST', `${BASE}/${id}/${what}`, body);
const ask = async (claimId: string, items: object[], over: object = {}) => {
  const r = await send('case_manager', 'POST', `${BASE}/claims/${claimId}`, {
    items,
    ...over,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.requestIds as string[];
};
const file = (name: string) => {
  const f = new FormData();
  f.append(
    'file',
    new File(['%PDF-1.4 test'], name, { type: 'application/pdf' })
  );
  return f;
};
const upload = (who: string, id: string, name = 'scan.pdf') =>
  send(who, 'POST', `/api/account/tasks/${id}/documents`, file(name));
const toDo = async (who: string) =>
  (await ClientUpdatesService.getAccountCase(ids[who]))!.anythingToDo;
const tasksOf = async (claimId: string): Promise<any[]> =>
  db
    .select()
    .from(staffTasks)
    .where(eq(staffTasks.claimId, claimId))
    .orderBy(staffTasks.createdAt);
const taskOf = async (claimId: string, key: string) =>
  (await tasksOf(claimId)).find((t) => t.dedupeKey === key);
const reviewOf = async (claimId: string) =>
  (
    await db
      .select({ s: claimsTable.reviewStatus })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
  )[0].s;
const currentOf = async (claimId: string, role: string) =>
  (
    await db
      .select({ name: documents.fileName })
      .from(claimDocuments)
      .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
      .where(
        and(
          eq(claimDocuments.claimId, claimId),
          eq(claimDocuments.documentRole, role)
        )
      )
  )
    .map((d: { name: string }) => d.name)
    .sort();

beforeAll(async () => {
  await makeUser('manager', 'manager');
  await makeUser('case_manager', 'case_manager');
  await makeUser('caller', 'caller');
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Request Test ${tag}` })
    .returning();
  firmId = firm.id;
});

afterAll(async () => {
  const all = Object.values(ids);
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db.delete(profiles).where(inArray(profiles.userId, all));
  await db.delete(users).where(inArray(users.id, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('several requests on one claim', () => {
  it('each is accepted, closed and reopened on its own', async () => {
    const c = await newCase();
    const { taskId: passport } = await ClaimReviewService.requestCorrection(
      c.claimId,
      ids.case_manager,
      { message: 'Please send a clearer copy', documentRole: 'passport' }
    );
    const { request: office } = await db.transaction((tx: any) =>
      openRequest(
        tx,
        { claimId: c.claimId, kind: 'drv_request', text: 'Your payslips' },
        { actorId: ids.case_manager }
      )
    );
    const [job, school] = await ask(c.claimId, [
      { text: 'Where did you work in 2015?', accepts: 'text' },
      { text: 'Your school certificate', accepts: 'both' },
    ]);
    expect((await toDo(c.who)).tasks.map((t) => t.id).sort()).toEqual(
      [passport, office.id, job, school].sort()
    );
    expect(await reviewOf(c.claimId)).toBe('changes_requested');

    // One comes back: only this one is to be checked.
    expect((await upload(c.who, office.id)).status).toBe(200);
    const check = `correction_review:${office.id}`;
    expect(await taskOf(c.claimId, check)).toMatchObject({
      type: 'correction_review',
      status: 'open',
      title: 'Check documents for the pension office',
    });
    expect(await reviewOf(c.claimId)).toBe('changes_requested');
    expect((await act(office.id, 'accept', {})).status).toBe(200);
    expect(await taskOf(c.claimId, check)).toMatchObject({
      status: 'done',
      closedBy: ids.case_manager,
    });

    // Nothing to accept yet; closing needs a reason.
    expect((await act(school, 'accept', {})).body.code).toBe('wrong_state');
    expect((await act(school, 'close', { reason: ' ' })).status).toBe(400);
    expect(
      (await act(school, 'close', { reason: 'Found in the file' })).status
    ).toBe(200);
    expect((await toDo(c.who)).tasks.map((t) => t.id).sort()).toEqual(
      [passport, job].sort()
    );

    // Reopened with a reason: the same request, the next round.
    expect((await act(school, 'reopen', { reason: '' })).status).toBe(400);
    const again = await act(school, 'reopen', {
      reason: 'The second page is missing',
      part: 'Page 2',
      dueDate: inDays(10),
    });
    expect(again.status).toBe(200);
    const shown = (await toDo(c.who)).tasks.find((t) => t.id === school);
    expect(shown).toMatchObject({
      reopenReason: 'The second page is missing',
      part: 'Page 2',
      dueDate: inDays(10),
    });
    const { requests } = await list(c.claimId);
    const row = requests.find((r: any) => r.id === school);
    expect(row).toMatchObject({ state: 'open', round: 2 });
    expect(row.history.map((h: any) => [h.action, h.text])).toEqual([
      ['opened', 'Your school certificate'],
      ['closed', 'Found in the file'],
      ['reopened', 'The second page is missing'],
    ]);
    // The others did not move.
    const stateOf = (id: string) =>
      requests.find((r: any) => r.id === id).state;
    expect([passport, office.id, job].map(stateOf)).toEqual([
      'open',
      'accepted',
      'open',
    ]);
  });

  it('the check waits for every correction, not for other requests', async () => {
    const c = await newCase();
    const r = await send(
      'case_manager',
      'POST',
      `/api/admin/review/claims/${c.claimId}/request-correction`,
      {
        items: [
          { message: 'Clearer passport', documentRole: 'passport' },
          { message: 'Which bank account?', accepts: 'text' },
        ],
      }
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [a, b] = r.body.taskIds;
    const [other] = await ask(c.claimId, [{ text: 'Your old contract' }]);
    await upload(c.who, a);
    expect(await reviewOf(c.claimId)).toBe('changes_requested');
    const answered = await send(
      c.who,
      'POST',
      `/api/account/tasks/${b}/answer`,
      { text: 'The one ending in 42' }
    );
    expect(answered.status).toBe(200);
    expect(await reviewOf(c.claimId)).toBe('pending');
    expect((await toDo(c.who)).tasks[0].id).toBe(other);
    const state = await ClaimReviewService.getState(c.claimId);
    expect(state.corrections.map((x) => x.taskId).sort()).toEqual(
      [a, b].sort()
    );

    // Sent back: only this one, and the check waits again.
    const back = await act(b, 'reopen', { reason: 'The full name?' });
    expect(back.status).toBe(200);
    expect(await reviewOf(c.claimId)).toBe('changes_requested');
    const stateOf = async (id: string) =>
      (await list(c.claimId)).requests.find((x: any) => x.id === id).state;
    expect(await stateOf(a)).toBe('received');
    await act(b, 'close', { reason: 'Answered by phone' });
    await act(a, 'accept', { note: 'Readable' });
    expect(await reviewOf(c.claimId)).toBe('pending');
    expect(await stateOf(other)).toBe('open');
  });

  it('the same document asked twice is one request, another one is added', async () => {
    const c = await newCase();
    const correct = (message: string, documentRole: string, part?: string) =>
      ClaimReviewService.requestCorrection(c.claimId, ids.case_manager, {
        message,
        documentRole,
        part,
      });
    const first = await correct('Clearer passport', 'passport');
    const again = await correct('Still blurred', 'passport');
    const page = await correct('Page 2 only', 'passport', 'Page 2');
    const other = await correct('Clearer payslip', 'payslip');
    expect(again.taskId).toBe(first.taskId);
    expect(new Set([first.taskId, page.taskId, other.taskId]).size).toBe(3);
    expect((await toDo(c.who)).tasks).toHaveLength(3);
  });

  it('opens one request per cause', async () => {
    const c = await newCase();
    const open = () =>
      db.transaction((tx: any) =>
        openRequest(
          tx,
          {
            claimId: c.claimId,
            kind: 'evidence',
            text: 'Once',
            sourceKey: `test:${c.claimId}`,
          },
          { actorId: null }
        )
      );
    const a = await open();
    const b = await open();
    expect([a.created, b.created]).toEqual([true, false]);
    expect(b.request.id).toBe(a.request.id);
  });
});

describe('"Nothing at the moment"', () => {
  it('is said only when no request is open', async () => {
    const c = await newCase();
    const nothing = (await toDo(c.who)).text;
    const [a, b] = await ask(c.claimId, [
      { text: 'First thing' },
      { text: 'Second thing', accepts: 'text' },
    ]);
    await act(a, 'close', { reason: 'Not needed' });
    expect((await toDo(c.who)).text).toBe('Second thing');
    await send(c.who, 'POST', `/api/account/tasks/${b}/answer`, {
      text: 'Here it is',
    });
    const todo = await toDo(c.who);
    expect(todo.text).toBe(nothing);
    expect(todo.tasks).toMatchObject([
      { id: b, answers: [{ text: 'Here it is' }] },
    ]);
    expect(todo.tasks[0].documentsReceivedAt).toBeTruthy();
  });
});

describe('what the client may send', () => {
  it('files, text or both, as asked', async () => {
    const c = await newCase();
    const [files, text] = await ask(c.claimId, [
      { text: 'A file' },
      { text: 'An answer', accepts: 'text' },
    ]);
    expect((await upload(c.who, text)).status).toBe(400);
    const answer = (id: string, value: string) =>
      send(c.who, 'POST', `/api/account/tasks/${id}/answer`, { text: value });
    expect((await answer(files, 'Hello')).status).toBe(400);
    expect((await answer(text, '  ')).status).toBe(400);
    expect((await upload(c.who, files, 'one.pdf')).status).toBe(200);
    expect((await upload(c.who, files, 'two.pdf')).status).toBe(200);
    const row = (await list(c.claimId)).requests.find(
      (r: any) => r.id === files
    );
    expect(row.files.map((f: any) => f.fileName)).toEqual([
      'one.pdf',
      'two.pdf',
    ]);
  });

  it('never for the request of somebody else, or a settled one', async () => {
    const c = await newCase();
    const other = await newCase();
    const [id] = await ask(c.claimId, [{ text: 'Mine', accepts: 'both' }]);
    const tries = (who: string) =>
      Promise.all([
        upload(who, id),
        send(who, 'POST', `/api/account/tasks/${id}/answer`, { text: 'x' }),
        send(who, 'POST', `/api/account/tasks/${id}/help`, {}),
        send(who, 'POST', `/api/account/tasks/${id}/more-time`, {
          expectedDate: inDays(5),
        }),
      ]);
    for (const r of await tries(other.who)) expect(r.status).toBe(404);
    await act(id, 'close', { reason: 'Done' });
    for (const r of await tries(c.who)) expect(r.status).toBe(404);
    expect((await list(c.claimId)).requests[0].history).toHaveLength(2);
  });

  it('gets a form to fill in, only one uploaded for this claim', async () => {
    const c = await newCase();
    const other = await newCase();
    const passport = await attach(c.claimId, c.who, 'passport');
    const form = async (claimId: string) =>
      (
        await send(
          'case_manager',
          'POST',
          `${BASE}/claims/${claimId}/form`,
          file('blank.pdf')
        )
      ).body.documentId as string;
    const tryForm = async (formDocumentId: string) =>
      (
        await send('case_manager', 'POST', `${BASE}/claims/${c.claimId}`, {
          items: [{ text: 'Fill this in' }],
          formDocumentId,
        })
      ).status;
    expect(await tryForm(passport)).toBe(400);
    expect(await tryForm(await form(other.claimId))).toBe(400);
    expect(await tryForm(await form(c.claimId))).toBe(201);
    expect((await toDo(c.who)).tasks[0].form).toMatchObject({
      fileName: 'blank.pdf',
    });
  });

  it('does not show the office deadline', async () => {
    const c = await newCase();
    await ask(c.claimId, [{ text: 'A file' }], {
      dueDate: inDays(5),
      officeDeadline: inDays(20),
    });
    const { tasks } = await toDo(c.who);
    expect(tasks[0].dueDate).toBe(inDays(5));
    expect(JSON.stringify(tasks)).not.toContain(inDays(20));
  });
});

describe('earlier versions', () => {
  it('a new file becomes current, the old one stays for staff', async () => {
    const c = await newCase();
    const old = await attach(c.claimId, c.who, 'passport');
    const { taskId } = await ClaimReviewService.requestCorrection(
      c.claimId,
      ids.case_manager,
      { message: 'Clearer please', documentRole: 'passport' }
    );
    // Two files of one round stand side by side.
    await upload(c.who, taskId, 'front.pdf');
    await upload(c.who, taskId, 'back.pdf');
    expect(await currentOf(c.claimId, 'passport')).toEqual([
      'back.pdf',
      'front.pdf',
    ]);
    expect((await list(c.claimId)).versions).toMatchObject([
      {
        documentId: old,
        fileName: 'passport-old.pdf',
        documentLabel: 'Passport copy',
        reason: 'Clearer please',
        requestId: taskId,
      },
    ]);
    // The next round replaces both.
    await act(taskId, 'reopen', { reason: 'Both sides on one page' });
    await upload(c.who, taskId, 'both.pdf');
    expect(await currentOf(c.claimId, 'passport')).toEqual(['both.pdf']);
    const { versions } = await list(c.claimId);
    expect(versions.map((v: any) => v.fileName).sort()).toEqual([
      'back.pdf',
      'front.pdf',
      'passport-old.pdf',
    ]);
    // The client does not see them and cannot delete them.
    const seen = JSON.stringify(
      await ClientUpdatesService.getAccountCase(ids[c.who])
    );
    expect(seen).not.toContain('passport-old.pdf');
    await expect(
      db.delete(documents).where(eq(documents.id, old))
    ).rejects.toThrow();
  });

  it('a page asked again does not replace the document unless staff say so', async () => {
    const c = await newCase();
    await attach(c.claimId, c.who, 'payslip');
    const correct = (part: string) =>
      ClaimReviewService.requestCorrection(c.claimId, ids.case_manager, {
        message: 'This page is cut off',
        documentRole: 'payslip',
        part,
      });
    const a = await correct('Page 2');
    await upload(c.who, a.taskId, 'page2.pdf');
    expect(await currentOf(c.claimId, 'payslip')).toEqual(['payslip-old.pdf']);
    expect((await act(a.taskId, 'accept', {})).status).toBe(200);
    expect(await currentOf(c.claimId, 'payslip')).toEqual(['payslip-old.pdf']);

    const b = await correct('Page 3');
    await upload(c.who, b.taskId, 'all-pages.pdf');
    const accepted = await act(b.taskId, 'accept', { makeCurrent: true });
    expect(accepted.status).toBe(200);
    expect(await currentOf(c.claimId, 'payslip')).toEqual(['all-pages.pdf']);
    expect((await list(c.claimId)).versions).toMatchObject([
      { fileName: 'payslip-old.pdf' },
    ]);
  });

  it('the documents of a case the firm has sent do not change', async () => {
    const c = await newCase({ lawFirmSubmittedAt: new Date() });
    await attach(c.claimId, c.who, 'passport');
    const [id] = await ask(c.claimId, [
      { text: 'Passport', documentRole: 'passport' },
    ]);
    await upload(c.who, id, 'new.pdf');
    const r = await act(id, 'accept', { makeCurrent: true });
    expect([r.status, r.body.code]).toEqual([409, 'filed']);
    expect((await list(c.claimId)).requests[0].state).toBe('received');
    expect((await act(id, 'accept', {})).status).toBe(200);
    expect(await currentOf(c.claimId, 'passport')).toEqual([
      'passport-old.pdf',
    ]);
  });
});

describe('"I need help" and "I need more time"', () => {
  const help = (who: string, id: string, message?: string) =>
    send(who, 'POST', `/api/account/tasks/${id}/help`, { message });
  const moreTime = (who: string, id: string, expectedDate: string) =>
    send(who, 'POST', `/api/account/tasks/${id}/more-time`, { expectedDate });

  it('help opens one task at once and uses it again', async () => {
    const c = await newCase();
    const [id, other] = await ask(c.claimId, [
      { text: 'A file' },
      { text: 'Another' },
    ]);
    expect((await help(c.who, id, 'Which page?')).status).toBe(200);
    const key = `client_help:${id}`;
    const task = await taskOf(c.claimId, key);
    expect(task).toMatchObject({
      type: 'client_request',
      status: 'open',
      dueDate: workday(today),
    });
    await help(c.who, id, 'And in English?');
    expect(
      (await tasksOf(c.claimId)).filter((t) => t.type === 'client_request')
    ).toHaveLength(1);
    expect((await toDo(c.who)).tasks.find((t) => t.id === id)).toMatchObject({
      helpAskedAt: expect.any(String),
    });

    // Closed where it belongs, with what was agreed.
    const settle = (note: string) => act(id, 'settle', { what: 'help', note });
    expect((await settle('')).status).toBe(400);
    expect((await settle('Explained by phone')).status).toBe(200);
    expect(await taskOf(c.claimId, key)).toMatchObject({
      status: 'done',
      closeReason: 'Explained by phone',
    });
    expect((await settle('Again')).status).toBe(409);
    // Again: the same task opens again.
    await help(c.who, id);
    expect(await taskOf(c.claimId, key)).toMatchObject({
      id: task.id,
      status: 'open',
    });
    // The request itself done: help is done with it.
    await act(id, 'close', { reason: 'Not needed any more' });
    expect(await taskOf(c.claimId, key)).toMatchObject({ status: 'done' });
    expect(await taskOf(c.claimId, `client_help:${other}`)).toBeUndefined();
  });

  it('more time moves the look at it to that day, for this request only', async () => {
    const c = await newCase();
    const [id, other] = await ask(
      c.claimId,
      [{ text: 'A file' }, { text: 'Another' }],
      { dueDate: inDays(3), officeDeadline: inDays(15) }
    );
    expect((await moreTime(c.who, id, today)).status).toBe(400);
    expect((await moreTime(c.who, id, inDays(300))).status).toBe(400);
    expect((await moreTime(c.who, id, inDays(10))).status).toBe(200);
    const key = `client_more_time:${id}`;
    const task = await taskOf(c.claimId, key);
    expect(task).toMatchObject({
      type: 'client_request',
      status: 'open',
      dueDate: workday(inDays(10)),
      hardDeadline: inDays(15),
    });
    const view = async (rid = id) =>
      (await list(c.claimId)).requests.find((r: any) => r.id === rid);
    expect(await view()).toMatchObject({
      dueDate: inDays(3),
      expectedDate: inDays(10),
      remindersPaused: true,
      lateForOffice: false,
    });
    expect(await view(other)).toMatchObject({
      expectedDate: null,
      remindersPaused: false,
    });

    // Later than the office allows: amber, and the same task moves.
    await moreTime(c.who, id, inDays(20));
    expect(await view()).toMatchObject({ lateForOffice: true });
    expect(await taskOf(c.claimId, key)).toMatchObject({
      id: task.id,
      dueDate: workday(inDays(20)),
    });
    // The client is not told of the office's date by it.
    expect(JSON.stringify(await toDo(c.who))).not.toContain(inDays(15));

    // Sent: nothing to wait for, the check is due instead.
    await upload(c.who, id);
    expect(await taskOf(c.claimId, key)).toMatchObject({ status: 'done' });
    expect(await taskOf(c.claimId, `correction_review:${id}`)).toMatchObject({
      status: 'open',
    });
    expect(await view()).toMatchObject({ expectedDate: null });
    expect((await moreTime(c.who, id, inDays(10))).body.code).toBe('received');
  });

  it('staff settle the date; the request counts from its own again', async () => {
    const c = await newCase();
    const [id] = await ask(c.claimId, [{ text: 'A file' }], {
      dueDate: inDays(3),
    });
    await moreTime(c.who, id, inDays(9));
    await act(id, 'settle', { what: 'more_time', note: 'Comes tomorrow' });
    expect((await list(c.claimId)).requests[0]).toMatchObject({
      state: 'open',
      dueDate: inDays(3),
      expectedDate: null,
    });
    expect(await taskOf(c.claimId, `client_more_time:${id}`)).toMatchObject({
      status: 'done',
    });
  });
});

describe('who may do it, and where', () => {
  it('callers and clients may not', async () => {
    const c = await newCase();
    const [id] = await ask(c.claimId, [{ text: 'A file' }]);
    for (const who of ['caller', c.who]) {
      const closed = await act(id, 'close', { reason: 'x' }, who);
      expect(closed.status, who).toBe(403);
      const read = await send(who, 'GET', `${BASE}/claims/${c.claimId}`);
      expect(read.status, who).toBe(403);
    }
    expect((await list(c.claimId)).requests[0].state).toBe('open');
  });

  it('nothing is asked on a draft, an ended claim or another service', async () => {
    const bav = await newCase({ caseType: 'bav_cashout' });
    for (const c of [
      await newCase({ status: 'draft' }),
      await newCase({ status: 'rejected' }),
      bav,
    ]) {
      const r = await send('manager', 'POST', `${BASE}/claims/${c.claimId}`, {
        items: [{ text: 'A file' }],
      });
      expect(r.status).toBe(409);
    }
    expect(await list(bav.claimId)).toMatchObject({
      applicable: false,
      requests: [],
    });
  });

  it('a claim of another service keeps one correction at a time', async () => {
    const c = await newCase({ caseType: 'bav_cashout' });
    const correct = (message: string, documentRole: string) =>
      ClaimReviewService.requestCorrection(c.claimId, ids.case_manager, {
        message,
        documentRole,
      });
    await correct('Passport', 'passport');
    await correct('Payslip', 'payslip');
    const state = await ClaimReviewService.getState(c.claimId);
    expect(state.corrections).toMatchObject([
      { text: 'Payslip', channel: 'email' },
    ]);
  });
});

describe('the single task before migration 0075', () => {
  const backfill = async () => {
    const text = await readFile(
      fileURLToPath(
        new URL(
          '../drizzle/migrations/0075_client_requests.sql',
          import.meta.url
        )
      ),
      'utf8'
    );
    // The two statements that move data.
    for (const s of text.split('--> statement-breakpoint').slice(-2))
      await db.execute(sql.raw(s));
  };
  const setTask = (claimId: string, task: unknown) =>
    db.execute(
      sql`update claims.claims set open_customer_task = ${JSON.stringify(task)}::text::jsonb where id = ${claimId}`
    );
  const claimRow = async (claimId: string) =>
    (await db.select().from(claimsTable).where(eq(claimsTable.id, claimId)))[0];

  it('is taken over once, with its id, state and dates', async () => {
    const first = randomUUID();
    const second = randomUUID();
    const review = await newCase({ reviewStatus: 'changes_requested' });
    const office = await newCase();
    const broken = await newCase();
    await setTask(review.claimId, {
      id: first,
      text: 'A clearer scan',
      dueDate: '2026-12-20',
      button: 'Upload',
      contactLogId: null,
      createdAt: '2026-12-10T08:00:00.000Z',
      source: 'review',
      documentRole: 'passport',
    });
    await setTask(office.claimId, {
      id: second,
      text: 'Payslips',
      dueDate: null,
      button: 'Upload requested documents',
      contactLogId: randomUUID(),
      createdAt: '2026-12-11T08:00:00.000Z',
      documentsReceivedAt: '2026-12-12T08:00:00.000Z',
    });
    await setTask(broken.claimId, { id: 'x', text: 'No id' });
    const before = await claimRow(office.claimId);
    await backfill();
    const read = () =>
      db
        .select()
        .from(clientRequests)
        .where(
          inArray(clientRequests.claimId, [
            review.claimId,
            office.claimId,
            broken.claimId,
          ])
        )
        .orderBy(clientRequests.createdAt);
    expect(await read()).toMatchObject([
      {
        id: first,
        kind: 'correction',
        state: 'open',
        round: 1,
        dueDate: '2026-12-20',
        documentRole: 'passport',
        createdAt: new Date('2026-12-10T08:00:00Z'),
      },
      {
        id: second,
        kind: 'drv_request',
        state: 'received',
        dueDate: null,
        contactLogId: null,
        receivedAt: new Date('2026-12-12T08:00:00Z'),
      },
    ]);
    // Taking it over changed nothing on the claim and opened no task.
    expect(await claimRow(office.claimId)).toEqual(before);
    expect(await tasksOf(office.claimId)).toEqual([]);

    // Closed since: a second run does not bring it back.
    await act(first, 'close', { reason: 'Sorted' });
    const closed = await read();
    await backfill();
    expect(await read()).toEqual(closed);
    const events = await db
      .select()
      .from(clientRequestEvents)
      .where(eq(clientRequestEvents.requestId, second));
    expect(events).toHaveLength(1);
    // The link in the e-mail already sent still works.
    expect((await upload(office.who, second)).status).toBe(200);
  });
});

it('the test data clean-up removes requests and earlier versions', async () => {
  const email = `request-${tag}@e2e.test`;
  const c = await newCase({}, email);
  await attach(c.claimId, c.who, 'passport');
  const { taskId } = await ClaimReviewService.requestCorrection(
    c.claimId,
    ids.case_manager,
    { message: 'Again', documentRole: 'passport' }
  );
  await upload(c.who, taskId);
  expect((await list(c.claimId)).versions).toHaveLength(1);
  await E2eCleanupService.cleanup({ emails: [email] });
  for (const t of [clientRequests, claimDocumentVersions])
    expect(await db.select().from(t).where(eq(t.claimId, c.claimId))).toEqual(
      []
    );
  expect(await db.select().from(users).where(eq(users.email, email))).toEqual(
    []
  );
});
