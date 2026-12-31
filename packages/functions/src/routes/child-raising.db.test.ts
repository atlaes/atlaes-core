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
import { documents, signatures } from '../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  childRaisingForms,
  childRaisingQuestionnaires,
  childRaisingVersions,
} from '../drizzle/schema/child-raising';
import { clientRequests } from '../drizzle/schema/client-requests';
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
    .where(eq(claimsTable.userId, w.ids.client));
  await db.delete(signatures).where(eq(signatures.userId, w.ids.client));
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
  it('run twice, and keep what the check allowed before', async () => {
    for (const name of ['0141_child_raising', '0142_child_raising_request'])
      for (const part of readFileSync(
        `src/drizzle/migrations/${name}.sql`,
        'utf8'
      ).split('--> statement-breakpoint'))
        await db.execute(sql.raw(part));
    const found = (await db.execute(
      sql`select pg_get_constraintdef(c.oid) as def from pg_constraint c join pg_class t on t.oid = c.conrelid where t.relname = 'client_requests' and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%signature%'`
    )) as any;
    const [{ def }] = found.rows ?? found;
    for (const v of ['files', 'text', 'both', 'signature', 'children'])
      expect(def).toContain(`'${v}'`);
    expect(def.match(/children/g)).toHaveLength(1);
  });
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
    const stateOf = () => w.one(letterActions, eq(letterActions.id, action.id));
    const requestId = await start(id, { letterId: letter.id });
    expect(await stateOf()).toMatchObject({
      status: 'open',
      clientRequestId: requestId,
    });
    await fill(requestId, 'mother', ['biological'], SOLE);
    await confirmAll(requestId);
    good(await staff(id, 'accept'));
    expect((await stateOf()).status).toBe('done');
    const wrong = await staff(await newClaim(), 'start', {
      message: 'x',
      letterId: letter.id,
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
    good(await staff(id, 'accept'));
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
    await save(requestId, { addChild: true });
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
        values: { ...section.values, householdFrom: '2009-02' },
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
    good(await staff(id, 'accept'));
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
    good(await staff(id, 'accept'));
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
          values: { needed: 'yes', details: 'Large print' },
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
    good(await staff(id, 'accept'));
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
  });
});
