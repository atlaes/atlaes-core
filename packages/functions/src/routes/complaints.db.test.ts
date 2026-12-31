/**
 * Complaints to the pension office (migration 0134, launch task 69) against
 * PostgreSQL: decision and reason, proof before it counts, one call after
 * 14 days, caller and manager, and the two dates in the client's text.
 *   pnpm vitest run src/routes/complaints.db.test.ts
 */
import { randomUUID } from 'crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq, sql } from 'drizzle-orm';

vi.mock('../services/client-updates/emails/send', async (original) => ({
  ...(await original<object>()),
  sendClientUpdateEmail: vi.fn(async () => true),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));

import { db } from '../utils/db';
import { officeComplaints } from '../drizzle/schema/complaints';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { auditLogs } from '../drizzle/schema/shared';
import { staffTaskEvents, staffTasks } from '../drizzle/schema/staff-tasks';
import { ClientUpdatesService } from '../services/client-updates';
import { claimCase } from '../services/client-updates/case-columns';
import { sendClientUpdateEmail } from '../services/client-updates/emails/send';
import {
  addCalendarMonths,
  formatLongDate,
} from '../services/client-updates/schedule';
import { updateLimit } from '../services/client-updates/interim';
import { ClientMessagesService } from '../services/client-messages';
import { PayoutFlowService } from '../services/payout-flow';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { letterWorld } from '../test/letters';
import { sendDraft } from '../test/send-draft';
import clientUpdatesAdmin from './client-updates-admin';
import complaintsAdmin from './complaints-admin';
import officeCallsAdmin from './office-calls-admin';
import staffTasksAdmin from './staff-tasks-admin';

const w = letterWorld({
  '/api/admin/complaints': complaintsAdmin,
  '/api/admin/client-updates': clientUpdatesAdmin,
  '/api/admin/office-calls': officeCallsAdmin,
  '/api/admin/staff-tasks': staffTasksAdmin,
});
const today = todayBerlin();
const day = (n: number) => addDaysIso(today, n);
type Who = Parameters<typeof w.call>[0];

/** A case posted seven months ago; the client was promised a date. */
async function newCase(set: object = {}): Promise<string> {
  const c = await w.newCase();
  await db
    .update(claimCase)
    .set({
      submissionDate: addCalendarMonths(today, -7),
      pensionOffice: 'DRV Nord',
      nextClientUpdateDue: day(9),
      ...set,
    })
    .where(eq(claimCase.id, c.id));
  return c.id;
}

const view = async (id: string, who: Who = 'manager') =>
  (await w.call(who, 'GET', `/admin/complaints/claims/${id}`)).body;
const decide = async (id: string, over: object = {}, who: Who = 'manager') =>
  w.call(who, 'POST', `/admin/complaints/claims/${id}/decision`, {
    decision: 'file',
    reason: 'No progress after three calls',
    after: (await view(id)).complaints[0]?.id ?? null,
    ...over,
  });
function proofForm(kind: string, content = false) {
  const form = new FormData();
  form.set('kind', kind);
  form.set('file', w.pdf(null));
  if (content) form.set('content', w.pdf(null));
  return form;
}
const prove = (id: string, kind = 'portal_confirmation', content = true) =>
  w.call(
    'case_manager',
    'POST',
    `/admin/complaints/${id}/proof`,
    proofForm(kind, content)
  );
const record = (id: string, over: object = {}, who: Who = 'case_manager') =>
  w.call(who, 'POST', `/admin/complaints/${id}/sent`, {
    sentOn: today,
    channel: 'portal',
    ...over,
  });
const withdraw = (id: string, who: Who = 'manager') =>
  w.call(who, 'POST', `/admin/complaints/${id}/withdraw`, {
    reason: 'Recorded on the wrong case',
  });

/** Decided, proved and recorded as sent today. */
async function sent(id: string, over: object = {}, who?: Who) {
  const complaintId = (await decide(id)).body.id as string;
  expect((await prove(complaintId)).status).toBe(200);
  const res = await record(complaintId, over, who);
  expect(res.status).toBe(200);
  return { complaintId, ...res.body } as {
    complaintId: string;
    contactId: string;
    taskId: string;
  };
}

const calls = (claimId: string, status = 'open') =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.type, 'pension_office_call'),
        eq(staffTasks.status, status)
      )
    );
const draftOf = async (taskId: string) =>
  (await ClientUpdatesService.getTask(taskId))!;
const logCall = (who: Who, claimId: string, taskId: string, over: object) =>
  w.call(who, 'POST', `/admin/office-calls/claims/${claimId}/calls`, {
    requestId: randomUUID(),
    itemKey: `task:${taskId}`,
    contactDate: today,
    channel: 'phone',
    reached: true,
    outcome: 'Spoke to the office',
    ...over,
  });

beforeAll(w.start);
afterEach(() => vi.mocked(sendClientUpdateEmail).mockClear());
afterAll(async () => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'office_call_rules'));
  clearOpsSettingsCache();
  await w.stop();
});

describe('the decision', () => {
  it('is a manager’s, needs a reason, and stands in the case history', async () => {
    const id = await newCase();
    expect((await decide(id, {}, 'case_manager')).status).toBe(403);
    expect((await decide(id, {}, 'caller')).status).toBe(403);
    expect((await decide(id, { reason: ' ' })).status).toBe(400);
    const [c] = await db
      .insert(clientContactLog)
      .values({
        claimId: id,
        contactDate: day(-3),
        channel: 'phone',
        type: 'status_enquiry',
        outcome: 'No date given',
      })
      .returning();
    expect((await decide(id, { contactIds: [randomUUID()] })).status).toBe(400);
    const res = await decide(id, { contactIds: [c.id] });
    expect(res.status).toBe(200);

    const { complaints } = await view(id);
    expect(complaints).toHaveLength(1);
    expect(complaints[0]).toMatchObject({
      decision: 'file',
      status: 'decided',
      reason: 'No progress after three calls',
      decidedBy: { id: w.ids.manager },
      contacts: [{ id: c.id, outcome: 'No date given' }],
      sent: null,
    });
    const notes = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, id));
    expect(notes.map((n) => (n.metadata as any)?.note)).toContain(
      'Complaint to the pension office decided. Reason: No progress after three calls'
    );
    // Deciding sends, plans and drafts nothing.
    expect(await calls(id)).toHaveLength(0);
    expect(await draftsOf(id)).toHaveLength(0);
  });

  it('a second click and a second open decision are refused', async () => {
    const id = await newCase();
    expect((await decide(id)).status).toBe(200);
    expect((await decide(id, { after: null })).status).toBe(409);
    const again = await decide(id);
    expect(again.status).toBe(409);
    expect(again.body.error).toContain('decided and not sent yet');
  });

  it('“no complaint” is recorded with its reason, and can change later', async () => {
    const id = await newCase();
    expect((await decide(id, { decision: 'none' })).status).toBe(200);
    expect((await decide(id)).status).toBe(200);
    expect((await view(id)).complaints.map((c: any) => c.decision)).toEqual([
      'file',
      'none',
    ]);
  });

  it('only for a posted GPR case without a refund decision', async () => {
    const early = await newCase({ submissionDate: null });
    expect((await decide(early)).status).toBe(409);
    const done = await newCase({ decisionReceivedAt: new Date() });
    expect((await decide(done)).status).toBe(409);
    const bav = await w.newCase({ caseType: 'bav' } as any);
    expect(
      (await w.call('manager', 'GET', `/admin/complaints/claims/${bav.id}`))
        .status
    ).toBe(400);
  });

  it('after a rejection it is a matter of the objection; the call stays', async () => {
    const id = await newCase();
    await sent(id);
    const [{ userId }] = await db
      .select({ userId: claimsTable.userId })
      .from(claimsTable)
      .where(eq(claimsTable.id, id));
    const letter = await w.clientLetter({ userId }, null);
    await db.insert(drvRejections).values({
      letterId: letter.id,
      claimId: id,
      state: 'recorded',
    } as any);
    const res = await decide(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('DRV rejection');
    expect(await calls(id)).toHaveLength(1);
  });

  it('callers do not see it', async () => {
    const id = await newCase();
    expect(
      (await w.call('caller', 'GET', `/admin/complaints/claims/${id}`)).status
    ).toBe(403);
  });
});

const draftsOf = (claimId: string) =>
  db
    .select()
    .from(clientUpdateTasks)
    .where(eq(clientUpdateTasks.claimId, claimId));

describe('the proof', () => {
  it('without it the complaint does not count as sent', async () => {
    const id = await newCase();
    const complaintId = (await decide(id)).body.id;
    const res = await record(complaintId);
    expect(res).toMatchObject({ status: 409, body: { code: 'proof_missing' } });
    expect((await view(id)).complaints[0].status).toBe('decided');
    expect(await calls(id)).toHaveLength(0);
    // The old way in, the contact history, asks for the same.
    const contact = await w.call(
      'case_manager',
      'POST',
      `/admin/client-updates/claims/${id}/contacts`,
      {
        contactDate: today,
        channel: 'portal',
        type: 'complaint',
        outcome: 'Complaint sent',
      }
    );
    expect(contact).toMatchObject({
      status: 409,
      body: { code: 'proof_missing' },
    });
  });

  it('a copy to the law firm is no proof, and it has to fit the way it was sent', async () => {
    const id = await newCase();
    const complaintId = (await decide(id)).body.id;
    const copy = await prove(complaintId, 'law_firm_copy');
    expect(copy.status).toBe(400);
    expect(copy.body.error).toContain('copy to the law firm');
    expect((await prove(complaintId, 'fax_report')).status).toBe(200);
    expect((await record(complaintId)).status).toBe(400);
    expect(
      (await record(complaintId, { channel: 'written', sentOn: day(1) })).status
    ).toBe(400);
    expect((await record(complaintId, { channel: 'written' })).status).toBe(
      200
    );
    // From then on it stays.
    expect((await prove(complaintId)).status).toBe(409);
  });

  it('the contact history still is a way in, with decision and proof', async () => {
    const id = await newCase();
    await prove((await decide(id)).body.id);
    const res = await w.call(
      'case_manager',
      'POST',
      `/admin/client-updates/claims/${id}/contacts`,
      {
        contactDate: today,
        channel: 'portal',
        type: 'complaint',
        outcome: 'Complaint about the delay sent',
      }
    );
    expect(res.status).toBeLessThan(300);
    expect((await view(id)).complaints[0]).toMatchObject({
      status: 'sent',
      sent: { on: today, office: 'DRV Nord', channel: 'portal' },
    });
    expect(await calls(id)).toHaveLength(1);
  });

  it('its entry cannot be changed or deleted past the complaint', async () => {
    const id = await newCase();
    const { contactId } = await sent(id);
    const path = `/admin/client-updates/contacts/${contactId}`;
    expect(
      (await w.call('manager', 'PATCH', path, { contactDate: day(-1) })).status
    ).toBe(400);
    expect((await w.call('manager', 'DELETE', path)).status).toBe(400);
  });
});

describe('the call', () => {
  it('one, 14 days after sending, for the manager who decided', async () => {
    const id = await newCase();
    const { complaintId, contactId } = await sent(id, { sentOn: day(-2) });
    const open = await calls(id);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      dueDate: day(12),
      ownerId: w.ids.manager,
      title: 'Follow up on the complaint',
    });
    expect(open[0].detail).toContain('DRV Nord');
    // The reason of the decision is not for callers.
    expect(open[0].detail).not.toContain('No progress');
    // Saved twice: still one, and one entry.
    const again = await record(complaintId, { sentOn: day(-2) });
    expect(again.body.contactId).toBe(contactId);
    expect(await calls(id)).toHaveLength(1);
    expect((await record(complaintId, { sentOn: day(-1) })).status).toBe(409);
  });

  it('the days are a setting, and one case can have its own date', async () => {
    await db
      .insert(opsSettings)
      .values({ key: 'office_call_rules', value: { complaintCallDays: 21 } })
      .onConflictDoUpdate({
        target: opsSettings.key,
        set: { value: { complaintCallDays: 21 } },
      });
    clearOpsSettingsCache();
    const a = await newCase();
    await sent(a);
    expect((await calls(a))[0].dueDate).toBe(day(21));
    await db
      .delete(opsSettings)
      .where(eq(opsSettings.key, 'office_call_rules'));
    clearOpsSettingsCache();
    const b = await newCase();
    await sent(b, { callOn: day(28), callReason: 'Office closed' }, 'manager');
    expect((await calls(b))[0].dueDate).toBe(day(28));
  });

  it('goes to a caller and back; decision and client stay where they are', async () => {
    const id = await newCase();
    const { complaintId } = await sent(id, { callOn: today });
    const [task] = await calls(id);
    const give = (ownerId: string, who: Who = 'manager') =>
      w.call(who, 'POST', `/admin/staff-tasks/${task.id}/assign`, {
        ownerId,
        reason: 'Please make this call',
      });
    expect((await give(w.ids.caller)).status).toBe(200);
    const queue = (
      await w.call('caller', 'GET', '/admin/office-calls/queue')
    ).body.items.filter((i: any) => i.claimId === id);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ mine: true, complaint: true });
    expect((await view(id)).complaints[0]).toMatchObject({
      decidedBy: { id: w.ids.manager },
      call: { owner: { id: w.ids.caller } },
    });
    expect((await give(w.ids.manager)).status).toBe(200);
    await give(w.ids.caller);

    // Nobody there: the normal retry, the same call.
    expect(
      (
        await logCall('caller', id, task.id, {
          reached: false,
          next: { dueDate: day(1) },
        })
      ).status
    ).toBe(201);
    expect(await calls(id)).toMatchObject([{ id: task.id, dueDate: day(1) }]);

    // Reached: a date, or the word that there is none.
    const open = await logCall('caller', id, task.id, {});
    expect(open.status).toBe(400);
    const next = await logCall('caller', id, task.id, {
      next: { dueDate: day(6), agreed: true, reason: 'File comes back' },
    });
    expect(next.status).toBe(201);
    const [second, ...more] = await calls(id);
    expect(more).toHaveLength(0);
    expect(second).toMatchObject({ dueDate: day(6), ownerId: w.ids.caller });

    // No next step: a manager decides, no complaint and no call by itself.
    const none = await logCall('caller', id, second.id, {
      noNextStep: true,
      outcome: 'They could not say anything',
    });
    expect(none.status).toBe(201);
    expect(await calls(id)).toHaveLength(0);
    const decision = await w.taskOf(`complaint_decision:${complaintId}`);
    expect(decision).toMatchObject({
      type: 'complaint_decision',
      status: 'open',
      ownerId: w.ids.manager,
    });
    const now = await view(id);
    expect(now.decisionDue).toBe(true);
    expect(now.complaints).toHaveLength(1);
    expect(now.complaints[0].returned).toMatchObject({
      by: { id: w.ids.caller },
      outcome: 'They could not say anything',
    });

    expect((await decide(id, { decision: 'none' })).status).toBe(200);
    expect((await w.taskOf(`complaint_decision:${complaintId}`)).status).toBe(
      'done'
    );
    expect((await view(id)).decisionDue).toBe(false);
  });

  it('“no next step” is only for the call after a complaint', async () => {
    const id = await newCase();
    const res = await w.call(
      'case_manager',
      'POST',
      `/admin/office-calls/claims/${id}/calls`,
      {
        requestId: randomUUID(),
        itemKey: null,
        contactDate: today,
        channel: 'phone',
        reached: true,
        outcome: 'Hello',
        noNextStep: true,
      }
    );
    expect(res.status).toBe(400);
  });

  it('a second complaint takes the place of the first call', async () => {
    const id = await newCase();
    const first = await sent(id);
    const second = await sent(id, { callOn: day(8) });
    expect(await calls(id)).toMatchObject([
      { dedupeKey: `complaint_call:${second.complaintId}`, dueDate: day(8) },
    ]);
    const { complaints } = await view(id);
    expect(complaints[0]).toMatchObject({ repeat: true });
    expect(complaints[1]).toMatchObject({ id: first.complaintId, call: null });
  });

  it('ends with the refund decision', async () => {
    const id = await newCase();
    await sent(id);
    await ClientUpdatesService.onDecision(
      id,
      new Date(),
      { id: w.ids.manager, email: 'm@example.com' },
      { keepSequence: true }
    );
    expect(await calls(id)).toHaveLength(0);
    expect(await calls(id, 'cancelled')).toHaveLength(1);
  });
});

describe('the six-month review', () => {
  const review = (dueDate: string) => ({
    nextOfficeAction: {
      id: randomUUID(),
      type: 'senior_review',
      label: 'Review',
      dueDate,
      owner: 'Team',
      status: 'open',
    },
  });
  const actionOf = async (id: string) =>
    (await ClientUpdatesService.getCase(id))!.nextOfficeAction as any;

  it('is done with the complaint once due, and stays due before', async () => {
    const late = await newCase(review(day(-1)));
    await sent(late);
    expect((await actionOf(late)).status).toBe('done');
    const early = await newCase({
      submissionDate: addCalendarMonths(today, -3),
      ...review(addCalendarMonths(today, 3)),
    });
    await sent(early);
    expect((await actionOf(early)).status).toBe('open');
  });
});

describe('the text for the client', () => {
  it('is a draft with the call and the promise, and nothing is sent', async () => {
    const id = await newCase();
    const { taskId } = await sent(id);
    const m6a = await draftOf(taskId);
    expect(m6a).toMatchObject({ templateKey: 'M6A', status: 'open' });
    expect(m6a.draftBody).toContain(`follow up by ${formatLongDate(day(14))}`);
    expect(m6a.draftBody).toContain(`next update by ${formatLongDate(day(9))}`);
    expect(m6a.draftBody).toContain('seven months');
    expect(m6a.draftBody).not.toContain('No progress after three calls');
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
  });

  it('follows the call, and the promise on its own', async () => {
    const id = await newCase();
    const { taskId } = await sent(id);
    const [task] = await calls(id);
    const moved = await w.call(
      'manager',
      'POST',
      `/admin/staff-tasks/${task.id}/due-date`,
      { dueDate: day(16), reason: 'They asked for two more days' }
    );
    expect(moved.status).toBe(200);
    let body = (await draftOf(taskId)).draftBody!;
    expect(body).toContain(`follow up by ${formatLongDate(day(16))}`);
    expect(body).toContain(`next update by ${formatLongDate(day(9))}`);

    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: day(7) })
      .where(eq(claimCase.id, id));
    // Noticed at the latest on sending: a person reads it again first.
    const actor = { id: w.ids.manager, email: 'm@example.com' };
    const first = await sendDraft(taskId, actor);
    expect(first.sent).toBe(false);
    expect(first.problems[0]).toContain('check the text');
    body = (await draftOf(taskId)).draftBody!;
    expect(body).toContain(`follow up by ${formatLongDate(day(16))}`);
    expect(body).toContain(`next update by ${formatLongDate(day(7))}`);
    expect(await sendDraft(taskId, actor)).toMatchObject({ sent: true });

    // What was sent stays as it was.
    const before = await draftOf(taskId);
    await w.call('manager', 'POST', `/admin/staff-tasks/${task.id}/due-date`, {
      dueDate: day(18),
      reason: 'Again',
    });
    expect((await draftOf(taskId)).sentBody).toBe(before.sentBody);
  });
});

describe('taking it back', () => {
  it('recorded by mistake: entry, call and draft go, the record stays', async () => {
    const id = await newCase();
    const { complaintId, contactId, taskId } = await sent(id);
    expect((await withdraw(complaintId, 'case_manager')).status).toBe(403);
    expect((await withdraw(complaintId)).status).toBe(200);
    expect(await calls(id)).toHaveLength(0);
    expect((await draftOf(taskId)).status).toBe('cancelled');
    expect(
      await w.one(clientContactLog, eq(clientContactLog.id, contactId))
    ).toBeUndefined();
    expect((await view(id)).complaints[0]).toMatchObject({
      status: 'withdrawn',
      withdrawn: { reason: 'Recorded on the wrong case' },
    });
    const logged = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, id));
    expect(logged.map((l) => l.action)).toEqual(
      expect.arrayContaining([
        'complaint_decided',
        'complaint_proof_uploaded',
        'complaint_sent',
        'complaint_withdrawn',
      ])
    );
  });

  it('not once the client was told', async () => {
    const id = await newCase();
    const { complaintId, taskId } = await sent(id);
    await sendDraft(taskId, { id: w.ids.manager, email: 'm@example.com' });
    expect((await withdraw(complaintId)).status).toBe(409);
    expect(
      (await w.one(officeComplaints, eq(officeComplaints.id, complaintId)))
        .status
    ).toBe('sent');
  });
});

describe('the text is true on the day it is sent', () => {
  const who = () => ({ id: w.ids.manager, email: 'm@example.com' });
  const months = (n: number) => ({
    submissionDate: addCalendarMonths(today, -n),
  });
  const setCall = (id: string, dueDate: string) =>
    db
      .update(staffTasks)
      .set({ dueDate })
      .where(
        and(
          eq(staffTasks.claimId, id),
          eq(staffTasks.type, 'pension_office_call')
        )
      );

  it('never announces a call whose day has passed', async () => {
    const id = await newCase();
    const { taskId } = await sent(id);
    await setCall(id, day(-3));
    for (let i = 0; i < 3; i += 1)
      expect((await sendDraft(taskId, who())).sent).toBe(false);
    const last = await sendDraft(taskId, who());
    expect(last.problems.join(' ')).toContain('call about the complaint');

    // The draft holds the old date already, and nothing else changed.
    const m6a = await draftOf(taskId);
    const past = formatLongDate(day(-3));
    await db
      .update(clientUpdateTasks)
      .set({
        variables: { ...m6a.variables, actionDate: past },
        draftBody: m6a.draftBody!.replace(
          /follow up by [^.]+\./,
          `follow up by ${past}.`
        ),
        unresolvedPlaceholders: [],
      })
      .where(eq(clientUpdateTasks.id, taskId));
    for (let i = 0; i < 2; i += 1)
      expect((await sendDraft(taskId, who())).sent).toBe(false);
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();

    await setCall(id, day(5));
    expect((await sendDraft(taskId, who())).sent).toBe(false);
    expect((await sendDraft(taskId, who())).sent).toBe(true);
    expect((await draftOf(taskId)).sentBody).toContain(
      `follow up by ${formatLongDate(day(5))}`
    );
  });

  it('a date that passed is refused in a text staff wrote, too', async () => {
    const id = await newCase();
    const { taskId } = await sent(id);
    const m6a = await draftOf(taskId);
    await ClientUpdatesService.updateTaskDraft(
      taskId,
      {
        draftBody: `${m6a.draftBody}\n\nWe will follow up by ${formatLongDate(day(-2))}.`,
      },
      who()
    );
    const res = await sendDraft(taskId, who());
    expect(res.sent).toBe(false);
    expect(res.problems.join(' ')).toContain('has passed');
  });

  it('switched from another draft: the real months and the complaint call', async () => {
    const id = await newCase({
      ...months(3),
      nextOfficeAction: {
        id: randomUUID(),
        type: 'status_enquiry',
        label: 'Ask for the status',
        dueDate: day(60),
        status: 'open',
      },
    });
    const { taskId } = await sent(id);
    await ClientUpdatesService.discardDraft(taskId, 'Not now', who());
    const [other] = await db
      .insert(clientUpdateTasks)
      .values({
        claimId: id,
        kind: 'client_update_draft',
        trigger: 'scheduled',
        templateKey: 'M3_ONWARD',
        assignedTo: 'Team',
        dueDate: day(9),
        status: 'open',
        draftSubject: 'Your application',
        draftBody: 'No news yet.',
        variables: {
          actionDate: formatLongDate(day(60)),
          customerUpdateDate: formatLongDate(day(27)),
        },
      } as any)
      .returning();
    await ClientUpdatesService.updateTaskDraft(
      other.id,
      { templateKey: 'M6A', replaceEdits: true },
      who()
    );
    const body = (await draftOf(other.id)).draftBody!;
    expect(body).toContain('waiting three months,');
    expect(body).toContain(`follow up by ${formatLongDate(day(14))}`);
    expect(body).not.toContain('six months');
    expect(body).not.toContain(formatLongDate(day(60)));
    expect(body).not.toContain(formatLongDate(day(27)));

    // From here it follows the call like the first one.
    await setCall(id, day(6));
    expect((await sendDraft(other.id, who())).sent).toBe(false);
    expect((await draftOf(other.id)).draftBody).toContain(
      `follow up by ${formatLongDate(day(6))}`
    );
    expect((await sendDraft(other.id, who())).sent).toBe(true);
  });

  it('before six months the next update comes within two weeks, and so on', async () => {
    const id = await newCase({ ...months(2), nextClientUpdateDue: day(27) });
    const { taskId } = await sent(id);
    const late = formatLongDate(day(27));
    expect((await draftOf(taskId)).draftBody).not.toContain(late);

    // A later date typed in by hand does not go out either.
    const body = (await draftOf(taskId)).draftBody!;
    await ClientUpdatesService.updateTaskDraft(
      taskId,
      {
        draftBody: body.replace(
          /next update by [^.]+\./,
          `next update by ${late}.`
        ),
      },
      who()
    );
    for (let i = 0; i < 2; i += 1) {
      await sendDraft(taskId, who());
      expect((await draftOf(taskId)).sentBody ?? '').not.toContain(late);
    }
    if ((await draftOf(taskId)).status === 'open')
      expect((await sendDraft(taskId, who())).sent).toBe(true);
    const [row] = await db.select().from(claimCase).where(eq(claimCase.id, id));
    expect(row.nextClientUpdateDue! <= day(14)).toBe(true);
    expect(row.nextClientUpdateDue! > today).toBe(true);

    // The rhythm the client was told stays: also for the next one.
    expect((await ClientUpdatesService.getAdminCase(id)).nextUpdate?.days).toBe(
      14
    );
    expect(
      await ClientMessagesService.datesProblem(id, {
        subject: 'Hello',
        body: `We write again by ${late}.`,
        promisedUpdateDate: day(27),
      })
    ).toContain('14 days');
  });

  it('counts the months to today, not to the day of the complaint', async () => {
    const id = await newCase(months(8));
    const { taskId } = await sent(id, { sentOn: addCalendarMonths(today, -3) });
    expect((await draftOf(taskId)).draftBody).toContain(
      'waiting eight months,'
    );
    // The draft waited for a month.
    await db.update(claimCase).set(months(9)).where(eq(claimCase.id, id));
    expect((await sendDraft(taskId, who())).sent).toBe(false);
    expect((await draftOf(taskId)).draftBody).toContain('waiting nine months,');
  });
});

describe('after the money, and who gives the call up', () => {
  it('money received ends the call, and nothing new is decided', async () => {
    const id = await newCase();
    await sent(id);
    await ClientUpdatesService.onFundsReceived(id);
    expect(await calls(id)).toHaveLength(0);
    const res = await decide(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('refund has arrived');
  });

  it('a caller cannot give it up; a manager can, and the reason is shown', async () => {
    const id = await newCase();
    await sent(id);
    const [task] = await calls(id);
    await w.call('manager', 'POST', `/admin/staff-tasks/${task.id}/assign`, {
      ownerId: w.ids.caller,
      reason: 'Please call',
    });
    const close = (as: Who) =>
      w.call(as, 'POST', `/admin/staff-tasks/${task.id}/close`, {
        note: 'The office called us',
        outcome: 'cancelled',
      });
    expect((await close('caller')).status).toBe(403);
    expect(await calls(id)).toHaveLength(1);
    expect((await close('manager')).status).toBe(200);
    expect(await calls(id)).toHaveLength(0);
    expect((await view(id)).complaints[0]).toMatchObject({
      call: null,
      callEnded: { reason: 'The office called us', by: { id: w.ids.manager } },
    });
  });
});

describe('files and entries', () => {
  it('a proof is what it says it is', async () => {
    const id = await newCase();
    const complaintId = (await decide(id)).body.id;
    const upload = (
      bytes: BlobPart,
      name: string,
      type: string,
      extra = {}
    ) => {
      const form = new FormData();
      form.set('kind', 'portal_confirmation');
      form.set('file', new File([bytes], name, { type }));
      for (const [k, v] of Object.entries(extra)) form.set(k, v as File);
      return w.call(
        'case_manager',
        'POST',
        `/admin/complaints/${complaintId}/proof`,
        form
      );
    };
    const html = '<html><script>alert(1)</script></html>';
    expect((await upload(html, 'a.pdf', 'application/pdf')).status).toBe(400);
    expect((await upload('%PDF-1.4', 'a.png', 'image/png')).status).toBe(400);
    expect(
      (
        await upload('%PDF-1.4', 'a.pdf', 'application/pdf', {
          content: new File([html], 'b.pdf', { type: 'application/pdf' }),
        })
      ).status
    ).toBe(400);
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect((await upload(png, 'a.png', 'image/png')).status).toBe(200);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    expect((await upload(jpg, 'a.jpg', 'image/jpeg')).status).toBe(200);
  });

  it('an entry with a draft can be deleted; the draft goes with it', async () => {
    const id = await newCase();
    const actor = { id: w.ids.manager, email: 'm@example.com' };
    const { contactId, taskId } = await ClientUpdatesService.logContact(
      id,
      {
        type: 'office_reply',
        contactDate: today,
        channel: 'phone',
        outcome: 'They are working on it',
        summaryEn: 'They are working on it',
        updateWarranted: true,
        statusParagraph: 'application_complete',
      } as any,
      actor
    );
    expect(taskId).toBeTruthy();
    await ClientUpdatesService.deleteContact(contactId, actor);
    expect(await ClientUpdatesService.getContact(contactId)).toBeFalsy();
    expect(await draftOf(taskId!)).toMatchObject({
      status: 'cancelled',
      contactLogId: null,
    });
  });
});

describe('how far ahead the first complaint call may be', () => {
  it('up to the promised update and 14 days; later a manager, with a reason', async () => {
    const id = await newCase({ nextClientUpdateDue: day(20) });
    const complaintId = (await decide(id)).body.id as string;
    await prove(complaintId);
    const far = await record(complaintId, { callOn: day(15) });
    expect(far).toMatchObject({ status: 403, body: { code: 'manager_only' } });
    const late = { callOn: day(300) };
    expect(
      (await record(complaintId, { ...late, callReason: 'Please' })).status
    ).toBe(403);
    expect((await record(complaintId, late, 'manager')).status).toBe(400);
    // Refused as a whole: nothing was recorded.
    expect(await calls(id)).toHaveLength(0);
    expect((await view(id)).complaints[0].sent).toBeNull();

    const why = { callOn: day(30), callReason: 'Closed until then' };
    expect((await record(complaintId, why, 'manager')).status).toBe(200);
    expect((await calls(id))[0].dueDate).toBe(day(30));
    const logged = await db
      .select({ action: auditLogs.action, details: auditLogs.details })
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, id));
    expect(
      logged.find((l) => l.action === 'complaint_sent')?.details
    ).toMatchObject({ callReason: 'Closed until then', callDue: day(30) });
  });

  it('an earlier promise limits it; the days of the setting stay allowed', async () => {
    const id = await newCase({
      nextClientUpdateDue: day(5),
    });
    expect((await view(id)).lastCallDay).toBe(day(5));
    // Sent three days ago: the setting says day 11.
    const complaintId = (await decide(id)).body.id as string;
    await prove(complaintId);
    const on = (n: number) =>
      record(complaintId, { sentOn: day(-3), callOn: day(n) });
    expect((await on(12)).status).toBe(403);
    expect((await on(11)).status).toBe(200);
  });
});

describe('with the updates about money and decision (task 73)', () => {
  const who = () => ({ id: w.ids.manager, email: 'm@example.com' });
  const refreshed = async (id: string) =>
    (
      await db
        .select({ action: auditLogs.action, details: auditLogs.details })
        .from(auditLogs)
        .where(eq(auditLogs.resourceId, id))
    ).flatMap((l) =>
      l.action === 'client_updates_draft_refreshed' ? [l.details as any] : []
    );

  it('an untouched text is set aside when money came, and stays readable', async () => {
    const id = await newCase();
    const { taskId } = await sent(id);
    const before = (await draftOf(taskId)).draftBody;
    // As booked by another way: the hook of the claim did not run.
    await db
      .update(claimCase)
      .set({ fundsReceivedAt: new Date() })
      .where(eq(claimCase.id, id));
    const res = await sendDraft(taskId, who());
    expect(res.sent).toBe(false);
    expect(res.problems[0]).toContain('set aside');
    expect(await draftOf(taskId)).toMatchObject({
      status: 'superseded',
      draftBody: before,
    });
    expect(await refreshed(id)).toMatchObject([
      { taskId, what: 'set aside', previousBody: before },
    ]);
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
  });

  it('an edited text is marked, keeps its words, and cannot go out', async () => {
    const id = await newCase();
    const { taskId } = await sent(id);
    const own = `${(await draftOf(taskId)).draftBody}\n\nThank you for your patience.`;
    await ClientUpdatesService.updateTaskDraft(
      taskId,
      { draftBody: own },
      who()
    );
    await db
      .update(claimCase)
      .set({ fundsReceivedAt: new Date() })
      .where(eq(claimCase.id, id));
    const res = await sendDraft(taskId, who());
    expect(res.sent).toBe(false);
    expect(res.problems[0]).toContain('outdated');
    const m6a = await draftOf(taskId);
    expect(m6a).toMatchObject({ status: 'open', draftBody: own });
    expect(m6a.variables?.__outdated).toBeTruthy();
    expect((await refreshed(id)).map((d) => d.what)).toEqual([
      'marked as outdated',
    ]);
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
  });

  it('a new date in the text keeps the old text in the history', async () => {
    const id = await newCase();
    const { taskId } = await sent(id);
    const before = (await draftOf(taskId)).draftBody;
    const [task] = await calls(id);
    await w.call('manager', 'POST', `/admin/staff-tasks/${task.id}/due-date`, {
      dueDate: day(6),
      reason: 'Earlier',
    });
    const now = await draftOf(taskId);
    expect(now.draftBody).not.toBe(before);
    expect(JSON.parse(now.variables!.__history!)).toMatchObject([
      { body: before, templateKey: 'M6A' },
    ]);
    expect(await refreshed(id)).toMatchObject([
      { taskId, what: 'dates renewed', previousBody: before },
    ]);
  });

  it('days to the next update: 28, after the complaint text 14, with one item missing 7', async () => {
    const early = { submissionDate: addCalendarMonths(today, -2) };
    const days = async (id: string) =>
      (await ClientUpdatesService.getAdminCase(id)).nextUpdate?.days;
    const normal = await newCase(early);
    expect(
      await updateLimit((await ClientUpdatesService.getCase(normal))!)
    ).toBeNull();
    expect(await days(normal)).toBe(28);

    const id = await newCase(early);
    const { taskId } = await sent(id);
    expect(
      await updateLimit((await ClientUpdatesService.getCase(id))!)
    ).toBeNull();
    expect((await sendDraft(taskId, who())).sent).toBe(true);
    expect(await updateLimit((await ClientUpdatesService.getCase(id))!)).toBe(
      14
    );
    expect(await days(id)).toBe(14);

    // The money is booked, the decision is missing.
    await PayoutFlowService.onFundsRecorded(id, {
      amountEur: 4250,
      valueDate: today,
    });
    expect(await updateLimit((await ClientUpdatesService.getCase(id))!)).toBe(
      7
    );
    expect(await days(id)).toBe(7);
  });
});

describe('how far the complaint call may be moved', () => {
  const move = (who: Who, taskId: string, dueDate: string) =>
    w.call(who, 'POST', `/admin/staff-tasks/${taskId}/due-date`, {
      dueDate,
      reason: 'Office closed',
    });
  /** The call, with a caller. */
  async function handedOver(set: object = {}, callOn?: string) {
    const id = await newCase(set);
    await sent(id, { callOn });
    const [task] = await calls(id);
    await w.call('manager', 'POST', `/admin/staff-tasks/${task.id}/assign`, {
      ownerId: w.ids.caller,
      reason: 'Please call',
    });
    return { id, taskId: task.id };
  }
  const due = async (id: string) => (await calls(id))[0].dueDate;

  it('a caller: up to the promised update, never more than 14 days', async () => {
    const a = await handedOver();
    // The date is on day 14; the client was promised an update by day 9.
    expect((await move('caller', a.taskId, day(3))).status).toBe(200);
    expect((await move('caller', a.taskId, day(9))).status).toBe(200);
    const far = await move('caller', a.taskId, day(10));
    expect(far).toMatchObject({ status: 403, body: { code: 'manager_only' } });
    expect((await move('caller', a.taskId, day(300))).status).toBe(403);
    expect(await due(a.id)).toBe(day(9));

    const b = await handedOver({ nextClientUpdateDue: day(25) });
    expect((await move('caller', b.taskId, day(15))).status).toBe(403);
    // No promise ahead: the days alone count.
    const c = await handedOver({ nextClientUpdateDue: day(-2) });
    expect((await move('caller', c.taskId, day(14))).status).toBe(200);
    expect((await move('caller', c.taskId, day(15))).status).toBe(403);
  });

  it('a manager may move it further; the reason is recorded', async () => {
    const { id, taskId } = await handedOver();
    expect((await move('manager', taskId, day(30))).status).toBe(200);
    expect(await due(id)).toBe(day(30));
    // Earlier than now is no delay.
    expect((await move('caller', taskId, day(28))).status).toBe(200);
    const events = await db
      .select()
      .from(staffTaskEvents)
      .where(eq(staffTaskEvents.taskId, taskId));
    expect(events).toContainEqual(
      expect.objectContaining({
        action: 'due_date_changed',
        actorId: w.ids.manager,
        toValue: day(30),
        reason: 'Office closed',
      })
    );
  });

  it('the result of a call is no way around it', async () => {
    const { id, taskId } = await handedOver();
    const log = (who: Who, reached: boolean, next: object) =>
      logCall(who, id, taskId, { reached, next });
    expect((await log('caller', false, { dueDate: day(300) })).status).toBe(
      403
    );
    expect((await log('caller', true, { dueDate: day(300) })).status).toBe(403);
    expect(await due(id)).toBe(day(14));
    // A manager gives the reason here too.
    expect((await log('manager', false, { dueDate: day(40) })).status).toBe(
      400
    );
    // After an answer the promised update does not limit the next step.
    expect((await log('caller', true, { dueDate: day(14) })).status).toBe(201);
  });

  it('the form proposes a day the same person may save', async () => {
    const proposed = async (
      who: Who,
      id: string,
      taskId: string,
      reached: boolean
    ) =>
      (
        await w.call(
          who,
          'GET',
          `/admin/office-calls/claims/${id}/suggestion?itemKey=task:${taskId}&reached=${reached}&contactDate=${today}`
        )
      ).body.suggestion.dueDate as string;
    for (const who of ['caller', 'case_manager'] as const) {
      // Reached, the client was promised news in 9 days.
      const a = await handedOver({ nextClientUpdateDue: day(9) });
      expect((await proposed('manager', a.id, a.taskId, true)) > day(14)).toBe(
        true
      );
      const next = await proposed(who, a.id, a.taskId, true);
      expect(next > day(9) && next <= day(14)).toBe(true);
      const saved = await logCall(who, a.id, a.taskId, {
        next: { dueDate: next },
      });
      expect(saved.status).toBe(201);

      // Nobody there, and the promised update is nearer than the next try.
      const b = await handedOver({ nextClientUpdateDue: today }, today);
      expect((await proposed('manager', b.id, b.taskId, false)) > today).toBe(
        true
      );
      const retry = await proposed(who, b.id, b.taskId, false);
      expect(retry).toBe(today);
      const tried = await logCall(who, b.id, b.taskId, {
        reached: false,
        next: { dueDate: retry },
      });
      expect(tried.status).toBe(201);
    }
  });

  it('other calls stay as they were', async () => {
    const id = await newCase();
    const { task } = (
      await w.call('manager', 'POST', '/admin/staff-tasks', {
        claimId: id,
        type: 'pension_office_call',
        title: 'Ask for the status',
        dueDate: day(2),
        ownerId: w.ids.caller,
      })
    ).body;
    expect((await move('caller', task.id, day(60))).status).toBe(200);
  });
});

describe('something happens while the text about the complaint is sent', () => {
  it.each([
    ['a decision', { decisionReceivedAt: new Date() }],
    ['the end of the claim', { status: 'completed' as const }],
    ['stopped updates', { clientUpdateStoppedAt: new Date() }],
    ['the money', { fundsReceivedAt: new Date() }],
  ])('%s: refused, before and under the lock', async (_, change) => {
    const who = { id: w.ids.manager, email: 'm@example.com' };
    const id = await newCase();
    const { taskId } = await sent(id);
    let sending!: ReturnType<typeof sendDraft>;
    await db.transaction(async (tx: any) => {
      await tx
        .select({ id: claimCase.id })
        .from(claimCase)
        .where(eq(claimCase.id, id))
        .for('update');
      sending = sendDraft(taskId, who);
      // Until the send waits for the claim.
      await vi.waitFor(
        async () => {
          const [{ n }] = (await db.execute(
            sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`
          )) as any;
          expect(n).toBeGreaterThan(0);
        },
        { timeout: 5000, interval: 50 }
      );
      await tx.update(claimCase).set(change).where(eq(claimCase.id, id));
    });
    expect((await sending).sent).toBe(false);
    expect((await draftOf(taskId)).status).toBe('open');
    expect((await sendDraft(taskId, who)).sent).toBe(false);
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
  });
});
