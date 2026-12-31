/**
 * Several actions on one DRV letter (launch task 84, handover v1.2 ch. 05),
 * against PostgreSQL.
 */
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { clientContactLog } from '../drizzle/schema/client-updates';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import {
  letterActionLinks,
  letterActions,
  letterReviews,
} from '../drizzle/schema/letter-actions';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { changeAllowedOnClosedCase } from '../middleware/closed-case-guard';
import { StaffRequests } from '../services/client-requests/staff';
import { claimCase } from '../services/client-updates/case-columns';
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
    expect((await complete(l.id, notify)).status).toBe(409);
    expect((await actionTask(a.id)).status).toBe('open');
    await review(l.id);
    await settle(l.id, a.id);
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
    const reminder = await filed(c, `${c.letter}\nErinnerung`);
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
