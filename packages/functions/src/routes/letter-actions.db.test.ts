/**
 * Several actions on one DRV letter (launch task 84, handover v1.2 ch. 05),
 * against PostgreSQL.
 */
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import {
  letterActionLinks,
  letterActions,
  letterReviews,
} from '../drizzle/schema/letter-actions';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { auditLogs } from '../drizzle/schema/shared';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { changeAllowedOnClosedCase } from '../middleware/closed-case-guard';
import {
  accountRequests,
  answerRequest,
  askForHelp,
  askForMoreTime,
} from '../services/client-requests/client';
import { StaffRequests } from '../services/client-requests/staff';
import { claimEmail } from '../services/client-requests/store';
import { dueDateKey } from '../services/client-reminders/office-requests';
import { runDocumentReminders } from '../services/client-reminders';
import { formatLongDate } from '../services/client-updates/schedule';
import { documentRemindersSettingSchema } from '../services/ops-settings';
import * as rawMail from '../services/payout-emails/send';
import { claimCase } from '../services/client-updates/case-columns';
import * as state from '../services/letter-actions/state';
import { helpKey, lateDateKey } from '../services/staff-tasks/client-requests';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { reopenLetter } from '../services/payout-flow/decision-check';
import { letterWorld } from '../test/letters';

const w = letterWorld();
const { call, one, taskOf, newCase, clientLetter } = w;

type Case = Awaited<ReturnType<typeof newCase>>;
const staff = () => ({
  id: w.ids.case_manager,
  email: `queue-case_manager-${w.tag}@example.com`,
});
const inDays = (n: number) => addDaysIso(todayBerlin(), n);
/** The office's letter, written so many days from today. */
const dated = (c: Case, days: number) =>
  c.letter.replace(
    /Datum: .*/,
    `Datum: ${inDays(days).split('-').reverse().join('.')}`
  );
const dbLetter = (id: string) => one(lawFirmLetters, eq(lawFirmLetters.id, id));
const actionTask = (id: string) => taskOf(`letter_action:${id}`);
const api = (method: string, letterId: string, path = '', body?: object) =>
  call(
    'case_manager',
    method,
    `/admin/letters/${letterId}/actions${path}`,
    body
  );
const complete = (id: string, body: object) =>
  call('case_manager', 'POST', `/admin/letters/${id}/complete`, body);
const handled = { action: 'mark_handled', note: 'Read and filed' };

/** A letter of the client's case, filed to it. */
async function filed(c: Case, text = c.letter) {
  const l = await clientLetter(c, text);
  if (!l.claimId)
    await call('case_manager', 'POST', `/admin/letters/${l.id}/assign`, {
      claimId: c.id,
    });
  const row = await dbLetter(l.id);
  expect(row).toMatchObject({ claimId: c.id, nextStepStatus: 'pending' });
  return row;
}
async function add(letterId: string, over: object = {}) {
  const id = randomUUID();
  const r = await api('POST', letterId, '', {
    id,
    kind: 'internal',
    title: 'Check the file',
    ...over,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.actions.find((a: any) => a.id === id);
}
const settle = (letterId: string, id: string, over: object = {}) =>
  api('POST', letterId, `/${id}/settle`, {
    result: 'done',
    outcome: 'Done and noted',
    ...over,
  });
const review = (letterId: string) =>
  api('POST', letterId, '/review', { note: 'Read, actions noted' });

beforeAll(() => w.start());
afterAll(() => w.stop());

describe('a letter without actions', () => {
  it('keeps the single next step', async () => {
    const l = await filed(await newCase());
    const { body } = await api('GET', l.id);
    expect(body).toMatchObject({ applicable: true, actions: [], review: null });
    const r = await complete(l.id, handled);
    expect(r.status).toBe(200);
    expect(r.body.letter).toMatchObject({
      nextStepStatus: 'done',
      nextStepAction: 'mark_handled',
      actions: null,
    });
    expect(await one(letterReviews, eq(letterReviews.letterId, l.id))).toBe(
      undefined
    );
    // Finished before there were actions: it stays finished.
    expect((await api('POST', l.id, '', { kind: 'internal' })).status).toBe(
      409
    );
    expect((await dbLetter(l.id)).nextStepStatus).toBe('done');
  });
});

describe('several actions', () => {
  it('closes only when every required action is settled', async () => {
    const l = await filed(await newCase());
    const p45 = await add(l.id, {
      title: 'P45',
      person: 'spouse',
      period: '2015–2018',
      officeDeadline: inDays(20),
      dueDate: inDays(6),
      ownerId: w.ids.manager,
    });
    const other = await add(l.id, { kind: 'follow_up', dueDate: inDays(9) });
    expect(p45).toMatchObject({ person: 'spouse', period: '2015–2018' });
    expect(await actionTask(p45.id)).toMatchObject({
      status: 'open',
      ownerId: w.ids.manager,
      dueDate: inDays(6),
      hardDeadline: inDays(20),
    });
    expect(await actionTask(other.id)).toMatchObject({
      dueDate: inDays(9),
      hardDeadline: null,
    });

    const refused = await complete(l.id, handled);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('actions_open');

    // One settled leaves the other, its clock and the review alone.
    expect((await settle(l.id, p45.id)).status).toBe(200);
    expect((await actionTask(p45.id)).status).toBe('done');
    expect(await actionTask(other.id)).toMatchObject({
      status: 'open',
      dueDate: inDays(9),
    });
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    expect((await taskOf(`drv_letter:${l.id}`)).status).toBe('open');

    await settle(l.id, other.id, {
      result: 'not_needed',
      outcome: 'Redundant',
    });
    // Not reviewed yet: a person still finishes the letter.
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    expect((await complete(l.id, handled)).status).toBe(200);
  });

  it('a finished review closes its own task only; the last action closes the letter', async () => {
    const l = await filed(await newCase());
    const a = await add(l.id, { dueDate: inDays(5) });
    const b = await add(l.id);
    const optional = await add(l.id, { required: false });
    expect((await review(l.id)).body).toMatchObject({
      finished: false,
      review: { note: 'Read, actions noted' },
    });
    expect((await taskOf(`drv_letter:${l.id}`)).status).toBe('done');
    expect(await actionTask(a.id)).toMatchObject({
      status: 'open',
      dueDate: inDays(5),
    });
    // The daily check does not bring the review back.
    await StaffTaskSources.letterChanged(db, l.id, {
      actorId: null,
      reason: 'Checked again',
    });
    expect((await taskOf(`drv_letter:${l.id}`)).status).toBe('done');

    await settle(l.id, a.id);
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    await settle(l.id, b.id);
    expect(await dbLetter(l.id)).toMatchObject({
      nextStepStatus: 'done',
      nextStepAction: 'mark_handled',
      handledNote: 'Read, actions noted',
    });
    expect((await actionTask(optional.id)).status).toBe('cancelled');

    // Settled by mistake: letter and task are open again, with their dates.
    const again = await api('POST', l.id, `/${a.id}/reopen`, {
      reason: 'The wrong page was sent',
    });
    expect(again.status).toBe(200);
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    expect(await actionTask(a.id)).toMatchObject({
      status: 'open',
      dueDate: inDays(5),
    });
  });

  it('an optional notice does not hold the letter up', async () => {
    const l = await filed(await newCase());
    const a = await add(l.id, { title: 'Withdrawal notice', required: false });
    expect((await review(l.id)).body.finished).toBe(true);
    expect((await dbLetter(l.id)).nextStepStatus).toBe('done');
    expect(await one(letterActions, eq(letterActions.id, a.id))).toMatchObject({
      status: 'not_needed',
    });
  });

  it('a repeated call adds nothing twice, and results need words', async () => {
    const l = await filed(await newCase());
    const a = await add(l.id);
    const twice = await api('POST', l.id, '', { id: a.id, kind: 'internal' });
    expect(twice.body.actions).toHaveLength(1);
    expect((await settle(l.id, a.id, { outcome: ' ' })).status).toBe(400);
    expect((await api('POST', l.id, '', { kind: 'no_action' })).status).toBe(
      400
    );
    expect((await api('POST', l.id, '', { kind: 'follow_up' })).status).toBe(
      400
    );
    // These have their own way in.
    for (const kind of ['request_documents', 'change_office'])
      expect((await api('POST', l.id, '', { kind })).status, kind).toBe(400);
    const filedOnly = await add(l.id, {
      kind: 'no_action',
      outcome: 'Insurance record, nothing asked',
    });
    expect(filedOnly).toMatchObject({ status: 'done', task: null });
  });

  it('dropping "required" needs a reason; owner and date go through the task', async () => {
    const l = await filed(await newCase());
    const a = await add(l.id);
    const patch = (body: object) => api('PATCH', l.id, `/${a.id}`, body);
    expect((await patch({ required: false })).status).toBe(400);
    expect(
      (
        await patch({
          dueDate: inDays(12),
          ownerId: w.ids.case_manager,
          reason: 'Agreed with the client',
        })
      ).status
    ).toBe(200);
    expect(await actionTask(a.id)).toMatchObject({
      dueDate: inDays(12),
      ownerId: w.ids.case_manager,
    });
    await review(l.id);
    expect(
      (await patch({ required: false, reason: 'Only an offer' })).status
    ).toBe(200);
    expect((await dbLetter(l.id)).nextStepStatus).toBe('done');
  });

  it('is not for callers, and its task cannot be closed past the action', async () => {
    const l = await filed(await newCase());
    const a = await add(l.id);
    expect(
      (await call('caller', 'GET', `/admin/letters/${l.id}/actions`)).status
    ).toBe(403);
    await StaffTaskSources.refresh(db, await actionTask(a.id));
    expect((await actionTask(a.id)).status).toBe('open');
  });

  it('a next step can be taken while others stay open', async () => {
    const l = await filed(await newCase());
    const a = await add(l.id);
    const notify = {
      action: 'notify_client',
      customerAction: 'Send the employer details',
      infoRequestSource: 'customer',
    };
    const r = await complete(l.id, notify);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.letter.nextStepStatus).toBe('pending');
    // Pressed again: the same draft. Another request is refused.
    const again = await complete(l.id, notify);
    expect(again.status).toBe(200);
    expect(again.body.result.taskId).toBe(r.body.result.taskId);
    expect(
      (await complete(l.id, { ...notify, customerAction: 'Send a payslip' }))
        .status
    ).toBe(409);
    expect((await actionTask(a.id)).status).toBe('open');
    await review(l.id);
    await settle(l.id, a.id);
    // The client was asked and has not answered.
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    const asked = await one(
      letterActions,
      and(
        eq(letterActions.letterId, l.id),
        eq(letterActions.kind, 'notify_client')
      )!
    );
    expect((await actionTask(asked.id)).status).toBe('open');
    expect((await settle(l.id, asked.id)).body.code).toBe('request_open');
    await StaffRequests.close(
      asked.clientRequestId,
      { reason: 'Came by post' },
      staff()
    );
    expect((await dbLetter(l.id)).nextStepStatus).toBe('done');
  });

  it('a decision taken back can be recorded again', async () => {
    const l = await filed(await newCase());
    await add(l.id);
    const [d] = await db
      .insert(letterActions)
      .values({
        letterId: l.id,
        claimId: l.claimId,
        kind: 'record_decision',
        title: 'Decision',
        status: 'done',
      })
      .returning();
    await db.transaction((tx: any) => reopenLetter(tx, l.documentId, staff()));
    expect((await one(letterActions, eq(letterActions.id, d.id))).status).toBe(
      'not_needed'
    );
  });

  it('a decision taken back after the review brings the review task back', async () => {
    const reviewTask = (id: string) => taskOf(`drv_letter:${id}`);
    const l = await filed(await newCase());
    await add(l.id);
    await db.insert(letterActions).values({
      letterId: l.id,
      claimId: l.claimId,
      kind: 'record_decision',
      title: 'Decision',
      status: 'done',
    });
    await review(l.id);
    expect((await reviewTask(l.id)).status).toBe('done');
    await db.transaction((tx: any) => reopenLetter(tx, l.documentId, staff()));
    expect(await one(letterReviews, eq(letterReviews.letterId, l.id))).toBe(
      undefined
    );
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    expect((await reviewTask(l.id)).status).toBe('open');

    // The safety net; letters without actions and waiting ones stay as they are.
    const plain = await filed(await newCase());
    const waiting = await filed(await newCase());
    await add(waiting.id);
    await review(waiting.id);
    for (const id of [l.id, plain.id])
      await db
        .update(staffTasks)
        .set({ status: 'done', closedAt: new Date() })
        .where(eq(staffTasks.dedupeKey, `drv_letter:${id}`));
    await StaffTaskSources.daily();
    expect((await reviewTask(l.id)).status).toBe('open');
    expect((await reviewTask(plain.id)).status).toBe('done');
    expect((await reviewTask(waiting.id)).status).toBe('done');
  });

  it('a refused change saves nothing; an allowed one saves all of it', async () => {
    const l = await filed(await newCase());
    const patch = (id: string) =>
      api('PATCH', l.id, `/${id}`, {
        required: false,
        ownerId: w.ids.manager,
        dueDate: inDays(12),
        reason: 'Only an offer',
      });
    const asManager = (id: string, over: object = {}) =>
      call('manager', 'POST', `/admin/letters/${l.id}/actions`, {
        id,
        kind: 'internal',
        dueDate: inDays(5),
        ...over,
      });
    const [theirs, free] = [randomUUID(), randomUUID()];
    expect((await asManager(theirs, { ownerId: w.ids.manager })).status).toBe(
      200
    );
    expect((await asManager(free)).status).toBe(200);
    // Whoever Settings names: this one has no owner.
    await db
      .update(staffTasks)
      .set({ ownerId: null })
      .where(eq(staffTasks.dedupeKey, `letter_action:${free}`));

    expect((await patch(theirs)).status).toBe(403);
    expect(
      await one(letterActions, eq(letterActions.id, theirs))
    ).toMatchObject({ required: true });
    expect(await actionTask(theirs)).toMatchObject({
      dueDate: inDays(5),
      ownerId: w.ids.manager,
    });

    const saved = await patch(free);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(await one(letterActions, eq(letterActions.id, free))).toMatchObject({
      required: false,
    });
    expect(await actionTask(free)).toMatchObject({
      dueDate: inDays(12),
      ownerId: w.ids.manager,
    });
  });

  it('a decision taken back also opens a letter its last step closed', async () => {
    const l = await filed(await newCase());
    await db.insert(letterActions).values({
      letterId: l.id,
      claimId: l.claimId,
      kind: 'record_decision',
      title: 'Decision',
      status: 'done',
    });
    const r = await complete(l.id, {
      action: 'notify_client',
      customerAction: 'We answer from the file',
      infoRequestSource: 'file',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await dbLetter(l.id)).toMatchObject({
      nextStepStatus: 'done',
      nextStepAction: 'notify_client',
    });
    await db.transaction((tx: any) => reopenLetter(tx, l.documentId, staff()));
    expect(await dbLetter(l.id)).toMatchObject({
      nextStepStatus: 'pending',
      nextStepAction: null,
    });
    expect((await taskOf(`drv_letter:${l.id}`)).status).toBe('open');
  });

  it.each([false, true])(
    'two clicks on "Notify client" prepare one draft (other actions: %s)',
    async (others) => {
      const c = await newCase();
      const l = await filed(c);
      if (others) await add(l.id);
      const click = () =>
        complete(l.id, {
          action: 'notify_client',
          customerAction: 'Send the employer details',
          infoRequestSource: 'customer',
        });
      const answers = await Promise.all([click(), click()]);
      // The second press gets the draft of the first.
      expect(answers.map((r) => r.status)).toEqual([200, 200]);
      expect(answers[0].body.result.taskId).toBe(answers[1].body.result.taskId);
      const of = (table: any) =>
        db.select().from(table).where(eq(table.claimId, c.id));
      expect(await of(clientUpdateTasks)).toHaveLength(1);
      expect(await of(clientRequests)).toHaveLength(1);
      expect((await dbLetter(l.id)).nextStepStatus).toBe(
        others ? 'pending' : 'done'
      );
    }
  );

  it('is not handed over with open work, and moves with its letter', async () => {
    const l = await filed(await newCase());
    const a = await add(l.id);
    expect(
      (
        await call(
          'case_manager',
          'POST',
          `/admin/letters/${l.id}/outside`,
          w.handoff()
        )
      ).status
    ).toBe(409);
    const target = await newCase();
    const moved = await call(
      'case_manager',
      'POST',
      `/admin/letters/${l.id}/assign`,
      { claimId: target.id }
    );
    expect(moved.status).toBe(200);
    expect((await actionTask(a.id)).claimId).toBe(target.id);
    expect((await one(letterActions, eq(letterActions.id, a.id))).claimId).toBe(
      target.id
    );
  });

  it('is not offered for a claim of another service', async () => {
    const c = await newCase();
    const l = await filed(c);
    await db
      .update(claimsTable)
      .set({ caseType: 'provider_refund' })
      .where(eq(claimsTable.id, c.id));
    expect((await api('GET', l.id)).body.applicable).toBe(false);
    expect((await api('POST', l.id, '', { kind: 'internal' })).status).toBe(
      409
    );
    expect((await complete(l.id, handled)).status).toBe(200);
  });
});

describe('requests to the client', () => {
  const ask = (c: Case, letterId: string, over: object = {}) =>
    StaffRequests.ask(
      c.id,
      {
        items: [
          { text: 'Please send your P45', accepts: 'files' },
          { text: 'Name your employer', accepts: 'text' },
        ],
        dueDate: inDays(10),
        letterId,
        ...over,
      },
      staff()
    );

  it('each request is one action, settled with it', async () => {
    const c = await newCase();
    const l = await filed(c);
    const { requestIds } = await ask(c, l.id);
    // Asked again by a second click: the same requests, the same actions.
    await ask(c, l.id);
    const { actions } = (await api('GET', l.id)).body;
    expect(actions.map((a: any) => a.kind).sort()).toEqual([
      'request_documents',
      'request_information',
    ]);
    await review(l.id);
    const [p45, employer] = requestIds.map((id) =>
      actions.find((a: any) => a.request.id === id)
    );
    // Settled where the answer is checked, not around it.
    expect((await settle(l.id, p45.id)).body.code).toBe('request_open');
    await db
      .update(clientRequests)
      .set({ state: 'received', receivedAt: new Date() })
      .where(eq(clientRequests.id, requestIds[0]));
    await StaffRequests.accept(requestIds[0], { note: 'Legible' }, staff());
    expect((await actionTask(p45.id)).status).toBe('done');
    // A partial reply leaves the rest as it is.
    expect((await actionTask(employer.id)).status).toBe('open');
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    await StaffRequests.close(
      requestIds[1],
      { reason: 'Found in the file' },
      staff()
    );
    expect((await dbLetter(l.id)).nextStepStatus).toBe('done');
    expect(
      await one(letterActions, eq(letterActions.id, employer.id))
    ).toMatchObject({ status: 'not_needed', outcome: 'Found in the file' });
    // Asked again: the letter comes back with it.
    await StaffRequests.reopen(
      requestIds[0],
      { reason: 'Page two is missing' },
      staff()
    );
    expect((await actionTask(p45.id)).status).toBe('open');
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
  });

  it('keeps a confirmation apart, and the letter on its claim', async () => {
    const c = await newCase();
    const l = await filed(c);
    await ask(c, l.id, {
      items: [{ text: 'Is this record correct?', accepts: 'text' }],
      letterAction: 'confirm_with_client',
    });
    expect((await api('GET', l.id)).body.actions[0].kind).toBe(
      'confirm_with_client'
    );
    const target = await newCase();
    const moved = await call(
      'case_manager',
      'POST',
      `/admin/letters/${l.id}/assign`,
      { claimId: target.id }
    );
    expect(moved.body.code).toBe('request_open');
    expect((await dbLetter(l.id)).claimId).toBe(c.id);
  });

  it('goes by the dates of the request, corrected or longer', async () => {
    const c = await newCase();
    const l = await filed(c);
    const { requestIds } = await ask(c, l.id, {
      items: [{ text: 'Please send your P45', accepts: 'files' }],
      officeDeadline: inDays(20),
    });
    const action = async () => (await api('GET', l.id)).body.actions[0];
    const { id } = await action();
    expect(await actionTask(id)).toMatchObject({
      dueDate: inDays(10),
      hardDeadline: inDays(20),
    });
    await StaffRequests.setDates(
      requestIds[0],
      { officeDeadline: inDays(15), reason: 'Mistyped' },
      staff()
    );
    expect(await action()).toMatchObject({ currentDeadline: inDays(15) });
    expect(await actionTask(id)).toMatchObject({
      dueDate: inDays(10),
      hardDeadline: inDays(15),
    });
    expect(
      (await action()).history.find((h: any) => h.event === 'corrected')
    ).toMatchObject({
      text: 'Mistyped',
      details: { from: inDays(20), to: inDays(15) },
    });
    await StaffRequests.setDates(
      requestIds[0],
      { dueDate: inDays(11), reason: 'One day more' },
      staff()
    );
    expect((await actionTask(id)).dueDate).toBe(inDays(11));

    const { userId } = await one(claimsTable, eq(claimsTable.id, c.id));
    await askForMoreTime(userId, requestIds[0], inDays(13));
    expect((await actionTask(id)).dueDate).toBe(inDays(13));
  });

  /** Both read it: the action with its task, the request with its own. */
  async function officeDate(c: Case, letterId: string, requestId: string) {
    const action = (await api('GET', letterId)).body.actions[0];
    const { requests } = await StaffRequests.list(c.id);
    const seen = {
      action: action.currentDeadline,
      task: (await actionTask(action.id)).hardDeadline,
      request: requests.find((r) => r.id === requestId)!.officeDeadline,
      requestTask: (await taskOf(helpKey(requestId))).hardDeadline,
    };
    expect(new Set(Object.values(seen)).size, JSON.stringify(seen)).toBe(1);
    return seen.action;
  }

  it('has one office date with its action, whatever is corrected', async () => {
    const c = await newCase();
    const l = await filed(c);
    const {
      requestIds: [requestId],
    } = await ask(c, l.id, {
      items: [{ text: 'Please send your P45', accepts: 'files' }],
      officeDeadline: inDays(20),
    });
    const { userId } = await one(claimsTable, eq(claimsTable.id, c.id));
    await askForHelp(userId, requestId, 'Which page?');
    const date = () => officeDate(c, l.id, requestId);
    expect(await date()).toBe(inDays(20));

    const { id } = (await api('GET', l.id)).body.actions[0];
    const change = (body: object) => api('PATCH', l.id, `/${id}`, body);
    await change({ officeDeadline: inDays(16), reason: 'Mistyped' });
    expect(await date()).toBe(inDays(16));

    const reminder = await filed(c, dated(c, -2));
    await api('POST', reminder.id, '/links', {
      actionId: id,
      role: 'reminder',
      deadline: inDays(12),
    });
    expect(await date()).toBe(inDays(12));

    // The first letter's date, corrected or cleared, leaves the newer alone.
    for (const officeDeadline of [inDays(18), null]) {
      await StaffRequests.setDates(
        requestId,
        { officeDeadline, reason: 'Mistyped' },
        staff()
      );
      expect(await date()).toBe(inDays(12));
    }
    expect(
      await one(letterActionLinks, eq(letterActionLinks.actionId, id))
    ).toMatchObject({ deadline: inDays(12) });
    // By name the first letter, by default the one that counts.
    await change({
      officeDeadline: inDays(25),
      deadlineLetterId: l.id,
      reason: 'Read again',
    });
    expect(await date()).toBe(inDays(12));
    expect(
      (await one(clientRequests, eq(clientRequests.id, requestId)))
        .officeDeadline
    ).toBe(inDays(25));
    await change({ officeDeadline: inDays(13), reason: 'Read again' });
    expect(await date()).toBe(inDays(13));
    expect(
      (
        await change({
          officeDeadline: inDays(13),
          deadlineLetterId: randomUUID(),
          reason: 'x',
        })
      ).status
    ).toBe(404);
  });

  it('its first date, corrected, leaves the date of a newer reminder', async () => {
    const c = await newCase();
    const l = await filed(c);
    const {
      requestIds: [requestId],
    } = await ask(c, l.id, {
      items: [{ text: 'Please send your P45', accepts: 'files' }],
      officeDeadline: inDays(20),
    });
    const { id } = (await api('GET', l.id)).body.actions[0];
    const reminder = await filed(c, dated(c, -2));
    await api('POST', reminder.id, '/links', {
      actionId: id,
      role: 'reminder',
      deadline: inDays(12),
    });
    await StaffRequests.setDates(
      requestId,
      { officeDeadline: inDays(18), reason: 'Mistyped' },
      staff()
    );
    const [action] = (await api('GET', l.id)).body.actions;
    expect(action.currentDeadline).toBe(inDays(12));
    expect((await actionTask(id)).hardDeadline).toBe(inDays(12));
    expect(
      await one(letterActionLinks, eq(letterActionLinks.actionId, id))
    ).toMatchObject({ deadline: inDays(12) });
  });

  describe('the client’s date and a deadline that moves', () => {
    /** Asked for in 15 days, with the office's date in 20. */
    async function asked(client = 15, office = 20) {
      const c = await newCase();
      const l = await filed(c);
      const {
        requestIds: [requestId],
      } = await ask(c, l.id, {
        items: [{ text: 'Please send your P45', accepts: 'text' }],
        dueDate: inDays(client),
        officeDeadline: inDays(office),
      });
      const { id } = (await api('GET', l.id)).body.actions[0];
      const { userId } = await one(claimsTable, eq(claimsTable.id, c.id));
      const moved = async (days: number) => {
        const r = await api('PATCH', l.id, `/${id}`, {
          officeDeadline: inDays(days),
          reason: 'Read again',
        });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      };
      const late = async () => ({
        task: await taskOf(lateDateKey(requestId)),
        shown: (await StaffRequests.list(c.id)).requests.find(
          (r) => r.id === requestId
        )!.clientDateTooLate,
      });
      return { c, l, id, requestId, userId, moved, late };
    }
    /** Drafts to the client, and what was sent or logged. */
    const mails = async (claimId: string) =>
      [
        await db
          .select()
          .from(clientUpdateTasks)
          .where(eq(clientUpdateTasks.claimId, claimId)),
        await db
          .select()
          .from(clientContactLog)
          .where(eq(clientContactLog.claimId, claimId)),
      ].map((rows) => rows.length);

    it('earlier than the client’s date: one task, also when it moves twice', async () => {
      const { c, id, requestId, late, moved } = await asked();
      expect(await late()).toEqual({ task: undefined, shown: false });
      const before = await mails(c.id);

      const reminder = await filed(c, dated(c, -2));
      await api('POST', reminder.id, '/links', {
        actionId: id,
        role: 'reminder',
        deadline: inDays(12),
      });
      const first = await late();
      expect(first).toMatchObject({
        task: { status: 'open', type: 'client_request' },
        shown: true,
      });
      expect(first.task.hardDeadline).toBe(inDays(12));
      expect(first.task.dueDate <= inDays(12)).toBe(true);

      await moved(10);
      const second = await late();
      expect(second.task).toMatchObject({
        id: first.task.id,
        status: 'open',
        hardDeadline: inDays(10),
        dueDate: first.task.dueDate,
      });
      const opened = await db
        .select()
        .from(staffTasks)
        .where(eq(staffTasks.dedupeKey, lateDateKey(requestId)));
      expect(opened).toHaveLength(1);

      // The client's date is a person's to move, and to tell.
      const r = await one(clientRequests, eq(clientRequests.id, requestId));
      expect(r.dueDate).toBe(inDays(15));
      expect(await mails(c.id)).toEqual(before);
    });

    it('later, or to the very day: no task', async () => {
      const { late, moved } = await asked();
      await moved(30);
      expect(await late()).toEqual({ task: undefined, shown: false });
      await moved(15);
      expect(await late()).toEqual({ task: undefined, shown: false });
    });

    it('after the client answered: no task', async () => {
      const { userId, requestId, late, moved } = await asked();
      await answerRequest(userId, requestId, 'I have no P45.');
      await moved(10);
      expect(await late()).toEqual({ task: undefined, shown: false });
    });

    it('closes when the date is put right, opens again when it moves again', async () => {
      const { requestId, late, moved } = await asked();
      await moved(10);
      const { task } = await late();
      const setDate = (days: number) =>
        StaffRequests.setDates(
          requestId,
          { dueDate: inDays(days), reason: 'Told the client by phone' },
          staff()
        );
      // Still too late: refused.
      await expect(setDate(12)).rejects.toMatchObject({ status: 400 });
      expect((await late()).task.status).toBe('open');
      await setDate(8);
      expect(await late()).toMatchObject({
        task: { status: 'done' },
        shown: false,
      });
      await moved(6);
      expect((await late()).task).toMatchObject({
        id: task.id,
        status: 'open',
      });
    });

    it('no reminder names the late date; the new one is told again', async () => {
      const mailed: { subject: string; text: string }[] = [];
      vi.spyOn(rawMail, 'sendRawPayoutEmail').mockImplementation((async (
        m: any
      ) => {
        mailed.push(m);
        return true;
      }) as never);
      const setting = eq(opsSettings.key, 'document_reminders');
      const [saved] = await db.select().from(opsSettings).where(setting);
      await db.delete(opsSettings).where(setting);
      await db.insert(opsSettings).values({
        key: 'document_reminders',
        value: documentRemindersSettingSchema.parse({
          officeRequests: { startsOn: inDays(0) },
        }),
      } as never);
      try {
        const { c, id, requestId, late } = await asked(40, 50);
        await claimEmail([requestId]);
        const told = async () =>
          (await accountRequests({ id: c.id, status: 'processing' }))[0]
            .dueDate;
        const before = await mails(c.id);
        const reminder = await filed(c, dated(c, -2));
        await api('POST', reminder.id, '/links', {
          actionId: id,
          role: 'reminder',
          deadline: inDays(37),
        });
        const run = async (from: number, to: number) => {
          for (let n = from; n <= to; n++)
            await runDocumentReminders(
              new Date(Date.now() + n * 24 * 3600_000),
              [c.id]
            );
        };
        // Through the days of both reminders and past the client's date.
        await run(1, 41);
        expect(mailed).toEqual([]);
        expect(await mails(c.id)).toEqual(before);
        expect(await told()).toBe(inDays(40));
        expect((await late()).task.status).toBe('open');
        expect(await taskOf(dueDateKey(requestId))).toBeUndefined();

        const setDate = (days: number) =>
          StaffRequests.setDates(
            requestId,
            { dueDate: inDays(days), reason: 'Told the client by phone' },
            staff()
          );
        // The first letter's date would allow it, the newer one does not.
        await expect(setDate(38)).rejects.toMatchObject({ status: 400 });
        expect(await told()).toBe(inDays(40));
        await setDate(25);
        expect(await told()).toBe(inDays(25));
        expect((await late()).task.status).toBe('done');
        await run(1, 26);
        expect(mailed.map((m) => m.subject)).toContain(
          `Please send us the missing information by ${formatLongDate(inDays(25))}`
        );
        expect(JSON.stringify(mailed)).not.toContain(
          formatLongDate(inDays(40))
        );
        expect((await taskOf(dueDateKey(requestId))).status).toBe('open');
      } finally {
        await db.delete(opsSettings).where(setting);
        if (saved) await db.insert(opsSettings).values(saved);
        vi.restoreAllMocks();
      }
    });

    it('asking again goes by the newer letter too', async () => {
      const { c, id, userId, requestId } = await asked();
      const reminder = await filed(c, dated(c, -2));
      await api('POST', reminder.id, '/links', {
        actionId: id,
        role: 'reminder',
        deadline: inDays(12),
      });
      await answerRequest(userId, requestId, 'I have no P45.');
      const again = (days: number) =>
        StaffRequests.reopen(
          requestId,
          { reason: 'Page 2 is missing', dueDate: inDays(days) },
          staff()
        );
      await expect(again(13)).rejects.toMatchObject({ status: 400 });
      await again(9);
      const row = await one(clientRequests, eq(clientRequests.id, requestId));
      expect(row).toMatchObject({
        state: 'open',
        dueDate: inDays(9),
        officeDeadline: inDays(20),
      });
    });

    it.each(['the client answers', 'staff close the request', 'moves later'])(
      'closes when %s',
      async (what) => {
        const { userId, requestId, late, moved } = await asked();
        await moved(10);
        expect((await late()).task.status).toBe('open');
        if (what === 'the client answers')
          await answerRequest(userId, requestId, 'I have no P45.');
        else if (what === 'moves later') await moved(16);
        else
          await StaffRequests.close(
            requestId,
            { reason: 'Not needed' },
            staff()
          );
        expect(await late()).toMatchObject({
          task: { status: 'done' },
          shown: false,
        });
      }
    );
  });

  it('a finished letter gets none', async () => {
    const c = await newCase();
    const l = await filed(c);
    await complete(l.id, handled);
    await ask(c, l.id);
    expect(
      await one(letterActions, eq(letterActions.letterId, l.id))
    ).toBeUndefined();
    expect((await dbLetter(l.id)).nextStepStatus).toBe('done');
  });
});

describe('change of office', () => {
  const move = (letterId: string, office: string, eventDate: string) =>
    api('POST', letterId, '/office', { office, eventDate });
  const caseOf = (id: string) => one(claimCase, eq(claimCase.id, id));

  it('Bund → Rheinland → Nord, scanned out of order: Nord stays', async () => {
    const promised = inDays(30);
    const call1 = {
      id: 'a1',
      type: 'follow_up_call',
      label: 'Call the office',
      dueDate: inDays(4),
      owner: 'Team',
      status: 'open',
    };
    const c = await newCase();
    await db
      .update(claimCase)
      .set({
        pensionOffice: 'DRV Bund',
        submissionDate: '2026-06-01',
        nextClientUpdateDue: promised,
        nextOfficeAction: call1 as any,
      })
      .where(eq(claimCase.id, c.id));
    const [nord, rheinland] = [
      await filed(c, `${c.letter}\nAbgabe an Nord`),
      await filed(c, `${c.letter}\nAbgabe an Rheinland`),
    ];
    const originals = await add(nord.id, {
      title: 'Decide about the originals the letter mentions',
    });
    const last = await move(
      nord.id,
      'Deutsche Rentenversicherung Nord',
      '2026-11-10'
    );
    expect(last.status, JSON.stringify(last.body)).toBe(200);
    expect(last.body.transfer.current).toBe(true);
    const first = await move(
      rheinland.id,
      'Deutsche Rentenversicherung Rheinland',
      '2026-09-02'
    );
    expect(first.body.transfer).toMatchObject({
      current: false,
      office: 'Deutsche Rentenversicherung Nord',
    });
    expect(await caseOf(c.id)).toMatchObject({
      pensionOffice: 'Deutsche Rentenversicherung Nord',
      submissionDate: '2026-06-01',
      nextClientUpdateDue: promised,
      nextOfficeAction: call1,
    });
    const log = await db
      .select()
      .from(clientContactLog)
      .where(
        and(
          eq(clientContactLog.claimId, c.id),
          eq(clientContactLog.type, 'transfer')
        )
      );
    expect(log).toHaveLength(2);
    // No e-mail was drafted.
    expect(log.every((x: any) => !x.draftTaskId)).toBe(true);
    expect(
      log.find((x: any) => x.newOffice.endsWith('Nord'))!.details
    ).toMatchObject({ previousOffice: 'DRV Bund', date: '2026-11-10' });
    // The originals are their own piece of work.
    expect((await actionTask(originals.id)).status).toBe('open');
    expect((await move(nord.id, 'DRV Hessen', '2026-11-10')).status).toBe(409);
  });

  it('is saved as a whole or not at all', async () => {
    const c = await newCase();
    const l = await filed(c);
    const before = (await caseOf(c.id)).pensionOffice;
    // The last step fails.
    const failing = vi
      .spyOn(state, 'addAction')
      .mockRejectedValueOnce(new Error('Connection lost'));
    const r = await move(
      l.id,
      'Deutsche Rentenversicherung Nord',
      '2026-11-10'
    );
    failing.mockRestore();
    expect(r.status).toBe(500);
    expect((await caseOf(c.id)).pensionOffice).toBe(before);
    expect(
      await one(clientContactLog, eq(clientContactLog.claimId, c.id))
    ).toBeUndefined();
  });

  it('takes an office of the list and a date that has been', async () => {
    const l = await filed(await newCase());
    expect((await move(l.id, 'Somewhere', '2026-11-10')).status).toBe(400);
    expect((await move(l.id, 'DRV Nord', inDays(1))).status).toBe(400);
    expect(
      await one(letterActions, eq(letterActions.letterId, l.id))
    ).toBeUndefined();
  });
});

describe('reminders', () => {
  it('belongs to the first request: new date, urgent, no second task', async () => {
    const c = await newCase();
    const original = await filed(c);
    const a = await add(original.id, {
      title: 'P45',
      officeDeadline: inDays(3),
      dueDate: inDays(2),
    });
    const reminder = await filed(c, `${dated(c, -5)}\nErinnerung`);
    const { others } = (await api('GET', reminder.id)).body;
    expect(others.map((x: any) => x.id)).toEqual([a.id]);
    const link = {
      actionId: a.id,
      role: 'reminder',
      deadline: inDays(14),
      urgent: true,
    };
    const r = await api('POST', reminder.id, '/links', link);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.others[0]).toMatchObject({
      officeDeadline: inDays(3),
      currentDeadline: inDays(14),
      links: [{ letterId: reminder.id, role: 'reminder' }],
    });
    expect(await actionTask(a.id)).toMatchObject({
      hardDeadline: inDays(14),
      dueDate: inDays(2),
      priority: 'urgent',
    });
    expect((await api('POST', reminder.id, '/links', link)).body.code).toBe(
      'linked'
    );
    const tasks = await db
      .select()
      .from(staffTasks)
      .where(
        and(eq(staffTasks.claimId, c.id), eq(staffTasks.type, 'letter_action'))
      );
    expect(tasks).toHaveLength(1);
    // The reminder itself asks for nothing more.
    expect((await complete(reminder.id, handled)).status).toBe(200);
  });

  it('the newest reminder counts, and its date can be corrected', async () => {
    const c = await newCase();
    const original = await filed(c);
    const a = await add(original.id, {
      officeDeadline: inDays(3),
      dueDate: inDays(3),
    });
    const remind = async (deadline: string, text: string, days: number) => {
      const l = await filed(c, `${dated(c, days)}\n${text}`);
      const r = await api('POST', l.id, '/links', {
        actionId: a.id,
        role: 'reminder',
        deadline,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return l;
    };
    const counts = async (deadline: string) => {
      const { actions } = (await api('GET', original.id)).body;
      expect(actions[0]).toMatchObject({
        officeDeadline: inDays(3),
        currentDeadline: deadline,
      });
      expect((await actionTask(a.id)).hardDeadline).toBe(deadline);
      return actions[0];
    };
    await remind(inDays(30), 'Erinnerung', -9);
    await remind(inDays(12), 'Zweite Erinnerung', -6);
    await counts(inDays(12));

    await remind(inDays(400), 'Dritte Erinnerung', -3);
    await counts(inDays(400));
    const correct = (body: object) =>
      api('PATCH', original.id, `/${a.id}`, body);
    expect((await correct({ officeDeadline: inDays(14) })).status).toBe(400);
    expect(
      (await correct({ officeDeadline: inDays(14), reason: 'Mistyped' })).status
    ).toBe(200);
    const { history } = await counts(inDays(14));
    expect(history.at(-1)).toMatchObject({
      event: 'corrected',
      text: 'Mistyped',
      details: { from: inDays(400), to: inDays(14) },
    });
  });

  describe('by the date on the letters', () => {
    const link = (letterId: string, actionId: string, over: object) =>
      api('POST', letterId, '/links', { actionId, role: 'reminder', ...over });
    const first = async (c: Case) => {
      const l = await filed(c, dated(c, -25));
      return { l, a: await add(l.id, { officeDeadline: inDays(3) }) };
    };
    const now = async (letterId: string, actionId: string) => {
      const { actions } = (await api('GET', letterId)).body;
      const shown = actions.find((a: any) => a.id === actionId).currentDeadline;
      expect((await actionTask(actionId)).hardDeadline).toBe(shown);
      return shown;
    };

    it.each([
      ['old then new', 12, 30, [0, 1]],
      ['new then old', 12, 30, [1, 0]],
      ['old then new, more time', 25, 5, [0, 1]],
      ['new then old, more time', 25, 5, [1, 0]],
    ])('%s', async (_, newest, older, order) => {
      const c = await newCase();
      const { l, a } = await first(c);
      const letters = [
        { id: (await filed(c, dated(c, -20))).id, deadline: inDays(older) },
        { id: (await filed(c, dated(c, -2))).id, deadline: inDays(newest) },
      ];
      for (const i of order) {
        const { id, deadline } = letters[i];
        expect((await link(id, a.id, { deadline })).status).toBe(200);
      }
      expect(await now(l.id, a.id)).toBe(inDays(newest));
    });

    it.each([
      ['the earlier deadline first', [12, 30]],
      ['the later deadline first', [30, 12]],
    ])('same date: the earlier deadline, %s', async (_, days) => {
      const c = await newCase();
      const { l, a } = await first(c);
      for (const [i, n] of days.entries()) {
        const { id } = await filed(c, `${dated(c, -5)}\nErinnerung ${i}`);
        await link(id, a.id, { deadline: inDays(n) });
      }
      expect(await now(l.id, a.id)).toBe(inDays(12));
      const { actions } = (await api('GET', l.id)).body;
      expect(actions[0].deadlineUnsure).toBe('same_date');
    });

    const undatedText = (c: Case, text = 'Erinnerung') =>
      `${c.letter.replace(/Datum: .*/, '')}\n${text}`;
    const fact = (letterId: string, field: string, value: unknown) =>
      call('case_manager', 'POST', `/admin/letters/${letterId}/facts`, {
        field,
        value,
      });

    it('the date of a handled letter can still be confirmed, nothing else', async () => {
      const c = await newCase();
      const { l, a } = await first(c);
      const reminder = await filed(c, undatedText(c));
      await link(reminder.id, a.id, { deadline: inDays(14) });
      expect((await complete(reminder.id, handled)).status).toBe(200);
      expect(await now(l.id, a.id)).toBe(inDays(3));

      expect((await fact(reminder.id, 'deadline', inDays(20))).status).toBe(
        409
      );
      const r = await fact(reminder.id, 'issue_date', inDays(-1));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(await now(l.id, a.id)).toBe(inDays(14));
      expect((await dbLetter(reminder.id)).nextStepStatus).toBe('done');
      const logged = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.resourceId, reminder.id),
            eq(auditLogs.action, 'drv_letter_fact_decided')
          )
        );
      expect(logged).toHaveLength(1);
    });

    it('a first letter whose deadline has passed asks, and moves nothing', async () => {
      const c = await newCase();
      const reminder = await filed(c, undatedText(c));
      const a = await add(reminder.id, { officeDeadline: inDays(9) });
      const due = (await actionTask(a.id)).dueDate;
      const original = await filed(c, dated(c, -40));
      const r = await link(original.id, a.id, {
        role: 'original',
        deadline: inDays(-10),
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(await now(reminder.id, a.id)).toBe(inDays(9));
      expect((await actionTask(a.id)).dueDate).toBe(due);
      const question = () => taskOf(state.passedDateKey(a.id));
      const shown = async () =>
        (await api('GET', reminder.id)).body.actions[0].passedDeadline;
      expect(await shown()).toBe(inDays(-10));
      expect(await question()).toMatchObject({
        status: 'open',
        hardDeadline: inDays(9),
      });

      // The daily check leaves it; the date of the reminder answers it.
      await StaffTaskSources.refresh(db, await question());
      expect((await question()).status).toBe('open');
      await fact(reminder.id, 'issue_date', inDays(-3));
      expect(await shown()).toBeNull();
      expect((await question()).status).toBe('done');
      expect(await now(reminder.id, a.id)).toBe(inDays(9));
    });

    it('a newer letter whose deadline has passed asks as well', async () => {
      const c = await newCase();
      const { l, a } = await first(c);
      const late = await filed(c, dated(c, -20));
      await link(late.id, a.id, { deadline: inDays(-4) });
      expect(await now(l.id, a.id)).toBe(inDays(3));
      const question = () => taskOf(state.passedDateKey(a.id));
      expect((await question()).status).toBe('open');
      // Corrected on that letter: it counts, and the question is answered.
      const r = await api('PATCH', l.id, `/${a.id}`, {
        officeDeadline: inDays(2),
        deadlineLetterId: late.id,
        reason: 'Misread',
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(await now(l.id, a.id)).toBe(inDays(2));
      expect((await question()).status).toBe('done');
    });

    it('the question goes with its action', async () => {
      const c = await newCase();
      const { l, a } = await first(c);
      const late = await filed(c, dated(c, -20));
      await link(late.id, a.id, { deadline: inDays(-4) });
      expect((await settle(l.id, a.id)).status).toBe(200);
      expect((await taskOf(state.passedDateKey(a.id))).status).toBe('done');
    });

    it('a date that was not read: the earlier deadline until it is known', async () => {
      const c = await newCase();
      const { l, a } = await first(c);
      const undated = await filed(
        c,
        `${c.letter.replace(/Datum: .*/, '')}\nErinnerung`
      );
      expect((await api('GET', undated.id)).body.letterDate).toBeNull();
      await link(undated.id, a.id, { deadline: inDays(14) });
      expect(await now(l.id, a.id)).toBe(inDays(3));
      const confirm = await call(
        'case_manager',
        'POST',
        `/admin/letters/${undated.id}/facts`,
        { field: 'issue_date', value: inDays(-1) }
      );
      expect(confirm.status, JSON.stringify(confirm.body)).toBe(200);
      expect(await now(l.id, a.id)).toBe(inDays(14));

      // Entered with the link.
      const other = await filed(
        c,
        `${c.letter.replace(/Datum: .*/, '')}\nZweite Erinnerung`
      );
      const r = await link(other.id, a.id, {
        deadline: inDays(40),
        letterDate: inDays(-10),
      });
      expect(r.body.letterDate).toBe(inDays(-10));
      expect(await now(l.id, a.id)).toBe(inDays(14));
    });

    it('a deadline corrected in the review reaches the action that took it over', async () => {
      const c = await newCase();
      const { l, a } = await first(c);
      const reminder = await filed(c, dated(c, -2));
      const decide = (value: string) =>
        call('case_manager', 'POST', `/admin/letters/${reminder.id}/facts`, {
          field: 'deadline',
          value,
        });
      expect((await decide(inDays(30))).status).toBe(200);
      await link(reminder.id, a.id, { deadline: inDays(30) });
      expect((await decide(inDays(12))).status).toBe(200);
      expect(await now(l.id, a.id)).toBe(inDays(12));
    });
  });

  it('filed to another claim, takes its date along', async () => {
    const c = await newCase();
    const a = await add((await filed(c)).id, { officeDeadline: inDays(9) });
    const reminder = await filed(c, `${dated(c, -5)}\nErinnerung`);
    await api('POST', reminder.id, '/links', {
      actionId: a.id,
      role: 'reminder',
      deadline: inDays(20),
    });
    expect((await actionTask(a.id)).hardDeadline).toBe(inDays(20));
    const moved = await call(
      'case_manager',
      'POST',
      `/admin/letters/${reminder.id}/assign`,
      { claimId: (await newCase()).id }
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(
      await one(letterActionLinks, eq(letterActionLinks.actionId, a.id))
    ).toBeUndefined();
    expect((await actionTask(a.id)).hardDeadline).toBe(inDays(9));
  });

  it('comes first: the original found later is linked, also when finished', async () => {
    const c = await newCase();
    const reminder = await filed(c, `${c.letter}\nErinnerung`);
    const a = await add(reminder.id, { officeDeadline: inDays(9) });
    const original = await filed(c);
    await complete(original.id, handled);
    const r = await api('POST', original.id, '/links', {
      actionId: a.id,
      role: 'original',
      deadline: '2026-11-20',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await dbLetter(original.id)).nextStepStatus).toBe('done');
    expect((await actionTask(a.id)).hardDeadline).toBe(inDays(9));
    expect(
      await one(letterActionLinks, eq(letterActionLinks.actionId, a.id))
    ).toMatchObject({ role: 'original', deadline: '2026-11-20' });
  });

  it('never reaches into another claim', async () => {
    const a = await add((await filed(await newCase())).id);
    const l = await filed(await newCase());
    expect(
      (await api('POST', l.id, '/links', { actionId: a.id, role: 'reminder' }))
        .status
    ).toBe(404);
  });
});

describe('a rejection', () => {
  const rejection = (c: Case) =>
    c.letter.replace(
      'Bitte senden Sie uns eine Kopie Ihres Reisepasses.',
      'Ihr Antrag auf Beitragserstattung wird abgelehnt.'
    );

  it('is recorded in its own record; the other actions stay open', async () => {
    const c = await newCase();
    const l = await filed(c, rejection(c));
    const a = await add(l.id);
    // The review is not finished while nobody decided about it.
    expect((await review(l.id)).body.code).toBe('possible_rejection');
    const today = todayBerlin();
    const r = await call(
      'manager',
      'POST',
      `/admin/rejections/letters/${l.id}/record`,
      {
        version: 1,
        decisionDate: addDaysIso(today, -5),
        officeReference: 'REF 1',
        filedOn: addDaysIso(today, -60),
        filingReference: 'AZ-TEST-1',
        reason: 'waiting_period',
        nextAction: 'schedule_resubmission',
        ownerId: w.ids.case_manager,
        nextDate: inDays(7),
        resubmitFrom: inDays(200),
      }
    );
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect((await dbLetter(l.id)).nextStepStatus).toBe('pending');
    expect((await actionTask(a.id)).status).toBe('open');
    await settle(l.id, a.id);
    expect((await dbLetter(l.id)).nextStepStatus).toBe('done');
  });
});

it('late letters on a closed claim can still be worked', () => {
  const id = randomUUID();
  const base = `/api/admin/letters/${id}/actions`;
  for (const [method, path] of [
    ['POST', base],
    ['POST', `${base}/review`],
    ['PATCH', `${base}/${id}`],
    ['POST', `${base}/${id}/settle`],
  ])
    expect(changeAllowedOnClosedCase(method, path), path).toBe(true);
});
