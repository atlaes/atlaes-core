/**
 * The V0800/V0805 questionnaire against PostgreSQL (launch task 89): the
 * acceptance case of the handover, with and without an official PDF,
 * corrections after the client confirmed, and the forwarding.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import * as mail from '../services/email';
import { auditLogs, documents, signatures } from '../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  childRaisingForms,
  childRaisingQuestionnaires,
  childRaisingVersions,
} from '../drizzle/schema/child-raising';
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
import { letterActions } from '../drizzle/schema/letter-actions';
import { officeItems } from '../services/client-reminders/office-requests';
import {
  mayBeReminded,
  REMIND_OF_CHILD_RAISING,
} from '../services/client-reminders/request-kinds';
import { openRequest } from '../services/client-requests/store';
import { DEFAULT_DOCUMENT_REMINDERS } from '../services/ops-settings';
import { claimCase } from '../services/client-updates/case-columns';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import {
  templates,
  type FormTemplate,
} from '../services/child-raising/official-forms';
import { letterWorld } from '../test/letters';
import account from './account';
import clientRequestsAdmin from './client-requests-admin';
import dispatchesAdmin from './document-dispatches-admin';
import childRaisingAdmin, { accountChildRaising } from './child-raising';

const w = letterWorld({
  '/api/account/child-raising': accountChildRaising,
  '/api/account': account,
  '/api/admin/child-raising': childRaisingAdmin,
  '/api/admin/client-requests': clientRequestsAdmin,
  '/api/admin/document-dispatches': dispatchesAdmin,
});
const today = todayBerlin();
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function newClaim(
  over: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [signature] = await db
    .insert(signatures)
    .values({ userId: w.ids.client, signatureData: PNG })
    .returning();
  const c = await w.newCase({
    userId: w.ids.client,
    firstName: 'Asha',
    lastName: 'Specimen',
    dateOfBirth: '1980-03-12',
    nationality: 'IN',
    placeOfBirth: 'Pune',
    currentAddressLine1: '1 Example Road',
    currentCity: 'Pune',
    currentPostalCode: '411001',
    currentCountry: 'IN',
    signatureId: signature.id,
    lawFirmSubmittedAt: new Date(),
    ...over,
  });
  await db
    .update(claimCase)
    .set({
      pensionOffice: 'DRV Nord',
      submissionDate: addDaysIso(today, -30),
      nextClientUpdateDue: addDaysIso(today, 9),
    })
    .where(eq(claimCase.id, c.id));
  return c.id;
}

const ADMIN = '/admin/child-raising/claims';
const staff = (
  id: string,
  path: string,
  body: object = {},
  who: 'case_manager' | 'caller' = 'case_manager'
) => w.call(who, 'POST', `${ADMIN}/${id}/${path}`, body);
const card = async (id: string) =>
  (await w.call('case_manager', 'GET', `${ADMIN}/${id}`)).body.view;
const cardOf = async (id: string) => (await card(id)).questionnaire;
const good = (r: { status: number; body: any }) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
const start = async (id: string, more: object = {}): Promise<string> =>
  good(
    await staff(id, 'start', {
      message: 'The pension office asks about your children.',
      ...more,
    })
  ).requestId;

const post = (requestId: string, path: string, body: object = {}) =>
  w.call('client', 'POST', `/account/child-raising/${requestId}/${path}`, body);
const look = async (requestId: string) =>
  good(await w.call('client', 'GET', `/account/child-raising/${requestId}`))
    .questionnaire;
const save = async (requestId: string, change: object) =>
  good(
    await post(requestId, 'answers', {
      change,
      revision: (await look(requestId)).revision,
    })
  ).questionnaire;
const upload = (
  requestId: string,
  childKey: string,
  kind = 'birth_certificate'
) => {
  const form = new FormData();
  form.set('file', w.pdf(null));
  form.set('childKey', childKey);
  form.set('kind', kind);
  return post(requestId, 'evidence', form);
};

type Over = Record<string, unknown>;
/** The shortest full answer to a question. */
function answerFor(f: any, over: Over): unknown {
  if (over[f.key] !== undefined) return over[f.key];
  if (f.type === 'list')
    return [
      Object.fromEntries(
        f.fields.map((x: any) => [x.key, x.optional ? '' : answerFor(x, over)])
      ),
    ];
  if (f.type === 'date') return '2010-05';
  if (f.type === 'choice')
    return f.options.some((x: any) => x.value === 'no')
      ? 'no'
      : f.options[0].value;
  return f.type === 'country' ? 'Germany' : 'Specimen';
}

/** Children by relation, every question answered, certificates uploaded. */
async function fill(
  requestId: string,
  role: string,
  relations: string[],
  over: Record<string, Over> = {}
): Promise<string[]> {
  for (const _ of relations) await save(requestId, { addChild: true });
  const keys: string[] = (await look(requestId)).children.map(
    (c: any) => c.key
  );
  const all: Record<string, Over> = {
    applicant: { role, dataConfirmed: 'yes', leftGermany: '' },
    carers: { known: 'yes' },
    ...Object.fromEntries(
      relations.map((relation, i) => [
        `child:${keys[i]}`,
        { relation, firstName: `Kim${i + 1}`, deathDate: '' },
      ])
    ),
    ...over,
  };
  for (let i = 0; i < 40; i++) {
    const s = (await look(requestId)).sections.find(
      (x: any) => x.problems.length
    );
    if (!s) break;
    await save(requestId, {
      section: s.id,
      values: Object.fromEntries(
        s.fields.map((f: any) => [
          f.key,
          answerFor(f, { ...all[s.kind], ...all[s.id] }),
        ])
      ),
    });
  }
  for (const e of (await look(requestId)).evidence)
    good(await upload(requestId, e.childKey, e.kind));
  return keys;
}
const SOLE = { care: { arrangement: 'sole', interrupted: 'no' } };
const JOINT = {
  care: { arrangement: 'joint', interrupted: 'no', otherPrimary: 'no' },
  confirmation: { canSign: 'yes' },
};
const confirmAll = async (requestId: string) => {
  const v = good(await post(requestId, 'prepare')).questionnaire;
  return good(
    await post(requestId, 'confirm', {
      forms: v.forms.filter((f: any) => !f.confirmed).map((f: any) => f.id),
    })
  ).questionnaire;
};
/** A letter that asks for the questionnaire. */
async function newLetter(id: string) {
  const [letter] = await db
    .insert(lawFirmLetters)
    .values({
      claimId: id,
      knownClaimId: id,
      lawFirmId: w.firmId(),
      fileName: 'letter.pdf',
      s3Key: `test/${id}/letter.pdf`,
      fileType: 'application/pdf',
      fileSize: 1,
      fileSha256: randomUUID(),
      status: 'filed',
      ocrStatus: 'done',
      matchReason: 'Test',
    } as any)
    .returning();
  const [action] = await db
    .insert(letterActions)
    .values({
      letterId: letter.id,
      claimId: id,
      kind: 'start_child_periods',
      title: 'Child-raising periods',
      position: 0,
    } as any)
    .returning();
  return {
    letterId: letter.id as string,
    action: () => w.one(letterActions, eq(letterActions.id, action.id)),
  };
}
/** The answers here are all "Specimen": read, and good as they are. */
const accept = (id: string) => staff(id, 'accept', { untranslatedOk: true });
const requestsOf = (claimId: string): Promise<any[]> =>
  db.select().from(clientRequests).where(eq(clientRequests.claimId, claimId));
const DISPATCH = '/admin/document-dispatches/claims';
const offered = async (claimId: string): Promise<any[]> =>
  good(await w.call('case_manager', 'GET', `${DISPATCH}/${claimId}`))
    .candidates;

/** A small form of our own in place of the official one. */
async function smallForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const names = ['name', 'child_a', 'signed'];
  names.forEach((name, i) =>
    doc
      .getForm()
      .createTextField(name)
      .addToPage(page, { x: 20, y: 300 - i * 40, width: 200, height: 20 })
  );
  return doc.save();
}

let form: Uint8Array;
let stored: Map<string, unknown>;
const withPdf = () => {
  const real = templates.get('v0800');
  expect(real).toBeNull();
  vi.spyOn(templates, 'get').mockReturnValue(TEMPLATE(form));
};
const TEMPLATE = (pdf: Uint8Array): FormTemplate => ({
  edition: 'test',
  pdf,
  map: {
    text: { 'applicant.lastName': { field: 'name' } },
    choice: {},
    signature: { page: 0, x: 20, y: 80, height: 20 },
    signatureDate: { field: 'signed' },
    childPages: [0],
  },
});

beforeAll(async () => {
  await w.start();
  form = await smallForm();
});
afterAll(async () => {
  await db
    .update(claimsTable)
    .set({ signatureId: null })
    .where(inArray(claimsTable.userId, [w.ids.client, w.ids.firm]));
  await db
    .delete(signatures)
    .where(inArray(signatures.userId, [w.ids.client, w.ids.firm]));
  await w.stop();
});
beforeEach(() => {
  stored = new Map();
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(true as any);
  vi.spyOn(s3, 'uploadFile').mockImplementation((async (
    key: string,
    body: unknown
  ) => {
    stored.set(key, body);
  }) as any);
  vi.spyOn(s3, 'deleteFile').mockImplementation((async (key: string) => {
    stored.delete(key);
  }) as any);
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key: string) => `https://files.example/${key}`
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the migrations', () => {
  const ALL = ['files', 'text', 'both', 'signature', 'questions', 'children'];
  const run = async (name: string) => {
    for (const part of readFileSync(
      `src/drizzle/migrations/${name}.sql`,
      'utf8'
    ).split('--> statement-breakpoint'))
      await db.execute(sql.raw(part));
  };
  const allowed = async (): Promise<string[]> => {
    const found = (await db.execute(
      sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'client_requests_accepts_check'`
    )) as any;
    const rows = found.rows ?? found;
    expect(rows).toHaveLength(1);
    return [...rows[0].def.matchAll(/'(\w+)'/g)].map((m: any) => m[1]);
  };

  it('run twice', async () => {
    for (const name of [
      '0141_child_raising',
      '0142_child_raising_request',
      '0143_dispatch_item_version',
    ]) {
      await run(name);
      await run(name);
    }
    expect(await allowed()).toEqual(ALL);
  });

  // The list of today, and the one of the clarification requests (0138).
  it.each([[ALL.slice(0, 4)], [ALL.slice(0, 5)]])(
    'after a check for %j the same six are allowed',
    async (before) => {
      const list = before.map((v) => `'${v}'`).join(', ');
      await db.execute(
        sql.raw(
          'ALTER TABLE claims.client_requests DROP CONSTRAINT client_requests_accepts_check'
        )
      );
      await db.execute(
        sql.raw(
          `ALTER TABLE claims.client_requests ADD CONSTRAINT client_requests_accepts_check CHECK (accepts IN (${list})) NOT VALID`
        )
      );
      await run('0142_child_raising_request');
      expect(await allowed()).toEqual(ALL);
    }
  );
});

describe('starting it', () => {
  it('once per claim, by staff who may write to clients', async () => {
    const id = await newClaim();
    expect(await card(id)).toMatchObject({
      questionnaire: null,
      blocked: null,
      missingPdfs: [
        { form: 'V0800', edition: '45024' },
        { form: 'V0805', edition: '19010' },
      ],
    });
    expect((await staff(id, 'start', { message: 'x' }, 'caller')).status).toBe(
      403
    );
    expect((await staff(id, 'start', { message: ' ' })).status).toBe(400);
    const requestId = await start(id);
    expect((await staff(id, 'start', { message: 'again' })).status).toBe(409);
    expect(await requestsOf(id)).toMatchObject([
      { id: requestId, accepts: 'children', state: 'open' },
    ]);
    // Somebody else, and the ways in for files and text.
    const other = await w.call(
      'firm',
      'GET',
      `/account/child-raising/${requestId}`
    );
    expect(other.status).toBe(404);
    const text = await w.call(
      'client',
      'POST',
      `/account/tasks/${requestId}/answer`,
      { answer: 'Two children' }
    );
    expect(text.status).toBe(400);
    expect((await requestsOf(id))[0].state).toBe('open');
  });

  it('not for survivor claims', async () => {
    const id = await newClaim({ claimType: 'surviving_spouse' });
    expect((await card(id)).blocked).toContain('survivor');
    expect((await staff(id, 'start', { message: 'x' })).status).toBe(409);
  });

  it('settles the action of the letter when it is accepted', async () => {
    const id = await newClaim();
    const { letterId, action: stateOf } = await newLetter(id);
    const requestId = await start(id, { letterId });
    expect(await stateOf()).toMatchObject({
      status: 'open',
      clientRequestId: requestId,
    });
    await fill(requestId, 'mother', ['biological'], SOLE);
    await confirmAll(requestId);
    good(await accept(id));
    expect((await stateOf()).status).toBe('done');
    const wrong = await staff(await newClaim(), 'start', {
      message: 'x',
      letterId,
    });
    expect(wrong.status).toBe(400);
  });
});

describe('without the official PDFs', () => {
  it('a father, two biological and a foster child: four forms', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    await fill(requestId, 'father', ['biological', 'biological', 'foster']);
    const v = await look(requestId);
    expect(v.complete).toBe(true);
    expect(v.children.every((c: any) => c.done === c.total)).toBe(true);
    expect(v.known).toContainEqual({ label: 'Citizenship', value: 'India' });
    expect(JSON.stringify(v)).not.toContain('Kindschaftsverhältnis');
    expect(v.signs).toBe(false);

    const done = await confirmAll(requestId);
    expect(done.state).toBe('received');
    expect(done.forms.map((f: any) => f.title)).toEqual([
      'V0800 form',
      'V0805 form for Kim1 Specimen',
      'V0805 form for Kim2 Specimen',
      'V0805 form for Kim3 Specimen',
    ]);
    const saved: any[] = await db
      .select({ f: childRaisingForms })
      .from(childRaisingForms)
      .innerJoin(
        childRaisingQuestionnaires,
        eq(childRaisingQuestionnaires.id, childRaisingForms.questionnaireId)
      )
      .where(eq(childRaisingQuestionnaires.claimId, id));
    expect(saved).toHaveLength(4);
    for (const { f } of saved) {
      expect(f).toMatchObject({
        state: 'authorised',
        signatureId: null,
        documentId: null,
        confirmationText:
          'I confirm that the information provided is complete and correct.',
      });
      expect(f.authorisedAt).not.toBeNull();
    }
    // Nothing more can be changed, and nothing forwarded before the check.
    expect((await post(requestId, 'prepare')).status).toBe(409);
    expect(await offered(id)).toEqual([]);

    const s = await cardOf(id);
    expect(s.canAccept).toBe(true);
    expect(s.forms[1].text).toContain('leibliches Kind');
    expect(s.forms[3].reasons).toEqual(['§ 2: stepchild or foster child']);
    const generic = await w.call(
      'case_manager',
      'POST',
      `/admin/client-requests/${requestId}/accept`,
      {}
    );
    expect(generic.status).not.toBe(200);
    good(await accept(id));
    const list = await offered(id);
    expect(list.map((c) => c.label).sort()).toEqual([
      'answers about raising your children',
      'birth certificate',
      'birth certificate',
      'birth certificate',
      'proof of the adoption, foster care or marriage',
    ]);
    expect(list.find((c) => c.source === 'answer').answer).toContain('V0805');
  });

  it('goes on where the client stopped; an old page overwrites nothing', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const { revision } = await look(requestId);
    const change = { addChild: true };
    good(await post(requestId, 'answers', { change, revision }));
    const old = await post(requestId, 'answers', { change, revision });
    expect(old).toMatchObject({ status: 409, body: { code: 'changed' } });
    const now = await look(requestId);
    expect(now.children).toHaveLength(1);
    expect((await post(requestId, 'prepare')).body.code).toBe('incomplete');
    const bad = await post(requestId, 'answers', {
      change: { section: 'applicant', values: { role: 'king' } },
      revision: now.revision,
    });
    expect(bad.status).toBe(400);
  });

  it('a certificate on file is used, a lost one explained', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const [d] = await db
      .insert(documents)
      .values({
        userId: w.ids.client,
        fileName: 'birth.pdf',
        fileType: 'application/pdf',
        fileSize: 1,
        s3Key: `test/${id}/birth.pdf`,
      })
      .returning();
    await db
      .insert(claimDocuments)
      .values({ claimId: id, documentId: d.id, documentRole: 'other' } as any);
    const activity = async (at?: Date) => {
      const where = eq(claimsTable.id, id);
      if (at)
        await db
          .update(claimsTable)
          .set({ lastCustomerActivityAt: at })
          .where(where);
      const [c] = await db.select().from(claimsTable).where(where);
      return c.lastCustomerActivityAt!.getTime();
    };
    // Every saved answer counts for the review of inactive orders.
    const before = await activity(new Date('2020-01-01'));
    await save(requestId, { addChild: true });
    expect(await activity()).toBeGreaterThan(before);
    await save(requestId, { addChild: true });
    const [a, b] = (await look(requestId)).children.map((c: any) => c.key);
    const link = (documentId: string) =>
      staff(id, 'link-file', {
        childKey: a,
        kind: 'birth_certificate',
        documentId,
      });
    expect((await link(randomUUID())).status).toBe(404);
    good(await link(d.id));
    await save(requestId, {
      evidence: `${b}:birth_certificate`,
      note: 'Lost in a fire',
    });
    const { evidence } = await look(requestId);
    expect(evidence[0].file.fileName).toBe('birth.pdf');
    expect(evidence[1].note).toBe('Lost in a fire');
  });
});

describe('corrections', () => {
  it('by phone: only the form that changed is confirmed again', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const [, second] = await fill(requestId, 'father', [
      'biological',
      'biological',
    ]);
    await confirmAll(requestId);
    const before = await cardOf(id);
    const section = before.sections.find(
      (s: any) => s.id === `supplement:${second}`
    );
    const input = {
      change: {
        section: section.id,
        values: { ...section.values, householdFrom: '2010-05-15' },
      },
      revision: before.revision,
      channel: 'phone',
    };
    expect((await staff(id, 'correct', input)).status).toBe(400);
    const { view } = good(
      await staff(id, 'correct', { ...input, note: 'Client called today' })
    );
    const q = view.questionnaire;
    expect(q.forms.map((f: any) => f.status)).toEqual([
      'confirmed',
      'confirmed',
      'changed',
    ]);
    expect(q.canAccept).toBe(false);
    expect((await staff(id, 'accept')).body.code).toBe('not_authorised');
    expect(q.history[0]).toMatchObject({
      channel: 'phone',
      byClient: false,
      note: 'Client called today',
    });

    good(
      await staff(id, 'send-back', {
        message: 'We changed one date. Please confirm it.',
        items: [
          {
            section: `evidence:${second}:birth_certificate`,
            field: null,
            message: 'The scan is not readable.',
          },
        ],
      })
    );
    const v = await look(requestId);
    expect(v).toMatchObject({
      state: 'open',
      message: 'We changed one date. Please confirm it.',
    });
    expect(v.evidence[1]).toMatchObject({
      file: null,
      returned: [{ message: 'The scan is not readable.' }],
    });
    good(await upload(requestId, second));
    const prepared = good(await post(requestId, 'prepare')).questionnaire;
    expect(prepared.forms.map((f: any) => f.confirmed)).toEqual([
      true,
      true,
      false,
    ]);
    await confirmAll(requestId);
    const after = await cardOf(id);
    expect(after.forms[2].versions.map((x: any) => x.state)).toEqual([
      'authorised',
      'superseded',
    ]);
    expect(after.earlierFiles).toHaveLength(1);
    good(await accept(id));
    // The unreadable scan is kept, and not offered for forwarding.
    expect(
      (await offered(id)).filter((c) => c.source === 'client_file')
    ).toHaveLength(2);
    const byStaff = await db
      .select()
      .from(childRaisingVersions)
      .where(eq(childRaisingVersions.channel, 'phone'));
    expect(byStaff).toHaveLength(1);
  });

  it('mixed care instead of sole care: a V0805 is needed now', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const [key] = await fill(requestId, 'mother', ['biological'], SOLE);
    await confirmAll(requestId);
    const { view } = good(
      await staff(id, 'correct', {
        change: {
          section: 'care',
          values: { arrangement: 'mixed', interrupted: 'no' },
        },
        revision: (await cardOf(id)).revision,
        channel: 'email',
        note: 'E-mail of the client',
      })
    );
    const { forms } = view.questionnaire;
    expect(forms.map((f: any) => f.key)).toEqual(['v0800', `v0805:${key}`]);
    expect(forms.map((f: any) => f.status)).toEqual(['changed', 'changed']);
  });

  it('another address on the claim is confirmed anew', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    await fill(requestId, 'mother', ['biological'], SOLE);
    const v = good(await post(requestId, 'prepare')).questionnaire;
    await db
      .update(claimsTable)
      .set({ currentCity: 'Mumbai' })
      .where(eq(claimsTable.id, id));
    const late = await post(requestId, 'confirm', { forms: [v.forms[0].id] });
    expect(late.status).toBe(409);
    await confirmAll(requestId);
    expect((await cardOf(id)).canAccept).toBe(true);
  });
});

describe('with an official PDF', () => {
  it('signs on screen; the other parent by hand, or not at all', async () => {
    withPdf();
    const id = await newClaim();
    const requestId = await start(id);
    await fill(requestId, 'mother', ['biological'], JOINT);
    const v = good(await post(requestId, 'prepare')).questionnaire;
    expect(v).toMatchObject({
      signs: true,
      button: 'Sign and send to our team',
    });
    expect(v.confirmationText).toContain('previously provided signature');
    expect(v.forms[0].url).toContain('/child-raising/');
    const none = await post(requestId, 'confirm', { forms: [] });
    expect(none.status).toBe(400);
    const done = await confirmAll(requestId);
    const [signed] = (await cardOf(id)).forms;
    expect(signed.versions[0]).toMatchObject({ signed: true, edition: 'test' });
    expect(signed.parentRequest.state).toBe('open');
    const parent = (await requestsOf(id)).find((r) => r.id !== requestId);
    expect(parent).toMatchObject({ accepts: 'both' });
    expect(parent.formDocumentId).toBeTruthy();

    good(
      await post(requestId, 'no-signature', {
        form: done.forms[0].id,
        explanation: 'We have no contact',
      })
    );
    // Answered by the client, so not reminded of; staff read why.
    expect((await cardOf(id)).forms[0].parentRequest).toMatchObject({
      state: 'received',
      answers: ['I cannot obtain this signature: We have no contact'],
    });
    good(await accept(id));
  });

  it('a changed form takes both signatures back and keeps the files', async () => {
    withPdf();
    const id = await newClaim();
    const requestId = await start(id);
    await fill(requestId, 'mother', ['biological'], JOINT);
    await confirmAll(requestId);
    const parentId = (await requestsOf(id)).find((r) => r.id !== requestId).id;
    good(
      await staff(id, 'correct', {
        change: {
          section: 'support',
          values: { needed: 'yes', form: 'large_print' },
        },
        revision: (await cardOf(id)).revision,
        channel: 'phone',
        note: 'Called',
      })
    );
    expect(
      (await w.one(clientRequests, eq(clientRequests.id, parentId))).state
    ).toBe('closed');
    const [f] = (await cardOf(id)).forms;
    expect(f).toMatchObject({ status: 'changed', parentRequest: null });
    expect(f.versions[0]).toMatchObject({ state: 'superseded', hasFile: true });
    const files: any[] = await db
      .select()
      .from(clientTaskDocuments)
      .where(eq(clientTaskDocuments.claimId, id));
    expect(files.filter((x) => x.removedAt)).toHaveLength(1);
    const file = await w.call(
      'case_manager',
      'GET',
      `${ADMIN}/${id}/files/${f.versions[0].id}`
    );
    expect(good(file).url).toContain('/child-raising/');
  });

  it('what was confirmed before the PDF was here is signed now', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    await fill(requestId, 'mother', ['biological'], SOLE);
    await confirmAll(requestId);
    withPdf();
    expect((await staff(id, 'accept')).body.code).toBe('not_authorised');
    good(await staff(id, 'send-back', { message: 'Please sign.', items: [] }));
    await confirmAll(requestId);
    const [f] = (await cardOf(id)).forms;
    expect(f.versions.map((x: any) => x.signed)).toEqual([true, false]);
  });

  it('one V0800, two V0805, three certificates: one record, one draft', async () => {
    withPdf();
    const id = await newClaim();
    const requestId = await start(id);
    await fill(requestId, 'mother', ['biological', 'foster', 'foster'], SOLE);
    await confirmAll(requestId);
    good(await accept(id));
    // All were saved at one time. Whatever order the database has them in,
    // the list and the e-mail name them in the same one.
    const saved: any[] = await db
      .select()
      .from(clientTaskDocuments)
      .where(eq(clientTaskDocuments.claimId, id));
    expect(new Set(saved.map((x) => +x.createdAt)).size).toBe(1);
    const names: string[][] = [];
    for (const rows of [saved, [...saved].reverse()]) {
      await db
        .delete(clientTaskDocuments)
        .where(eq(clientTaskDocuments.claimId, id));
      for (const row of rows) await db.insert(clientTaskDocuments).values(row);
      names.push((await offered(id)).map((c) => c.fileName));
    }
    expect(names[1]).toEqual(names[0]);
    expect(names[0].slice(0, 3)).toEqual([
      'V0800-version-1.pdf',
      'V0805-child-2-version-1.pdf',
      'V0805-child-3-version-1.pdf',
    ]);
    const items = (await offered(id))
      .filter((c) => /^(V08|birth)/.test(c.label))
      .map(({ source, id: item, label }) => ({ source, id: item, label }));
    expect(items).toHaveLength(6);
    const proof = new FormData();
    proof.append('file', w.pdf(null));
    proof.append('purpose', 'proof');
    const { documentId } = good(
      await w.call('case_manager', 'POST', `${DISPATCH}/${id}/files`, proof)
    );
    const body = {
      key: randomUUID(),
      forwardedOn: today,
      channel: 'portal',
      pensionOffice: 'DRV Nord',
      submittedBy: w.ids.case_manager,
      items,
      proofIds: [documentId],
    };
    good(await w.call('case_manager', 'POST', `${DISPATCH}/${id}`, body));
    good(await w.call('case_manager', 'POST', `${DISPATCH}/${id}`, body));

    const records: any[] = await db
      .select()
      .from(documentDispatches)
      .where(eq(documentDispatches.claimId, id));
    expect(records).toHaveLength(1);
    expect(
      await db
        .select()
        .from(documentDispatchItems)
        .where(eq(documentDispatchItems.dispatchId, records[0].id))
    ).toHaveLength(6);
    expect(
      await db
        .select()
        .from(clientContactLog)
        .where(
          and(
            eq(clientContactLog.claimId, id),
            inArray(clientContactLog.type, ['documents_forwarded'])
          )
        )
    ).toHaveLength(1);
    const drafts: any[] = await db
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, id),
          eq(clientUpdateTasks.templateKey, 'E3')
        )
      );
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ status: 'open', sentAt: null });
    expect(drafts[0].draftBody).toContain(
      'V0800 form, V0805 form (2 files) and birth certificate (3 files)'
    );
    const [f] = (await cardOf(id)).forms;
    expect(f.versions[0].forwardedOn).toEqual([today]);
    const [d] = good(
      await w.call('case_manager', 'GET', `${DISPATCH}/${id}`)
    ).dispatches;
    const of = (label: RegExp) =>
      d.items.filter((i: any) => label.test(i.label));
    expect(of(/^V08/).map((i: any) => i.version)).toEqual([1, 1, 1]);
    expect(of(/^birth/)[0].version).toBeNull();
  });
});

/** Answered, confirmed and accepted: a mother with one child. */
async function accepted(over: Record<string, Over> = {}, letterId?: string) {
  const id = await newClaim();
  return { id, ...(await acceptedOn(id, over, letterId)) };
}
async function acceptedOn(
  id: string,
  over: Record<string, Over> = {},
  letterId?: string
) {
  const requestId = await start(id, letterId ? { letterId } : {});
  const [key] = await fill(requestId, 'mother', ['biological'], {
    ...SOLE,
    ...over,
  });
  await confirmAll(requestId);
  good(await accept(id));
  return { requestId, key };
}
const texts = async (id: string) =>
  (await offered(id)).filter((c) => c.source === 'answer');
/** What is offered of the questionnaire, texts and files. */
const ofRequest = async (id: string) =>
  (await offered(id)).filter((c) => c.requestId);
const correctChild = async (id: string, key: string, values: object) => {
  const q = await cardOf(id);
  const s = q.sections.find((x: any) => x.id === `child:${key}`);
  return staff(id, 'correct', {
    change: { section: s.id, values: { ...s.values, ...values } },
    revision: q.revision,
    channel: 'phone',
    note: 'Client called',
  });
};
const recordSent = async (id: string, items: any[]) => {
  const proof = new FormData();
  proof.append('file', w.pdf(null));
  proof.append('purpose', 'proof');
  const { documentId } = good(
    await w.call('case_manager', 'POST', `${DISPATCH}/${id}/files`, proof)
  );
  return w.call('case_manager', 'POST', `${DISPATCH}/${id}`, {
    key: randomUUID(),
    forwardedOn: today,
    channel: 'portal',
    pensionOffice: 'DRV Nord',
    submittedBy: w.ids.case_manager,
    items: items.map(({ source, id: item, label }) => ({
      source,
      id: item,
      label,
    })),
    proofIds: [documentId],
  });
};

describe('somebody else', () => {
  it('another client finds nothing, also not through their own request', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const [key] = await fill(requestId, 'mother', ['biological'], SOLE);
    const v = good(await post(requestId, 'prepare')).questionnaire;
    const form = v.forms[0].id;
    const file = v.evidence[0].file.id;
    const scan = new FormData();
    scan.set('file', w.pdf(null));
    scan.set('childKey', key);
    scan.set('kind', 'birth_certificate');
    const own = await newClaim({ userId: w.ids.firm });
    const ownRequest = await start(own);
    const go = (method: 'GET' | 'POST', path: string, body?: any) =>
      w.call('firm', method, `/account/child-raising/${path}`, body);
    expect((await go('GET', ownRequest)).status).toBe(200);
    const tries: ['GET' | 'POST', string, any?][] = [
      ['GET', ''],
      ['POST', '/answers', { change: { addChild: true }, revision: 1 }],
      ['POST', '/evidence', scan],
      ['POST', `/evidence/${file}/remove`, {}],
      ['POST', '/prepare', {}],
      ['POST', '/confirm', { forms: [form] }],
      ['POST', '/no-signature', { form, explanation: 'x' }],
    ];
    for (const [method, path, body] of tries) {
      const r = await go(method, `${requestId}${path}`, body);
      expect(r.status, path).toBe(404);
      expect(JSON.stringify(r.body)).not.toContain('Kim1');
    }
    // Ids of the other client through a request of one's own.
    const mixed: [string, any][] = [
      [`/evidence/${file}/remove`, {}],
      ['/confirm', { forms: [form] }],
      ['/no-signature', { form, explanation: 'x' }],
    ];
    for (const [path, body] of mixed)
      expect(
        (await go('POST', `${ownRequest}${path}`, body)).status
      ).toBeGreaterThanOrEqual(400);
    const after = await look(requestId);
    expect(after.revision).toBe(v.revision);
    expect(after.evidence).toEqual(v.evidence);
  });

  it('the caller role reads neither the card nor the text', async () => {
    const { id } = await accepted();
    for (const path of [
      `${ADMIN}/${id}`,
      `/admin/client-requests/claims/${id}`,
      `${DISPATCH}/${id}`,
    ])
      expect((await w.call('caller', 'GET', path)).status, path).toBe(403);
    const back = { reason: 'x' };
    expect(
      (await staff(id, 'withdraw-acceptance', back, 'caller')).status
    ).toBe(403);
  });
});

describe('after the acceptance', () => {
  it('the client cannot change anything', async () => {
    const { requestId, key } = await accepted();
    const v = await look(requestId);
    const change = { addChild: true };
    for (const r of [
      await post(requestId, 'answers', { change, revision: v.revision }),
      await upload(requestId, key),
      await post(requestId, 'prepare'),
      await post(requestId, 'confirm', { forms: [v.forms[0].id] }),
    ])
      expect(r.status).toBe(409);
    expect((await look(requestId)).revision).toBe(v.revision);
  });

  it('staff cannot either, until they take the acceptance back', async () => {
    const { id, key } = await accepted({
      service: {
        internationalOrg: 'yes',
        internationalOrgPeriods: [
          { from: '2010', to: '', with: 'At a school' },
        ],
      },
    });
    const before = await texts(id);
    expect(before).toHaveLength(1);
    expect(before[0].answer).toContain('Kim1');
    const file = (await offered(id)).find((c) => c.source === 'client_file');
    for (const r of [
      await correctChild(id, key, { firstName: 'Corrected' }),
      await staff(id, 'german', { text: 'At a school', german: 'Schule' }),
      await staff(id, 'link-file', {
        childKey: key,
        kind: 'birth_certificate',
        documentId: file.documentId,
      }),
    ])
      expect(r).toMatchObject({ status: 409, body: { code: 'accepted' } });
    expect(await texts(id)).toEqual(before);
    expect(before[0].version).toBe(1);
    expect((await cardOf(id)).accepted).toEqual({ version: 1, current: true });

    expect((await staff(id, 'withdraw-acceptance')).status).toBe(400);
    const { view } = good(
      await staff(id, 'withdraw-acceptance', { reason: 'A name is wrong' })
    );
    expect(view.questionnaire).toMatchObject({
      state: 'received',
      accepted: null,
      canAccept: true,
    });
    expect(await ofRequest(id)).toEqual([]);
    const again = await staff(id, 'withdraw-acceptance', { reason: 'x' });
    expect(again.status).toBe(409);
    const [request] = await requestsOf(id);
    expect(request).toMatchObject({ closedAt: null, closeReason: null });
    const events: any[] = await db
      .select()
      .from(clientRequestEvents)
      .where(eq(clientRequestEvents.requestId, request.id));
    expect(events.find((e) => e.action === 'accept_withdrawn')).toMatchObject({
      text: 'A name is wrong',
      actorId: w.ids.case_manager,
    });
    const logged: any[] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, id),
          eq(auditLogs.action, 'child_raising_acceptance_withdrawn')
        )
      );
    expect(logged).toHaveLength(1);
    // The text of the first acceptance cannot be recorded any more.
    expect((await recordSent(id, before)).status).toBe(409);
  });

  it('the record names the text and the version that went out', async () => {
    const { id, requestId, key } = await accepted();
    good(await staff(id, 'withdraw-acceptance', { reason: 'A name is wrong' }));
    good(await correctChild(id, key, { firstName: 'Corrected' }));
    expect(await texts(id)).toEqual([]);
    const back = { message: 'Please confirm.', items: [] };
    good(await staff(id, 'send-back', back));
    await confirmAll(requestId);
    good(await accept(id));
    const [text] = await texts(id);
    // 1 confirmed, 2 corrected, 3 confirmed again.
    expect(text.version).toBe(3);
    expect(text.answer).toContain('Corrected');
    expect(text.answer).not.toContain('Kim1');
    good(await recordSent(id, [text]));
    const [{ i }]: any[] = await db
      .select({ i: documentDispatchItems })
      .from(documentDispatchItems)
      .innerJoin(
        documentDispatches,
        eq(documentDispatches.id, documentDispatchItems.dispatchId)
      )
      .where(eq(documentDispatches.claimId, id));
    expect(i).toMatchObject({ version: 3, answerText: text.answer });
    expect((await correctChild(id, key, { firstName: 'Kai' })).status).toBe(
      409
    );
  });

  it('sending it back takes the acceptance back too', async () => {
    const { id, requestId } = await accepted();
    good(await staff(id, 'send-back', { message: 'One more.', items: [] }));
    expect(await ofRequest(id)).toEqual([]);
    expect((await look(requestId)).state).toBe('open');
  });

  it('another address on the claim: not offered, and the card says so', async () => {
    const { id } = await accepted();
    await db
      .update(claimsTable)
      .set({ currentCity: 'Mumbai' })
      .where(eq(claimsTable.id, id));
    expect(await ofRequest(id)).toEqual([]);
    expect((await cardOf(id)).accepted).toEqual({
      version: null,
      current: false,
    });
  });

  it('taken back, the action of the letter is open again', async () => {
    const id = await newClaim();
    const { letterId, action } = await newLetter(id);
    await acceptedOn(id, {}, letterId);
    expect((await action()).status).toBe('done');
    good(await staff(id, 'withdraw-acceptance', { reason: 'Wrong' }));
    expect((await action()).status).toBe('open');
  });
});

describe('closing the questionnaire', () => {
  it.each([
    ['still open', false],
    ['with a signed form uploaded', true],
  ])('ends the request to the other parent too, %s', async (_, uploaded) => {
    withPdf();
    const id = await newClaim();
    const requestId = await start(id);
    await fill(requestId, 'mother', ['biological'], JOINT);
    await confirmAll(requestId);
    const { id: parentId } = (await requestsOf(id)).find(
      (r) => r.id !== requestId
    );
    const uploadSigned = () => {
      const form = new FormData();
      form.set('file', w.pdf(null));
      return w.call(
        'client',
        'POST',
        `/account/tasks/${parentId}/documents`,
        form
      );
    };
    if (uploaded) good(await uploadSigned());
    const reason = 'Done by phone';
    vi.mocked(mail.sendOpsLawFirmActivityEmail).mockClear();
    good(
      await w.call(
        'case_manager',
        'POST',
        `/admin/client-requests/${requestId}/close`,
        { reason }
      )
    );
    expect(
      await w.one(clientRequests, eq(clientRequests.id, parentId))
    ).toMatchObject({
      state: 'closed',
      closedBy: w.ids.case_manager,
      closeReason: `The questionnaire was closed: ${reason}`,
      // Nothing went out about it.
      emailedRound: 0,
    });
    expect(mail.sendOpsLawFirmActivityEmail).not.toHaveBeenCalled();
    // The client can neither upload nor answer there any more.
    const late = await uploadSigned();
    expect(late.status, JSON.stringify(late.body)).toBe(404);
    const answer = await w.call(
      'client',
      'POST',
      `/account/tasks/${parentId}/answer`,
      { text: 'x' }
    );
    expect(answer.status).toBe(404);
    expect((await cardOf(id))?.forms[0].parentRequest.state).toBe('closed');
  });
});

describe('between the deploy and migration 0143', () => {
  it('the forwarding card says that the system is being updated', async () => {
    const id = await newClaim();
    await db.execute(
      sql.raw('ALTER TABLE claims.document_dispatch_items DROP COLUMN version')
    );
    try {
      const r = await w.call('case_manager', 'GET', `${DISPATCH}/${id}`);
      expect(r.status).toBe(503);
      expect(r.body.error).toContain('We are updating the system');
    } finally {
      await db.execute(
        sql.raw(
          readFileSync(
            'src/drizzle/migrations/0143_dispatch_item_version.sql',
            'utf8'
          )
        )
      );
    }
    expect(await offered(id)).toBeDefined();
  });
});

describe('the official numbers and what the claim holds', () => {
  const fieldsOf = (q: any, id: string): any[] =>
    q.sections.find((s: any) => s.id === id).fields;

  it('numbers are for staff, not in the account', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    expect(JSON.stringify(await look(requestId))).not.toMatch(
      /"(nr|extra|was|de|noBox)":/
    );
    expect(
      fieldsOf(await cardOf(id), 'provision').map((f: any) => f.nr)
    ).toEqual(['4.1', '4.1', '4.2', '4.2', '4.3', '4.3']);
  });

  it('the sex on the claim is shown, not asked, and cannot be sent', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const keys = async () =>
      fieldsOf(await look(requestId), 'applicant').map((f: any) => f.key);
    await db
      .update(claimsTable)
      .set({ sex: null })
      .where(eq(claimsTable.id, id));
    expect(await keys()).toContain('sex');
    await db
      .update(claimsTable)
      .set({ sex: 'female' })
      .where(eq(claimsTable.id, id));
    expect(await keys()).not.toContain('sex');
    expect((await look(requestId)).known).toContainEqual({
      label: 'Sex',
      value: 'Female',
    });
    await save(requestId, { section: 'applicant', values: { sex: 'male' } });
    const you = (await look(requestId)).sections[0];
    expect(you.values).not.toHaveProperty('sex');
  });
});

it('an answer made for the official form is not in the client’s summary', async () => {
  const id = await newClaim();
  const requestId = await start(id);
  await fill(requestId, 'mother', ['biological'], SOLE);
  const v = good(await post(requestId, 'prepare')).questionnaire;
  const labels = v.forms[0].summary.map((e: any) => e.label);
  expect(labels).toContain('How did you raise the children listed here?');
  const made = (await cardOf(id)).forms[0].entries.filter((e: any) =>
    ['care.statement', 'resettler.refused'].includes(e.key)
  );
  expect(made).toHaveLength(2);
  for (const e of made) expect(labels).not.toContain(e.label);
});

it('staff see a stored old answer, the client is asked again', async () => {
  const id = await newClaim();
  const requestId = await start(id);
  await fill(requestId, 'mother', ['biological'], {
    care: { arrangement: 'joint', interrupted: 'no', otherPrimary: 'mostly' },
  });
  const care = { arrangement: 'joint', interrupted: 'no', otherPrimary: 'yes' };
  await save(requestId, { section: 'care', values: care });
  const part = (q: any) => q.sections.find((s: any) => s.id === 'care');
  const client = part(await look(requestId));
  expect(client.problems.map((p: any) => p.field)).toEqual(['otherPrimary']);
  const q = await cardOf(id);
  const field = part(q).fields.find((f: any) => f.key === 'otherPrimary');
  expect(field.was).toEqual([{ value: 'yes', label: 'Yes, at some time' }]);
  expect(
    q.forms[0].entries.find((e: any) => e.key === 'care.otherPrimary')
  ).toMatchObject({ value: 'Yes, at some time', noBox: true });
});

describe('words that are not German yet', () => {
  it('are named, and need a tick or a German wording', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const [key] = await fill(requestId, 'mother', ['biological'], {
      ...SOLE,
      service: {
        foreignForces: 'yes',
        foreignForcesPeriods: [{ from: '2010', to: '', with: 'US Army' }],
      },
    });
    const { sections } = await look(requestId);
    // The page of the client is told nothing of this.
    expect(JSON.stringify(sections)).not.toContain('"words"');
    const s = sections.find((x: any) => x.id === `child:${key}`);
    await save(requestId, {
      section: s.id,
      values: { ...s.values, citizenship: 'British and Indian' },
    });
    const you = sections.find((x: any) => x.id === 'applicant');
    await save(requestId, {
      section: you.id,
      values: {
        ...you.values,
        otherCitizenships: '',
        formerCitizenships: '',
        residence1990: 'unknown',
        lastGermanState: 'unknown',
      },
    });
    await confirmAll(requestId);
    expect((await cardOf(id)).untranslated).toEqual([
      { label: 'Citizenship(s)', text: 'British and Indian' },
      { label: 'For whom (1)', text: 'US Army' },
    ]);
    const refused = await staff(id, 'accept');
    expect(refused).toMatchObject({
      status: 409,
      body: { code: 'untranslated' },
    });
    expect(refused.body.error).toContain('British and Indian');
    expect((await requestsOf(id))[0].state).toBe('received');

    const german = (text: string, to: string) =>
      staff(id, 'german', { text, german: to });
    good(await german('British and Indian', 'britisch und indisch'));
    // Good as it is: saved without a change.
    good(await german('US Army', 'US Army'));
    const q = await cardOf(id);
    expect(q.untranslated).toEqual([]);
    expect(q.history[1].changes).toEqual([
      {
        section: 'German wording',
        label: 'British and Indian',
        from: null,
        to: 'britisch und indisch',
      },
    ]);
    good(await staff(id, 'accept'));
    expect((await texts(id))[0].answer).toContain('britisch und indisch');
  });
});

describe('dates that cannot be', () => {
  it('are refused for the client and for staff', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const [key] = await fill(requestId, 'mother', ['biological'], SOLE);
    const v = await look(requestId);
    const s = v.sections.find((x: any) => x.id === `child:${key}`);
    const period = (from: string, to: string) => ({
      raised: [{ from, to, country: 'DE' }],
    });
    const cases: [object, RegExp][] = [
      [period('2001-01', '2015-01'), /before the child was born/],
      [period('2012', '2011'), /end is before the start/],
      [{ birthDate: addDaysIso(today, 1), raised: [] }, /in the future/],
      [{ deathDate: '2009-01' }, /before the date of birth/],
      [
        { deathDate: '2012-01', ...period('2010-05', '2014') },
        /after the child died/,
      ],
    ];
    for (const [values, says] of cases) {
      const r = await post(requestId, 'answers', {
        change: { section: s.id, values: { ...s.values, ...values } },
        revision: v.revision,
      });
      expect(r, JSON.stringify(values)).toMatchObject({
        status: 400,
        body: { code: 'answer' },
      });
      expect(r.body.error).toMatch(says);
    }
    expect((await look(requestId)).revision).toBe(v.revision);
    await confirmAll(requestId);
    for (const [values, says] of cases) {
      const r = await correctChild(id, key, values);
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(says);
    }
    expect((await cardOf(id)).canAccept).toBe(true);
  });
});

describe('a correction', () => {
  it('shows old and new, by whom and when; the confirmed version stays', async () => {
    const id = await newClaim();
    const requestId = await start(id);
    const [key] = await fill(requestId, 'mother', ['biological'], SOLE);
    await confirmAll(requestId);
    const versions = (): Promise<any[]> =>
      db
        .select({ v: childRaisingVersions })
        .from(childRaisingVersions)
        .innerJoin(
          childRaisingQuestionnaires,
          eq(
            childRaisingQuestionnaires.id,
            childRaisingVersions.questionnaireId
          )
        )
        .where(eq(childRaisingQuestionnaires.claimId, id))
        .orderBy(childRaisingVersions.version);
    const [confirmed] = await versions();
    good(
      await correctChild(id, key, {
        firstName: 'Kai',
        raised: [{ from: '2010-06', to: '', country: 'Germany' }],
      })
    );
    const { history } = await cardOf(id);
    expect(history[0]).toMatchObject({
      version: 2,
      byClient: false,
      by: { id: w.ids.case_manager },
      at: expect.stringMatching(/^20/),
      changes: [
        { label: 'First name(s)', from: 'Kim1', to: 'Kai' },
        {
          label: 'When did you raise this child? (1)',
          from: expect.stringContaining('From: May 2010'),
          to: expect.stringContaining('From: June 2010'),
        },
      ],
    });
    expect(history[1]).toMatchObject({
      version: 1,
      byClient: true,
      changes: [],
    });
    expect((await versions())[0]).toEqual(confirmed);
    expect(confirmed.v.answers.sections[`child:${key}`].firstName).toBe('Kim1');
  });
});

describe('reminders', () => {
  it('no reminder e-mail about the questionnaire', async () => {
    const id = await newClaim();
    const dates = {
      dueDate: addDaysIso(today, 14),
      officeDeadline: addDaysIso(today, 40),
    };
    const requestId = await start(id, dates);
    const other = await db.transaction((tx: any) =>
      openRequest(
        tx,
        {
          claimId: id,
          kind: 'evidence',
          text: 'A payslip',
          accepts: 'files',
          ...dates,
        },
        { actorId: w.ids.case_manager }
      )
    );
    await db
      .update(clientRequests)
      .set({ emailedRound: 1 })
      .where(eq(clientRequests.claimId, id));
    const items = await officeItems(
      db,
      { ...DEFAULT_DOCUMENT_REMINDERS.officeRequests, startsOn: today },
      new Date(),
      id
    );
    const of = (r: string) => items.find((i) => i.requestId === r);
    // Another request with the same dates is reminded of.
    expect(of(other.request.id)?.mailable).toBe(true);
    expect(of(requestId)?.mailable).toBe(false);
    // Staff still follow up.
    expect(of(requestId)?.plan.followUpOn).toBeTruthy();
    expect(REMIND_OF_CHILD_RAISING).toBe(false);
    expect(mayBeReminded({ accepts: 'children' }, true)).toBe(true);
    expect(mayBeReminded({ accepts: 'both' })).toBe(true);
  });
});
