/**
 * "Notify client" goes by confirmed dates and never writes twice; a letter
 * that could not be read, or did not get into the queue, is tried again.
 * Against PostgreSQL; letters are made up.
 *   pnpm vitest run src/routes/letter-dates-and-retries.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  clientContactLog,
  clientLetters,
  clientUpdateTasks,
} from '../drizzle/schema/client-updates';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { letterTexts } from '../drizzle/schema/letter-texts';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { deps } from '../services/drv-letters/filing';
import { readingDone } from '../services/drv-letters/intake';
import { sweepLetterReading } from '../services/drv-letters/reading-sweep';
import { ClientUpdatesService } from '../services/client-updates';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { letterWorld } from '../test/letters';
import staffTasksAdmin from './staff-tasks-admin';

const w = letterWorld({ '/api/admin/staff-tasks': staffTasksAdmin });
const { call, clientLetter, newCase, one, taskOf } = w;
const today = todayBerlin();

beforeAll(w.start);
afterAll(w.stop);

const notify = (id: string, over: object = {}) =>
  call('case_manager', 'POST', `/admin/letters/${id}/complete`, {
    action: 'notify_client',
    customerAction: 'Send a payslip',
    infoRequestSource: 'file',
    ...over,
  });
const contactsOf = (claimId: string) =>
  db
    .select()
    .from(clientContactLog)
    .where(eq(clientContactLog.claimId, claimId));
const draftsOf = (claimId: string) =>
  db
    .select()
    .from(clientUpdateTasks)
    .where(eq(clientUpdateTasks.claimId, claimId));
const received = (id: string, days: number) =>
  db
    .update(lawFirmLetters)
    .set({ createdAt: new Date(Date.now() + days * 86_400_000) })
    .where(eq(lawFirmLetters.id, id));

describe('the dates of "Notify client"', () => {
  it('uses the day received while nobody confirmed the date', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    expect(l.extracted.letterDate).toBe('2026-12-01');
    await received(l.id, -40);
    const day = new Date(Date.now() - 40 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const res = await notify(l.id);
    expect(res.status).toBe(200);
    const [contact] = await contactsOf(c.id);
    expect(contact.contactDate).toBe(day);
    // Our answer: seven days from today, however old the letter is.
    expect(contact.details?.actionDate).toBe(addDaysIso(today, 7));
    const [draft] = await draftsOf(c.id);
    const [y, m, d] = addDaysIso(today, 7).split('-').map(Number);
    const month = new Date(Date.UTC(y, m - 1, d)).toLocaleString('en-GB', {
      month: 'long',
      timeZone: 'UTC',
    });
    expect(draft.draftBody).toContain(`${d} ${month} ${y}`);
  });

  it('uses the date staff confirmed', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const value = addDaysIso(today, -9);
    await call('case_manager', 'POST', `/admin/letters/${l.id}/facts`, {
      field: 'issue_date',
      value,
    });
    expect((await notify(l.id)).status).toBe(200);
    expect((await contactsOf(c.id))[0].contactDate).toBe(value);
  });
});

describe('"Notify client" after closing the letter failed', () => {
  it('keeps the one draft and the one request', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const ask = (customerAction = 'Send a payslip') =>
      notify(l.id, { customerAction, infoRequestSource: 'customer' });
    const broken = vi
      .spyOn(StaffTaskSources, 'letterChanged')
      .mockRejectedValue(new Error('Connection lost'));
    try {
      expect((await ask()).status).toBeGreaterThanOrEqual(400);
    } finally {
      broken.mockRestore();
    }
    expect(await draftsOf(c.id)).toHaveLength(1);
    const open = await one(lawFirmLetters, eq(lawFirmLetters.id, l.id));
    expect(open.nextStepStatus).toBe('pending');

    // Another text would be lost: staff are told, and nothing is written.
    const other = await ask('Send a passport copy');
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('already_prepared');
    expect(other.body.error).toContain('Send a payslip');

    const again = await ask();
    expect(again.status).toBe(200);
    const drafts = await draftsOf(c.id);
    expect(drafts).toHaveLength(1);
    expect(again.body.result.taskId).toBe(drafts[0].id);
    expect(await contactsOf(c.id)).toHaveLength(1);
    expect(
      await db
        .select()
        .from(clientRequests)
        .where(eq(clientRequests.claimId, c.id))
    ).toHaveLength(1);
    expect(again.body.letter.nextStepStatus).toBe('done');

    // And once more: the same draft, nothing new.
    const third = await ask();
    expect(third.status).toBe(200);
    expect(third.body.result.taskId).toBe(drafts[0].id);
    expect(await draftsOf(c.id)).toHaveLength(1);
    expect(await contactsOf(c.id)).toHaveLength(1);
    // What was typed differently is not lost silently.
    expect((await ask('Send a passport copy')).status).toBe(409);
  });

  const failOnce = async (press: () => Promise<{ status: number }>) => {
    const broken = vi
      .spyOn(StaffTaskSources, 'letterChanged')
      .mockRejectedValue(new Error('Connection lost'));
    try {
      expect((await press()).status).toBeGreaterThanOrEqual(400);
    } finally {
      broken.mockRestore();
    }
  };
  const setDraft = (claimId: string, status: string) =>
    db
      .update(clientUpdateTasks)
      .set({ status })
      .where(eq(clientUpdateTasks.claimId, claimId));
  const requestsOf = (claimId: string) =>
    db.select().from(clientRequests).where(eq(clientRequests.claimId, claimId));

  it.each(['superseded', 'cancelled'])(
    'writes a new draft when the first one is %s',
    async (status) => {
      const c = await newCase();
      const l = await clientLetter(c, c.letter);
      const press = () => notify(l.id, { infoRequestSource: 'customer' });
      await failOnce(press);
      const [first] = await draftsOf(c.id);
      await setDraft(c.id, status);
      const again = await press();
      expect(again.status).toBe(200);
      const open = (await draftsOf(c.id)).filter((d) => d.status === 'open');
      expect(open).toHaveLength(1);
      expect(open[0].id).not.toBe(first.id);
      expect(again.body.result.taskId).toBe(open[0].id);
      // The client is not asked twice.
      const states = (await requestsOf(c.id)).map((r) => r.state);
      expect(states.sort()).toEqual(['closed', 'open']);
    }
  );

  it('closes with a draft that was sent meanwhile', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await failOnce(() => notify(l.id));
    await setDraft(c.id, 'sent');
    const again = await notify(l.id);
    expect(again.status).toBe(200);
    expect(again.body.letter.nextStepStatus).toBe('done');
    expect(await draftsOf(c.id)).toHaveLength(1);
  });

  it('stays open when the draft is replaced while it closes', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const real = ClientUpdatesService.logContact.bind(ClientUpdatesService);
    const raced = vi
      .spyOn(ClientUpdatesService, 'logContact')
      .mockImplementation(async (...args) => {
        const contact = await real(...args);
        await setDraft(c.id, 'superseded');
        return contact;
      });
    try {
      const res = await notify(l.id);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('draft_replaced');
    } finally {
      raced.mockRestore();
    }
    expect(
      (await one(lawFirmLetters, eq(lawFirmLetters.id, l.id))).nextStepStatus
    ).toBe('pending');
    expect((await notify(l.id)).status).toBe(200);
  });

  it('two requests at once after that end with one draft', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const press = () => notify(l.id, { infoRequestSource: 'customer' });
    await failOnce(press);
    const both = await Promise.all([press(), press()]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const drafts = await draftsOf(c.id);
    expect(drafts).toHaveLength(1);
    expect(both.map((r) => r.body.result.taskId)).toEqual([
      drafts[0].id,
      drafts[0].id,
    ]);
    expect(await requestsOf(c.id)).toHaveLength(1);
  });

  it('a letter opened again may ask the client anew', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    expect((await notify(l.id)).status).toBe(200);
    await db
      .update(lawFirmLetters)
      .set({ nextStepStatus: 'pending', nextStepAction: null })
      .where(eq(lawFirmLetters.id, l.id));
    const other = await notify(l.id, { customerAction: 'Send a passport' });
    expect(other.status).toBe(200);
    expect(await contactsOf(c.id)).toHaveLength(2);
  });
});

const textRow = (id: string) => one(letterTexts, eq(letterTexts.letterId, id));
const due = (id: string) =>
  db
    .update(letterTexts)
    .set({ readAfter: new Date(Date.now() - 60_000) })
    .where(eq(letterTexts.letterId, id));

describe('a letter whose scan cannot be read', () => {
  it('is tried three times in all, then it is for a person', async () => {
    const c = await newCase();
    const l = await clientLetter(c, null);
    expect(l).toMatchObject({ ocrStatus: 'failed', status: 'needs_review' });
    expect(await textRow(l.id)).toMatchObject({
      readAttempts: 1,
      translationStatus: 'waiting',
    });
    // Not before the wait is over.
    await sweepLetterReading();
    expect((await textRow(l.id)).readAttempts).toBe(1);

    await due(l.id);
    await sweepLetterReading();
    expect(await textRow(l.id)).toMatchObject({
      readAttempts: 2,
      translationStatus: 'waiting',
    });
    expect(await taskOf(`letter_original:${l.id}`)).toBeUndefined();

    await due(l.id);
    await sweepLetterReading();
    expect(await textRow(l.id)).toMatchObject({
      readAttempts: 3,
      translationStatus: 'failed',
    });
    expect((await taskOf(`letter_original:${l.id}`)).status).toBe('open');

    await due(l.id);
    await sweepLetterReading();
    expect((await textRow(l.id)).readAttempts).toBe(3);
  });

  it('is matched when a later try works', async () => {
    const c = await newCase();
    const l = await clientLetter(c, null);
    w.texts.set(l.fileName, c.letter);
    await due(l.id);
    await sweepLetterReading();
    expect(
      await one(lawFirmLetters, eq(lawFirmLetters.id, l.id))
    ).toMatchObject({ ocrStatus: 'done', status: 'matched', claimId: c.id });
  });

  it('counts the reading of the firm’s upload as the first try', async () => {
    const form = new FormData();
    form.append('file', w.pdf(null));
    const res = await call('firm', 'POST', '/law-firm/letters', form);
    expect(res.status).toBeLessThan(300);
    const l = await one(
      lawFirmLetters,
      eq(lawFirmLetters.lawFirmId, w.firmId())
    );
    expect(await textRow(l.id)).toMatchObject({
      readAttempts: 1,
      translationStatus: 'waiting',
    });
  });
});

describe('a client letter that did not get into the queue', () => {
  const lost = async () => {
    const c = await newCase();
    const file = w.pdf(c.letter);
    const real = deps.download;
    const broken = vi
      .spyOn(StaffTaskSources, 'letterReceived')
      .mockRejectedValue(new Error('Connection lost'));
    let id: string;
    try {
      // The client is thanked: the file itself is stored.
      id = (await ClientUpdatesService.uploadLetter(c.userId, file, {}))
        .letterId;
      await readingDone();
    } finally {
      broken.mockRestore();
      deps.download = real;
    }
    expect(await w.letterOf(id)).toBeUndefined();
    return { c, id };
  };
  const later = () => sweepLetterReading(new Date(Date.now() + 20 * 60_000));

  it('is taken in by the next run, with its task, once', async () => {
    const { c, id } = await lost();
    // An upload still on its way is left alone.
    await sweepLetterReading();
    expect(await w.letterOf(id)).toBeUndefined();
    await later();
    const l = await w.letterOf(id);
    expect(l).toMatchObject({ claimId: c.id, status: 'matched' });
    expect((await taskOf(`drv_letter:${l.id}`)).status).toBe('open');
    // A new letter, so the rules for new letters hold.
    expect((await textRow(l.id)).pages).toHaveLength(1);
    await later();
    expect(
      await db
        .select()
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.sourceId, id))
    ).toHaveLength(1);
  });

  const HOUR = 3600_000;
  const taskFor = async (id: string) => {
    const { documentId } = await one(clientLetters, eq(clientLetters.id, id));
    return db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.dedupeKey, `letter_missed:${documentId}`));
  };
  const sweepAfter = (hours: number) =>
    sweepLetterReading(new Date(Date.now() + hours * HOUR));

  it('gets one staff task after 48 hours of failing', async () => {
    const { c, id } = await lost();
    const real = deps.download;
    deps.download = async () => {
      throw new Error('The file is gone');
    };
    try {
      await sweepAfter(47);
      expect(await taskFor(id)).toHaveLength(0);
      await Promise.all([sweepAfter(49), sweepAfter(49)]);
      await sweepAfter(50);
    } finally {
      deps.download = real;
    }
    const [task, ...more] = await taskFor(id);
    expect(more).toHaveLength(0);
    expect(task).toMatchObject({
      type: 'drv_letter',
      status: 'open',
      claimId: c.id,
      ownerId: null,
    });
    expect(await w.letterOf(id)).toBeUndefined();

    // Staff can settle it by hand, and it does not come back.
    const closed = await call(
      'case_manager',
      'POST',
      `/admin/staff-tasks/${task.id}/close`,
      { note: 'The client sent the letter again' }
    );
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    await sweepAfter(51);
    const after = await taskFor(id);
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe('done');
  });

  it('the task goes to the owner of DRV letters, and closes with the letter', async () => {
    const { id } = await lost();
    const where = eq(opsSettings.key, 'staff_task_owners');
    const [old] = await db.select().from(opsSettings).where(where);
    const value = { ...(old?.value as object), drv_letter: w.ids.case_manager };
    await db
      .insert(opsSettings)
      .values({ key: 'staff_task_owners', value })
      .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
    try {
      await sweepAfter(49);
    } finally {
      if (old)
        await db.update(opsSettings).set({ value: old.value }).where(where);
      else await db.delete(opsSettings).where(where);
    }
    expect((await taskFor(id))[0].ownerId).toBe(w.ids.case_manager);
    // The manager's button: all that are left, ten at a time.
    const moved = await call('manager', 'POST', '/admin/letters/transfer');
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await w.letterOf(id)).toBeDefined();
    expect((await taskFor(id))[0].status).toBe('done');
  });

  it('given up long before this rule gets no task', async () => {
    const { id } = await lost();
    await sweepAfter(97);
    expect(await taskFor(id)).toHaveLength(0);
  });

  const withdraw = (
    c: { id: string; userId: string },
    notEffectiveAt: Date | null = null
  ) =>
    db.insert(contractWithdrawals).values({
      claimId: c.id,
      userId: c.userId,
      policyVersion: 'test',
      declarationText: 'Made up for a test',
      notEffectiveAt,
    } as typeof contractWithdrawals.$inferInsert);

  it('is left out after a withdrawal, also from the tasks', async () => {
    const a = await lost();
    await withdraw(a.c);
    const b = await lost();
    await db
      .update(claimsTable)
      .set({ status: 'withdrawn' })
      .where(eq(claimsTable.id, b.c.id));
    await later();
    await sweepAfter(49);
    for (const { id } of [a, b]) {
      expect(await w.letterOf(id)).toBeUndefined();
      expect(await taskFor(id)).toHaveLength(0);
    }
  });

  it('is taken in when the withdrawal is not effective', async () => {
    const { c, id } = await lost();
    await withdraw(c, new Date());
    await later();
    expect(await w.letterOf(id)).toBeDefined();
  });

  it('from before the queue started stays for a manager', async () => {
    const { id } = await lost();
    await db
      .update(clientLetters)
      .set({ createdAt: new Date(Date.now() - 400 * 86_400_000) })
      .where(eq(clientLetters.id, id));
    await later();
    expect(await w.letterOf(id)).toBeUndefined();
  });
});
