/**
 * Recording a rejection by the pension office, its objection deadline and
 * the three choices, against PostgreSQL (launch tasks 92–95).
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
import { and, eq, like } from 'drizzle-orm';
import { db } from '../utils/db';
import { letterWorld } from '../test/letters';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import {
  drvRejectionEvents,
  drvRejectionMessages,
  drvRejections,
} from '../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { payoutDecisions } from '../drizzle/schema/payout';
import {
  clientLetters,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import { clientRequests } from '../drizzle/schema/client-requests';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { lockClaim } from '../services/client-requests/store';
import { claimCase } from '../services/client-updates/case-columns';
import { ClientMessagesService } from '../services/client-messages';
import { ClientUpdatesService } from '../services/client-updates';
import { askForNextUpdate } from '../services/next-update-task';
import * as mail from '../services/client-updates/emails/send';
import { formatLongDate } from '../services/client-updates/schedule';
import { publishedStatuses } from '../services/drv-rejections/published';
import { eligibilityDecisions } from '../drizzle/schema/eligibility-decisions';
import { PayoutFlowService } from '../services/payout-flow';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';

const w = letterWorld();
const today = todayBerlin();
const inDays = (n: number) => addDaysIso(today, n);

beforeAll(() => w.start());
afterAll(async () => {
  await db.delete(staffTasks).where(eq(staffTasks.sourceType, 'drv_rejection'));
  await w.stop();
});

const REJECTED =
  'Ihr Antrag auf Beitragserstattung wird abgelehnt. Die Wartezeit ist nicht erfuellt.';
const posted = {
  lawFirmSubmittedAt: new Date(Date.now() - 60 * 86_400_000),
  lawFirmRef: 'AZ-TEST-1',
};

const received = {
  receivedAt: inDays(-2),
  objectionDeadline: inDays(28),
  clientReviewBy: inDays(21),
};

async function rejectedCase(over: object = {}) {
  const c = await w.newCase({ ...posted, ...over });
  const letter = await w.clientLetter(
    c,
    c.letter.replace(/Bitte senden.*/, REJECTED)
  );
  return { c, letter, row: await rowOf(letter.id) };
}
const rowOf = (letterId: string) =>
  w.one(drvRejections, eq(drvRejections.letterId, letterId));
const task = (kind: string, id: string) => w.taskOf(`${kind}:${id}`);
const claim = (id: string) => w.one(claimsTable, eq(claimsTable.id, id));

const input = (over: object = {}) => ({
  version: 1,
  decisionDate: inDays(-5),
  officeReference: 'REF 1',
  filedOn: inDays(-60),
  filingReference: 'AZ-TEST-1',
  reason: 'waiting_period',
  nextAction: 'schedule_resubmission',
  ownerId: w.ids.case_manager,
  nextDate: inDays(7),
  resubmitFrom: inDays(200),
  ...over,
});
const record = (letterId: string, over: object = {}, who: any = 'manager') =>
  w.call(
    who,
    'POST',
    `/admin/rejections/letters/${letterId}/record`,
    input(over)
  );
const post = (path: string, body: object, who: any = 'manager') =>
  w.call(who, 'POST', `/admin/rejections/${path}`, body);
const deadline = (id: string, body: object, who: any = 'manager') =>
  w.call(who, 'PUT', `/admin/rejections/${id}/deadline`, body);

/** The client was given this date in an e-mail: only then is it shown. */
const promised = (claimId: string, date: string) =>
  db.insert(clientUpdateTasks).values({
    claimId,
    kind: 'client_update_draft',
    trigger: 'contact',
    templateKey: 'T1',
    assignedTo: 'Team',
    dueDate: inDays(-1),
    status: 'sent',
    sentAt: new Date(Date.now() - 86_400_000),
    promisedUpdateDate: date,
  });

describe('a letter that may be a rejection', () => {
  it('alarms at once and waits for a manager', async () => {
    const { c, letter, row } = await rejectedCase();
    expect(letter).toMatchObject({ letterType: 'rejection', claimId: c.id });
    expect(row).toMatchObject({ state: 'possible', claimId: c.id });
    expect(await task('rejection_review', row.id)).toMatchObject({
      status: 'open',
      priority: 'urgent',
      claimId: c.id,
    });
    expect(await task('objection_deadline', row.id)).toMatchObject({
      status: 'open',
      priority: 'urgent',
      hardDeadline: null,
    });
    // Nothing for the client, nothing on the claim.
    expect((await claim(c.id)).status).toBe('submitted');
    const handled = await w.call(
      'case_manager',
      'POST',
      `/admin/letters/${letter.id}/complete`,
      { action: 'mark_handled', note: 'Read' }
    );
    expect(handled).toMatchObject({
      status: 409,
      body: { code: 'possible_rejection' },
    });
  });

  it('alarms before the letter has a claim; a deadline can be entered', async () => {
    const c = await w.newCase(posted);
    const letter = await w.clientLetter(
      c,
      `Deutsche Rentenversicherung\n${REJECTED}`
    );
    expect(letter.claimId).toBeNull();
    const row = await rowOf(letter.id);
    expect(row.state).toBe('possible');
    const early = await record(letter.id);
    expect(early).toMatchObject({ status: 409, body: { code: 'not_filed' } });
    const r = await deadline(row.id, {
      version: row.version,
      notificationDate: inDays(-3),
      objectionDeadline: inDays(10),
    });
    expect(r.body.rejection.deadline).toMatchObject({
      alert: 'near',
      objectionDeadline: inDays(10),
    });
    expect(await task('objection_deadline', row.id)).toMatchObject({
      priority: 'urgent',
      hardDeadline: inDays(10),
    });
  });

  it('leaves ordinary letters and older letters alone', async () => {
    const c = await w.newCase(posted);
    const plain = await w.clientLetter(c, c.letter);
    expect(await rowOf(plain.id)).toBeUndefined();
    const { letter, row } = await rejectedCase();
    await db.delete(drvRejections).where(eq(drvRejections.id, row.id));
    await db
      .update(lawFirmLetters)
      .set({ createdAt: new Date('2026-01-05T10:00:00Z') })
      .where(eq(lawFirmLetters.id, letter.id));
    await StaffTaskSources.letterReceived(db, letter.id);
    expect(await rowOf(letter.id)).toBeUndefined();
    // By hand it can still be recorded.
    expect((await record(letter.id, { version: null })).status).toBe(200);
  });

  it('alarms when staff correct the kind of a letter to "rejection"', async () => {
    const c = await w.newCase(posted);
    const letter = await w.clientLetter(c, c.letter);
    expect(await rowOf(letter.id)).toBeUndefined();
    const corrected = await w.call(
      'case_manager',
      'POST',
      `/admin/letters/${letter.id}/facts`,
      { field: 'kind', value: 'rejection' }
    );
    expect(corrected.status).toBe(200);
    const row = await rowOf(letter.id);
    expect(row).toMatchObject({ state: 'possible', claimId: c.id });
    expect(await task('rejection_review', row.id)).toMatchObject({
      status: 'open',
      priority: 'urgent',
    });
  });

  it('"not a rejection" needs a reason and frees the letter', async () => {
    const { letter, row } = await rejectedCase();
    const path = `${row.id}/not-a-rejection`;
    expect((await post(path, { version: 1 })).status).toBe(400);
    const r = await post(path, { version: 1, reason: 'A general notice' });
    expect(r.body.rejection.state).toBe('dismissed');
    expect((await task('rejection_review', row.id)).status).toBe('cancelled');
    expect((await task('objection_deadline', row.id)).status).toBe('cancelled');
    const handled = await w.call(
      'case_manager',
      'POST',
      `/admin/letters/${letter.id}/complete`,
      { action: 'mark_handled', note: 'Read' }
    );
    expect(handled.status).toBe(200);
  });
});

describe('recording', () => {
  it('stores the record, handles the letter, stops the updates only', async () => {
    const { c, letter, row } = await rejectedCase();
    await db
      .update(claimCase)
      .set({ submissionDate: inDays(-60), nextClientUpdateDue: inDays(4) })
      .where(eq(claimCase.id, c.id));
    const [routine, contact] = await db
      .insert(clientUpdateTasks)
      .values(
        ['scheduled', 'contact'].map((trigger) => ({
          claimId: c.id,
          kind: 'client_update_draft' as const,
          status: 'open' as const,
          trigger,
          templateKey: 'M1',
          assignedTo: 'Case manager',
          dueDate: today,
          draftSubject: 'An update',
          draftBody: 'We are still waiting.',
        })) as any
      )
      .returning();
    const states = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, c.id));
    const r = await record(letter.id);
    expect(r.status).toBe(200);
    expect(r.body.rejection).toMatchObject({
      state: 'recorded',
      version: 2,
      reason: 'waiting_period',
      nextAction: 'schedule_resubmission',
      resubmitFrom: inDays(200),
      owner: { id: w.ids.case_manager },
      deadline: { alert: 'unverified' },
    });
    expect((await task('rejection_review', row.id)).status).toBe('done');
    expect((await task('objection_deadline', row.id)).status).toBe('open');
    expect(await task('rejection_next', row.id)).toMatchObject({
      status: 'open',
      type: 'general',
      ownerId: w.ids.case_manager,
      dueDate: inDays(7),
    });
    expect((await task('drv_letter', letter.id)).status).toBe('done');
    const now = await w.one(claimCase, eq(claimCase.id, c.id));
    expect(now).toMatchObject({
      status: 'submitted',
      clientUpdateStopReason: 'office_rejection',
      nextClientUpdateDue: inDays(4),
      decisionReceivedAt: null,
    });
    const after = async (id: string) =>
      (await w.one(clientUpdateTasks, eq(clientUpdateTasks.id, id))).status;
    expect(await after(routine.id)).toBe('cancelled');
    expect(await after(contact.id)).toBe('open');
    // A leftover "still waiting" draft cannot go out.
    const sent = await ClientUpdatesService.sendTask(contact.id, {
      id: w.ids.case_manager,
      email: 'case@example.com',
    });
    expect(sent.sent).toBe(false);
    // Never a refund decision, and no trace in the client's own history.
    expect(
      await db
        .select()
        .from(payoutDecisions)
        .where(eq(payoutDecisions.claimId, c.id))
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(claimWorkflowStates)
        .where(eq(claimWorkflowStates.claimId, c.id))
    ).toHaveLength(states.length);
  });

  it('checks reason, next step, dates, owner and version', async () => {
    const { letter } = await rejectedCase();
    const refused = async (over: object, status = 400) =>
      expect((await record(letter.id, over)).status).toBe(status);
    await refused({ nextAction: 'request_evidence' });
    await refused({ reason: 'other', nextAction: 'refer' });
    await refused({ resubmitFrom: null });
    await refused({ resubmitFrom: today });
    await refused({ decisionDate: inDays(1) });
    await refused({ filedOn: inDays(-1) });
    await refused({ nextDate: inDays(-1) });
    await refused({ ownerId: w.ids.caller });
    await refused({ ownerId: w.ids.client });
    await refused({
      reason: 'pension_entitlement',
      nextAction: 'explain_close',
    });
    await refused({ version: 7 }, 409);
    await refused({ version: null }, 409);
    expect((await record(letter.id)).status).toBe(200);
    // The other manager had the page open.
    expect((await record(letter.id)).status).toBe(409);
  });

  it('a changed record moves its next step', async () => {
    const { letter, row } = await rejectedCase();
    await record(letter.id);
    const r = await record(letter.id, {
      version: 2,
      reason: 'other',
      reasonNote: 'Two periods are unclear',
      nextAction: 'refer',
      ownerId: w.ids.manager,
      nextDate: inDays(2),
    });
    expect(r.body.rejection).toMatchObject({
      nextAction: 'refer',
      resubmitFrom: null,
    });
    expect(await task('rejection_next', row.id)).toMatchObject({
      ownerId: w.ids.manager,
      dueDate: inDays(2),
      title: expect.stringContaining('assessed'),
    });
  });

  it('takes the client’s copy of the decision out of the payout check', async () => {
    const c = await w.newCase(posted);
    const [doc] = await db
      .insert((await import('../drizzle/schema/shared')).documents)
      .values({
        userId: c.userId,
        fileName: 'decision.pdf',
        fileType: 'application/pdf',
        fileSize: 10,
        s3Key: `test/${c.id}.pdf`,
        documentType: 'drv_letter',
        status: 'completed',
      })
      .returning();
    const [d] = await db
      .insert(payoutDecisions)
      .values({
        claimId: c.id,
        documentId: doc.id,
        source: 'client_upload',
        ...received,
        createdBy: c.userId,
      } as any)
      .returning();
    const [letter] = await db
      .insert(lawFirmLetters)
      .values({
        channel: 'client_decision',
        documentId: doc.id,
        fileName: 'decision.pdf',
        fileType: 'application/pdf',
        fileSize: 10,
        fileSha256: 'x'.repeat(64),
        s3Key: doc.s3Key,
        sourceType: 'payout_decision',
        sourceId: d.id,
        knownClaimId: c.id,
        claimId: c.id,
        status: 'matched',
        matchReason: 'known_case',
        ocrStatus: 'done',
        ocrText: REJECTED,
        nextStepStatus: 'pending',
      })
      .returning();
    await StaffTaskSources.letterReceived(db, letter.id);
    const row = await rowOf(letter.id);
    expect(row.state).toBe('possible');
    expect((await record(letter.id)).status).toBe(200);
    const source = async () =>
      (await w.one(payoutDecisions, eq(payoutDecisions.id, d.id))).source;
    expect(await source()).toBe('upload_rejected');
    // The client is not asked for "the real decision".
    expect(await PayoutFlowService.rejectedClientUpload(c.id)).toBeNull();
    await post(`${row.id}/not-a-rejection`, { version: 2, reason: 'Mistake' });
    expect(await source()).toBe('client_upload');
    expect(
      (await w.one(lawFirmLetters, eq(lawFirmLetters.id, letter.id)))
        .nextStepStatus
    ).toBe('pending');
  });

  it('refuses a letter that is recorded as a refund decision', async () => {
    const { c, letter } = await rejectedCase();
    await db.insert(payoutDecisions).values({
      claimId: c.id,
      documentId: letter.documentId,
      source: 'admin',
      ...received,
    } as any);
    expect(await record(letter.id)).toMatchObject({
      status: 409,
      body: { code: 'is_refund_decision' },
    });
  });

  it('undone, the updates go on', async () => {
    const { c, letter, row } = await rejectedCase();
    await record(letter.id);
    const r = await post(`${row.id}/not-a-rejection`, {
      version: 2,
      reason: 'Read again: a request for papers',
    });
    expect(r.status).toBe(200);
    const now = await w.one(claimCase, eq(claimCase.id, c.id));
    expect(now.clientUpdateStopReason).toBeNull();
    expect((await task('drv_letter', letter.id)).status).toBe('open');
    expect((await task('rejection_next', row.id)).status).toBe('cancelled');
  });
});

describe('the objection deadline', () => {
  const dates = (n: number) => ({
    notificationDate: inDays(-4),
    objectionDeadline: inDays(n),
  });

  it('is entered by a person, both dates, and can be corrected', async () => {
    const { letter, row } = await rejectedCase();
    await record(letter.id);
    const bad = (body: object) => deadline(row.id, { version: 2, ...body });
    expect((await bad({ ...dates(20), notificationDate: null })).status).toBe(
      400
    );
    expect(
      (await bad({ ...dates(20), notificationDate: inDays(1) })).status
    ).toBe(400);
    expect((await bad(dates(-9))).status).toBe(400);
    const r = await bad(dates(40));
    expect(r.body.rejection.deadline).toMatchObject({
      alert: 'monitoring',
      verifiedBy: { id: w.ids.manager },
    });
    let t = await task('objection_deadline', row.id);
    expect(t).toMatchObject({ priority: 'normal', hardDeadline: inDays(40) });
    expect(t.dueDate <= inDays(40)).toBe(true);
    await deadline(row.id, {
      version: 3,
      notificationDate: null,
      objectionDeadline: null,
    });
    t = await task('objection_deadline', row.id);
    expect(t).toMatchObject({ priority: 'urgent', hardDeadline: null });
  });

  it('becomes urgent 14 days before, and stays so when it passed', async () => {
    const { letter, row } = await rejectedCase();
    await record(letter.id);
    await deadline(row.id, { version: 2, ...dates(15) });
    const t = () => task('objection_deadline', row.id);
    expect((await t()).priority).toBe('normal');
    const move = async (days: number) => {
      await db
        .update(drvRejections)
        .set({ objectionDeadline: inDays(days) })
        .where(eq(drvRejections.id, row.id));
      await StaffTaskSources.refresh(db, await t());
      return t();
    };
    expect(await move(14)).toMatchObject({
      priority: 'urgent',
      title: expect.stringContaining('near'),
    });
    expect(await move(-1)).toMatchObject({
      status: 'open',
      priority: 'urgent',
      title: expect.stringContaining('passed'),
    });
  });

  it('outlives the closing of the claim and of other tasks', async () => {
    const { c, letter, row } = await rejectedCase();
    await record(letter.id);
    await db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, c.id));
    await ClientUpdatesService.onStatusChanged(c.id, 'rejected');
    const next = await task('rejection_next', row.id);
    await db
      .update(staffTasks)
      .set({ status: 'done' })
      .where(eq(staffTasks.id, next.id));
    await StaffTaskSources.closeStale();
    expect((await task('objection_deadline', row.id)).status).toBe('open');
  });
});

describe('the three choices', () => {
  const choose = (id: string, body: object, who: any = 'manager') =>
    post(`${id}/disposition`, body, who);

  it('need a recorded rejection', async () => {
    const { row } = await rejectedCase();
    const r = await choose(row.id, { version: 1, disposition: 'under_review' });
    expect(r).toMatchObject({ status: 409, body: { code: 'not_recorded' } });
  });

  it('"under review" keeps the monitoring', async () => {
    const { letter, row } = await rejectedCase();
    await record(letter.id);
    const r = await choose(row.id, { version: 2, disposition: 'under_review' });
    expect(r.body.rejection.disposition.value).toBe('under_review');
    expect((await task('objection_deadline', row.id)).status).toBe('open');
  });

  it('"no objection" needs a reason and ends this deadline only', async () => {
    const { c, letter, row } = await rejectedCase();
    await record(letter.id);
    expect(
      (await choose(row.id, { version: 2, disposition: 'no_objection' })).status
    ).toBe(400);
    await choose(row.id, {
      version: 2,
      disposition: 'no_objection',
      reason: 'The decision is right',
    });
    expect((await task('objection_deadline', row.id)).status).toBe('done');
    expect((await task('rejection_next', row.id)).status).toBe('open');
    expect((await claim(c.id)).status).toBe('submitted');
    // Taken back: the alarm is there again.
    await choose(row.id, { version: 3, disposition: 'under_review' });
    expect((await task('objection_deadline', row.id)).status).toBe('open');
  });

  it('"submitted" needs the real filing date and a proof', async () => {
    const { c, letter, row } = await rejectedCase();
    await record(letter.id);
    const base = { version: 2, disposition: 'objection_submitted' };
    const refused = async (over: object) =>
      expect((await choose(row.id, { ...base, ...over })).status).toBe(400);
    await refused({});
    await refused({ filedOn: inDays(-1) });
    await refused({ filedOn: inDays(1), evidenceLetterId: letter.id });
    // The rejection itself proves nothing, nor does a letter of another claim.
    await refused({ filedOn: inDays(-1), evidenceLetterId: letter.id });
    const other = await rejectedCase();
    await refused({ filedOn: inDays(-1), evidenceLetterId: other.letter.id });
    const proof = await w.clientLetter(c, c.letter);
    const r = await choose(row.id, {
      ...base,
      filedOn: inDays(-1),
      evidenceLetterId: proof.id,
    });
    expect(r.body.rejection.disposition).toMatchObject({
      value: 'objection_submitted',
      filedOn: inDays(-1),
    });
    expect((await task('objection_deadline', row.id)).status).toBe('done');
    const events = await db
      .select({ action: drvRejectionEvents.action })
      .from(drvRejectionEvents)
      .where(eq(drvRejectionEvents.rejectionId, row.id))
      .orderBy(drvRejectionEvents.createdAt);
    expect(events.map((e: any) => e.action)).toEqual([
      'found',
      'recorded',
      'disposition_objection_submitted',
      'objection_started',
      'message_written',
    ]);
  });

  it('takes the proof as a file', async () => {
    const { letter, row } = await rejectedCase();
    await record(letter.id);
    const form = new FormData();
    form.set('version', '2');
    form.set('disposition', 'objection_submitted');
    form.set('filedOn', inDays(-1));
    form.set('file', w.pdf(null));
    const r = await choose(row.id, form);
    expect(r.status).toBe(200);
    const now = await w.one(drvRejections, eq(drvRejections.id, row.id));
    expect(now.objectionEvidenceId).toBeTruthy();
  });
});

describe('who may', () => {
  it('managers decide, case managers read, callers see nothing', async () => {
    const { c, letter, row } = await rejectedCase();
    const paths: [string, string, object][] = [
      ['POST', `/admin/rejections/letters/${letter.id}/record`, input()],
      [
        'POST',
        `/admin/rejections/${row.id}/not-a-rejection`,
        { version: 1, reason: 'x' },
      ],
      [
        'PUT',
        `/admin/rejections/${row.id}/deadline`,
        {
          version: 1,
          notificationDate: inDays(-1),
          objectionDeadline: inDays(20),
        },
      ],
      [
        'POST',
        `/admin/rejections/${row.id}/disposition`,
        { version: 1, disposition: 'under_review' },
      ],
    ];
    for (const who of ['case_manager', 'caller', 'client', 'firm'] as const)
      for (const [method, path, body] of paths)
        expect([who, (await w.call(who, method, path, body)).status]).toEqual([
          who,
          403,
        ]);
    const read = await w.call(
      'case_manager',
      'GET',
      `/admin/rejections/claims/${c.id}`
    );
    expect(read.body).toMatchObject({
      allowed: { decide: false, send: true },
      rejections: [{ id: row.id, state: 'possible' }],
    });
    for (const who of ['caller', 'client', 'firm'] as const)
      expect(
        (await w.call(who, 'GET', `/admin/rejections/claims/${c.id}`)).status
      ).toBe(403);
  });
});

describe('telling the client', () => {
  const send = vi.spyOn(mail, 'sendClientUpdateEmail');
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue(true);
  });
  afterAll(() => send.mockRestore());

  const owner = (c: any) => ClientUpdatesService.getAccountCase(c.userId);
  async function recordedCase(over: object = {}) {
    const { c, letter, row } = await rejectedCase();
    const r = await record(letter.id, over);
    expect(r.status).toBe(200);
    return { c: await claim(c.id), letter, id: row.id };
  }
  const write = async (id: string, promisedDate: string | null = null) =>
    (await post(`${id}/message`, { promisedDate }, 'case_manager')).body
      .rejection.message.draft;
  const sendIt = (id: string, version = 1, who: any = 'case_manager') =>
    post(`${id}/message/send`, { version }, who);
  /** With the tick for these open requests. */
  const sendNamed = (id: string, namedRequests: string[]) =>
    post(`${id}/message/send`, { version: 1, namedRequests }, 'case_manager');
  const openRequestsOn = async (c: any) =>
    (await w.call('case_manager', 'GET', `/admin/rejections/claims/${c.id}`))
      .body.rejections[0].message.openRequests ?? [];
  const ask = (claimId: string, exec: any = db) =>
    exec.insert(clientRequests).values({
      claimId,
      kind: 'custom',
      button: 'Upload',
      text: 'Please upload your passport',
      state: 'open',
    } as any);

  it('is a draft first; e-mail, text, file and status come together', async () => {
    const { c, letter, id } = await recordedCase();
    // As if the office had sent it to us: the client never uploaded it.
    await db
      .delete(clientLetters)
      .where(eq(clientLetters.documentId, letter.documentId!));
    const draft = await write(id);
    expect(draft).toMatchObject({
      status: 'draft',
      clientStatus: 'Waiting for resubmission',
      closesClaim: false,
    });
    const date = formatLongDate(inDays(200));
    expect(draft.body).toContain(
      `we can resubmit your application from ${date}`
    );
    expect(draft.accountHeading).toContain(date);

    const before = await owner(c);
    expect(before!.rejection).toBeNull();
    expect(before!.documents.some((d) => d.id === letter.documentId)).toBe(
      false
    );
    expect((await publishedStatuses([c.id])).size).toBe(0);
    expect(send).not.toHaveBeenCalled();

    const r = await sendIt(id);
    expect(r.body).toMatchObject({ sent: true, problems: [] });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].subject).toBe(
      'An update on your German pension refund application'
    );
    const after = await owner(c);
    expect(after!.rejection).toMatchObject({
      status: 'waiting',
      heading: draft.accountHeading,
    });
    expect(
      after!.documents.filter((d) => d.id === letter.documentId)
    ).toHaveLength(1);
    expect(after!.updates[0]).toMatchObject({ subject: draft.subject });
    expect((await publishedStatuses([c.id])).get(c.id)?.label).toBe(
      'Waiting for resubmission'
    );
    // The claim goes on; nothing internal went out.
    expect((await claim(c.id)).status).toBe('submitted');
    expect((await sendIt(id)).status).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft when the e-mail fails, and sends the same one again', async () => {
    const { c, id } = await recordedCase();
    await write(id);
    send.mockResolvedValueOnce(false);
    const failed = await sendIt(id);
    expect(failed.body.sent).toBe(false);
    expect(failed.body.rejection.message.draft).toMatchObject({
      status: 'draft',
      lastError: 'The e-mail could not be sent',
    });
    expect((await owner(c))!.rejection).toBeNull();
    expect((await sendIt(id)).body.sent).toBe(true);
    expect(
      await db
        .select()
        .from(drvRejectionMessages)
        .where(eq(drvRejectionMessages.rejectionId, id))
    ).toHaveLength(1);
  });

  it('waits for a person after an interrupted send, without a second e-mail', async () => {
    const { c, id } = await recordedCase();
    await write(id);
    const interrupted = (at: Date) =>
      db
        .update(drvRejectionMessages)
        .set({ status: 'sending', sendingAt: at })
        .where(eq(drvRejectionMessages.rejectionId, id));
    await interrupted(new Date());
    const settle = () =>
      post(`${id}/message/delivery`, { delivered: true }, 'case_manager');
    expect((await settle()).status).toBe(409);
    await interrupted(new Date(Date.now() - 10 * 60_000));
    expect((await sendIt(id)).status).toBe(409);
    expect((await owner(c))!.rejection).toBeNull();
    expect((await settle()).body.sent).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect((await owner(c))!.rejection?.status).toBe('waiting');
  });

  it('names the promised day, and does not go out without one', async () => {
    const { c, id } = await recordedCase({
      reason: 'disputed_entitlement',
      nextAction: 'refer',
      resubmitFrom: null,
    });
    await write(id);
    const without = await sendIt(id);
    expect(without.body.sent).toBe(false);
    expect(without.body.problems).toContain(
      'Enter the day the client hears from us again'
    );
    expect(send).not.toHaveBeenCalled();
    const draft = await write(id, inDays(14));
    expect(draft.body).toContain(formatLongDate(inDays(14)));
    expect((await sendIt(id)).body.sent).toBe(true);
    expect((await owner(c))!.rejection).toMatchObject({
      status: 'reviewing',
      promisedDate: inDays(14),
    });
    expect(await w.one(claimCase, eq(claimCase.id, c.id))).toMatchObject({
      nextClientUpdateDue: inDays(14),
    });
  });

  it('is checked again when the record changed since it was written', async () => {
    const { id } = await recordedCase();
    const draft = await write(id);
    const row = await w.one(drvRejections, eq(drvRejections.id, id));
    await deadline(id, {
      version: row.version,
      notificationDate: inDays(-3),
      objectionDeadline: inDays(27),
    });
    expect((await sendIt(id)).body.sent).toBe(false);
    const saved = await w.call(
      'case_manager',
      'PUT',
      `/admin/rejections/${id}/message`,
      { ...draft, body: `${draft.body}\n\nPS` }
    );
    expect(saved.body.rejection.message.draft).toMatchObject({
      version: 2,
      outdated: false,
    });
    expect((await sendIt(id, 1)).status).toBe(409);
    expect((await sendIt(id, 2)).body.sent).toBe(true);
  });

  it('closes the claim with the message, in the name of who approved it', async () => {
    const { c, id } = await recordedCase({
      reason: 'pension_entitlement',
      nextAction: 'explain_close',
      resubmitFrom: null,
      approveClosing: true,
    });
    await write(id);
    expect((await claim(c.id)).status).toBe('submitted');
    const r = await sendIt(id);
    expect(r.body).toMatchObject({ sent: true, problems: [] });
    expect((await claim(c.id)).status).toBe('rejected');
    const [decision] = await db
      .select()
      .from(eligibilityDecisions)
      .where(eq(eligibilityDecisions.claimId, c.id));
    expect(decision).toMatchObject({
      kind: 'closed_office_rejection',
      decidedBy: w.ids.manager,
    });
    expect((await owner(c))!.rejection?.heading).toBe(
      'You qualify for a German pension'
    );
    // The deadline is watched all the same.
    expect((await task('objection_deadline', id)).status).toBe('open');
  });

  it('is for staff who may write to clients', async () => {
    const { id } = await recordedCase();
    expect((await post(`${id}/message`, {}, 'caller')).status).toBe(403);
  });

  // ------------------------------------------------ review fixes (31 Dec)

  it('drops a wrong entry from the account and leaves the client to a person', async () => {
    const { c, id } = await recordedCase();
    await write(id);
    expect((await sendIt(id)).body.sent).toBe(true);
    const stop = () => w.one(claimCase, eq(claimCase.id, c.id));
    expect((await stop()).clientUpdateStopReason).toBe('office_rejection');
    const { version } = await w.one(drvRejections, eq(drvRejections.id, id));
    const undo = (body: object, who: any = 'manager') =>
      post(`${id}/not-a-rejection`, { version, ...body }, who);
    expect((await undo({ reason: '' })).status).toBe(400);
    expect((await undo({ reason: 'x' }, 'case_manager')).status).toBe(403);
    expect((await undo({ reason: 'Read the wrong page' })).status).toBe(200);

    expect(await stop()).toMatchObject({
      clientUpdateStoppedAt: null,
      clientUpdateStopReason: null,
    });
    expect((await owner(c))!.rejection).toBeNull();
    expect((await publishedStatuses([c.id])).size).toBe(0);
    const tasks = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.claimId, c.id));
    expect(
      tasks.filter(
        (t: any) =>
          t.title === 'Tell the client the rejection entry was wrong' &&
          t.status === 'open'
      )
    ).toMatchObject([{ ownerId: w.ids.case_manager }]);
    // Only the first message ever went out.
    expect(send).toHaveBeenCalledTimes(1);
    const log = await db
      .select()
      .from(drvRejectionEvents)
      .where(eq(drvRejectionEvents.rejectionId, id));
    expect(log.find((e: any) => e.action === 'not_a_rejection')).toMatchObject({
      actorId: w.ids.manager,
      details: { reason: 'Read the wrong page', clientWasTold: true },
    });
  });

  it('takes a wrong entry back on a claim it closed; the updates go on when that is open again', async () => {
    const { c, id } = await recordedCase({
      reason: 'pension_entitlement',
      nextAction: 'explain_close',
      resubmitFrom: null,
      approveClosing: true,
    });
    await write(id);
    await sendIt(id);
    expect((await claim(c.id)).status).toBe('rejected');
    const { version } = await w.one(drvRejections, eq(drvRejections.id, id));
    expect(
      (await post(`${id}/not-a-rejection`, { version, reason: 'Wrong' })).status
    ).toBe(200);
    await ClientUpdatesService.onStatusChanged(c.id, 'submitted');
    expect(await w.one(claimCase, eq(claimCase.id, c.id))).toMatchObject({
      clientUpdateStoppedAt: null,
    });
  });

  it('leaves the promised date in the account until the client is told', async () => {
    const { c, letter } = await rejectedCase();
    const due = inDays(8);
    await db
      .update(claimCase)
      .set({ submissionDate: inDays(-60), nextClientUpdateDue: due })
      .where(eq(claimCase.id, c.id));
    await promised(c.id, due);
    const shown = async () => (await owner(c))!.nextUpdate.date;
    expect(await shown()).toBe(due);
    const { id } = (await record(letter.id)).body.rejection;
    expect(await shown()).toBe(due);
    await write(id);
    expect(await shown()).toBe(due);
    expect((await sendIt(id)).body.sent).toBe(true);
    expect(await shown()).toBeNull();
  });

  it('keeps the promised date for staff, who may promise another one', async () => {
    const { c, letter } = await rejectedCase();
    const due = inDays(8);
    await db
      .update(claimCase)
      .set({ submissionDate: inDays(-60), nextClientUpdateDue: due })
      .where(eq(claimCase.id, c.id));
    expect((await record(letter.id)).status).toBe(200);
    const context = await ClientMessagesService.getContext(c.id);
    expect(context!.nextUpdate).toEqual({ current: due, ended: false });
    const next = inDays(12);
    expect(
      await ClientMessagesService.datesProblem(c.id, {
        subject: 'Your case',
        body: `We write to you again by ${formatLongDate(next)}.`,
        promisedUpdateDate: next,
      })
    ).toBeNull();
    // The rejection has a task of its own: no second one for the date.
    await askForNextUpdate(db, c.id, new Date(), null);
    const asked = await db
      .select({ id: staffTasks.id })
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, c.id),
          like(staffTasks.dedupeKey, 'next_update_date:%')
        )
      );
    expect(asked).toEqual([]);
  });

  it.each(['no_objection', 'objection_submitted'])(
    '"%s" does not take the date away either',
    async (disposition) => {
      const { c, letter } = await rejectedCase();
      await db
        .update(claimCase)
        .set({ submissionDate: inDays(-60), nextClientUpdateDue: inDays(8) })
        .where(eq(claimCase.id, c.id));
      await promised(c.id, inDays(8));
      const { id, version } = (await record(letter.id)).body.rejection;
      const form = new FormData();
      form.append('version', String(version));
      form.append('disposition', disposition);
      form.append('reason', 'Clear');
      if (disposition === 'objection_submitted') {
        form.append('filedOn', today);
        form.append('file', w.pdf(null));
      }
      expect((await post(`${id}/disposition`, form)).status).toBe(200);
      expect((await owner(c))!.nextUpdate.date).toBe(inDays(8));
    }
  );

  it('never says "nothing to do" in the objection e-mail while a request is open', async () => {
    const objection = async () => {
      const r = await recordedCase({
        reason: 'disputed_entitlement',
        nextAction: 'refer',
        resubmitFrom: null,
      });
      const { version } = await w.one(
        drvRejections,
        eq(drvRejections.id, r.id)
      );
      const form = new FormData();
      form.append('version', String(version));
      form.append('disposition', 'objection_submitted');
      form.append('filedOn', today);
      form.append('file', w.pdf(null));
      expect((await post(`${r.id}/disposition`, form)).status).toBe(200);
      return r;
    };
    const { c, id } = await objection();
    const draft = await write(id, inDays(28));
    expect(draft.body).toContain('nothing you need to do at this stage');
    await ask(c.id);
    const refused = await sendIt(id);
    expect(refused.body.sent).toBe(false);
    expect(refused.body.problems.join()).toContain(
      'nothing to do while a request to the client is open'
    );
    expect(send).not.toHaveBeenCalled();

    const again = await write(id, inDays(28));
    expect(again.body).not.toContain('nothing you need to do');
    expect(again.body).toContain('what we have asked you for in your account');
    const named = (await openRequestsOn(c)).map((q: any) => q.key);
    expect((await sendNamed(id, named)).body).toMatchObject({
      sent: true,
      problems: [],
    });
  });

  // ------------------------------------------------ second review (31 Dec)

  it('marks the old message as sent in error in "All updates", with the day', async () => {
    const { c, id } = await recordedCase();
    const draft = await write(id);
    await sendIt(id);
    const sent = (await owner(c))!.updates;
    expect(sent).toHaveLength(1);
    expect(sent[0].sentInErrorOn ?? null).toBeNull();
    const { version } = await w.one(drvRejections, eq(drvRejections.id, id));
    await post(`${id}/not-a-rejection`, { version, reason: 'Wrong page' });
    // Still there to read, and nothing new went out.
    expect((await owner(c))!.updates).toMatchObject([
      { subject: draft.subject, body: draft.body, sentInErrorOn: today },
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends with an open request only when the text is confirmed to name it', async () => {
    const { c, id } = await recordedCase();
    await ask(c.id);
    await write(id);
    const [open] = await openRequestsOn(c);
    for (const named of [[], ['another:1']]) {
      const refused = await sendNamed(id, named);
      expect(refused.body.sent).toBe(false);
      expect(refused.body.problems.join()).toContain(
        'confirm that the text names what the client still has to do'
      );
    }
    expect(open).toMatchObject({ text: 'Please upload your passport' });
    expect(send).not.toHaveBeenCalled();
    // A second request was opened after the tick.
    await ask(c.id);
    expect((await sendNamed(id, [open.key])).body.sent).toBe(false);
    const all = (await openRequestsOn(c)).map((q: any) => q.key);
    expect((await sendNamed(id, all)).body.sent).toBe(true);
  });

  it('sees a request that is being opened while it sends', async () => {
    const { c, id } = await recordedCase();
    await write(id);
    let sending!: ReturnType<typeof sendIt>;
    await db.transaction(async (tx: any) => {
      await lockClaim(tx, c.id);
      await ask(c.id, tx);
      sending = sendIt(id);
      // Past its first checks, which cannot see the request yet.
      await new Promise((done) => setTimeout(done, 700));
    });
    expect((await sending).body.sent).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(
      await w.one(
        drvRejectionMessages,
        eq(drvRejectionMessages.rejectionId, id)
      )
    ).toMatchObject({ status: 'draft' });
  });

  it('tells staff what to do instead of a routine update', async () => {
    const { c } = await recordedCase();
    const shown = await ClientUpdatesService.getAdminCase(c.id);
    expect(shown.templatesHeldReason).toContain('DRV rejection');
    expect(shown.templatesHeldReason).not.toContain('refund decision');
  });
});

describe('records again and copies', () => {
  const states = async (id: string) =>
    w.one(drvRejections, eq(drvRejections.id, id));

  it('recorded again after "not a rejection": a decision of its own', async () => {
    const { letter, row } = await rejectedCase();
    const { id } = row;
    let v = (await record(letter.id)).body.rejection.version;
    const dates = (version: number, days: number) =>
      deadline(id, {
        version,
        notificationDate: inDays(-3),
        objectionDeadline: inDays(days),
      });
    v = (await dates(v, 27)).body.rejection.version;
    v = (
      await post(`${id}/disposition`, {
        version: v,
        disposition: 'no_objection',
        reason: 'First decision',
      })
    ).body.rejection.version;
    expect((await task('objection_deadline', id)).status).toBe('done');
    v = (await post(`${id}/not-a-rejection`, { version: v, reason: 'Mistake' }))
      .body.rejection.version;

    const again = (await record(letter.id, { version: v })).body.rejection;
    expect(again).toMatchObject({
      state: 'recorded',
      disposition: null,
      deadline: { alert: 'unverified', objectionDeadline: null },
    });
    expect(await task('objection_deadline', id)).toMatchObject({
      status: 'open',
      priority: 'urgent',
    });
    expect((await dates(again.version, 5)).body.rejection.deadline.alert).toBe(
      'near'
    );
    expect(await task('objection_deadline', id)).toMatchObject({
      status: 'open',
      hardDeadline: inDays(5),
    });
    const log = await db
      .select()
      .from(drvRejectionEvents)
      .where(eq(drvRejectionEvents.rejectionId, id));
    expect(
      log.find((e: any) => e.action === 'not_a_rejection')!.details
    ).toMatchObject({
      disposition: 'no_objection',
      dispositionReason: 'First decision',
      objectionDeadline: inDays(27),
    });
  });

  it('a lost deadline task comes back once, a settled one does not', async () => {
    const { letter, row } = await rejectedCase();
    const v = (await record(letter.id)).body.rejection.version;
    const key = `objection_deadline:${row.id}`;
    const all = () =>
      db.select().from(staffTasks).where(eq(staffTasks.dedupeKey, key));
    await db
      .update(staffTasks)
      .set({ status: 'done' })
      .where(eq(staffTasks.dedupeKey, key));
    await StaffTaskSources.daily();
    expect(await all()).toMatchObject([{ status: 'open' }]);
    await db.delete(staffTasks).where(eq(staffTasks.dedupeKey, key));
    await StaffTaskSources.daily();
    await StaffTaskSources.daily();
    expect(await all()).toMatchObject([{ status: 'open', priority: 'urgent' }]);
    await post(`${row.id}/disposition`, {
      version: v,
      disposition: 'no_objection',
      reason: 'Clear',
    });
    await StaffTaskSources.daily();
    expect(await all()).toMatchObject([{ status: 'done' }]);
  });

  it('a second copy is closed as a duplicate and changes nothing else', async () => {
    const { c, letter, row } = await rejectedCase();
    await record(letter.id);
    const copy = await w.clientLetter(
      c,
      c.letter.replace(/Bitte senden.*/, `${REJECTED} Kopie`)
    );
    const second = await rowOf(copy.id);
    expect(second.state).toBe('possible');
    const mark = (body: object, who: any = 'manager') =>
      post(`${second.id}/duplicate`, { version: second.version, ...body }, who);
    const other = await rejectedCase();
    await record(other.letter.id);
    expect((await mark({ of: other.row.id })).status).toBe(400);
    expect((await mark({ of: second.id })).status).toBe(400);
    expect((await mark({ of: row.id }, 'case_manager')).status).toBe(403);

    const before = await states(row.id);
    const caseBefore = await w.one(claimCase, eq(claimCase.id, c.id));
    const done = await mark({ of: row.id });
    expect(done.body.rejection).toMatchObject({
      state: 'dismissed',
      duplicateOf: row.id,
      dismissedReason: 'Duplicate of the recorded decision',
    });
    expect(await states(row.id)).toEqual(before);
    expect(await w.one(claimCase, eq(claimCase.id, c.id))).toEqual(caseBefore);
    for (const kind of ['rejection_review', 'objection_deadline'])
      expect((await task(kind, second.id)).status).toBe('cancelled');
    expect((await task('objection_deadline', row.id)).status).toBe('open');
    expect(
      await w.one(lawFirmLetters, eq(lawFirmLetters.id, copy.id))
    ).toMatchObject({
      nextStepStatus: 'done',
      handledNote: 'Duplicate of the recorded decision',
    });
    expect(
      (await mark({ of: row.id, version: second.version + 1 })).status
    ).toBe(409);
  });

  it('copies open again, once, when the first record is taken back', async () => {
    const { c, letter, row } = await rejectedCase();
    const { version } = (await record(letter.id)).body.rejection;
    const copy = await w.clientLetter(
      c,
      c.letter.replace(/Bitte senden.*/, `${REJECTED} Kopie`)
    );
    const second = await rowOf(copy.id);
    await post(`${second.id}/duplicate`, {
      version: second.version,
      of: row.id,
    });
    expect((await states(second.id)).state).toBe('dismissed');

    await post(`${row.id}/not-a-rejection`, { version, reason: 'Mistake' });
    expect(await states(second.id)).toMatchObject({
      state: 'possible',
      duplicateOf: null,
      dismissedReason: null,
    });
    await StaffTaskSources.daily();
    await StaffTaskSources.daily();
    for (const kind of ['rejection_review', 'objection_deadline'])
      expect(
        await db
          .select()
          .from(staffTasks)
          .where(eq(staffTasks.dedupeKey, `${kind}:${second.id}`))
      ).toMatchObject([{ status: 'open' }]);
    expect(
      await w.one(lawFirmLetters, eq(lawFirmLetters.id, copy.id))
    ).toMatchObject({ nextStepStatus: 'pending', handledAt: null });
    // The first one stays what the manager said it is.
    expect((await states(row.id)).state).toBe('dismissed');
    const again = await states(second.id);
    expect((await record(copy.id, { version: again.version })).status).toBe(
      200
    );
  });
});
