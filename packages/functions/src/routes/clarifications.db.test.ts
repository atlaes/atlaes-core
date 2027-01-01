/**
 * Kontenklärung against PostgreSQL (launch task 88, handover v1.2): from the
 * letter over the client's answers to the record that it was forwarded.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../utils/db';
import {
  clarificationEvents,
  clarificationForms,
  clarificationResponses,
} from '../drizzle/schema/clarifications';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { clientUpdateTasks } from '../drizzle/schema/client-updates';
import { documentDispatches } from '../drizzle/schema/document-dispatches';
import {
  letterActionLinks,
  letterActions,
} from '../drizzle/schema/letter-actions';
import { signatures } from '../drizzle/schema/shared';
import { a0111 } from '../services/clarifications/a0111';
import { savePeriod } from '../services/clarifications/answers';
import { cancel, pagesOf } from '../services/clarifications/staff';
import { NO_EVIDENCE_DE } from '../services/clarifications/texts';
import { LawFirmService } from '../services/law-firm';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { testA0111 } from '../test/a0111-template';
import {
  activity,
  CHECKED,
  clarificationWorld,
  inDays,
  ok,
  PNG,
  upload,
} from '../test/clarifications';

const w = clarificationWorld();
const { call, one, newCase, mine, staff, stateOf, save, approved } = w;
const signatureIds: string[] = [];
const statusOf = async (actionId: string) =>
  (await one(letterActions, eq(letterActions.id, actionId))).status;

beforeAll(() => w.start());
afterEach(() => {
  a0111.template = null;
});
afterAll(async () => {
  await db
    .update(claimsTable)
    .set({ signatureId: null })
    .where(inArray(claimsTable.signatureId, signatureIds));
  await db.delete(signatures).where(inArray(signatures.id, signatureIds));
  await w.stop();
  vi.restoreAllMocks();
});

describe('Kontenklärung', () => {
  it('two gaps, seven activities, five files: to the office, and back for one degree', async () => {
    const c = await newCase();
    const before = await one(claimsTable, eq(claimsTable.id, c.id));
    const { letterId, actionId, requestId } = await w.asked(c);
    expect(await stateOf(c)).toMatchObject({
      state: 'with_customer',
      officeDeadline: inDays(60),
      request: { state: 'open', dueDate: inDays(14) },
    });
    expect(
      await one(clientRequests, eq(clientRequests.id, requestId))
    ).toMatchObject({ accepts: 'questions', letterId });
    expect(
      (await one(letterActions, eq(letterActions.id, actionId))).clientRequestId
    ).toBe(requestId);

    // Nothing was answered yet: the client is told what is missing.
    expect(
      (await mine(c, 'POST', `${requestId}/submit`, {})).body
    ).toMatchObject({ success: false, code: 'missing' });
    await w.confirmPeriods(c, requestId);

    const first = [
      activity({ from: '2013-01', to: '2013-06', approximate: true }),
      activity({
        from: '2013-05',
        to: '2013-08',
        kind: 'unemployment',
        institution: null,
      }),
      activity({ from: '2013-09', to: '2014-03', notes: 'Night shifts' }),
      activity({
        from: '2014-04-01',
        to: '2014-12-31',
        kind: 'university',
        country: 'IN',
      }),
    ];
    const second = [
      activity({ from: '2016-01', to: '2016-03' }),
      activity({
        from: '2016-04',
        to: '2016-08',
        kind: 'parenting',
        institution: null,
      }),
      activity({ from: '2016-09', to: '2016-12' }),
    ];
    ok(await save(c, requestId, 0, first));
    ok(await save(c, requestId, 1, second));
    // Unemployment needs no employer, a job does.
    expect(
      (await save(c, requestId, 1, [{ ...second[0], institution: null }])).body
        .error
    ).toBe('Enter the employer.');

    const { clarification: view } = ok(await mine(c, 'GET', requestId));
    for (const [n, name] of ['a', 'b', 'c', 'd', 'e'].entries())
      ok(
        await mine(
          c,
          'POST',
          `${requestId}/files`,
          upload(
            { intervalId: view.intervals[0].id, activityId: first[n % 4].id },
            `${name}.png`
          )
        )
      );
    // "None" and a file for the same period contradict each other.
    expect(
      (await save(c, requestId, 0, first, { noEvidence: true })).status
    ).toBe(400);

    // Changing one entry keeps the others, their exactness and the files.
    first[2] = { ...first[2], institution: 'Other Works' };
    ok(await save(c, requestId, 0, first));
    const kept = ok(await mine(c, 'GET', requestId)).clarification;
    expect(kept.intervals[0].activities).toEqual(first);
    expect(kept.intervals[0].activities[0]).toMatchObject({
      from: '2013-01',
      approximate: true,
    });
    expect(kept.intervals[0].files).toHaveLength(5);

    // The overlap is shown once and does not keep the answer back.
    const look = ok(await mine(c, 'POST', `${requestId}/submit`, {}));
    expect(look.sent).toBe(false);
    expect(look.flags.map((f: any) => f.kind)).toEqual(['overlap']);
    expect((await stateOf(c)).state).toBe('with_customer');
    const confirmedFlags = look.flags.map((f: any) => f.key);
    expect(
      ok(await mine(c, 'POST', `${requestId}/submit`, { confirmedFlags })).sent
    ).toBe(true);
    let s = await stateOf(c);
    expect(s).toMatchObject({
      state: 'response_received',
      request: { state: 'received' },
      flags: [{ kind: 'overlap', confirmed: true }],
    });
    // Sent: the client cannot change it any more.
    expect((await save(c, requestId, 1, [])).status).toBe(409);

    // A requested document that is missing is no statement that none exists.
    const [one1, two] = s.intervals;
    expect(two.evidenceRequest).toBe('Degree certificate');
    expect(two.draft).not.toContain(NO_EVIDENCE_DE);
    expect(
      (
        await staff(c, 'POST', `/review/${two.id}`, {
          version: two.version,
          germanText: `Zeitraum. ${NO_EVIDENCE_DE}`,
          evidenceIds: [],
        })
      ).body.code
    ).toBe('no_statement');
    // English words are not sent.
    expect(
      (
        await staff(c, 'POST', `/review/${one1.id}`, {
          version: one1.version,
          germanText: one1.draft,
          evidenceIds: [],
        })
      ).body.code
    ).toBe('untranslated');
    expect((await staff(c, 'POST', '/approve')).status).toBe(409);
    expect(await w.candidates(c)).toEqual([]);

    s = await approved(c);
    expect(s.responses).toHaveLength(1);
    // Approving twice is one reply.
    ok(await staff(c, 'POST', '/approve'));
    expect((await stateOf(c)).responses).toHaveLength(1);
    let list = await w.candidates(c);
    expect(list.map((x) => x.source).sort()).toEqual([
      'clarification',
      ...Array(5).fill('client_file'),
    ]);
    expect(list.find((x) => x.source === 'clarification').answer).toContain(
      'Sehr geehrte Damen und Herren'
    );
    // Approving records nothing as sent.
    const dispatches = () =>
      db
        .select()
        .from(documentDispatches)
        .where(eq(documentDispatches.claimId, c.id));
    expect(await dispatches()).toEqual([]);

    await w.forward(c, list);
    s = await stateOf(c);
    expect(s).toMatchObject({
      state: 'response_received',
      request: { state: 'accepted' },
    });
    expect(s.responses[0].forwardedOn).toBe(todayBerlin());
    expect(await statusOf(actionId)).toBe('done');
    expect(await w.candidates(c)).toEqual([]);
    // One record and one draft for the client.
    expect(await dispatches()).toHaveLength(1);
    expect(
      await db
        .select()
        .from(clientUpdateTasks)
        .where(eq(clientUpdateTasks.claimId, c.id))
    ).toHaveLength(1);

    // Later the office wants the degree: only that item goes back.
    const reason = 'Please add your degree certificate';
    ok(
      await staff(c, 'POST', '/return', {
        items: [{ id: s.intervals[1].id, reason, evidenceOnly: true }],
        dueDate: inDays(14),
      })
    );
    s = await stateOf(c);
    expect(s.intervals.map((i: any) => i.status)).toEqual([
      'accepted',
      'evidence',
    ]);
    expect(s.responses).toHaveLength(1);
    expect(s.intervals[0].evidence).toHaveLength(5);
    // The answer stays; only a document or the statement can be added.
    expect((await save(c, requestId, 1, [second[0]])).body.code).toBe(
      'evidence_only'
    );
    expect((await save(c, requestId, 0, first)).status).toBe(409);
    ok(await save(c, requestId, 1, second, { noEvidence: true }));
    expect(ok(await mine(c, 'POST', `${requestId}/submit`, {})).sent).toBe(
      true
    );
    s = await approved(c);
    expect(s.responses).toHaveLength(2);
    expect(s.responses[0].germanText).toContain(NO_EVIDENCE_DE);
    expect(s.responses[0].germanText).toContain('Ergänzend');
    expect(s.responses[0].germanText).not.toContain('2013');
    // The first reply and its record are as they were.
    expect(s.responses[1].forwardedOn).toBe(todayBerlin());
    list = await w.candidates(c);
    expect(list.map((x) => x.source)).toEqual(['clarification']);

    // The refund claim kept its state and dates through all of it.
    const after = await one(claimsTable, eq(claimsTable.id, c.id));
    for (const k of [
      'status',
      'workflowState',
      'submittedAt',
      'lawFirmCaseState',
    ])
      expect([k, after[k]]).toEqual([k, before[k]]);
    // Every version of the answers is in the history.
    const history = await db
      .select()
      .from(clarificationEvents)
      .where(eq(clarificationEvents.clarificationId, s.id));
    expect(
      history.filter((e: any) => e.action === 'interval_answered')
    ).toHaveLength(4);
  });

  it('asks nothing before every check, and one claim has one at a time', async () => {
    const c = await newCase();
    const { letterId, actionId } = await w.started(c);
    expect(
      (await staff(c, 'POST', '/send', { checked: CHECKED.slice(1) })).body.code
    ).toBe('not_checked');
    expect((await stateOf(c)).request).toBe(null);
    // The action is held until the Kontenklärung is finished or ended.
    expect(
      (
        await call(
          'case_manager',
          'POST',
          `/admin/letters/${letterId}/actions/${actionId}/settle`,
          { result: 'done', outcome: 'Done' }
        )
      ).body.code
    ).toBe('clarification_open');
    // A second letter about the same thing starts no second one.
    const second = await w.action(await w.letter(c, `${c.letter}\nErinnerung`));
    const { state } = ok(await staff(c, 'GET'));
    expect(state.startable).toMatchObject([{ actionId: second }]);
    expect(
      (await staff(c, 'POST', '/start', { actionId: second })).body.code
    ).toBe('already_open');

    // Ended with a reason: the action is settled with it.
    ok(await staff(c, 'POST', '/cancel', { reason: 'The office withdrew it' }));
    expect(await statusOf(actionId)).toBe('not_needed');
    expect((await stateOf(c)).state).toBe('ended');
    ok(await staff(c, 'POST', '/start', { actionId: second }));
    expect((await stateOf(c)).state).toBe('internal_review');
  });

  it('belongs to its client and to staff', async () => {
    const [a, b] = [await newCase(), await newCase()];
    const { requestId } = await w.asked(a);
    expect((await mine(b, 'GET', requestId)).status).toBe(404);
    expect((await mine(b, 'POST', `${requestId}/submit`, {})).status).toBe(404);
    for (const who of ['caller', 'client', 'firm'] as const)
      expect(
        (await call(who, 'GET', `/admin/clarifications/claims/${a.id}`)).status,
        who
      ).toBe(403);
    // The ordinary buttons of a request do not reach it.
    for (const path of ['accept', 'close', 'reopen'])
      expect(
        (
          await call(
            'case_manager',
            'POST',
            `/admin/client-requests/${requestId}/${path}`,
            { reason: 'x', note: 'x' }
          )
        ).body.code,
        path
      ).toBe('clarification');
    // A file by its content, not by its name.
    const form = new FormData();
    form.set('file', new File(['<html>'], 'proof.pdf'));
    form.set('intervalId', (await stateOf(a)).intervals[0].id);
    expect((await mine(a, 'POST', `${requestId}/files`, form)).status).toBe(
      400
    );
  });

  it('takes what the client says on the phone, with a note and the answer before', async () => {
    const c = await newCase();
    await w.started(c);
    const s = await stateOf(c);
    const body = {
      version: s.intervals[0].version,
      activities: [activity({ from: '2013', to: '2014' })],
      noEvidence: true,
    };
    const path = `/intervals/${s.intervals[0].id}`;
    expect((await staff(c, 'PUT', path, body)).status).toBe(400);
    const told = { via: 'phone', note: 'Call on Monday' };
    ok(await staff(c, 'PUT', path, { ...body, ...told }));
    // Two people at once: the second is told, nothing is overwritten.
    expect((await staff(c, 'PUT', path, { ...body, ...told })).body.code).toBe(
      'changed'
    );
    const all = { note: 'All said on the phone', checked: CHECKED };
    expect((await staff(c, 'POST', '/answered', all)).body.code).toBe(
      'missing'
    );
    ok(
      await staff(c, 'PUT', `/intervals/${s.intervals[1].id}`, {
        version: s.intervals[1].version,
        activities: [],
        explanation: 'Travelled',
        noEvidence: false,
        ...told,
      })
    );
    for (const p of s.periods)
      ok(
        await staff(c, 'PUT', `/periods/${p.id}`, {
          version: p.version,
          answer: 'confirmed',
          ...told,
        })
      );
    ok(await staff(c, 'POST', '/answered', all));
    const now = await stateOf(c);
    expect(now).toMatchObject({
      state: 'response_received',
      request: { state: 'received' },
    });
    expect(now.intervals[0].draft).toContain(NO_EVIDENCE_DE);
    expect(
      now.events.find((e: any) => e.action === 'interval_answered').via
    ).toBe('phone');
    // Corrected after the review: the text has to be read again.
    await approved(c);
    const { version } = (await stateOf(c)).intervals[0];
    ok(
      await staff(c, 'PUT', path, {
        ...body,
        version,
        noEvidence: false,
        ...told,
      })
    );
    expect(await w.candidates(c)).toEqual([]);
    expect((await staff(c, 'POST', '/approve')).status).toBe(409);
  });

  it('without the official form staff cannot ask for it', async () => {
    const c = await newCase();
    await w.started(c);
    const r = await staff(c, 'PUT', '/record', {
      scope: 'gaps',
      useA0111: true,
      periods: [],
      intervals: [],
    });
    expect(r.body.code).toBe('no_template');
  });

  it('the A0111 is authorised as shown, and again after a correction', async () => {
    a0111.template = await testA0111();
    vi.spyOn(LawFirmService, 'loadClientSignature').mockResolvedValue({
      png: PNG,
    } as never);
    const c = await newCase();
    const [sig] = await db
      .insert(signatures)
      .values({
        userId: c.userId,
        signatureData: 'x',
        signatureType: 'drawn',
        ipAddress: '203.0.113.1',
      } as never)
      .returning();
    signatureIds.push(sig.id);
    await db
      .update(claimsTable)
      .set({ signatureId: sig.id })
      .where(eq(claimsTable.id, c.id));
    const { requestId } = await w.asked(c, { useA0111: true });
    await w.confirmPeriods(c, requestId);
    ok(await save(c, requestId, 0, [activity({ from: '2013', to: '2014' })]));
    ok(await save(c, requestId, 1, [activity({ from: '2016', to: '2016' })]));
    let view = ok(await mine(c, 'GET', requestId)).clarification;
    // All questions, also with "I don't know".
    const prepare = () => mine(c, 'POST', `${requestId}/form`);
    expect((await prepare()).body.code).toBe('missing');
    const answers = Object.fromEntries(
      view.form.questions.map((q: any) => [q.key, { answer: 'unknown' }])
    );
    ok(
      await mine(c, 'PUT', `${requestId}/questions`, {
        version: view.form.version,
        answers,
      })
    );
    const { form } = ok(await prepare());
    const submit = (id: string, confirmed = true) =>
      mine(c, 'POST', `${requestId}/submit`, { form: { id, confirmed } });
    expect((await submit(form.formId, false)).status).toBe(400);
    // An answer changed after the form was shown: that version is no good.
    ok(
      await save(c, requestId, 1, [activity({ from: '2016-01', to: '2016' })])
    );
    expect((await submit(form.formId)).body.code).toBe('form_changed');
    const { form: fresh } = ok(await prepare());
    expect(ok(await submit(fresh.formId)).sent).toBe(true);

    let s = await stateOf(c);
    expect(s.form).toMatchObject({ signedVersion: 2 });
    expect(s.form.versions.map((v: any) => v.state)).toEqual([
      'authorised',
      'superseded',
    ]);
    s = await approved(c);
    expect((await w.candidates(c)).map((x) => x.source)).toEqual([
      'clarification',
      'clarification_form',
    ]);

    // Staff correct what is on the form: it needs a new authorisation.
    const i = s.intervals[1];
    ok(
      await staff(c, 'PUT', `/intervals/${i.id}`, {
        version: i.version,
        activities: [
          activity({ from: '2016', to: '2016', institution: 'New' }),
        ],
        noEvidence: false,
        via: 'email',
        note: 'E-mail of today',
      })
    );
    s = await stateOf(c);
    expect(s.form.signedVersion).toBe(null);
    const j = s.intervals[1];
    ok(
      await staff(c, 'POST', `/review/${j.id}`, {
        version: j.version,
        germanText: j.draft,
        evidenceIds: [],
      })
    );
    expect((await staff(c, 'POST', '/approve')).body.code).toBe('not_signed');
    ok(await staff(c, 'POST', '/return', { items: [], sign: true }));
    view = ok(await mine(c, 'GET', requestId)).clarification;
    expect(view.form.signed).toBe(false);
    const { form: third } = ok(await prepare());
    expect(ok(await submit(third.formId)).sent).toBe(true);
    ok(await staff(c, 'POST', '/approve'));
    const forms = await db
      .select()
      .from(clarificationForms)
      .where(eq(clarificationForms.clarificationId, s.id))
      .orderBy(desc(clarificationForms.version));
    // The signed one from before is kept, marked as out of date.
    expect(forms.map((f: any) => [f.state, !!f.signedDocumentId])).toEqual([
      ['authorised', true],
      ['superseded', true],
      ['superseded', false],
    ]);
    expect(
      await db
        .select()
        .from(clarificationResponses)
        .where(eq(clarificationResponses.clarificationId, s.id))
    ).toHaveLength(2);
  });

  /** Answered in the account; `files` go with the second period. */
  async function answeredCase(files: string[] = []) {
    const c = await newCase();
    const ids = await w.asked(c);
    const { requestId } = ids;
    await w.confirmPeriods(c, requestId);
    ok(await save(c, requestId, 0, [activity({ from: '2013', to: '2014' })]));
    ok(await save(c, requestId, 1, [activity({ from: '2016', to: '2016' })]));
    const { intervals } = await stateOf(c);
    for (const name of files)
      ok(
        await mine(
          c,
          'POST',
          `${requestId}/files`,
          upload({ intervalId: intervals[1].id }, name)
        )
      );
    ok(await mine(c, 'POST', `${requestId}/submit`, {}));
    return { c, ...ids };
  }

  it('documents are enclosed only when chosen, and named', async () => {
    const { c } = await answeredCase(['degree.png', 'other.png']);
    let s = await stateOf(c);
    const [first, second] = s.intervals;
    expect(second.draft).not.toContain('beigefügt');
    const review = (i: any, germanText: string, evidenceIds: string[]) =>
      staff(c, 'POST', `/review/${i.id}`, {
        version: i.version,
        germanText,
        evidenceIds,
      });
    const said = 'Nachweise zu diesem Zeitraum sind beigefügt.';
    for (const i of [first, second])
      expect((await review(i, said, [])).body.code).toBe('no_documents');
    expect((await review(second, 'Zeitraum 2016:', [])).body.code).toBe(
      'no_text'
    );
    const degree = second.evidence.find(
      (e: any) => e.fileName === 'degree.png'
    );
    ok(await review(second, second.draft, [degree.id]));
    s = await stateOf(c);
    for (const i of [...s.periods, s.intervals[0]])
      ok(await review(i, i.draft, []));
    ok(await staff(c, 'POST', '/approve'));
    const [reply] = (await stateOf(c)).responses;
    expect(reply.germanText).toContain(
      'Folgender Nachweis zu diesem Zeitraum ist beigefügt:\n– degree.png'
    );
    expect(reply.germanText).not.toContain('other.png');
    expect(reply.germanText.match(/beigefügt/g)).toHaveLength(1);

    // Nothing chosen after all: a new reply, without the sentence.
    const now = (await stateOf(c)).intervals[1];
    ok(await review(now, now.draft, []));
    ok(await staff(c, 'POST', '/approve'));
    const [next] = (await stateOf(c)).responses;
    expect(next.version).toBe(2);
    expect(next.germanText).not.toContain('beigefügt');
  });

  it('nothing is answered or uploaded once the claim has ended', async () => {
    type Case = Awaited<ReturnType<typeof newCase>>;
    const status = (value: string) => (c: Case) =>
      db
        .update(claimsTable)
        .set({ status: value })
        .where(eq(claimsTable.id, c.id));
    const endings: [string, (c: Case) => Promise<unknown>][] = [
      ['rejected', status('rejected')],
      ['completed', status('completed')],
      [
        'withdrawn',
        (c) =>
          db.insert(contractWithdrawals).values({
            claimId: c.id,
            userId: c.userId,
            policyVersion: 'test',
            declarationText: 'test',
          }),
      ],
    ];
    for (const [how, end] of endings) {
      const c = await newCase();
      const { requestId, actionId } = await w.asked(c);
      ok(await save(c, requestId, 0, [activity({ from: '2013' })]));
      const { clarification } = ok(await mine(c, 'GET', requestId));
      const [i] = clarification.intervals;
      const [p] = clarification.periods;
      const stored = w.files.size;
      await end(c);
      for (const [method, path, body] of [
        [
          'PUT',
          `intervals/${i.id}`,
          { version: i.version, activities: [], noEvidence: true },
        ],
        ['PUT', `periods/${p.id}`, { version: p.version, answer: 'confirmed' }],
        ['POST', 'files', upload({ intervalId: i.id })],
        ['POST', 'submit', {}],
      ] as const) {
        const r = await mine(c, method, `${requestId}/${path}`, body);
        expect([r.status, r.body.code], `${how} ${path}`).toEqual([
          409,
          'claim_ended',
        ]);
        expect(JSON.stringify(r.body)).toContain('Your claim has ended');
      }
      expect(w.files.size).toBe(stored);
      expect(ok(await mine(c, 'GET', requestId)).clarification.state).toBe(
        'closed'
      );
      // Staff see it as ended, and cannot enter an answer either.
      const s = await stateOf(c);
      expect(s).toMatchObject({ state: 'ended', endedWithClaim: how });
      expect(s.endReason).toContain(how);
      // (with access to the closed case, which the routes check first).
      const actor = { id: w.ids.case_manager, email: '', role: 'admin' };
      await expect(
        savePeriod(
          c.id,
          p.id,
          {
            version: p.version,
            answer: 'confirmed',
            correctedFrom: null,
            correctedTo: null,
            comment: null,
          },
          { actorId: actor.id, via: 'phone', note: 'Call' }
        )
      ).rejects.toMatchObject({ code: 'claim_ended' });
      // The letter's action is not stuck: staff can still end it.
      expect(await statusOf(actionId)).toBe('open');
      await cancel(c.id, 'Claim ended', actor as never);
      expect(await statusOf(actionId)).toBe('not_needed');
    }
  });

  it('"Ask again" with a new office deadline moves the client and the tasks', async () => {
    const { c, actionId, requestId } = await answeredCase();
    const s = await stateOf(c);
    expect(s.officeDeadline).toBe(inDays(60));
    const again = (over: object) =>
      staff(c, 'POST', '/return', {
        items: [{ id: s.intervals[1].id, reason: 'Your degree, please' }],
        ...over,
      });
    // After the old deadline: only with the new one.
    expect((await again({ dueDate: inDays(80) })).body.code).toBe(
      'after_office_deadline'
    );
    expect(
      (await again({ dueDate: inDays(95), officeDeadline: inDays(90) })).body
        .code
    ).toBe('after_office_deadline');
    ok(await again({ dueDate: inDays(80), officeDeadline: inDays(90) }));
    expect(await stateOf(c)).toMatchObject({
      state: 'with_customer',
      officeDeadline: inDays(90),
      request: { dueDate: inDays(80) },
    });
    expect(
      await one(clientRequests, eq(clientRequests.id, requestId))
    ).toMatchObject({ officeDeadline: inDays(90), dueDate: inDays(80) });
    expect(await w.taskOf(`letter_action:${actionId}`)).toMatchObject({
      status: 'open',
      dueDate: inDays(80),
      hardDeadline: inDays(90),
    });
    expect(ok(await mine(c, 'GET', requestId)).clarification.dueDate).toBe(
      inDays(80)
    );
  });

  it('a new deadline counts over the one of a later letter, also without a client date', async () => {
    const { c, actionId } = await answeredCase();
    const later = await w.letter(c, `${c.letter}\nErinnerung`);
    await db.insert(letterActionLinks).values({
      actionId,
      letterId: later,
      role: 'reminder',
      deadline: inDays(20),
    } as never);
    const s = await stateOf(c);
    expect(s.officeDeadline).toBe(inDays(20));
    ok(
      await staff(c, 'POST', '/return', {
        items: [{ id: s.intervals[1].id, reason: 'Your degree, please' }],
        officeDeadline: inDays(90),
      })
    );
    expect((await stateOf(c)).officeDeadline).toBe(inDays(90));
    expect(await w.taskOf(`letter_action:${actionId}`)).toMatchObject({
      status: 'open',
      dueDate: inDays(90),
      hardDeadline: inDays(90),
    });
  });

  it('the check on what a request accepts keeps the values of every lane', async () => {
    const statements = readFileSync(
      join(__dirname, '../drizzle/migrations/0138_clarification_requests.sql'),
      'utf8'
    ).split('--> statement-breakpoint');
    const undo = new Error('undo');
    await db
      .transaction(async (tx: any) => {
        for (let n = 0; n < 2; n++) {
          for (const q of statements) await tx.execute(sql.raw(q));
          const result = await tx.execute(
            sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'client_requests_accepts_check'`
          );
          const rows = result.rows ?? result;
          expect(rows).toHaveLength(1);
          expect(
            [...rows[0].def.matchAll(/'(\w+)'/g)].map((m: any) => m[1]).sort()
          ).toEqual([
            'both',
            'children',
            'files',
            'questions',
            'signature',
            'text',
          ]);
        }
        throw undo;
      })
      .catch((e: unknown) => {
        if (e !== undo) throw e;
      });
  });

  it('shows the client only the chosen pages of the letter', async () => {
    const doc = await PDFDocument.create();
    for (const n of [100, 200, 300]) doc.addPage([n, 100]);
    const bytes = await doc.save();
    const out = await PDFDocument.load(await pagesOf(bytes, [3, 2]));
    expect(out.getPages().map((p) => p.getWidth())).toEqual([200, 300]);
    await expect(pagesOf(bytes, [4])).rejects.toThrow('3 pages');
  });
});
