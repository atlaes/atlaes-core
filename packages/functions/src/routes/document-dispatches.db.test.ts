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
import { claimsTable } from '../drizzle/schema/claims';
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
import { claimCase } from '../services/client-updates/case-columns';
import { formatLongDate } from '../services/client-updates/schedule';
import {
  closeRequest,
  openRequest,
  returnRequest,
} from '../services/client-requests';
import { ClientUpdatesService } from '../services/client-updates';
import { E2eCleanupService } from '../services/e2e-cleanup';
import { listOwnDocuments } from '../services/own-documents';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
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
    .map((x: any) => ({ source: x.source, id: x.id, label: x.label }));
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
