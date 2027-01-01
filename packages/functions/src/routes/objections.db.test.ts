/**
 * An objection against a rejection, from the client's agreement to the
 * outcome, against PostgreSQL (launch task 98).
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
import { and, eq, like, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { letterWorld } from '../test/letters';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { clientUpdateTasks } from '../drizzle/schema/client-updates';
import { drvObjections } from '../drizzle/schema/drv-objections';
import {
  drvRejectionEvents,
  drvRejectionMessages,
  drvRejections,
} from '../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClientUpdatesService } from '../services/client-updates';
import {
  claimCase,
  WITHDRAWAL_HELD,
} from '../services/client-updates/case-columns';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { RejectionMessagesService } from '../services/drv-rejections/messages';
import { MESSAGE_KINDS } from '../services/drv-rejections/texts';
import * as mail from '../services/client-updates/emails/send';
import {
  addCalendarMonths,
  formatLongDate,
} from '../services/client-updates/schedule';
import { ObjectionsService } from '../services/objections';
import { refilingObjections } from '../services/filings/rejections';
import { hasPendingObjection } from '../services/objections/state';
import { payoutDecisions } from '../drizzle/schema/payout';
import { publishedStatuses } from '../services/drv-rejections/published';
import {
  OpsSettingsService,
  clearOpsSettingsCache,
} from '../services/ops-settings';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { StaffTasksService } from '../services/staff-tasks';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { nextPromise } from '../utils/objections';
import { taskDueDate } from '../utils/staff-tasks';

const w = letterWorld();
const today = todayBerlin();
const inDays = (n: number) => addDaysIso(today, n);
const send = vi.spyOn(mail, 'sendClientUpdateEmail');

beforeAll(() => w.start());
beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue(true);
});
afterAll(async () => {
  send.mockRestore();
  await db.delete(opsSettings).where(eq(opsSettings.key, 'objections'));
  clearOpsSettingsCache();
  for (const type of ['drv_rejection', 'drv_objection'])
    await db.delete(staffTasks).where(eq(staffTasks.sourceType, type));
  await w.stop();
});

const REJECTED =
  'Ihr Antrag auf Beitragserstattung wird abgelehnt. Die Wartezeit ist nicht erfuellt.';

const call = (
  id: string,
  method: string,
  path = '',
  body?: object,
  who: any = 'manager'
) => w.call(who, method, `/admin/objections/${id}${path}`, body);
const view = async (id: string) => (await call(id, 'GET')).body;
const reject = (id: string, path: string, body: any, who: any = 'manager') =>
  w.call(who, 'POST', `/admin/rejections/${id}/${path}`, body);
const objection = (id: string) =>
  w.one(drvObjections, eq(drvObjections.rejectionId, id));
const rejection = (id: string) =>
  w.one(drvRejections, eq(drvRejections.id, id));
const theCase = (id: string) => w.one(claimCase, eq(claimCase.id, id));

/** Handled by hand: nothing else is open on the claim. */
const settleLetters = (claimId: string) =>
  db
    .update(lawFirmLetters)
    .set({ status: 'confirmed', nextStepStatus: 'done' } as any)
    .where(eq(lawFirmLetters.claimId, claimId));

/** A recorded rejection, decided 200 days ago. */
async function recorded() {
  const c = await w.newCase({
    lawFirmSubmittedAt: new Date(Date.now() - 300 * 86_400_000),
    lawFirmRef: 'AZ-TEST-9',
  });
  const letter = await w.clientLetter(
    c,
    c.letter.replace(/Bitte senden.*/, REJECTED)
  );
  const r = await w.call(
    'manager',
    'POST',
    `/admin/rejections/letters/${letter.id}/record`,
    {
      version: 1,
      decisionDate: inDays(-200),
      officeReference: null,
      filedOn: inDays(-300),
      filingReference: null,
      reason: 'disputed_entitlement',
      nextAction: 'refer',
      ownerId: w.ids.case_manager,
      nextDate: inDays(7),
    }
  );
  expect(r.status).toBe(200);
  return { c, letter, id: r.body.rejection.id as string };
}

async function file(id: string, filedOn: string) {
  const form = new FormData();
  form.set('version', String((await rejection(id)).version));
  form.set('disposition', 'objection_submitted');
  form.set('filedOn', filedOn);
  form.set('file', w.pdf(null));
  const r = await reject(id, 'disposition', form);
  expect(r.status).toBe(200);
  return r.body.rejection;
}

async function filed(filedOn = inDays(-1)) {
  const x = await recorded();
  const shown = await file(x.id, filedOn);
  return { ...x, shown };
}

const sendDraft = async (id: string, named: string[] = []) => {
  const draft = (await messages(id)).find((m) => m.status === 'draft');
  return reject(
    id,
    'message/send',
    { version: draft!.version, namedRequests: named },
    'case_manager'
  );
};
const messages = (id: string): Promise<any[]> =>
  db
    .select()
    .from(drvRejectionMessages)
    .where(eq(drvRejectionMessages.rejectionId, id))
    .orderBy(drvRejectionMessages.createdAt);
const live = async (id: string) =>
  (await messages(id))
    .filter((m) => m.status !== 'replaced')
    .map((m) => [m.kind, m.status]);
const promisedOn = (claimId: string, date: string | null) =>
  db
    .update(claimCase)
    .set({ nextClientUpdateDue: date })
    .where(eq(claimCase.id, claimId));
const tasksOf = async (claimId: string, prefix: string): Promise<any[]> =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        like(staffTasks.dedupeKey, `${prefix}%`)
      )
    )
    .orderBy(staffTasks.createdAt);

/** Another rejection on the same claim. */
async function secondRejection(c: any, decisionDate = inDays(-2)) {
  const letter = await w.clientLetter(
    c,
    c.letter.replace(/Bitte senden.*/, REJECTED)
  );
  const r = await w.call(
    'manager',
    'POST',
    `/admin/rejections/letters/${letter.id}/record`,
    {
      version: 1,
      decisionDate,
      filedOn: inDays(-300),
      reason: 'disputed_entitlement',
      nextAction: 'refer',
      ownerId: w.ids.case_manager,
      nextDate: inDays(3),
    }
  );
  expect(r.status).toBe(200);
  return r.body.rejection.id as string;
}
const outcome = async (id: string, value: string) => {
  const r = await call(id, 'POST', '/outcome', {
    version: (await objection(id)).version,
    outcome: value,
    decidedOn: today,
    note: 'Test',
  });
  expect(r.status).toBe(200);
};
const accountOf = async (userId: string) =>
  (await ClientUpdatesService.getAccountCase(userId))!.rejection;

describe('a newer decision', () => {
  it('stops a W1 that waits, and marks it out of date', async () => {
    const { c, id } = await filed();
    await secondRejection(c);
    const r = await sendDraft(id);
    expect(r.body).toMatchObject({ sent: false });
    expect(r.body.problems.join()).toContain('A new decision is on this claim');
    expect(r.body.rejection.message.draft).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(await live(id)).toEqual([['objection_submitted', 'outdated']]);
    expect((await tasksOf(c.id, 'objection_update:'))[0].status).not.toBe(
      'open'
    );
    // Neither the job nor a person writes it again.
    await ObjectionsService.daily();
    expect(await live(id)).toHaveLength(1);
    expect(await reject(id, 'message', {}, 'case_manager')).toMatchObject({
      status: 409,
      body: { code: 'objection_decided' },
    });
  });

  it('that arrives while W1 is being sent stops it too', async () => {
    const { c, id } = await filed();
    const signer = OpsSettingsService.payoutSigner.bind(OpsSettingsService);
    // Asked for after the checks, before the draft is taken.
    const spy = vi
      .spyOn(OpsSettingsService, 'payoutSigner')
      .mockImplementationOnce(async () => {
        await secondRejection(c);
        return signer();
      });
    const r = await sendDraft(id);
    spy.mockRestore();
    expect(r.body).toMatchObject({ sent: false });
    expect(send).not.toHaveBeenCalled();
    expect(await live(id)).toEqual([['objection_submitted', 'outdated']]);
  });

  it('is not hidden by a corrected filing date', async () => {
    const { c, id } = await filed(inDays(-30));
    await sendDraft(id);
    await secondRejection(c);
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    send.mockClear();
    await file(id, inDays(-29));
    await ObjectionsService.daily();
    expect(await live(id)).toEqual([['objection_submitted', 'sent']]);
    expect(
      (await tasksOf(c.id, 'objection_decided:')).map((t) => t.status)
    ).toEqual(['open']);
    expect((await view(id)).updates.onHold).toContain('A new decision');
    expect(send).not.toHaveBeenCalled();
  });

  it('is told from an older one by its date, then by the order', async () => {
    const older = await filed();
    await secondRejection(older.c, inDays(-250));
    expect((await sendDraft(older.id)).body).toMatchObject({ sent: true });
    const sameDay = await filed();
    await secondRejection(sameDay.c, inDays(-200));
    expect((await sendDraft(sameDay.id)).body).toMatchObject({ sent: false });
  });
});

describe('a pending objection, for other services', () => {
  it('is known from the filing to the outcome', async () => {
    const { c, id } = await recorded();
    expect(await hasPendingObjection(c.id)).toBe(false);
    await file(id, inDays(-1));
    expect(await hasPendingObjection(c.id)).toBe(true);
    expect(
      await db.transaction((tx: any) => hasPendingObjection(c.id, tx))
    ).toBe(true);
    await outcome(id, 'rejected');
    expect(await hasPendingObjection(c.id)).toBe(false);
  });

  it('also one from before the updates existed', async () => {
    const { c, id } = await recorded();
    await db
      .update(drvRejections)
      .set({
        disposition: 'objection_submitted',
        objectionFiledOn: inDays(-190),
      })
      .where(eq(drvRejections.id, id));
    expect(await objection(id)).toBeUndefined();
    expect(await hasPendingObjection(c.id)).toBe(true);
  });
});

describe('a withdrawn objection', () => {
  it('is what the account says, until the next message', async () => {
    const { c, id } = await filed();
    await sendDraft(id);
    expect(await accountOf(c.userId)).toMatchObject({ status: 'objection' });
    await outcome(id, 'withdrawn');
    const shown = await accountOf(c.userId);
    expect(shown).toMatchObject({
      status: 'objection_withdrawn',
      label: 'Objection withdrawn',
      heading: 'Your objection was withdrawn',
    });
    expect(JSON.stringify(shown)).not.toContain('will now review');
    expect((await publishedStatuses([c.id])).get(c.id)!.status).toBe(
      'objection_withdrawn'
    );
    // The rejection stands, and staff can write about it again.
    const r = await reject(
      id,
      'message',
      { promisedDate: nextPromise(today, 14) },
      'case_manager'
    );
    expect(r.status).toBe(200);
    expect(await live(id)).toContainEqual(['assessment', 'draft']);
    expect((await sendDraft(id)).body).toMatchObject({
      sent: true,
      problems: [],
    });
    expect(await accountOf(c.userId)).toMatchObject({ status: 'reviewing' });
  });

  it('says nothing to a client who was never told', async () => {
    const { c, id } = await filed();
    await outcome(id, 'withdrawn');
    expect(await accountOf(c.userId)).toBeNull();
  });
});

describe('after an objection that ended without a decision', () => {
  const choose = async (id: string, disposition: string) =>
    expect(
      (
        await reject(id, 'disposition', {
          version: (await rejection(id)).version,
          disposition,
          reason: 'Test',
        })
      ).status
    ).toBe(200);
  const listed = async (claimId: string) =>
    (await publishedStatuses([claimId])).get(claimId)!.status;

  it.each([
    ['withdrawn', 'no_objection', 'objection_withdrawn'],
    ['withdrawn', 'under_review', 'objection_withdrawn'],
    ['other', 'no_objection', 'objection_update'],
  ])('"%s", then "%s": the account stays', async (value, next, status) => {
    const { c, id } = await filed();
    await sendDraft(id);
    await outcome(id, value);
    await choose(id, next);
    expect(await accountOf(c.userId)).toMatchObject({ status });
    expect(await listed(c.id)).toBe(status);
    expect((await view(id)).objection).toMatchObject({
      state: 'cancelled',
      outcome: { value },
    });
  });

  it('"other" needs a note, shows a neutral state and allows a message', async () => {
    const { c, id } = await filed();
    await sendDraft(id);
    const bare = await call(id, 'POST', '/outcome', {
      version: (await objection(id)).version,
      outcome: 'other',
      decidedOn: today,
      note: null,
    });
    expect(bare.status).toBe(400);
    await outcome(id, 'other');
    const shown = await accountOf(c.userId);
    expect(shown).toMatchObject({
      status: 'objection_update',
      label: 'Update on your objection',
    });
    expect(shown!.paragraphs.join()).not.toContain('Test');
    const r = await reject(
      id,
      'message',
      { promisedDate: nextPromise(today, 14) },
      'case_manager'
    );
    expect(r.status).toBe(200);
    expect((await sendDraft(id)).body).toMatchObject({
      sent: true,
      problems: [],
    });
    expect(await accountOf(c.userId)).toMatchObject({ status: 'reviewing' });
  });

  it.each(['withdrawn', 'other'])(
    '"%s", then filed again: a new pending objection',
    async (value) => {
      const { c, id } = await filed(inDays(-5));
      await sendDraft(id);
      await outcome(id, value);
      // Written for the ended one; it must not keep W1 away.
      await reject(
        id,
        'message',
        { promisedDate: nextPromise(today, 14) },
        'case_manager'
      );
      expect(await hasPendingObjection(c.id)).toBe(false);
      await file(id, today);
      expect(await objection(id)).toMatchObject({
        state: 'pending',
        filedOn: today,
        outcome: null,
      });
      expect(await hasPendingObjection(c.id)).toBe(true);
      expect(await live(id)).toEqual([
        ['objection_submitted', 'sent'],
        ['objection_submitted', 'draft'],
      ]);
      expect(
        (await tasksOf(c.id, 'objection_outcome:')).map((t) => t.status)
      ).toEqual(['cancelled']);
      // The new filing with its own day, not the one of the first.
      const shown = await accountOf(c.userId);
      expect(shown).toMatchObject({ status: 'objection' });
      expect(shown!.paragraphs.join()).toContain(formatLongDate(today));
      expect(shown!.paragraphs.join()).not.toContain(
        formatLongDate(inDays(-5))
      );
      expect((await sendDraft(id)).body).toMatchObject({ sent: true });
      await ObjectionsService.daily();
      expect(await live(id)).toHaveLength(2);
    }
  );

  it('a filing day before the end is refused, with the way out', async () => {
    const { c, id } = await filed(inDays(-5));
    await sendDraft(id);
    await outcome(id, 'withdrawn');
    const form = new FormData();
    form.set('version', String((await rejection(id)).version));
    form.set('disposition', 'objection_submitted');
    form.set('filedOn', inDays(-4));
    form.set('file', w.pdf(null));
    const r = await reject(id, 'disposition', form);
    expect(r).toMatchObject({ status: 409, body: { code: 'objection_ended' } });
    expect((await rejection(id)).objectionFiledOn).toBe(inDays(-5));
    expect(await accountOf(c.userId)).toMatchObject({
      status: 'objection_withdrawn',
    });
  });
});

describe('a decision the client uploaded', () => {
  /** Without a date of its own unless given. */
  async function upload(c: any, letter: any, over: any = {}) {
    const [d] = await db
      .insert(payoutDecisions)
      .values({
        claimId: c.id,
        documentId: letter.documentId,
        source: 'client_upload',
        receivedAt: today,
        clientReviewBy: inDays(14),
        ...over.decision,
      })
      .returning();
    await db.insert(lawFirmLetters).values({
      channel: 'client_decision',
      documentId: letter.documentId,
      fileName: 'copy.pdf',
      fileType: 'application/pdf',
      fileSize: 10,
      fileSha256: 'c'.repeat(64),
      s3Key: 'test/copy.pdf',
      ocrStatus: 'done',
      matchReason: 'known_case',
      sourceType: 'payout_decision',
      sourceId: d.id,
      knownClaimId: c.id,
      claimId: c.id,
      status: 'matched',
      nextStepStatus: 'pending',
      ...over.letter,
    } as any);
    return d;
  }

  it('unchecked, it holds W1 with the advice to check it', async () => {
    const { c, id, letter } = await filed();
    const d = await upload(c, letter);
    const r = await sendDraft(id);
    expect(r.body).toMatchObject({ sent: false });
    expect(r.body.problems.join()).toContain('mark it as a duplicate');
    expect(r.body.problems.join()).not.toContain('record the outcome');
    expect(await live(id)).toEqual([['objection_submitted', 'draft']]);
    await ObjectionsService.daily();
    expect(await tasksOf(c.id, 'objection_decided:')).toEqual([]);
    expect((await view(id)).updates.onHold).toContain('check it first');
    // Found to be a copy: the same draft goes out.
    await db
      .update(payoutDecisions)
      .set({ source: 'upload_rejected' })
      .where(eq(payoutDecisions.id, d.id));
    expect((await sendDraft(id)).body).toMatchObject({ sent: true });
  });

  it('handled as a copy, or the very same file, holds nothing', async () => {
    const handled = await filed();
    await upload(handled.c, handled.letter, {
      letter: { nextStepStatus: 'done' },
    });
    expect((await sendDraft(handled.id)).body).toMatchObject({ sent: true });
    const same = await filed();
    await upload(same.c, same.letter, {
      letter: { fileSha256: same.letter.fileSha256 },
    });
    expect((await sendDraft(same.id)).body).toMatchObject({ sent: true });
  });

  it('published, it is a new decision', async () => {
    const { c, id, letter } = await filed();
    await upload(c, letter, { decision: { publishedAt: new Date() } });
    const r = await sendDraft(id);
    expect(r.body.problems.join()).toContain('record the outcome');
    expect(await live(id)).toEqual([['objection_submitted', 'outdated']]);
  });
});

const setDates = async (id: string, notified: number, until: number) =>
  w.call('manager', 'PUT', `/admin/rejections/${id}/deadline`, {
    version: (await rejection(id)).version,
    notificationDate: inDays(notified),
    objectionDeadline: inDays(until),
  });
const alarm = async (c: any, id: string) =>
  (await tasksOf(c.id, `objection_deadline:${id}`))[0]?.status;
const shownDeadline = async (c: any) =>
  (await w.call('manager', 'GET', `/admin/rejections/claims/${c.id}`)).body
    .rejections[0];

describe('the deadline after a withdrawal', () => {
  it('is watched again while it runs, until somebody chooses anew', async () => {
    const { c, id } = await recorded();
    expect((await setDates(id, -10, 20)).status).toBe(200);
    await file(id, inDays(-1));
    expect(await alarm(c, id)).toBe('done');
    await outcome(id, 'withdrawn');
    expect(await alarm(c, id)).toBe('open');
    expect((await shownDeadline(c)).deadline.alert).toBe('monitoring');
    // The daily check leaves it open.
    await StaffTaskSources.daily();
    expect(await alarm(c, id)).toBe('open');
    await reject(id, 'disposition', {
      version: (await rejection(id)).version,
      disposition: 'no_objection',
      reason: 'The client does not want another one',
    });
    expect(await alarm(c, id)).toBe('done');
  });

  it('a withdrawal entered by mistake, or a new filing, ends it again', async () => {
    const { c, id } = await recorded();
    await setDates(id, -10, 20);
    await file(id, inDays(-1));
    await outcome(id, 'withdrawn');
    const back = await call(id, 'POST', '/reopen', {
      version: (await objection(id)).version,
      reason: 'Wrong claim',
    });
    expect(back.status).toBe(200);
    expect(await alarm(c, id)).toBe('done');
    await outcome(id, 'withdrawn');
    expect(await alarm(c, id)).toBe('open');
    await file(id, today);
    expect(await alarm(c, id)).toBe('done');
  });

  it('stays quiet when the deadline was over, or the office decided', async () => {
    const over = await recorded();
    await setDates(over.id, -60, -30);
    await file(over.id, inDays(-31));
    await outcome(over.id, 'withdrawn');
    expect(await alarm(over.c, over.id)).toBe('done');
    const lost = await recorded();
    await setDates(lost.id, -10, 20);
    await file(lost.id, inDays(-1));
    await outcome(lost.id, 'rejected');
    expect(await alarm(lost.c, lost.id)).toBe('done');
  });
});

/** As a withdrawal recorded before the alarm came back is on file. */
async function withdrawnBefore(notified: number, until: number | null) {
  const { c, id } = await recorded();
  if (until !== null)
    expect((await setDates(id, notified, until)).status).toBe(200);
  await file(id, inDays(notified + 1));
  await outcome(id, 'withdrawn');
  await db
    .update(drvRejectionEvents)
    .set({ details: sql`${drvRejectionEvents.details} - 'deadlineWatched'` })
    .where(eq(drvRejectionEvents.rejectionId, id));
  await db
    .update(staffTasks)
    .set({ status: 'done', closedAt: new Date() })
    .where(eq(staffTasks.dedupeKey, `objection_deadline:${id}`));
  return { c, id };
}
const historyOf = async (id: string) =>
  (
    await db
      .select()
      .from(drvRejectionEvents)
      .where(eq(drvRejectionEvents.rejectionId, id))
  ).filter((e: { action: string }) => e.action === 'deadline_watched');

describe('an objection withdrawn before the alarm came back', () => {
  it('a verified deadline that still runs: one alarm, which stays', async () => {
    const { c, id } = await withdrawnBefore(-10, 20);
    await StaffTaskSources.daily();
    await StaffTaskSources.daily();
    expect(await alarm(c, id)).toBe('open');
    expect(await tasksOf(c.id, `objection_deadline:${id}`)).toHaveLength(1);
    expect(await historyOf(id)).toHaveLength(1);
    // The deadline passes without a choice: the alarm does not end.
    await db
      .update(drvRejections)
      .set({ objectionDeadline: inDays(-1) })
      .where(eq(drvRejections.id, id));
    await db
      .update(drvObjections)
      .set({ outcomeOn: inDays(-2) })
      .where(eq(drvObjections.rejectionId, id));
    await StaffTaskSources.daily();
    expect(await alarm(c, id)).toBe('open');
    expect((await shownDeadline(c)).deadline.alert).toBe('passed');
  });

  it('a deadline that has passed: none', async () => {
    const { c, id } = await withdrawnBefore(-40, 20);
    // It was running on the day of the withdrawal.
    await db
      .update(drvRejections)
      .set({ objectionDeadline: inDays(-5) })
      .where(eq(drvRejections.id, id));
    await db
      .update(drvObjections)
      .set({ outcomeOn: inDays(-10) })
      .where(eq(drvObjections.rejectionId, id));
    await StaffTaskSources.daily();
    expect(await alarm(c, id)).toBe('done');
    expect(await historyOf(id)).toEqual([]);
    expect((await shownDeadline(c)).deadline.alert).toBe('closed');
  });

  it('an unverified deadline: none, until somebody verifies one that runs', async () => {
    const { c, id } = await withdrawnBefore(-10, null);
    await StaffTaskSources.daily();
    expect(await alarm(c, id)).toBe('done');
    expect(await historyOf(id)).toEqual([]);
    expect((await setDates(id, -10, 20)).status).toBe(200);
    expect(await alarm(c, id)).toBe('open');
  });
});

describe('a withdrawal today without a verified deadline', () => {
  it('brings the alarm back', async () => {
    const { c, id } = await recorded();
    await file(id, inDays(-1));
    await outcome(id, 'withdrawn');
    expect(await alarm(c, id)).toBe('open');
    await StaffTaskSources.daily();
    expect(await alarm(c, id)).toBe('open');
    expect((await shownDeadline(c)).deadline.alert).toBe('unverified');
  });
});

describe('an objection filed after the deadline', () => {
  const late = (c: any) => tasksOf(c.id, 'objection_late:');

  it('is recorded with a warning and one urgent task', async () => {
    const { c, id } = await recorded();
    await setDates(id, -60, -30);
    const shown = await file(id, inDays(-29));
    expect(shown.disposition).toMatchObject({ late: true });
    expect(await late(c)).toMatchObject([
      { status: 'open', priority: 'urgent', dueDate: today },
    ]);
    // The day was wrong: nothing is late any more.
    const again = await file(id, inDays(-30));
    expect(again.disposition).toMatchObject({ late: false });
    expect((await late(c)).map((t) => t.status)).toEqual(['done']);
  });

  it('is found as well when the deadline is corrected later', async () => {
    const { c, id } = await recorded();
    await file(id, inDays(-29));
    expect(await late(c)).toEqual([]);
    await setDates(id, -60, -30);
    expect((await late(c)).map((t) => t.status)).toEqual(['open']);
  });
});

describe('the dates of a rejection', () => {
  it('the client is not notified before the decision', async () => {
    const { c, id, letter } = await recorded();
    const r = await setDates(id, -201, 20);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/before the date of the decision/);
    expect((await setDates(id, -200, 20)).status).toBe(200);
    // Nor by correcting the decision afterwards.
    const moved = await w.call(
      'manager',
      'POST',
      `/admin/rejections/letters/${letter.id}/record`,
      {
        version: (await rejection(id)).version,
        decisionDate: inDays(-199),
        filedOn: inDays(-300),
        reason: 'disputed_entitlement',
        nextAction: 'refer',
        ownerId: w.ids.case_manager,
        nextDate: inDays(7),
      }
    );
    expect(moved.status).toBe(400);
    expect((await rejection(id)).decisionDate).toBe(inDays(-200));
    expect(c.id).toBeTruthy();
  });
});

describe('a second application', () => {
  it('waits for the review and the objection, not for the outcome', async () => {
    const { c, id } = await recorded();
    // Nobody has chosen: like "under review".
    expect(await refilingObjections(c.id)).toEqual([
      expect.stringContaining('Nobody has decided yet whether to object'),
    ]);
    await reject(id, 'disposition', {
      version: (await rejection(id)).version,
      disposition: 'under_review',
      reason: null,
    });
    expect(await refilingObjections(c.id)).toHaveLength(1);
    expect(await hasPendingObjection(c.id)).toBe(false);
    await file(id, inDays(-1));
    expect(await refilingObjections(c.id)).toHaveLength(1);
    await outcome(id, 'withdrawn');
    expect(await refilingObjections(c.id)).toHaveLength(0);
  });
});

describe('before the filing', () => {
  it('the agreement is recorded, and starts and claims nothing', async () => {
    const { c, id } = await recorded();
    const agreed = {
      version: null,
      agreedOn: inDays(-2),
      scope: 'An objection in writing; the other option is to wait',
      costs: 'EUR 200, paid after the filing',
    };
    const put = (over: object, who: any = 'manager') =>
      call(id, 'PUT', '/agreement', { ...agreed, ...over }, who);
    expect((await put({}, 'case_manager')).status).toBe(403);
    expect((await put({ costs: ' ' })).status).toBe(400);
    expect((await put({ agreedOn: inDays(1) })).status).toBe(400);
    const r = await put({});
    expect(r.body.objection).toMatchObject({
      state: 'preparing',
      filedOn: null,
      agreement: { on: inDays(-2), costs: agreed.costs },
    });
    expect((await put({})).status).toBe(409);

    await ObjectionsService.daily();
    expect(await messages(id)).toEqual([]);
    expect((await rejection(id)).disposition).toBeNull();
    const [deadline] = await tasksOf(c.id, 'objection_deadline:');
    expect(deadline.status).toBe('open');
    // Filed later: the agreement stays with it.
    await file(id, inDays(-1));
    expect((await view(id)).objection).toMatchObject({
      state: 'pending',
      filedOn: inDays(-1),
      agreement: { on: inDays(-2) },
    });
  });

  it('"under review" leaves the deadline watched and starts nothing', async () => {
    const { c, id } = await recorded();
    const { version } = await rejection(id);
    const r = await reject(id, 'disposition', {
      version,
      disposition: 'under_review',
      reason: 'Draft sent to the law firm',
    });
    expect(r.status).toBe(200);
    expect(await objection(id)).toBeUndefined();
    expect((await tasksOf(c.id, 'objection_deadline:'))[0].status).toBe('open');
    expect(await messages(id)).toEqual([]);
  });

  it('is closed to callers', async () => {
    const { id } = await recorded();
    expect((await call(id, 'GET', '', undefined, 'caller')).status).toBe(403);
    expect((await call(id, 'GET', '', undefined, 'client')).status).toBe(403);
    expect((await call(id, 'POST', '/start', {}, 'case_manager')).status).toBe(
      403
    );
  });
});

describe('the updates to the client', () => {
  it('W1 is drafted once at the filing, with the word for word text', async () => {
    const { c, id, shown } = await filed();
    const date = nextPromise(today, 28);
    expect(shown.message.draft).toMatchObject({
      subject: 'Your objection has been submitted',
      promisedDate: date,
    });
    expect(shown.message.draft.body).toContain(
      `get back to you by ${formatLongDate(date)}, even if we haven't received a response by then.`
    );
    expect(send).not.toHaveBeenCalled();
    const tasks = await tasksOf(c.id, 'objection_update:');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ type: 'customer_update', status: 'open' });
    await ObjectionsService.daily();
    await ObjectionsService.daily();
    expect(await live(id)).toEqual([['objection_submitted', 'draft']]);
    expect(await tasksOf(c.id, 'objection_update:')).toHaveLength(1);

    expect((await sendDraft(id)).body).toMatchObject({ sent: true });
    expect((await tasksOf(c.id, 'objection_update:'))[0].status).toBe('done');
    expect((await theCase(c.id)).nextClientUpdateDue).toBe(date);
  });

  it('W2 comes at the promised date, again and again, once each', async () => {
    const { c, id } = await filed();
    await sendDraft(id);
    await ObjectionsService.daily();
    expect(await live(id)).toEqual([['objection_submitted', 'sent']]);
    expect((await view(id)).updates.nextOn).toBe(nextPromise(today, 28));

    // An earlier date promised in between counts, not the interval.
    await promisedOn(c.id, inDays(12));
    await ObjectionsService.daily();
    expect(await live(id)).toHaveLength(1);
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    await ObjectionsService.daily();
    expect(await live(id)).toEqual([
      ['objection_submitted', 'sent'],
      ['objection_pending', 'draft'],
    ]);
    const draft = (await messages(id)).at(-1);
    const date = formatLongDate(nextPromise(today, 28));
    expect(draft.subject).toBe('An update on your German pension refund');
    expect(
      draft.body.split('\n\n').filter((p: string) => !/: http/.test(p))
    ).toEqual([
      'Hi Mei,',
      'We wanted to let you know that your objection is still pending with the German pension office.',
      "We haven't received a decision yet. As these proceedings can take several months, there is no reason for concern at this stage.",
      `We'll be in touch as soon as we receive any news, or by ${date} at the latest.`,
      'Thank you for your continued patience.',
      'Best regards,\nYour Case Management Team',
    ]);
    send.mockClear();
    expect((await sendDraft(id)).body).toMatchObject({
      sent: true,
      problems: [],
    });
    expect(send).toHaveBeenCalledTimes(1);
    const account = await ClientUpdatesService.getAccountCase(c.userId);
    expect(account!.rejection).toMatchObject({
      status: 'objection',
      heading: 'Your objection is still pending',
    });
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    expect(await live(id)).toHaveLength(3);
    expect(await tasksOf(c.id, 'objection_update:')).toHaveLength(3);
  });

  it('take the interval from the setting', async () => {
    await OpsSettingsService.set(
      'objections',
      { updateDays: 14, reviewMonths: 6 },
      { id: w.ids.manager }
    );
    const { shown } = await filed();
    expect(shown.message.draft.promisedDate).toBe(nextPromise(today, 14));
    await db.delete(opsSettings).where(eq(opsSettings.key, 'objections'));
    clearOpsSettingsCache();
  });

  it('wait while a letter is unread, also a draft that is there', async () => {
    const { c, id } = await filed();
    await sendDraft(id);
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    const letter = await w.clientLetter(c, c.letter);
    expect(letter.claimId).toBe(c.id);
    send.mockClear();
    const held = await sendDraft(id);
    expect(held.body.sent).toBe(false);
    expect(held.body.problems.join()).toContain('has not been dealt with');
    expect((await view(id)).updates.onHold).toContain('has not been dealt');
    expect(send).not.toHaveBeenCalled();
    await settleLetters(c.id);
    expect((await sendDraft(id)).body.sent).toBe(true);
    // And none is written while the next one is unread.
    await w.clientLetter(c, c.letter);
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    expect((await live(id)).filter(([, s]) => s === 'draft')).toEqual([]);
  });

  it('name what the client still has to do', async () => {
    const { c, id } = await filed();
    await sendDraft(id);
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    await db.insert(clientRequests).values({
      claimId: c.id,
      kind: 'custom',
      button: 'Upload',
      text: 'Please upload your payslips',
      state: 'open',
    } as any);
    const r = await sendDraft(id);
    expect(r.body.sent).toBe(false);
    expect(r.body.problems.join()).toContain('A request to the client is open');
  });

  it('are not prepared on a closed claim', async () => {
    const { c, id } = await filed();
    await sendDraft(id);
    await promisedOn(c.id, today);
    await db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, c.id));
    await ObjectionsService.daily();
    expect(await live(id)).toHaveLength(1);
    expect((await view(id)).updates.onHold).toContain('The claim is closed');
  });

  it('leave the ordinary updates, calls and six-month review off', async () => {
    const { c, id } = await filed(inDays(-190));
    await sendDraft(id);
    await db
      .update(claimCase)
      .set({ submissionDate: inDays(-300), nextClientUpdateDue: today })
      .where(eq(claimCase.id, c.id));
    await ClientUpdatesService.runDaily();
    await StaffTaskSources.daily();
    const drafts: any[] = await db
      .select()
      .from(clientUpdateTasks)
      .where(eq(clientUpdateTasks.claimId, c.id));
    expect(drafts.map((t) => [t.trigger, t.status])).toEqual([
      ['rejection', 'sent'],
    ]);
    const open: any[] = await db
      .select()
      .from(staffTasks)
      .where(and(eq(staffTasks.claimId, c.id), eq(staffTasks.status, 'open')));
    expect(open.map((t) => t.type)).not.toContain('pension_office_call');
    expect(open.filter((t) => t.type === 'senior_review')).toHaveLength(1);
    expect(await live(id)).toHaveLength(2);
  });
});

describe('while a contract withdrawal is undecided', () => {
  const withdraw = (c: any) =>
    db.insert(contractWithdrawals).values({
      claimId: c.id,
      userId: c.userId,
      policyVersion: 'test',
      declarationText: 'I withdraw from the contract.',
      applicationAlreadySubmitted: true,
    });
  const notEffective = (c: any) =>
    ContractWithdrawalService.markNotEffective(
      c.id,
      { id: w.ids.manager },
      'Outside the 14 days'
    );

  it('no W2 is prepared, the promised date stays, W2 follows after it', async () => {
    const { c, id } = await filed();
    await sendDraft(id);
    await promisedOn(c.id, today);
    await withdraw(c);
    await ObjectionsService.daily();
    expect(await live(id)).toEqual([['objection_submitted', 'sent']]);
    expect((await theCase(c.id)).nextClientUpdateDue).toBe(today);

    await notEffective(c);
    expect(await live(id)).toEqual([
      ['objection_submitted', 'sent'],
      ['objection_pending', 'draft'],
    ]);
    expect((await sendDraft(id)).body).toMatchObject({ sent: true });
  });

  it('every kind of message is refused, prepared or sent', async () => {
    const { c, id } = await filed();
    await promisedOn(c.id, inDays(3));
    await withdraw(c);
    send.mockClear();
    const [first] = await messages(id);
    for (const kind of MESSAGE_KINDS) {
      await db
        .update(drvRejectionMessages)
        .set({ kind })
        .where(eq(drvRejectionMessages.id, first.id));
      const before = await messages(id);
      expect((await sendDraft(id)).body, kind).toMatchObject({
        sent: false,
        problems: [WITHDRAWAL_HELD],
      });
      expect(
        await RejectionMessagesService.prepare(
          id,
          { kind, promisedDate: inDays(20) },
          null,
          true
        ),
        kind
      ).toBe(false);
      expect(await messages(id), kind).toEqual(before);
    }
    const written = await reject(id, 'message', { promisedDate: inDays(20) });
    expect(written.status).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect((await theCase(c.id)).nextClientUpdateDue).toBe(inDays(3));
  });

  it('an old draft is written again if nobody changed it, else named', async () => {
    const age = (id: string, set: object = {}) =>
      db
        .update(drvRejectionMessages)
        .set({ promisedDate: inDays(-2), ...set })
        .where(eq(drvRejectionMessages.rejectionId, id));
    const plain = await filed();
    await withdraw(plain.c);
    await age(plain.id);
    await notEffective(plain.c);
    expect(await live(plain.id)).toEqual([['objection_submitted', 'draft']]);
    expect((await messages(plain.id)).at(-1)!.promisedDate).toBe(
      nextPromise(today, 28)
    );
    expect(await tasksOf(plain.c.id, 'after_withdrawal:')).toEqual([]);

    const edited = await filed();
    await withdraw(edited.c);
    await age(edited.id, { version: 2 });
    const before = await messages(edited.id);
    await notEffective(edited.c);
    expect(await messages(edited.id)).toEqual(before);
    const [task] = await tasksOf(edited.c.id, 'after_withdrawal:');
    expect(task.detail).toContain('has passed');
  });

  describe('the staff task for the held message', () => {
    const held = (c: any) => tasksOf(c.id, 'held_message:');
    const sync = () => StaffTaskSources.daily();
    const setDeadline = async (id: string, day: string) => {
      const r = await w.call(
        'manager',
        'PUT',
        `/admin/rejections/${id}/deadline`,
        {
          version: (await rejection(id)).version,
          notificationDate: inDays(-20),
          objectionDeadline: day,
        }
      );
      expect(r.status).toBe(200);
    };
    const setStatus = (c: any, status: string) =>
      db.update(claimsTable).set({ status }).where(eq(claimsTable.id, c.id));

    it('one for the first rejection message, with the deadline, closed when the hold ends', async () => {
      const { c, id } = await recorded();
      await setDeadline(id, inDays(9));
      expect(await held(c)).toEqual([]);
      await withdraw(c);
      send.mockClear();
      await sync();
      const [task] = await held(c);
      expect(task).toMatchObject({
        type: 'customer_update',
        status: 'open',
        priority: 'urgent',
        hardDeadline: inDays(9),
        dueDate: taskDueDate(
          'customer_update',
          today,
          (await OpsSettingsService.forStaffTasks(db)).closures,
          0
        ),
      });
      expect(task.detail).toContain('The decision is being assessed');
      expect(task.detail).toContain(formatLongDate(inDays(9)));
      expect(task.detail).toContain('write to the client by hand');

      // Trying to write it, and the next days, add none.
      const written = await reject(id, 'message', { promisedDate: inDays(5) });
      expect(written.status).toBe(409);
      await sync();
      expect((await held(c)).map((t) => t.id)).toEqual([task.id]);

      // A corrected deadline is corrected in the task.
      await setDeadline(id, inDays(12));
      const [corrected] = await held(c);
      expect(corrected.hardDeadline).toBe(inDays(12));
      expect(corrected.detail).toContain(formatLongDate(inDays(12)));

      await notEffective(c);
      expect((await held(c)).map((t) => [t.id, t.status])).toEqual([
        [task.id, 'done'],
      ]);
      await sync();
      expect((await held(c)).map((t) => t.status)).toEqual(['done']);
      expect(send).not.toHaveBeenCalled();
    });

    it('opens at once when staff try to write, and says when no deadline is known', async () => {
      const { c, id } = await recorded();
      await withdraw(c);
      const written = await reject(id, 'message', { promisedDate: inDays(5) });
      expect(written.status).toBe(409);
      const [task, ...more] = await held(c);
      expect(more).toEqual([]);
      expect(task).toMatchObject({ status: 'open', hardDeadline: null });
      expect(task.detail).toContain('No verified objection deadline');
    });

    it('the withdrawal opens it at once, as does a rejection recorded later; "not a rejection" closes it', async () => {
      const first = await recorded();
      await ContractWithdrawalService.confirm({
        claimId: first.c.id,
        actorUserId: first.c.userId,
      });
      expect((await held(first.c)).map((t) => t.status)).toEqual(['open']);
      const id = await secondRejection(first.c);
      const rows = await held(first.c);
      expect(rows.map((t) => t.status)).toEqual(['open', 'open']);
      const r = await reject(id, 'not-a-rejection', {
        version: (await rejection(id)).version,
        reason: 'Read it again',
      });
      expect(r.status).toBe(200);
      const after = await held(first.c);
      expect(
        after.map((t) => [t.dedupeKey.includes(id), t.status]).sort()
      ).toEqual([
        [false, 'open'],
        [true, 'cancelled'],
      ]);
    });

    it('done by hand it stays done', async () => {
      const { c } = await recorded();
      await withdraw(c);
      await sync();
      const [task] = await held(c);
      await StaffTasksService.close(
        task.id,
        { note: 'Wrote to the client by hand' },
        {
          id: w.ids.manager,
          role: 'manager',
        }
      );
      await sync();
      expect((await held(c)).map((t) => t.status)).toEqual(['done']);
    });

    it('closes with the claim and comes back when the claim is opened again', async () => {
      const { c } = await recorded();
      await withdraw(c);
      await sync();
      await setStatus(c, 'rejected');
      await ClientUpdatesService.onStatusChanged(c.id, 'rejected');
      expect((await held(c)).map((t) => t.status)).toEqual(['done']);
      await setStatus(c, 'processing');
      await ClientUpdatesService.onStatusChanged(c.id, 'processing');
      expect((await held(c)).map((t) => t.status)).toEqual(['open']);
    });

    it('one for an objection update: the draft that waits, or the one that is due', async () => {
      const { c, id } = await filed();
      await withdraw(c);
      expect((await sendDraft(id)).body.sent).toBe(false);
      await sync();
      const [task, ...more] = await held(c);
      expect(more).toEqual([]);
      expect(task.detail).toContain('no objection deadline');
      // It had left before the hold: a person says so, the task is settled.
      await db
        .update(drvRejectionMessages)
        .set({ status: 'sending', sendingAt: new Date(Date.now() - 600_000) })
        .where(eq(drvRejectionMessages.rejectionId, id));
      await RejectionMessagesService.settle(
        id,
        { delivered: true },
        { id: w.ids.manager, role: 'manager' }
      );
      expect((await held(c)).map((t) => t.status)).toEqual(['done']);

      await promisedOn(c.id, inDays(20));
      await sync();
      expect(await held(c)).toHaveLength(1);
      await promisedOn(c.id, today);
      await sync();
      expect((await held(c)).map((t) => t.status)).toEqual(['done', 'open']);
    });

    it('"check and send" is closed meanwhile, and open again after it', async () => {
      const { c, id } = await filed();
      const check = () => tasksOf(c.id, 'objection_update:');
      const [before] = await check();
      expect(before.status).toBe('open');
      await ContractWithdrawalService.confirm({
        claimId: c.id,
        actorUserId: c.userId,
      });
      const open = async () =>
        [...(await held(c)), ...(await check())]
          .filter((t) => t.status === 'open')
          .map((t) => t.title);
      const only = ['Withdrawal holds the objection update: decide now'];
      expect(await open()).toEqual(only);
      await sync();
      await sendDraft(id);
      expect(await open()).toEqual(only);

      await notEffective(c);
      await sync();
      expect(await open()).toEqual([before.title]);
      expect((await check()).map((t) => t.id)).toEqual([before.id]);
      expect((await sendDraft(id)).body).toMatchObject({ sent: true });
      await sync();
      expect(await open()).toEqual([]);
    });

    it('"check and send" stays closed when the claim is closed, or staff closed it', async () => {
      const closed = await filed();
      await withdraw(closed.c);
      await sync();
      await setStatus(closed.c, 'rejected');
      await ClientUpdatesService.onStatusChanged(closed.c.id, 'rejected');
      await sync();
      const byHand = await filed();
      const [task] = await tasksOf(byHand.c.id, 'objection_update:');
      await db
        .update(staffTasks)
        .set({ status: 'done', closeReason: 'Settled' })
        .where(eq(staffTasks.id, task.id));
      await withdraw(byHand.c);
      await sync();
      await notEffective(byHand.c);
      for (const { c } of [closed, byHand])
        expect(
          (await tasksOf(c.id, 'objection_update:')).filter(
            (t) => t.status === 'open'
          )
        ).toEqual([]);
    });

    it('none when the client was told, or the service is another one', async () => {
      const told = await recorded();
      await reject(told.id, 'message', { promisedDate: inDays(5) });
      expect((await sendDraft(told.id)).body).toMatchObject({ sent: true });
      await withdraw(told.c);
      const other = await recorded();
      await db
        .update(claimsTable)
        .set({ caseType: 'bav_cashout' })
        .where(eq(claimsTable.id, other.c.id));
      await withdraw(other.c);
      await sync();
      expect(await held(told.c)).toEqual([]);
      expect(await held(other.c)).toEqual([]);
    });
  });
});

describe('the six-month review', () => {
  it('comes once, six months after the filing, and a person decides', async () => {
    const early = await filed(inDays(-150));
    await ObjectionsService.daily();
    expect(await tasksOf(early.c.id, 'objection_review:')).toEqual([]);
    expect((await view(early.id)).objection.review).toMatchObject({
      on: addCalendarMonths(inDays(-150), 6),
      opened: false,
    });
    const { version } = await objection(early.id);
    const body = { version, decision: 'wait', note: 'They work on it' };
    expect((await call(early.id, 'POST', '/review', body)).status).toBe(409);

    const { c, id } = await filed(inDays(-190));
    await sendDraft(id);
    await ObjectionsService.daily();
    await ObjectionsService.daily();
    const [task, ...more] = await tasksOf(c.id, 'objection_review:');
    expect(more).toEqual([]);
    expect(task).toMatchObject({ type: 'senior_review', status: 'open' });
    // A message to the client changes nothing about it.
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    await sendDraft(id);
    await StaffTaskSources.daily();
    expect((await tasksOf(c.id, 'objection_review:'))[0].status).toBe('open');

    const decide = (over: object, who: any = 'manager') =>
      objection(id).then((o) =>
        call(
          id,
          'POST',
          '/review',
          { ...body, version: o.version, ...over },
          who
        )
      );
    expect((await decide({}, 'case_manager')).status).toBe(403);
    expect((await decide({ note: '' })).status).toBe(400);
    send.mockClear();
    const r = await decide({ decision: 'enquire' });
    expect(r.body.objection.review).toMatchObject({ decision: 'enquire' });
    expect((await decide({})).status).toBe(409);
    await StaffTaskSources.daily();
    expect(
      (await tasksOf(c.id, 'objection_review:')).map((t) => t.status)
    ).toEqual(['done']);
    // Nothing went to anybody because of it.
    expect(send).not.toHaveBeenCalled();
    expect((await objection(id)).state).toBe('pending');
  });
});

describe('the outcome', () => {
  it('ends drafts and review and keeps everything else', async () => {
    const { c, id } = await filed(inDays(-190));
    await sendDraft(id);
    await promisedOn(c.id, today);
    await StaffTaskSources.daily();
    const [other] = await db
      .insert(staffTasks)
      .values({
        claimId: c.id,
        type: 'general',
        title: 'Evidence for the office',
        dueDate: inDays(5),
        hardDeadline: inDays(6),
      })
      .returning();
    const { version } = await objection(id);
    const body = { version, outcome: 'upheld', decidedOn: today, note: null };
    const save = (over: object, who: any = 'manager') =>
      call(id, 'POST', '/outcome', { ...body, ...over }, who);
    expect((await save({}, 'case_manager')).status).toBe(403);
    expect((await save({ outcome: 'other' })).status).toBe(400);
    expect((await save({ decidedOn: inDays(1) })).status).toBe(400);
    expect((await save({ decidedOn: inDays(-191) })).status).toBe(400);
    const r = await save({});
    expect(r.body.objection).toMatchObject({
      state: 'resolved',
      outcome: { value: 'upheld', on: today },
    });
    expect((await save({ version: version + 1 })).status).toBe(409);

    expect(await live(id)).toEqual([['objection_submitted', 'sent']]);
    const status = async (prefix: string) =>
      (await tasksOf(c.id, prefix)).filter((t) => t.status === 'open').length;
    expect(await status('objection_update:')).toBe(0);
    expect(await status('objection_review:')).toBe(0);
    const [next] = await tasksOf(c.id, 'objection_outcome:');
    expect(next).toMatchObject({
      status: 'open',
      type: 'general',
      ownerId: w.ids.case_manager,
    });
    expect((await theCase(c.id)).nextClientUpdateDue).toBe(today);
    expect(await w.one(staffTasks, eq(staffTasks.id, other.id))).toMatchObject({
      status: 'open',
      dueDate: inDays(5),
      hardDeadline: inDays(6),
    });
    await StaffTaskSources.daily();
    expect(await live(id)).toHaveLength(1);
    expect(await status('objection_review:')).toBe(0);
    const again = await reject(id, 'message', {}, 'case_manager');
    expect(again).toMatchObject({
      status: 409,
      body: { code: 'objection_resolved' },
    });
  });

  it('entered by mistake, the objection goes on', async () => {
    const { c, id } = await filed(inDays(-190));
    await sendDraft(id);
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    const at = async () => (await objection(id)).version;
    await call(id, 'POST', '/outcome', {
      version: await at(),
      outcome: 'rejected',
      decidedOn: today,
    });
    const r = await call(id, 'POST', '/reopen', {
      version: await at(),
      reason: 'Another case',
    });
    expect(r.body.objection).toMatchObject({ state: 'pending', outcome: null });
    expect(await live(id)).toEqual([
      ['objection_submitted', 'sent'],
      ['objection_pending', 'draft'],
    ]);
    expect((await tasksOf(c.id, 'objection_outcome:'))[0].status).toBe(
      'cancelled'
    );
    const reviews = await tasksOf(c.id, 'objection_review:');
    expect(reviews.map((t) => t.status)).toEqual(['open']);
  });

  it('is asked for when a new rejection is recorded meanwhile', async () => {
    const { c, id } = await filed(inDays(-30));
    await sendDraft(id);
    const second = await w.clientLetter(
      c,
      c.letter.replace(/Bitte senden.*/, REJECTED)
    );
    const r = await w.call(
      'manager',
      'POST',
      `/admin/rejections/letters/${second.id}/record`,
      {
        version: 1,
        decisionDate: inDays(-2),
        filedOn: inDays(-300),
        reason: 'disputed_entitlement',
        nextAction: 'refer',
        ownerId: w.ids.case_manager,
        nextDate: inDays(3),
      }
    );
    expect(r.status).toBe(200);
    await promisedOn(c.id, today);
    await ObjectionsService.daily();
    expect(await live(id)).toEqual([['objection_submitted', 'sent']]);
    const asked = await tasksOf(c.id, 'objection_decided:');
    expect(asked.map((t) => t.status)).toEqual(['open']);
    await call(id, 'POST', '/outcome', {
      version: (await objection(id)).version,
      outcome: 'rejected',
      decidedOn: inDays(-2),
    });
    expect((await tasksOf(c.id, 'objection_decided:'))[0].status).toBe('done');
    // The new decision keeps its own objection deadline.
    const deadlines = await tasksOf(
      c.id,
      `objection_deadline:${r.body.rejection.id}`
    );
    expect(deadlines[0].status).toBe('open');
  });
});

describe('taken back, corrected and from before', () => {
  it('a wrong "objection submitted" stops everything', async () => {
    const { c, id } = await filed(inDays(-190));
    await ObjectionsService.daily();
    const { version } = await rejection(id);
    const r = await reject(id, 'disposition', {
      version,
      disposition: 'under_review',
      reason: 'Not filed yet',
    });
    expect(r.status).toBe(200);
    expect((await objection(id)).state).toBe('cancelled');
    expect(await live(id)).toEqual([]);
    for (const prefix of ['objection_update:', 'objection_review:'])
      for (const t of await tasksOf(c.id, prefix))
        expect(t.status).not.toBe('open');
    // Filed for real: a new start with its own six months.
    await file(id, inDays(-1));
    expect(await objection(id)).toMatchObject({
      state: 'pending',
      filedOn: inDays(-1),
      reviewOpenedAt: null,
    });
    const gone = await reject(id, 'not-a-rejection', {
      version: (await rejection(id)).version,
      reason: 'Wrong case',
    });
    expect(gone.status).toBe(200);
    expect((await objection(id)).state).toBe('cancelled');
    expect(await live(id)).toEqual([]);
  });

  it('after a mistaken filing the real one starts with W1 again', async () => {
    const { id } = await filed(inDays(-5));
    await sendDraft(id);
    await reject(id, 'disposition', {
      version: (await rejection(id)).version,
      disposition: 'under_review',
      reason: 'Not filed yet',
    });
    await file(id, inDays(-1));
    expect(await live(id)).toEqual([
      ['objection_submitted', 'sent'],
      ['objection_submitted', 'draft'],
    ]);
    // Written by hand it is W1 as well.
    await reject(
      id,
      'message',
      { promisedDate: nextPromise(today, 28) },
      'case_manager'
    );
    expect((await live(id)).at(-1)).toEqual(['objection_submitted', 'draft']);
    expect((await sendDraft(id)).body).toMatchObject({ sent: true });
    await ObjectionsService.daily();
    expect(await live(id)).toHaveLength(2);
  });

  it('a corrected filing date moves the record and the draft', async () => {
    const { id } = await filed(inDays(-5));
    await file(id, inDays(-4));
    expect((await objection(id)).filedOn).toBe(inDays(-4));
    expect(await live(id)).toEqual([['objection_submitted', 'draft']]);
    expect((await messages(id)).at(-1).accountBody).toContain(
      formatLongDate(inDays(-4))
    );
  });

  it('nothing starts for an objection from before until somebody says so', async () => {
    const { c, id } = await recorded();
    await db
      .update(drvRejections)
      .set({
        disposition: 'objection_submitted',
        dispositionAt: new Date(Date.now() - 200 * 86_400_000),
        objectionFiledOn: inDays(-190),
      })
      .where(eq(drvRejections.id, id));
    await promisedOn(c.id, today);
    await StaffTaskSources.daily();
    await StaffTaskSources.daily();
    expect(await objection(id)).toBeUndefined();
    expect(await messages(id)).toEqual([]);
    expect(await tasksOf(c.id, 'objection_update:')).toEqual([]);
    expect(await tasksOf(c.id, 'objection_review:')).toEqual([]);
    expect(await view(id)).toMatchObject({ objection: null, canStart: true });
    const r = await call(id, 'POST', '/start', {});
    expect(r.body).toMatchObject({
      canStart: false,
      objection: { state: 'pending' },
    });
    expect(await live(id)).toEqual([['objection_submitted', 'draft']]);
    expect(await tasksOf(c.id, 'objection_review:')).toHaveLength(1);
    expect((await call(id, 'POST', '/start', {})).status).toBe(409);
  });
});
