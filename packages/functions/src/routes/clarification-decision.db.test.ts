/**
 * Feststellungsbescheid (launch task 91, handover v1.2 06-7) against
 * PostgreSQL: it ends the Kontenklärung and nothing else.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { accountFiles } from '../drizzle/schema/account-files';
import { claimsTable } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { letterActions } from '../drizzle/schema/letter-actions';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { users } from '../drizzle/schema/shared';
import { syncDiscrepancyTask } from '../services/clarifications/decision';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { clarificationWorld, inDays, ok } from '../test/clarifications';

const w = clarificationWorld();
const { call, one, newCase, mine, staff, stateOf, asked } = w;
const CHECKS = [
  'customer',
  'claim',
  'type',
  'complete',
  'version',
  'dates',
  'amounts',
];
type Case = Awaited<ReturnType<typeof newCase>>;

beforeAll(() => w.start());
afterAll(() => w.stop());

const emailOf = async (c: Case) =>
  (await one(users, eq(users.id, c.userId))).email;
const viewOf = async (c: Case) => ok(await staff(c, 'GET')).state;

/** The decision, in the queue and then reviewed. */
async function decided(c: Case, reviewed = true): Promise<string> {
  const id = await w.letter(
    c,
    [
      c.letter.replace(
        'Bitte senden Sie uns eine Kopie Ihres Reisepasses.',
        ''
      ),
      'Feststellungsbescheid',
      'Die Zeit vom 01.01.2016 bis 31.12.2016 wird nicht anerkannt.',
      'Voraussichtliche Rente: 123,45 EUR',
    ].join('\n')
  );
  await db
    .update(lawFirmLetters)
    .set({ status: reviewed ? 'resolved' : 'needs_review' })
    .where(eq(lawFirmLetters.id, id));
  return id;
}
const close = async (c: Case, letterId: string, over: object = {}) =>
  staff(c, 'POST', '/decision', {
    letterId,
    email: await emailOf(c),
    checked: CHECKS,
    note: 'Contains an estimate; 2016 is left out.',
    ...over,
  });

describe('Feststellungsbescheid', () => {
  it('an estimate and an excluded period: only the clarification ends', async () => {
    const c = await newCase();
    const { actionId, requestId } = await asked(c);
    // Something else of the same claim, with its own deadline.
    const other = await w.letter(c, `${c.letter}\nBitte Reisepass`);
    const otherAction = crypto.randomUUID();
    ok(
      await call('case_manager', 'POST', `/admin/letters/${other}/actions`, {
        id: otherAction,
        kind: 'internal',
        title: 'Passport',
        officeDeadline: inDays(40),
      })
    );
    const letterId = await decided(c);
    const claim = await one(claimsTable, eq(claimsTable.id, c.id));
    const action = await one(letterActions, eq(letterActions.id, otherAction));
    const tasksBefore = await db
      .select()
      .from(staffTasks)
      .where(and(eq(staffTasks.claimId, c.id), eq(staffTasks.status, 'open')));

    const view = await viewOf(c);
    expect(view.decision.letters.map((l: any) => l.id)).toContain(letterId);
    expect(view.decision.draft.body).toContain(
      'Processing of your refund application continues.'
    );
    const { state } = ok(await close(c, letterId));
    expect(state.clarification).toMatchObject({ state: 'ended' });

    // The request and the action of the clarification are done.
    expect(
      (await one(clientRequests, eq(clientRequests.id, requestId))).state
    ).toBe('closed');
    expect(
      (await one(letterActions, eq(letterActions.id, actionId))).status
    ).not.toBe('open');
    // The refund claim, its dates and everything else are as before.
    expect(await one(claimsTable, eq(claimsTable.id, c.id))).toEqual(claim);
    expect(await one(letterActions, eq(letterActions.id, otherAction))).toEqual(
      action
    );
    const tasksAfter = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.claimId, c.id));
    const about = (key: string | null) =>
      key?.includes(actionId) || key?.includes(requestId);
    for (const t of tasksBefore)
      if (!about(t.dedupeKey))
        expect(tasksAfter.find((x: any) => x.id === t.id)).toEqual(t);
    expect(tasksAfter.length).toBe(tasksBefore.length);
    // No rejection, payment or reply to the office.
    expect(
      await one(drvRejections, eq(drvRejections.claimId, c.id))
    ).toBeUndefined();
    expect(
      await one(payoutTasks, eq(payoutTasks.claimId, c.id))
    ).toBeUndefined();

    // The client has the original, and no internal note.
    const { results } = ok(await mine(c, 'GET', 'results'));
    expect(results).toMatchObject([
      {
        document: { title: 'Decision about your insurance record' },
        discrepancy: null,
      },
    ]);
    expect(results[0].document.url).toBeTruthy();
    expect(JSON.stringify(results)).not.toContain('estimate');
    const events = state.clarification.events.map((e: any) => e.action);
    expect(events).toEqual(
      expect.arrayContaining(['decision_received', 'ended'])
    );
  });

  it('stays internal until a person checked every point', async () => {
    const c = await newCase();
    await asked(c);
    const waiting = await decided(c, false);
    expect((await close(c, waiting)).body.code).toBe('not_reviewed');
    const letterId = await decided(c);
    const some = await close(c, letterId, { checked: CHECKS.slice(1) });
    expect(some.body.code).toBe('not_checked');
    const wrong = await close(c, letterId, { email: 'other@example.com' });
    expect(wrong.body.code).toBe('destination_changed');
    // The letter of another client.
    const d = await newCase();
    expect((await close(c, await decided(d))).body.code).toBe('not_reviewed');
    // The caller role cannot do it.
    const caller = await call(
      'caller',
      'POST',
      `/admin/clarifications/claims/${c.id}/decision`,
      {}
    );
    expect(caller.status).toBe(403);
    expect(
      await one(accountFiles, eq(accountFiles.claimId, c.id))
    ).toBeUndefined();
    expect((await stateOf(c)).state).toBe('with_customer');
    expect(ok(await mine(c, 'GET', 'results')).results).toEqual([]);
  });

  it('a file that is in the account already is not put there twice', async () => {
    const c = await newCase();
    await asked(c);
    const letterId = await decided(c);
    const mail = { subject: 'Complete', body: 'Your record was clarified.' };
    expect(ok(await close(c, letterId, { mail })).emailed).toBe(true);
    const again = await close(c, letterId);
    expect(again.status).toBe(409);
    expect(
      await db.select().from(accountFiles).where(eq(accountFiles.claimId, c.id))
    ).toHaveLength(1);
  });

  it('the client says that something is not right: a task until it is settled', async () => {
    const c = await newCase();
    await asked(c);
    ok(await close(c, await decided(c)));
    const [{ id }] = ok(await mine(c, 'GET', 'results')).results;
    const tell = (who: Case, text = '2016 is missing') =>
      mine(who, 'POST', `results/${id}/discrepancy`, { text });
    expect((await tell(await newCase())).status).toBe(404);
    expect((await tell(c, ' ')).status).toBe(400);
    const { results } = ok(await tell(c));
    expect(results[0].discrepancy).toMatchObject({
      text: '2016 is missing',
      settled: false,
    });
    expect((await tell(c)).status).toBe(409);

    const key = `clarification_discrepancy:${id}`;
    const task = await w.taskOf(key);
    expect(task).toMatchObject({ status: 'open', claimId: c.id });
    // The daily check leaves it open while the message waits.
    await StaffTaskSources.refresh(db, task);
    expect((await w.taskOf(key)).status).toBe('open');

    expect((await viewOf(c)).discrepancies).toMatchObject([
      { id, text: '2016 is missing' },
    ]);
    const { state } = ok(
      await staff(c, 'POST', `/discrepancies/${id}`, {
        note: 'Explained on the phone',
      })
    );
    expect(state.discrepancies).toEqual([]);
    expect((await w.taskOf(key)).status).toBe('done');
    // The clarification stays ended; the client can write again.
    expect(state.clarification.state).toBe('ended');
    ok(await tell(c, 'Still missing'));
    expect((await w.taskOf(key)).status).toBe('open');

    // A claim that ended has no open task.
    await db
      .update(claimsTable)
      .set({ status: 'completed' })
      .where(inArray(claimsTable.id, [c.id]));
    await syncDiscrepancyTask(db, id, { actorId: null, reason: 'Ended' });
    expect((await w.taskOf(key)).status).toBe('done');
  });
});
