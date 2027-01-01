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
import { clientRequests } from '../drizzle/schema/client-requests';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { letterTexts } from '../drizzle/schema/letter-texts';
import { deps } from '../services/drv-letters/filing';
import { readingDone } from '../services/drv-letters/intake';
import { sweepLetterReading } from '../services/drv-letters/reading-sweep';
import { ClientUpdatesService } from '../services/client-updates';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { letterWorld } from '../test/letters';

const w = letterWorld();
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
