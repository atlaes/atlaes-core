/**
 * Requests to a client (migrations 0075 and 0076) against PostgreSQL:
 * the staff routes, the client's account, the staff tasks, earlier
 * versions of a document and the take-over of the single task before it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';

// What would have gone out; nothing does.
const mails = vi.hoisted(() => ({
  sent: [] as { to: string; text: string }[],
  works: true,
}));
vi.mock('../services/email', async (original) => {
  const send = async (to: string, d: object) => {
    if (mails.works) mails.sent.push({ to, text: JSON.stringify(d) });
    return mails.works;
  };
  return {
    ...(await original<object>()),
    sendClientMessageEmail: send,
    sendClaimCorrectionRequestEmail: send,
  };
});

import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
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
import { clientTaskDocuments } from '../drizzle/schema/client-updates';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimReviewService } from '../services/claim-review';
import { openRequest } from '../services/client-requests';
import { ClientUpdatesService } from '../services/client-updates';
import {
  OpsSettingsService,
  clearOpsSettingsCache,
} from '../services/ops-settings';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { logger } from '../utils/logger';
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
/** The day itself, or the last Berlin working day before it. */
const workdayBefore = (day: string): string =>
  workday(day) === day ? day : workdayBefore(addDaysIso(day, -1));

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
    // The line under the title names the heading the account shows.
    const note = async () =>
      (await ClientUpdatesService.getAccountCase(ids[c.who]))!.preparingNote;
    expect(await note()).toContain('Please see "Action required"');
    await upload(c.who, a);
    expect(await note()).toContain('Please see "Anything for you to do"');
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

  it('an accepted replacement is listed once for the client, as passport', async () => {
    const c = await newCase();
    await attach(c.claimId, c.who, 'passport');
    const { taskId } = await ClaimReviewService.requestCorrection(
      c.claimId,
      ids.case_manager,
      { message: 'Clearer please', documentRole: 'passport' }
    );
    await upload(c.who, taskId, 'clearer.pdf');
    expect((await act(taskId, 'accept', {})).status).toBe(200);
    const [other] = await ask(c.claimId, [{ text: 'Any payslip' }]);
    await upload(c.who, other, 'payslip.pdf');
    const page = await ClientUpdatesService.getAccountCase(ids[c.who]);
    expect(page!.documents.map((d) => [d.fileName, d.role]).sort()).toEqual([
      ['clearer.pdf', 'passport'],
      ['payslip.pdf', 'task_document'],
    ]);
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
    // Pressed again: nothing new. Too many: they are told we have it.
    await help(c.who, id, 'And in English?');
    await help(c.who, id);
    const asked = async () =>
      (await list(c.claimId)).requests
        .find((r: any) => r.id === id)
        .history.filter((h: any) => h.action === 'help_asked').length;
    expect(await asked()).toBe(2);
    for (let i = 3; i <= 10; i++) await help(c.who, id, `Question ${i}`);
    expect((await help(c.who, id, 'One more')).status).toBe(409);
    expect(await asked()).toBe(10);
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
    // The office moves its date: the look at it moves with it.
    const dates = (officeDeadline: string) =>
      act(id, 'dates', { officeDeadline, reason: 'New letter' });
    expect((await dates(inDays(8))).status).toBe(200);
    expect(await taskOf(c.claimId, key)).toMatchObject({
      dueDate: workdayBefore(inDays(8)),
    });
    expect((await dates(inDays(15))).status).toBe(200);
    expect(await view()).toMatchObject({ lateForOffice: true });
    expect(await taskOf(c.claimId, key)).toMatchObject({
      id: task.id,
      // Not after the office's date.
      dueDate: workdayBefore(inDays(15)),
      hardDeadline: inDays(15),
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

  it('more time ends: asking again does not start a new count', async () => {
    const c = await newCase();
    const [id] = await ask(c.claimId, [{ text: 'A file' }]);
    const until = async () => (await toDo(c.who)).tasks[0].moreTimeUntil;
    expect(await until()).toBe(inDays(180));
    expect((await moreTime(c.who, id, inDays(30))).status).toBe(200);
    // The first time was 100 days ago.
    await db
      .update(clientRequestEvents)
      .set({ createdAt: new Date(Date.now() - 100 * 86400000) })
      .where(
        and(
          eq(clientRequestEvents.requestId, id),
          eq(clientRequestEvents.action, 'more_time')
        )
      );
    expect(await until()).toBe(inDays(80));
    expect((await moreTime(c.who, id, inDays(81))).status).toBe(400);
    expect((await moreTime(c.who, id, inDays(80))).status).toBe(200);
    // The setting decides.
    await OpsSettingsService.set(
      'client_more_time',
      { maxDays: 90 },
      { id: ids.manager }
    );
    try {
      expect(await until()).toBeNull();
      expect((await moreTime(c.who, id, inDays(1))).status).toBe(400);
    } finally {
      await db
        .delete(opsSettings)
        .where(eq(opsSettings.key, 'client_more_time'));
      clearOpsSettingsCache();
    }
    // ATLAES asks again: a new round, a new count.
    await upload(c.who, id);
    await act(id, 'reopen', { reason: 'The other side' });
    expect(await until()).toBe(inDays(180));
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
    // Each e-mail is noted for the contact history.
    const noted = await db.execute(
      sql`select id from shared.audit_logs where resource_id = ${c.claimId} and action = 'correction_request_emailed'`
    );
    expect([...noted]).toHaveLength(2);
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
  /** The schema as it was before 0075 and 0076, or back again. */
  const names = [
    'TABLE claims.client_requests RENAME TO client_requests',
    'TABLE claims.client_request_events RENAME TO client_request_events',
    'TABLE claims.claim_document_versions RENAME TO claim_document_versions',
    'TABLE claims.client_task_documents RENAME COLUMN round TO round',
    'TABLE claims.client_task_documents RENAME COLUMN removed_at TO removed_at',
  ];
  const hide = async (yes: boolean) => {
    for (const n of names) {
      const [, head, name] = /^(.*?)(\w+)$/.exec(n)!;
      await db.execute(
        sql.raw(
          yes
            ? `ALTER ${head}${name}_later`
            : `ALTER ${head}${name}`.replace(
                /(\w+)( RENAME TO)|(COLUMN \w+)/,
                (_, t, r, col) => (col ? `${col}_later` : `${t}_later${r}`)
              )
        )
      );
    }
  };
  const claimRow = async (claimId: string) =>
    (await db.select().from(claimsTable).where(eq(claimsTable.id, claimId)))[0];

  it('is taken over once, with its id, state and dates', async () => {
    const first = randomUUID();
    const second = randomUUID();
    const review = await newCase({ reviewStatus: 'changes_requested' });
    const office = await newCase();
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
    const before = await claimRow(office.claimId);
    await backfill();
    const read = () =>
      db
        .select()
        .from(clientRequests)
        .where(
          inArray(clientRequests.claimId, [review.claimId, office.claimId])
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

  it('a value that cannot be read never stops it: empty, noted, counted', async () => {
    const cases: [string, unknown, object][] = [
      [
        'an impossible date',
        { id: randomUUID(), text: 'A', dueDate: '2026-02-30' },
        { text: 'A', dueDate: null, importNote: 'due date 2026-02-30' },
      ],
      [
        'a date in words',
        { id: randomUUID(), text: 'B', dueDate: 'next week' },
        { text: 'B', dueDate: null, importNote: 'due date next week' },
      ],
      [
        'no usable id',
        { id: 'x', text: 'C' },
        { text: 'C', importNote: 'id x' },
      ],
      [
        'impossible times, but an answer',
        {
          id: randomUUID(),
          text: 'D',
          createdAt: 'some day',
          documentsReceivedAt: '2026-13-01T00:00:00Z',
        },
        {
          state: 'received',
          receivedAt: expect.any(Date),
          importNote: 'created some day; received 2026-13-01T00:00:00Z',
        },
      ],
      [
        'no text',
        { id: randomUUID(), text: ' ' },
        { text: 'Upload requested documents', importNote: 'no text' },
      ],
      ['not a task', 'hello', { importNote: expect.stringContaining('hello') }],
      ['nothing wrong', { id: randomUUID(), text: 'E' }, { importNote: null }],
    ];
    const made = [];
    for (const [, task] of cases) {
      const c = await newCase();
      await setTask(c.claimId, task);
      made.push(c.claimId);
    }
    await backfill();
    // The stand-in for an id is the same again.
    await backfill();
    const read = await db
      .select()
      .from(clientRequests)
      .where(inArray(clientRequests.claimId, made));
    for (const [n, [what, , expected]] of cases.entries()) {
      const rows = read.filter(
        (r: { claimId: string }) => r.claimId === made[n]
      );
      expect(rows, what).toHaveLength(1);
      expect(rows[0], what).toMatchObject(expected);
    }
    // Staff see what could not be read.
    expect((await list(made[0])).requests[0].importNote).toBe(
      'due date 2026-02-30'
    );
  });

  it('two claims with the same id keep a request each', async () => {
    const id = randomUUID();
    const a = await newCase();
    const b = await newCase();
    for (const c of [a, b]) await setTask(c.claimId, { id, text: 'Same' });
    await backfill();
    for (const c of [a, b])
      expect((await list(c.claimId)).requests).toHaveLength(1);
  });

  it('a task stored as JSON inside a string keeps its wording', async () => {
    const task = {
      id: randomUUID(),
      text: 'A clearer scan of page 2',
      dueDate: '2026-12-20',
      source: 'review',
      documentRole: 'passport',
    };
    const long = `{"text": "cut off ${'x'.repeat(900)} the end`;
    const twice = await newCase({ reviewStatus: 'changes_requested' });
    const once = await newCase();
    const unreadable = await newCase();
    const nothing = await newCase();
    await setTask(twice.claimId, JSON.stringify(task));
    await setTask(once.claimId, { ...task, id: randomUUID(), text: 'Normal' });
    await setTask(unreadable.claimId, long);
    await setTask(nothing.claimId, 'null');
    // The pages before the migration read it as well.
    await hide(true);
    try {
      expect((await toDo(twice.who)).tasks).toMatchObject([
        { id: task.id, text: task.text },
      ]);
    } finally {
      await hide(false);
    }
    const read = async (claimId: string) =>
      db
        .select()
        .from(clientRequests)
        .where(eq(clientRequests.claimId, claimId));
    const all = () =>
      Promise.all(
        [twice, once, unreadable, nothing].map((c) => read(c.claimId))
      );
    await backfill();
    const first = await all();
    expect(first).toMatchObject([
      [
        {
          id: task.id,
          text: task.text,
          dueDate: task.dueDate,
          documentRole: 'passport',
          kind: 'correction',
          importNote: null,
        },
      ],
      [{ text: 'Normal', importNote: null }],
      [{ importNote: expect.stringContaining(long) }],
      [],
    ]);
    await backfill();
    expect(await all()).toEqual(first);
  });

  it('the daily job before it leaves the checks alone', async () => {
    const c = await newCase({ reviewStatus: 'pending' });
    const id = randomUUID();
    await setTask(c.claimId, {
      id,
      text: 'A clearer scan',
      source: 'review',
      documentsReceivedAt: '2026-12-12T08:00:00.000Z',
    });
    const fresh = await newCase({ reviewStatus: 'pending' });
    await db.insert(staffTasks).values({
      type: 'correction_review',
      title: 'Check corrected documents',
      claimId: c.claimId,
      sourceType: 'client_request',
      sourceId: id,
      dedupeKey: `correction_review:${id}`,
      dueDate: today,
    });
    const open = async (claimId: string) =>
      (await tasksOf(claimId))
        .filter((t) => t.status === 'open')
        .map((t) => t.type);
    const job = () =>
      StaffTaskSources.missing(['application_review', 'correction_review']);
    const warn = vi.spyOn(logger, 'warn');
    await hide(true);
    try {
      expect(await job()).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('not migrated yet')
      );
      // A change of the claim in these minutes is no reason either.
      for (const claimId of [c.claimId, fresh.claimId])
        await StaffTaskSources.reviewChanged(db, claimId, {
          actorId: null,
          reason: 'test',
        });
      expect(await open(c.claimId)).toEqual(['correction_review']);
      expect(await open(fresh.claimId)).toEqual(['application_review']);
    } finally {
      await hide(false);
      warn.mockRestore();
    }
    await backfill();
    for (const t of await job()) await t.open();
    expect(await open(c.claimId)).toEqual(['correction_review']);
  });

  it('until it has run, the pages show the task and nothing is lost', async () => {
    const c = await newCase({ reviewStatus: 'changes_requested' });
    const id = randomUUID();
    await setTask(c.claimId, {
      id,
      text: 'A clearer scan',
      dueDate: inDays(4),
      button: 'Upload',
      source: 'review',
      documentRole: 'passport',
    });
    const passport = await attach(c.claimId, c.who, 'passport');
    await db.insert(clientTaskDocuments).values({
      claimId: c.claimId,
      customerTaskId: id,
      documentId: passport,
      uploadedBy: ids[c.who],
    });
    await hide(true);
    try {
      const shown = await list(c.claimId);
      expect(shown.requests).toMatchObject([
        { id, text: 'A clearer scan', state: 'open', dueDate: inDays(4) },
      ]);
      expect(shown.versions).toEqual([]);
      expect((await toDo(c.who)).tasks).toMatchObject([
        { id, text: 'A clearer scan', files: ['passport-old.pdf'] },
      ]);
      const page = await ClientUpdatesService.getAdminCase(c.claimId);
      expect(page?.taskDocuments).toHaveLength(1);
      const { corrections } = await ClaimReviewService.getState(c.claimId);
      expect(corrections).toMatchObject([{ taskId: id }]);

      // Nothing is half stored: the client keeps the file and is told.
      const docs = async () =>
        (
          await db
            .select({ id: documents.id })
            .from(documents)
            .where(eq(documents.userId, ids[c.who]))
        ).length;
      const before = await docs();
      for (const r of [
        await upload(c.who, id),
        await send(c.who, 'POST', `/api/account/tasks/${id}/help`, {}),
        await act(id, 'close', { reason: 'x' }),
        await send('case_manager', 'POST', `${BASE}/claims/${c.claimId}`, {
          items: [{ text: 'New' }],
        }),
        await send(
          'case_manager',
          'POST',
          `/api/admin/review/claims/${c.claimId}/request-correction`,
          { message: 'New' }
        ),
      ]) {
        expect(r.status, JSON.stringify(r.body)).toBe(503);
        expect(r.body.error).toMatch(/Nothing was saved/);
      }
      expect(await docs()).toBe(before);
    } finally {
      await hide(false);
    }
    await backfill();
    expect((await upload(c.who, id)).status).toBe(200);
  });
});

describe('two at the same moment', () => {
  it('both corrections come back: the claim is to be checked', async () => {
    const c = await newCase();
    const { taskIds } = await ClaimReviewService.requestCorrection(
      c.claimId,
      ids.case_manager,
      {
        items: [
          { message: 'Passport', documentRole: 'passport' },
          { message: 'Payslip', documentRole: 'payslip' },
        ],
      }
    );
    // Something else holds the claim, so both are under way together.
    let sent: Promise<{ status: number }[]> = Promise.resolve([]);
    await db.transaction(async (tx: any) => {
      await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, c.claimId))
        .for('update');
      sent = Promise.all(taskIds.map((id) => upload(c.who, id)));
      await new Promise((r) => setTimeout(r, 700));
    });
    expect((await sent).map((r) => r.status)).toEqual([200, 200]);
    expect(await reviewOf(c.claimId)).toBe('pending');
  });
});

describe('one e-mail per round of a request', () => {
  const message = { subject: 'Your claim', body: 'Please look' };
  const to = (who: string) =>
    mails.sent.filter((m) => m.to === `request-${who}-${tag}@example.com`)
      .length;

  it('the same ask twice is one request and one e-mail', async () => {
    const c = await newCase();
    const again = () =>
      send('case_manager', 'POST', `${BASE}/claims/${c.claimId}`, {
        items: [{ text: 'Your contract' }],
        message,
      });
    const [a, b] = await Promise.all([again(), again()]);
    expect(b.body.requestIds).toEqual(a.body.requestIds);
    expect([a, b].filter((r) => r.body.emailed)).toHaveLength(1);
    expect([a, b].filter((r) => r.body.emailedBefore)).toHaveLength(1);
    expect((await list(c.claimId)).requests).toHaveLength(1);
    expect(to(c.who)).toBe(1);
    // Something else is a request of its own.
    expect(await ask(c.claimId, [{ text: 'Your payslip' }])).not.toEqual(
      a.body.requestIds
    );
  });

  it('two requests close together both go out, in the same words too', async () => {
    const c = await newCase();
    const [a, b] = await Promise.all([
      ask(c.claimId, [{ text: 'Your contract' }], { message }),
      ask(c.claimId, [{ text: 'Your payslip' }], { message }),
    ]);
    expect(a).not.toEqual(b);
    expect(to(c.who)).toBe(2);
    await ask(c.claimId, [{ text: 'Your passport' }], { message });
    expect(to(c.who)).toBe(3);
  });

  it('asked again twice is one round and one e-mail', async () => {
    const c = await newCase();
    const [id] = await ask(c.claimId, [{ text: 'A file' }]);
    await upload(c.who, id);
    const again = () => act(id, 'reopen', { reason: 'Page 2', message });
    const both = await Promise.all([again(), again()]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(to(c.who)).toBe(1);
    expect((await list(c.claimId)).requests[0].round).toBe(2);
    // The next round has its own.
    await upload(c.who, id);
    expect((await again()).body.emailed).toBe(true);
    expect(to(c.who)).toBe(2);
  });

  it('a correction: the same words once, other words again', async () => {
    const c = await newCase();
    const correct = (text: string) =>
      ClaimReviewService.requestCorrection(c.claimId, ids.case_manager, {
        message: text,
        documentRole: 'passport',
      });
    const [a, b] = await Promise.all([correct('Clearer'), correct('Clearer')]);
    expect(b.taskId).toBe(a.taskId);
    expect([a, b].filter((r) => r.emailedBefore)).toHaveLength(1);
    expect(to(c.who)).toBe(1);
    expect((await list(c.claimId)).requests[0].round).toBe(1);
    expect((await correct('The other side')).emailed).toBe(true);
    expect(to(c.who)).toBe(2);
    // From the card, with the client already.
    expect((await act(a.taskId, 'reopen', { reason: 'x' })).status).toBe(409);
    expect(to(c.who)).toBe(2);
  });

  it('an e-mail that did not go out can be sent by asking again', async () => {
    const c = await newCase();
    const correct = () =>
      ClaimReviewService.requestCorrection(c.claimId, ids.case_manager, {
        message: 'Clearer',
        documentRole: 'passport',
      });
    mails.works = false;
    try {
      expect(await correct()).toMatchObject({ emailed: false });
    } finally {
      mails.works = true;
    }
    expect(to(c.who)).toBe(0);
    expect(await correct()).toMatchObject({ emailed: true });
    expect(to(c.who)).toBe(1);
  });
});

describe('one wrong file', () => {
  const remove = (id: string, documentId: string, who = 'case_manager') =>
    send(who, 'POST', `${BASE}/${id}/files/${documentId}/remove`, {
      reason: 'Somebody else’s letter',
    });

  it('goes out of the round and of the documents, and is kept', async () => {
    const c = await newCase();
    const [id] = await ask(c.claimId, [
      { text: 'All pages', documentRole: 'payslip' },
    ]);
    for (const n of ['a.pdf', 'wrong.pdf', 'b.pdf']) await upload(c.who, id, n);
    const row = async () => (await list(c.claimId)).requests[0];
    const idOf = async (name: string) =>
      (await row()).files.find((f: any) => f.fileName === name).documentId;
    const wrong = await idOf('wrong.pdf');
    expect((await remove(id, wrong, 'caller')).status).toBe(403);
    expect((await remove(id, randomUUID())).status).toBe(404);
    expect((await remove(id, wrong)).status).toBe(200);
    expect((await remove(id, wrong)).status).toBe(404);
    const after = await row();
    expect(after.files.map((f: any) => [f.fileName, f.removed])).toEqual([
      ['a.pdf', false],
      ['wrong.pdf', true],
      ['b.pdf', false],
    ]);
    expect(after.history.at(-1)).toMatchObject({
      action: 'file_removed',
      text: 'Somebody else’s letter',
      details: { fileName: 'wrong.pdf' },
    });
    expect((await toDo(c.who)).tasks[0].files).toEqual(['a.pdf', 'b.pdf']);

    // Not put in place with the others; after that it can go from there too.
    await act(id, 'accept', { makeCurrent: true });
    expect(await currentOf(c.claimId, 'payslip')).toEqual(['a.pdf', 'b.pdf']);
    expect((await remove(id, await idOf('b.pdf'))).status).toBe(200);
    expect(await currentOf(c.claimId, 'payslip')).toEqual(['a.pdf']);
    expect((await list(c.claimId)).versions).toMatchObject([
      { fileName: 'b.pdf', reason: 'Somebody else’s letter' },
    ]);
    const last = await remove(id, await idOf('a.pdf'));
    expect([last.status, last.body.code]).toEqual([409, 'only_file']);
  });

  it('not from the documents of a case the firm has sent', async () => {
    const c = await newCase();
    const [id] = await ask(c.claimId, [
      { text: 'All pages', documentRole: 'payslip' },
    ]);
    await upload(c.who, id, 'a.pdf');
    await upload(c.who, id, 'b.pdf');
    await act(id, 'accept', { makeCurrent: true });
    await db
      .update(claimsTable)
      .set({ lawFirmSubmittedAt: new Date() })
      .where(eq(claimsTable.id, c.claimId));
    const { files } = (await list(c.claimId)).requests[0];
    expect((await remove(id, files[1].documentId)).body.code).toBe('filed');
    expect(await currentOf(c.claimId, 'payslip')).toEqual(['a.pdf', 'b.pdf']);
  });
});

it('a correction settled on the card is in the history of the claim', async () => {
  const c = await newCase();
  const { taskIds } = await ClaimReviewService.requestCorrection(
    c.claimId,
    ids.case_manager,
    {
      items: [
        { message: 'Passport', documentRole: 'passport' },
        { message: 'Payslip', documentRole: 'payslip' },
      ],
    }
  );
  await upload(c.who, taskIds[0]);
  await act(taskIds[0], 'accept', { note: 'Readable' });
  await act(taskIds[1], 'close', { reason: 'Not needed' });
  const rows: { metadata: any }[] = await db
    .select({ metadata: claimWorkflowStates.metadata })
    .from(claimWorkflowStates)
    .where(eq(claimWorkflowStates.claimId, c.claimId));
  const line = (action: string) =>
    rows.map((r) => r.metadata).find((m) => m?.action === action);
  expect(line('review_correction_accepted')).toMatchObject({
    taskId: taskIds[0],
    note: 'Readable',
  });
  expect(line('review_correction_closed')).toMatchObject({
    taskId: taskIds[1],
    note: 'Not needed',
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
