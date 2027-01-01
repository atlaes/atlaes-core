/**
 * Documents forwarded to the pension office (migration 0117, handover v1.2
 * ch. 05) against PostgreSQL: one record, one event and one draft per
 * dispatch, with its proof, and nothing else touched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { readFileSync } from 'fs';
import { join } from 'path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
} from '../drizzle/schema/client-requests';
import {
  clientContactLog,
  clientTaskDocuments,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import {
  documentDispatches,
  documentDispatchItems,
} from '../drizzle/schema/document-dispatches';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { claimCase } from '../services/client-updates/case-columns';
import { formatLongDate } from '../services/client-updates/schedule';
import {
  acceptRequest,
  closeRequest,
  openRequest,
  returnRequest,
} from '../services/client-requests';
import { ClientUpdatesService } from '../services/client-updates';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { E2eCleanupService } from '../services/e2e-cleanup';
import { listOwnDocuments } from '../services/own-documents';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { users } from '../drizzle/schema/shared';
import { letterWorld } from '../test/letters';
import { sendDraft } from '../test/send-draft';
import clientUpdatesAdmin from './client-updates-admin';
import routes from './document-dispatches-admin';

const today = todayBerlin();
const w = letterWorld();
const app = new Hono();
app.route('/api/admin/document-dispatches', routes);
app.route('/api/admin/client-updates', clientUpdatesAdmin);

type Who = 'manager' | 'case_manager' | 'caller' | 'client' | 'firm';
async function call(who: Who, method: string, path: string, body?: unknown) {
  const form = body instanceof FormData;
  const [user] = await db.select().from(users).where(eq(users.id, w.ids[who]));
  const token = AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role: user.role,
    mfa: Math.floor(Date.now() / 1000),
  }).accessToken;
  const res = await app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'x-forwarded-for': '203.0.113.77',
      ...(form ? {} : { 'Content-Type': 'application/json' }),
    },
    body: form ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const base = (claimId: string) => `/document-dispatches/claims/${claimId}`;
const get = async (claimId: string) =>
  (await call('case_manager', 'GET', base(claimId))).body;

async function add(claimId: string, purpose: 'proof' | 'sent', file?: File) {
  const form = new FormData();
  form.append('file', file ?? w.pdf(null));
  form.append('purpose', purpose);
  return call('case_manager', 'POST', `${base(claimId)}/files`, form);
}
const proofFor = async (claimId: string) =>
  (await add(claimId, 'proof')).body.documentId as string;

const filed = () =>
  w.newCase({ lawFirmSubmittedAt: new Date() }).then(async (c) => {
    await db
      .update(claimCase)
      .set({
        pensionOffice: 'DRV Nord',
        submissionDate: addDaysIso(today, -30),
        nextClientUpdateDue: addDaysIso(today, 9),
      })
      .where(eq(claimCase.id, c.id));
    return c;
  });
type Case = Awaited<ReturnType<typeof filed>>;

const ask = (claimId: string, over: object = {}) =>
  db.transaction(
    async (tx: any) =>
      (
        await openRequest(
          tx,
          { claimId, kind: 'drv_request', text: 'Birth certificates', ...over },
          { actorId: w.ids.case_manager }
        )
      ).request.id as string
  );
const upload = (c: Case, requestId: string) =>
  ClientUpdatesService.uploadTaskDocument(c.userId, requestId, w.pdf(null));

const itemsOf = (page: any, requestId?: string) =>
  page.candidates
    .filter((x: any) => !requestId || x.requestId === requestId)
    .map((x: any) => ({
      source: x.source,
      id: x.id,
      // Without a title staff have to name it.
      label: x.label || 'birth certificate',
    }));
const input = (over: object = {}) => ({
  key: randomUUID(),
  forwardedOn: today,
  channel: 'portal',
  pensionOffice: 'DRV Nord',
  submittedBy: w.ids.case_manager,
  ...over,
});
const mark = (claimId: string, body: object, who: Who = 'case_manager') =>
  call(who, 'POST', base(claimId), body);

const rows = (table: any, claimId: string): Promise<any[]> =>
  db.select().from(table).where(eq(table.claimId, claimId));
const forwardings = async (claimId: string) =>
  (await rows(clientContactLog, claimId)).filter(
    (c) => c.type === 'documents_forwarded'
  );
const drafts = async (claimId: string) =>
  (await rows(clientUpdateTasks, claimId)).filter(
    (t) => t.templateKey === 'E3'
  );
const requestRow = (id: string) =>
  w.one(clientRequests, eq(clientRequests.id, id));
const nothingSaved = async (claimId: string) => {
  expect(await rows(documentDispatches, claimId)).toHaveLength(0);
  expect(await forwardings(claimId)).toHaveLength(0);
  expect(await drafts(claimId)).toHaveLength(0);
};

beforeAll(w.start);
afterAll(w.stop);

describe('Mark as forwarded', () => {
  it.each(['portal', 'post'] as const)(
    'six documents by %s: one record, one event, one draft, the rest open',
    async (channel) => {
      const c = await filed();
      const births = await ask(c.id, { title: 'birth certificate' });
      for (let i = 0; i < 3; i++) await upload(c, births);
      const deregistration = await ask(c.id, {
        text: 'Proof of deregistration',
        dueDate: addDaysIso(today, 14),
        officeDeadline: addDaysIso(today, 21),
      });
      const forms = [];
      for (const label of ['V0800 form', 'V0805 form', 'V0805 form']) {
        const { body } = await add(c.id, 'sent');
        forms.push({ source: 'upload', id: body.documentId, label });
      }
      const before = await requestRow(deregistration);
      const page = await get(c.id);
      const body = input({
        channel,
        items: [...forms, ...itemsOf(page, births)],
        proofIds: [await proofFor(c.id)],
        officeReference: 'S8003-1',
      });

      // Failed first (no proof), then a retry, then the same call again.
      expect((await mark(c.id, { ...body, proofIds: [] })).status).toBe(400);
      await nothingSaved(c.id);
      const first = await mark(c.id, body);
      expect(first).toMatchObject({ status: 200, body: { repeated: false } });
      const again = await Promise.all([mark(c.id, body), mark(c.id, body)]);
      for (const r of again)
        expect(r).toMatchObject({
          status: 200,
          body: { repeated: true, dispatchId: first.body.dispatchId },
        });

      const [record, ...others] = await rows(documentDispatches, c.id);
      expect(others).toEqual([]);
      const items = await db
        .select()
        .from(documentDispatchItems)
        .where(eq(documentDispatchItems.dispatchId, record.id));
      expect(items).toHaveLength(6);
      const [event, ...moreEvents] = await forwardings(c.id);
      expect(moreEvents).toEqual([]);
      expect(event).toMatchObject({
        contactDate: today,
        channel: channel === 'portal' ? 'portal' : 'written',
      });
      const [draft, ...moreDrafts] = await drafts(c.id);
      expect(moreDrafts).toEqual([]);
      expect(draft).toMatchObject({
        status: 'open',
        sentAt: null,
        contactLogId: event.id,
        unresolvedPlaceholders: [],
      });
      expect(draft.draftBody).toContain(
        'V0800 form, V0805 form (2 files) and birth certificate (3 files)'
      );
      expect(draft.draftBody).toContain(formatLongDate(addDaysIso(today, 9)));

      expect((await requestRow(births)).state).toBe('accepted');
      expect(await requestRow(deregistration)).toEqual(before);
      const after = await get(c.id);
      expect(after.dispatches[0]).toMatchObject({
        officeReference: 'S8003-1',
        draftStatus: 'open',
        proofs: [{}],
      });
      expect(after.candidates.every((x: any) => x.sentOn.includes(today))).toBe(
        true
      );
    }
  );

  it('two staff at once with one receipt make one record', async () => {
    const c = await filed();
    const r = await ask(c.id);
    await upload(c, r);
    const items = itemsOf(await get(c.id), r);
    const proofIds = [await proofFor(c.id)];
    const results = await Promise.all([
      mark(c.id, input({ items, proofIds })),
      mark(c.id, input({ items, proofIds }), 'manager'),
    ]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await forwardings(c.id)).toHaveLength(1);
    expect(await drafts(c.id)).toHaveLength(1);
  });

  it('prepares no update while the client’s withdrawal is undecided', async () => {
    const c = await filed();
    const r = await ask(c.id);
    await upload(c, r);
    const items = itemsOf(await get(c.id), r);
    const proofIds = [await proofFor(c.id)];
    await db.insert(contractWithdrawals).values({
      claimId: c.id,
      userId: c.userId,
      policyVersion: 'test',
      declarationText: 'I withdraw from the contract.',
    });
    const body = input({ items, proofIds });
    const { status } = await mark(c.id, body, 'manager');
    expect(status).toBe(200);
    expect(await forwardings(c.id)).toHaveLength(1);
    expect(await drafts(c.id)).toEqual([]);

    // Not effective: its e-mail is prepared then, once.
    await ContractWithdrawalService.markNotEffective(
      c.id,
      { id: w.ids.manager },
      'Outside the 14 days'
    );
    const made = (await drafts(c.id)).filter((t) => t.templateKey === 'E3');
    expect(made).toHaveLength(1);
    const [dispatch] = await db
      .select()
      .from(documentDispatches)
      .where(eq(documentDispatches.claimId, c.id));
    expect(dispatch.draftTaskId).toBe(made[0].id);
  });

  it('dates only what was sent, and keeps the request with staff', async () => {
    const c = await filed();
    const r = await ask(c.id);
    await upload(c, r);
    await upload(c, r);
    const [sent, left] = itemsOf(await get(c.id), r);
    await mark(
      c.id,
      input({ items: [sent], proofIds: [await proofFor(c.id)] })
    );
    expect((await requestRow(r)).state).toBe('received');
    const files = await db
      .select()
      .from(clientTaskDocuments)
      .where(inArray(clientTaskDocuments.id, [sent.id, left.id]));
    expect(files.find((f: any) => f.id === sent.id).reviewedAt).not.toBeNull();
    expect(files.find((f: any) => f.id === left.id).reviewedAt).toBeNull();
    const page = await get(c.id);
    const on = (id: string) =>
      page.candidates.find((x: any) => x.id === id).sentOn;
    expect(on(sent.id)).toEqual([today]);
    expect(on(left.id)).toEqual([]);

    // A later, separate dispatch of the rest has its own record.
    await mark(
      c.id,
      input({ items: [left], proofIds: [await proofFor(c.id)] })
    );
    expect(await rows(documentDispatches, c.id)).toHaveLength(2);
    expect(await drafts(c.id)).toHaveLength(2);
    expect((await requestRow(r)).state).toBe('accepted');
    const history = await db
      .select()
      .from(clientRequestEvents)
      .where(
        and(
          eq(clientRequestEvents.requestId, r),
          eq(clientRequestEvents.action, 'forwarded')
        )
      );
    expect(history).toHaveLength(2);
  });

  it('keeps a written answer word for word; unsent it stays to check', async () => {
    const c = await filed();
    const r = await ask(c.id, { accepts: 'both' });
    await upload(c, r);
    await db.transaction((tx: any) =>
      returnRequest(
        tx,
        r,
        { actorId: c.userId, byClient: true },
        { answer: 'I worked in Kiel.' }
      )
    );
    const items = itemsOf(await get(c.id), r);
    const file = items.find((i: any) => i.source === 'client_file');
    const answer = items.find((i: any) => i.source === 'answer');
    await mark(
      c.id,
      input({ items: [file], proofIds: [await proofFor(c.id)] })
    );
    expect((await requestRow(r)).state).toBe('received');
    await mark(
      c.id,
      input({ items: [answer], proofIds: [await proofFor(c.id)] })
    );
    expect((await requestRow(r)).state).toBe('accepted');
    const { dispatches } = await get(c.id);
    expect(dispatches.flatMap((d: any) => d.items)).toContainEqual(
      expect.objectContaining({ answer: 'I worked in Kiel.' })
    );
  });

  it('asks before the same document is recorded a second time', async () => {
    const c = await filed();
    const r = await ask(c.id);
    await upload(c, r);
    const items = itemsOf(await get(c.id), r);
    await mark(c.id, input({ items, proofIds: [await proofFor(c.id)] }));
    const second = input({ items, proofIds: [await proofFor(c.id)] });
    expect(await mark(c.id, second)).toMatchObject({
      status: 409,
      body: { code: 'sent_before' },
    });
    expect(await rows(documentDispatches, c.id)).toHaveLength(1);
    expect((await mark(c.id, { ...second, sentAgain: true })).status).toBe(200);
  });

  it('refuses what cannot be true, and saves nothing', async () => {
    const c = await filed();
    const other = await filed();
    const r = await ask(c.id);
    await upload(c, r);
    const items = itemsOf(await get(c.id), r);
    const theirs = await ask(other.id);
    await upload(other, theirs);
    const proofIds = [await proofFor(c.id)];
    const bad: [string, object][] = [
      ['a day ahead', { forwardedOn: addDaysIso(today, 1) }],
      ['before the client sent it', { forwardedOn: addDaysIso(today, -1) }],
      ['an old year', { forwardedOn: '2019-01-02' }],
      ['a half-typed year', { forwardedOn: '0026-01-05' }],
      ['the year zero', { forwardedOn: '0000-01-01' }],
      ['the year 9999', { forwardedOn: '9999-12-31' }],
      ['a code of the year zero', { accessCodeExpiresOn: '0000-01-01' }],
      ['no document', { items: [] }],
      ['twice the same', { items: [...items, ...items] }],
      ['a file of another claim', { items: itemsOf(await get(other.id)) }],
      ['a proof of another claim', { proofIds: [await proofFor(other.id)] }],
      ['the e-mail channel', { channel: 'email' }],
      ['a caller as sender', { submittedBy: w.ids.caller }],
      ['the client as sender', { submittedBy: c.userId }],
      ['no office', { pensionOffice: ' ' }],
      ['a placeholder', { items: [{ ...items[0], label: '[document]' }] }],
      ['a changed next step', { officeActionId: 'gone' }],
    ];
    for (const [what, over] of bad) {
      const res = await mark(c.id, input({ items, proofIds, ...over }));
      expect([400, 409], `${what}: ${res.body.error}`).toContain(res.status);
    }
    await nothingSaved(c.id);
    expect((await requestRow(r)).state).toBe('received');
  });

  it('settles the open response only when staff say so', async () => {
    const c = await filed();
    const action = {
      id: randomUUID(),
      type: 'send_response' as const,
      label: 'Send the requested information to the pension office',
      dueDate: addDaysIso(today, 5),
      owner: 'Team',
      status: 'open' as const,
    };
    await db
      .update(claimCase)
      .set({ nextOfficeAction: action })
      .where(eq(claimCase.id, c.id));
    const now = async () =>
      (await w.one(claimCase, eq(claimCase.id, c.id))) as any;
    const send = async (over: object) => {
      const { body } = await add(c.id, 'sent');
      return mark(
        c.id,
        input({
          items: [
            { source: 'upload', id: body.documentId, label: 'passport copy' },
          ],
          proofIds: [await proofFor(c.id)],
          ...over,
        })
      );
    };
    expect((await send({})).status).toBe(200);
    expect((await now()).nextOfficeAction).toEqual(action);
    // From the file: nobody is thanked for sending it.
    expect((await drafts(c.id))[0].draftBody).not.toContain('Thank you');
    expect((await get(c.id)).officeAction.id).toBe(action.id);
    expect((await send({ officeActionId: action.id })).status).toBe(200);
    expect((await now()).nextOfficeAction.status).toBe('done');
    expect((await now()).nextClientUpdateDue).toBe(addDaysIso(today, 9));
  });

  it('promises no update date that has passed', async () => {
    const c = await filed();
    const passed = addDaysIso(today, -3);
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: passed })
      .where(eq(claimCase.id, c.id));
    const { body } = await add(c.id, 'sent');
    await mark(
      c.id,
      input({
        items: [{ source: 'upload', id: body.documentId, label: 'letter' }],
        proofIds: [await proofFor(c.id)],
      })
    );
    const [draft] = await drafts(c.id);
    expect(draft.draftBody).toContain('Your next update from me is due by');
    expect(draft.draftBody).not.toContain(formatLongDate(passed));
  });

  it('is sent by a person, and the account shows the same date', async () => {
    const c = await filed();
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: null })
      .where(eq(claimCase.id, c.id));
    const r = await ask(c.id);
    await upload(c, r);
    await mark(
      c.id,
      input({
        items: itemsOf(await get(c.id), r),
        proofIds: [await proofFor(c.id)],
      })
    );
    const [draft] = await drafts(c.id);
    const seen = await ClientUpdatesService.getAccountCase(c.userId);
    expect(seen!.nextUpdate.date).toBeNull();
    const actor = { id: w.ids.case_manager, email: 'cm@example.com' };
    expect(await sendDraft(draft.id, actor)).toMatchObject({ sent: true });
    const shown = (await ClientUpdatesService.getAccountCase(c.userId))!
      .nextUpdate.date;
    expect(shown).not.toBeNull();
    expect(draft.draftBody).toContain(formatLongDate(shown!));
  });
});

describe('the day it was sent', () => {
  const send = async (c: Case, over: object) => {
    const { body } = await add(c.id, 'sent');
    return mark(
      c.id,
      input({
        items: [{ source: 'upload', id: body.documentId, label: 'form' }],
        proofIds: [await proofFor(c.id)],
        ...over,
      })
    );
  };

  it('is not before the application, nor in the future', async () => {
    const c = await filed();
    for (const forwardedOn of [
      '2019-01-02',
      addDaysIso(today, -31),
      addDaysIso(today, 1),
    ]) {
      const res = await send(c, { forwardedOn });
      expect(res.status, forwardedOn).toBe(400);
      expect(res.body.error).toMatch(/before the application|in the future/);
    }
    await nothingSaved(c.id);
    expect((await get(c.id)).firstDay).toBe(addDaysIso(today, -30));
    const first = await send(c, { forwardedOn: addDaysIso(today, -30) });
    expect(first.status).toBe(200);
    expect((await send(c, { forwardedOn: today })).status).toBe(200);
  });

  it('is not before the letter it answers; the letter is of this claim', async () => {
    const c = await filed();
    const other = await filed();
    const letter = async (of: Case) => {
      const l = await w.clientLetter(of, of.letter);
      const receivedDate = addDaysIso(today, -5);
      await db
        .update(lawFirmLetters)
        .set({ claimId: of.id, receivedDate })
        .where(eq(lawFirmLetters.id, l.id));
      return l.id as string;
    };
    const letterId = await letter(c);
    expect((await get(c.id)).letters).toMatchObject([
      { id: letterId, receivedOn: addDaysIso(today, -5) },
    ]);
    const early = { letterId, forwardedOn: addDaysIso(today, -6) };
    const refused = await send(c, early);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('The letter arrived on');
    expect((await send(c, { letterId: await letter(other) })).status).toBe(400);
    await nothingSaved(c.id);
    const onTheDay = { letterId, forwardedOn: addDaysIso(today, -5) };
    expect((await send(c, onTheDay)).status).toBe(200);
  });
});

it('the name of a file never reaches the client', async () => {
  const c = await filed();
  const r = await ask(c.id, { title: null });
  await upload(c, r);
  const page = await get(c.id);
  const items = itemsOf(page, r);
  expect(page.candidates[0].label).toBe('');
  const proofIds = [await proofFor(c.id)];
  const { fileName } = page.candidates[0];
  for (const label of [fileName, '']) {
    const named = [{ ...items[0], label }];
    const res = await mark(c.id, input({ items: named, proofIds }));
    expect(res.status, label).toBe(400);
  }
  await nothingSaved(c.id);
  expect((await mark(c.id, input({ items, proofIds }))).status).toBe(200);
  const [draft] = await drafts(c.id);
  expect(draft.draftBody).toContain('Thank you for sending birth certificate.');
  expect(draft.draftBody).not.toContain(fileName.replace('.pdf', ''));
});

describe('recorded in error', () => {
  const takeBack = async (c: Case, dispatchId: string) =>
    (
      await call(
        'case_manager',
        'POST',
        `${base(c.id)}/${dispatchId}/take-back`,
        { reason: 'Never sent' }
      )
    ).body;
  const action = () => ({
    id: randomUUID(),
    type: 'send_response' as const,
    label: 'Send the requested information to the pension office',
    dueDate: addDaysIso(today, 5),
    owner: 'Team',
    status: 'rescheduled' as const,
    reason: 'More time from the office',
  });
  const setAction = (c: Case, nextOfficeAction: any) =>
    db
      .update(claimCase)
      .set({ nextOfficeAction })
      .where(eq(claimCase.id, c.id));
  const actionNow = async (c: Case) =>
    ((await w.one(claimCase, eq(claimCase.id, c.id))) as any).nextOfficeAction;
  const checkTask = (r: string) => w.taskOf(`correction_review:${r}`);

  it('opens the request, its task and the step again, as they were', async () => {
    const c = await filed();
    const step = action();
    await setAction(c, step);
    const r = await ask(c.id, { officeDeadline: addDaysIso(today, 20) });
    await upload(c, r);
    const moved = addDaysIso(today, 11);
    await db
      .update(staffTasks)
      .set({ dueDate: moved, ownerId: w.ids.manager })
      .where(eq(staffTasks.id, (await checkTask(r)).id));
    const before = await requestRow(r);
    const items = itemsOf(await get(c.id), r);
    const { body } = await mark(
      c.id,
      input({
        items,
        proofIds: [await proofFor(c.id)],
        officeActionId: step.id,
      })
    );
    expect((await requestRow(r)).state).toBe('accepted');
    expect((await checkTask(r)).status).toBe('done');
    expect((await actionNow(c)).status).toBe('done');
    // Shown on the record: the reply deadline it met.
    expect((await get(c.id)).dispatches[0].replyDue).toBe(step.dueDate);

    expect((await takeBack(c, body.dispatchId)).reopened).toEqual({
      requests: 1,
      officeStep: 'reopened',
    });
    expect({ ...(await requestRow(r)), updatedAt: null }).toEqual({
      ...before,
      updatedAt: null,
    });
    expect(await checkTask(r)).toMatchObject({
      status: 'open',
      dueDate: moved,
      ownerId: w.ids.manager,
    });
    expect(await actionNow(c)).toMatchObject(step);
    const [file] = await db
      .select()
      .from(clientTaskDocuments)
      .where(eq(clientTaskDocuments.id, items[0].id));
    expect(file.reviewedAt).toBeNull();
    // The right record settles it once more.
    await mark(c.id, input({ items, proofIds: [await proofFor(c.id)] }));
    expect((await requestRow(r)).state).toBe('accepted');
  });

  it('leaves alone what stands without the record', async () => {
    const c = await filed();
    const step = action();
    await setAction(c, step);
    const r = await ask(c.id);
    await upload(c, r);
    const checked = await ask(c.id);
    await upload(c, checked);
    await db.transaction((tx: any) =>
      acceptRequest(tx, checked, { actorId: w.ids.manager }, 'Fine')
    );
    const items = itemsOf(await get(c.id));
    const send = async (over: object = {}) =>
      (
        await mark(
          c.id,
          input({ items, proofIds: [await proofFor(c.id)], ...over })
        )
      ).body.dispatchId as string;
    const first = await send({ officeActionId: step.id });
    const second = await send({ sentAgain: true });
    // Planned since: not replaced by the old step.
    const next = { ...action(), type: 'follow_up' as const };
    await setAction(c, next);
    expect((await takeBack(c, first)).reopened).toEqual({
      requests: 0,
      officeStep: 'covered',
    });
    expect((await actionNow(c)).id).toBe(next.id);
    // The second record still shows that it was sent.
    expect((await requestRow(r)).state).toBe('accepted');
    expect((await takeBack(c, second)).reopened).toEqual({
      requests: 1,
      officeStep: 'changed',
    });
    expect((await actionNow(c)).id).toBe(next.id);
    expect((await requestRow(r)).state).toBe('received');
    // Accepted by a person before.
    expect((await requestRow(checked)).state).toBe('accepted');
  });

  describe('the step, when the right record is entered', () => {
    const setUp = async () => {
      const c = await filed();
      const step = action();
      await setAction(c, step);
      const r = await ask(c.id);
      await upload(c, r);
      await upload(c, r);
      const items = itemsOf(await get(c.id));
      const send = async (over: object = {}) =>
        (
          await mark(
            c.id,
            input({ items, proofIds: [await proofFor(c.id)], ...over })
          )
        ).body.dispatchId as string;
      const wrong = await send({ officeActionId: step.id });
      return { c, step, items, send, wrong };
    };

    it('before the wrong one is taken back: stays done', async () => {
      const { c, step, send, wrong } = await setUp();
      const right = await send({ sentAgain: true });
      expect((await takeBack(c, wrong)).reopened).toEqual({
        requests: 0,
        officeStep: 'covered',
      });
      expect(await actionNow(c)).toMatchObject({ id: step.id, status: 'done' });
      // Wrong as well: now nothing shows that the reply was sent.
      expect((await takeBack(c, right)).reopened).toEqual({
        requests: 1,
        officeStep: 'reopened',
      });
      expect(await actionNow(c)).toMatchObject(step);
    });

    it('after the wrong one is taken back: opens, then done', async () => {
      const { c, step, send, wrong } = await setUp();
      expect((await takeBack(c, wrong)).reopened).toEqual({
        requests: 1,
        officeStep: 'reopened',
      });
      expect(await actionNow(c)).toMatchObject(step);
      await send({ officeActionId: step.id });
      expect((await actionNow(c)).status).toBe('done');
    });

    it('with only a part of the documents: opens', async () => {
      const { c, step, items, send, wrong } = await setUp();
      await send({ items: [items[0]], sentAgain: true });
      expect((await takeBack(c, wrong)).reopened.officeStep).toBe('reopened');
      expect(await actionNow(c)).toMatchObject(step);
    });
  });
});

describe('the record is the only way', () => {
  it('no contact entry without a proof, and its entry stays with it', async () => {
    const c = await filed();
    const contact = {
      contactDate: today,
      channel: 'written',
      type: 'documents_forwarded',
      outcome: 'Sent on',
      updateWarranted: true,
    };
    const path = `/client-updates/claims/${c.id}/contacts`;
    expect((await call('manager', 'POST', path, contact)).status).toBe(400);
    await nothingSaved(c.id);

    const { body } = await add(c.id, 'sent');
    await mark(
      c.id,
      input({
        items: [{ source: 'upload', id: body.documentId, label: 'letter' }],
        proofIds: [await proofFor(c.id)],
      })
    );
    const [event] = await forwardings(c.id);
    const entry = `/client-updates/contacts/${event.id}`;
    for (const [method, data] of [
      ['PATCH', { outcome: 'x' }],
      ['DELETE', undefined],
    ] as const)
      expect((await call('manager', method, entry, data)).status).toBe(400);
    expect(await forwardings(c.id)).toEqual([event]);
  });

  it('a record taken back frees its files and drops the unsent draft', async () => {
    const c = await filed();
    const r = await ask(c.id);
    await upload(c, r);
    const items = itemsOf(await get(c.id), r);
    const receipt = w.pdf(null);
    const proof = (await add(c.id, 'proof', receipt)).body.documentId;
    const { body } = await mark(c.id, input({ items, proofIds: [proof] }));
    // The same receipt: that dispatch is recorded.
    expect((await add(c.id, 'proof', receipt)).status).toBe(409);
    const path = `${base(c.id)}/${body.dispatchId}/take-back`;
    expect((await call('case_manager', 'POST', path, {})).status).toBe(400);
    expect(
      await call('case_manager', 'POST', path, { reason: 'Wrong case' })
    ).toMatchObject({ status: 200, body: { clientWasTold: false } });
    expect(
      (await call('case_manager', 'POST', path, { reason: 'x' })).status
    ).toBe(409);
    expect((await drafts(c.id))[0].status).toBe('cancelled');
    expect((await forwardings(c.id))[0].uncertain).toBe(true);
    const anew = (await add(c.id, 'proof', receipt)).body.documentId;
    expect((await mark(c.id, input({ items, proofIds: [anew] }))).status).toBe(
      200
    );
  });

  it('keeps the expiry of the access code apart from every deadline', async () => {
    const c = await filed();
    const step = {
      id: randomUUID(),
      type: 'send_response' as const,
      label: 'Send the requested information',
      dueDate: addDaysIso(today, 5),
      owner: 'Team',
      status: 'open' as const,
    };
    await db
      .update(claimCase)
      .set({ nextOfficeAction: step } as any)
      .where(eq(claimCase.id, c.id));
    const open = await ask(c.id, {
      title: 'proof of deregistration',
      dueDate: addDaysIso(today, 14),
      officeDeadline: addDaysIso(today, 21),
    });
    await upload(c, open);
    const sent = await add(c.id, 'sent');
    // Everything that carries a deadline, a task or a text for the client.
    const rest = async () => ({
      claim: await w.one(claimCase, eq(claimCase.id, c.id)),
      request: await requestRow(open),
      tasks: await rows(staffTasks, c.id),
      mails: await rows(clientUpdateTasks, c.id),
      contacts: await rows(clientContactLog, c.id),
    });
    const before = await rest();
    expect(before.tasks.length).toBeGreaterThan(0);

    // Expired before the documents went out: recorded all the same.
    const expired = addDaysIso(today, -3);
    const body = input({
      items: [{ source: 'upload', id: sent.body.documentId, label: 'form' }],
      proofIds: [await proofFor(c.id)],
      accessCodeExpiresOn: 'soon',
    });
    expect((await mark(c.id, body)).status).toBe(400);
    const { status, body: saved } = await mark(c.id, {
      ...body,
      accessCodeExpiresOn: expired,
    });
    expect(status).toBe(200);
    expect((await get(c.id)).dispatches[0]).toMatchObject({
      accessCodeExpiresOn: expired,
      replyDue: null,
    });
    const recorded = await rest();
    expect(recorded.tasks).toEqual(before.tasks);
    expect(recorded.request).toEqual(before.request);
    expect((recorded.claim as any).nextOfficeAction).toEqual(step);

    const path = `${base(c.id)}/${saved.dispatchId}/access-code`;
    const put = (expiresOn: unknown, who: Who = 'case_manager') =>
      call(who, 'PUT', path, { expiresOn });
    const later = addDaysIso(today, 83);
    expect((await put(later)).status).toBe(200);
    expect((await get(c.id)).dispatches[0].accessCodeExpiresOn).toBe(later);
    expect(await rest()).toEqual(recorded);
    for (const day of [expired, later]) {
      const text = JSON.stringify(recorded);
      expect(text).not.toContain(day);
      expect(text).not.toContain(formatLongDate(day));
    }

    for (const who of ['caller', 'client', 'firm'] as const)
      expect((await put(null, who)).status, who).toBe(403);
    const ahead = Number(today.slice(0, 4)) + 10;
    for (const year of ['0000', '0026', '2019', `${ahead + 1}`, '9999']) {
      const res = await put(`${year}-06-01`);
      expect(res.status, year).toBe(400);
      expect(res.body.error).toContain(`from 2020 to ${ahead}`);
    }
    for (const day of ['2020-01-01', `${ahead}-12-31`, later])
      expect((await put(day)).status, day).toBe(200);
    for (const bad of ['2027-02-30', '', undefined])
      expect((await put(bad)).status, String(bad)).toBe(400);
    const other = await filed();
    const wrong = `${base(other.id)}/${saved.dispatchId}/access-code`;
    expect(
      (await call('manager', 'PUT', wrong, { expiresOn: null })).status
    ).toBe(404);
    expect((await get(c.id)).dispatches[0].accessCodeExpiresOn).toBe(later);
    expect((await put(null, 'manager')).status).toBe(200);
    expect((await get(c.id)).dispatches[0].accessCodeExpiresOn).toBeNull();
  });

  it('is closed to callers, clients and the firm, and to other claims', async () => {
    const c = await filed();
    const other = await filed();
    const proof = await proofFor(c.id);
    for (const who of ['caller', 'client', 'firm'] as const) {
      expect((await call(who, 'GET', base(c.id))).status, who).toBe(403);
      expect((await mark(c.id, input(), who)).status, who).toBe(403);
    }
    const file = (claimId: string) =>
      call('case_manager', 'GET', `${base(claimId)}/files/${proof}`);
    expect((await file(c.id)).status).toBe(200);
    expect((await file(other.id)).status).toBe(404);
    // The client does not find staff files in their own list.
    expect(await listOwnDocuments(c.userId)).toEqual([]);
  });

  it('a closed case is read only for a case manager; bAV has none', async () => {
    const c = await filed();
    const proof = await proofFor(c.id);
    const { body } = await add(c.id, 'sent');
    const data = input({
      items: [{ source: 'upload', id: body.documentId, label: 'letter' }],
      proofIds: [proof],
    });
    await db
      .update(claimsTable)
      .set({ status: 'completed' })
      .where(eq(claimsTable.id, c.id));
    expect((await mark(c.id, data)).status).toBe(403);
    expect((await call('case_manager', 'GET', base(c.id))).status).toBe(200);
    expect((await mark(c.id, data, 'manager')).status).toBe(200);
    // No next update follows, so none is promised.
    expect((await drafts(c.id))[0].draftBody).not.toContain('next update');

    const bav = await w.newCase({ caseType: 'bav_cashout' } as object);
    expect((await get(bav.id)).applicable).toBe(false);
    expect((await mark(bav.id, data)).status).toBe(409);
  });

  it('the clean-up of test accounts takes the records', async () => {
    const c = await filed();
    const r = await ask(c.id);
    await upload(c, r);
    await mark(
      c.id,
      input({
        items: itemsOf(await get(c.id), r),
        proofIds: [await proofFor(c.id)],
      })
    );
    const email = `forward-clean-${w.tag}@e2e.test`;
    await db.update(users).set({ email }).where(eq(users.id, c.userId));
    await E2eCleanupService.cleanup({ emails: [email] });
    expect(await rows(documentDispatches, c.id)).toHaveLength(0);
  });
});

it('a request that is closed is not opened by forwarding its file', async () => {
  const c = await filed();
  const r = await ask(c.id);
  await upload(c, r);
  await db.transaction((tx: any) =>
    closeRequest(tx, r, { actorId: w.ids.case_manager }, 'Not needed')
  );
  await mark(
    c.id,
    input({
      items: itemsOf(await get(c.id), r),
      proofIds: [await proofFor(c.id)],
    })
  );
  expect((await requestRow(r)).state).toBe('closed');
});

it('the migration can run a second time', async () => {
  const file = readFileSync(
    join(__dirname, '../drizzle/migrations/0117_document_dispatches.sql'),
    'utf8'
  );
  const before = await db.select().from(documentDispatches);
  for (const statement of file.split('--> statement-breakpoint'))
    await db.execute(sql.raw(statement));
  expect(await db.select().from(documentDispatches)).toHaveLength(
    before.length
  );
});
