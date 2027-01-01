/**
 * Translation of DRV letters, the check of the German original and the
 * values staff confirm (handover v1.2 ch. 05), against PostgreSQL. The
 * reading, the storage and the translator are replaced; letters are made up.
 *   pnpm vitest run src/routes/letter-reading.db.test.ts
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { clientUpdateTasks } from '../drizzle/schema/client-updates';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { letterFacts, letterTexts } from '../drizzle/schema/letter-texts';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffTaskEvents, staffTasks } from '../drizzle/schema/staff-tasks';
import { deps } from '../services/drv-letters/filing';
import { readingDone } from '../services/drv-letters/intake';
import { sweepLetterReading } from '../services/drv-letters/reading-sweep';
import {
  translateLetter,
  translationsDone,
  translator,
} from '../services/drv-letters/translation';
import {
  clearOpsSettingsCache,
  OpsSettingsService,
} from '../services/ops-settings';
import { letterWorld } from '../test/letters';

const w = letterWorld();
const { call, one, taskOf, newCase, clientLetter } = w;

const realTranslate = translator.translate;
const sent: string[] = [];
/** The rule is active, with the translation still off. */
const readers = () => setting({ german_readers: [w.ids.manager] });
/** Repeats the page: every date and number is still there. */
const good = async (text: string) => {
  sent.push(text);
  return {
    text: `EN ${text.replace(/unterschrieben/g, 'signed')}`,
    complete: true,
  };
};

async function setting(value: {
  enabled?: boolean;
  german_readers?: string[];
}) {
  await OpsSettingsService.set('letter_translation', value, {
    id: w.ids.manager,
    email: 'manager@example.com',
  });
}
const textRow = (id: string) => one(letterTexts, eq(letterTexts.letterId, id));
const original = (id: string) => taskOf(`letter_original:${id}`);
const complete = (id: string, who: 'manager' | 'case_manager' = 'manager') =>
  call(who, 'POST', `/admin/letters/${id}/complete`, {
    action: 'mark_handled',
    note: 'Nothing to do',
  });
const check = (who: any, id: string, outcome = 'checked') =>
  call(who, 'POST', `/admin/letters/${id}/original-checked`, {
    outcome,
    note: 'Read the German original',
  });
const fact = (id: string, body: object, who: any = 'case_manager') =>
  call(who, 'POST', `/admin/letters/${id}/facts`, body);
const longAgo = new Date(Date.now() - 3 * 3600_000);
const age = (id: string, set: object = {}) =>
  db
    .update(letterTexts)
    .set({ readAfter: longAgo, ...set, updatedAt: longAgo })
    .where(eq(letterTexts.letterId, id));

beforeAll(async () => {
  await w.start();
  translator.translate = good;
});
afterEach(async () => {
  await translationsDone();
  translator.translate = good;
  sent.length = 0;
  await setting({ enabled: false, german_readers: [] });
});
afterAll(async () => {
  translator.translate = realTranslate;
  await db.delete(opsSettings).where(eq(opsSettings.key, 'letter_translation'));
  await w.stop();
});

describe('neither translation nor a German reader (default)', () => {
  it('a letter is handled as before: no task, no block, nothing sent', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    expect(await textRow(l.id)).toMatchObject({
      translationStatus: 'off',
      checkRequired: false,
    });
    expect(await original(l.id)).toBeUndefined();
    const { review } = (
      await call('case_manager', 'GET', `/admin/letters/${l.id}/review`)
    ).body;
    expect(review.translation.checkRequired).toBe(false);
    await age(l.id);
    await sweepLetterReading();
    expect(await original(l.id)).toBeUndefined();
    expect((await complete(l.id, 'case_manager')).status).toBe(200);
    expect(sent).toEqual([]);
  });

  it('a letter from before the rule is never held up by it', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const failing = await clientLetter(c, `${c.letter} Zweiter Brief.`);
    await readers();
    await age(l.id);
    await sweepLetterReading();
    expect(await original(l.id)).toBeUndefined();
    expect((await complete(l.id, 'case_manager')).status).toBe(200);
    // Nor when its translation fails later.
    translator.translate = async () => {
      throw new Error('Service away');
    };
    await setting({ enabled: true });
    await sweepLetterReading();
    expect((await textRow(failing.id)).translationStatus).toBe('failed');
    expect(await original(failing.id)).toBeUndefined();
    expect((await complete(failing.id, 'case_manager')).status).toBe(200);
  });

  it('one named reader starts it for new letters, none ends it', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    expect((await original(l.id)).status).toBe('open');
    expect((await complete(l.id, 'case_manager')).status).toBe(409);
    await setting({});
    await sweepLetterReading();
    expect((await original(l.id)).status).toBe('cancelled');
    await readers();
    await age(l.id);
    await sweepLetterReading();
    expect((await original(l.id)).status).toBe('open');
    await setting({});
    expect((await complete(l.id, 'case_manager')).status).toBe(200);
  });
});

describe('translation turned off, a German reader named', () => {
  it('sends nothing, and a German reader has to check the original', async () => {
    await readers();
    expect((await OpsSettingsService.letterTranslation()).enabled).toBe(false);
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    expect(sent).toEqual([]);
    expect(await textRow(l.id)).toMatchObject({
      translationStatus: 'off',
      translation: null,
      pages: [{ page: 1, text: c.letter }],
    });
    expect(await original(l.id)).toMatchObject({
      type: 'letter_original',
      status: 'open',
      claimId: c.id,
    });

    const blocked = await complete(l.id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('original_unchecked');
    expect(
      (await one(lawFirmLetters, eq(lawFirmLetters.id, l.id))).nextStepStatus
    ).toBe('pending');

    expect((await check('manager', l.id)).status).toBe(200);
    expect(await original(l.id)).toMatchObject({
      status: 'done',
      closedBy: w.ids.manager,
    });
    expect((await complete(l.id)).status).toBe(200);
  });

  it('only a manager or a named German reader confirms; callers see nothing', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const refused = await check('case_manager', l.id);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('german_reader_only');
    await setting({
      german_readers: [w.ids.case_manager, w.ids.caller],
    });
    // A caller on the list still has no access to letters.
    const path = `/admin/letters/${l.id}`;
    for (const who of ['caller', 'client', 'firm'] as const) {
      expect((await call(who, 'GET', `${path}/review`)).status, who).toBe(403);
      expect((await check(who, l.id)).status, who).toBe(403);
      expect(
        (await fact(l.id, { field: 'deadline', value: null }, who)).status,
        who
      ).toBe(403);
      expect((await call(who, 'POST', `${path}/translate`)).status).toBe(403);
    }
    const ok = await check('case_manager', l.id);
    expect(ok.status).toBe(200);
    expect(ok.body.review.original).toMatchObject({ outcome: 'checked' });
  });

  it('asks for a legible copy: only the client can be told', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await check('manager', l.id, 'legible_copy');
    expect((await original(l.id)).status).toBe('done');
    const res = await complete(l.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('legible copy');
    const told = await call(
      'manager',
      'POST',
      `/admin/letters/${l.id}/complete`,
      {
        action: 'notify_client',
        customerAction: 'Send a legible copy',
        infoRequestSource: 'customer',
      }
    );
    expect(told.status).toBe(200);
  });

  it('the request to the client takes over the deadline of the letter', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const value = '2099-03-20';
    expect((await fact(l.id, { field: 'deadline', value })).status).toBe(200);
    const notify = (customerActionDue: string) =>
      call('manager', 'POST', `/admin/letters/${l.id}/complete`, {
        action: 'notify_client',
        customerAction: 'Send a payslip',
        customerActionDue,
        infoRequestSource: 'customer',
      });
    const late = await notify('2099-03-21');
    expect(late.status).toBe(400);
    expect(late.body.error).toContain('after the office deadline');
    expect((await notify('2099-03-12')).status).toBe(200);
    const request = await one(
      clientRequests,
      eq(clientRequests.text, 'Send a payslip')
    );
    expect(request).toMatchObject({
      dueDate: '2099-03-12',
      officeDeadline: value,
    });
  });

  it('can be translated on request once it is turned on', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const path = `/admin/letters/${l.id}/translate`;
    const off = await call('case_manager', 'POST', path);
    expect(off.body.code).toBe('translation_off');
    expect(off.status).toBe(409);
    await setting({ enabled: true });
    expect((await call('case_manager', 'POST', path)).status).toBe(200);
    await translationsDone();
    expect((await textRow(l.id)).translationStatus).toBe('done');
    expect((await original(l.id)).status).toBe('done');
    expect((await call('case_manager', 'POST', path)).status).toBe(409);
  });
});

describe('translation turned on', () => {
  it('translates every page after the upload and leaves no task', async () => {
    await setting({ enabled: true });
    const c = await newCase();
    const l = await clientLetter(c, [
      c.letter,
      'Bitte antworten Sie bis zum 15.01.2027.',
    ]);
    expect(await textRow(l.id)).toMatchObject({
      translationStatus: 'done',
      translationAttempts: 1,
      translation: [
        { page: 1, problems: [] },
        { page: 2, text: 'EN Bitte antworten Sie bis zum 15.01.2027.' },
      ],
    });
    expect(await original(l.id)).toBeUndefined();
    const { review } = (
      await call('case_manager', 'GET', `/admin/letters/${l.id}/review`)
    ).body;
    expect(review.pages).toHaveLength(2);
    expect(review.pages[0].original).toBe(c.letter);
    expect((await complete(l.id, 'case_manager')).status).toBe(200);
  });

  it('retries once, only the page that is not complete', async () => {
    await setting({ enabled: true });
    let second = 0;
    translator.translate = async (text) => {
      if (text.includes('15.01.2027') && second++ === 0) {
        sent.push(text);
        return { text: 'Please answer by 16.01.2027.', complete: true };
      }
      return good(text);
    };
    const c = await newCase();
    const l = await clientLetter(c, [
      c.letter,
      'Bitte antworten Sie bis zum 15.01.2027.',
    ]);
    expect(await textRow(l.id)).toMatchObject({
      translationStatus: 'done',
      translationAttempts: 2,
    });
    expect(sent.filter((s) => s === c.letter)).toHaveLength(1);
    expect(await original(l.id)).toBeUndefined();
  });

  it('after the second failure opens one task, with one clock', async () => {
    await setting({ enabled: true });
    const c = await newCase();
    let calls = 0;
    // The sweep may take up letters of other tests too.
    translator.translate = async (text) => {
      if (text === c.letter) calls++;
      throw new Error('Service away');
    };
    const l = await clientLetter(c, c.letter);
    expect(calls).toBe(2);
    expect(await textRow(l.id)).toMatchObject({
      translationStatus: 'failed',
      translationError: 'Service away',
    });
    const task = await original(l.id);
    expect(task.status).toBe('open');
    // Nothing repeats it.
    await age(l.id);
    await sweepLetterReading();
    expect(await translateLetter(l.id)).toBe(false);
    expect(calls).toBe(2);
    const again = await original(l.id);
    expect(again).toMatchObject({
      id: task.id,
      dueDate: task.dueDate,
      status: 'open',
    });
    expect(
      await db
        .select()
        .from(staffTaskEvents)
        .where(eq(staffTaskEvents.taskId, task.id))
    ).toHaveLength(1);
    expect((await complete(l.id)).body.code).toBe('original_unchecked');
  });

  it('shows an unreadable page and does not count it as translated', async () => {
    await setting({ enabled: true });
    const c = await newCase();
    const l = await clientLetter(c, [c.letter, '![img-0.jpeg](img-0.jpeg)']);
    const row = await textRow(l.id);
    expect(row.translationStatus).toBe('incomplete');
    expect(row.translation[1]).toMatchObject({
      page: 2,
      problems: ['This page could not be read'],
    });
    expect(sent).toEqual([c.letter]);
    expect((await original(l.id)).status).toBe('open');
  });

  it('stops sending when it is turned off in between', async () => {
    await setting({ enabled: true });
    translator.translate = async (text) => {
      await setting({ enabled: false, german_readers: [w.ids.manager] });
      return good(text);
    };
    const c = await newCase();
    const l = await clientLetter(c, [c.letter, 'Zweite Seite mit Text dazu.']);
    expect(sent).toEqual([c.letter]);
    expect((await textRow(l.id)).translationStatus).toBe('off');
    expect((await original(l.id)).status).toBe('open');
  });

  it('two runs at once translate a letter once', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await setting({ enabled: true });
    await age(l.id, { translationStatus: 'waiting' });
    const ran = await Promise.all([
      translateLetter(l.id),
      translateLetter(l.id),
      translateLetter(l.id),
    ]);
    expect(ran.filter(Boolean)).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});

describe('letters that waited for the translation', () => {
  it('are translated when it is turned on, open GPR letters only', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const closed = await clientLetter(c, `${c.letter} Erledigter Brief.`);
    await complete(closed.id);
    await setting({ enabled: true });
    await sweepLetterReading();
    expect((await textRow(l.id)).translationStatus).toBe('done');
    expect((await textRow(closed.id)).translationStatus).toBe('off');
    const times = () => sent.filter((t) => t === c.letter).length;
    expect(times()).toBe(1);
    expect(sent.join()).not.toContain('Erledigter Brief');
    await sweepLetterReading();
    expect(times()).toBe(1);
  });

  it('a page without text needs no reader and is not sent', async () => {
    await setting({ enabled: true });
    const c = await newCase();
    const l = await clientLetter(c, [c.letter, ' \n', '- 3 -']);
    expect((await textRow(l.id)).translationStatus).toBe('done');
    expect(sent).toEqual([c.letter]);
    expect(await original(l.id)).toBeUndefined();
    const { review } = (
      await call('case_manager', 'GET', `/admin/letters/${l.id}/review`)
    ).body;
    expect(review.pages.map((p: any) => p.blank)).toEqual([false, true, true]);
  });
});

describe('a page where no text was found', () => {
  const close = (id: string, blankPages?: number[]) =>
    call('case_manager', 'POST', `/admin/letters/${id}/complete`, {
      action: 'mark_handled',
      note: 'Nothing to do',
      blankPages,
    });
  const card = async (id: string) =>
    (await w.queue('&tab=to_review')).letters.find((x: any) => x.id === id);

  it('is confirmed as blank by whoever closes the letter', async () => {
    await setting({ enabled: true });
    const c = await newCase();
    const l = await clientLetter(c, [c.letter, '', '- 3 -']);
    expect((await textRow(l.id)).translationStatus).toBe('done');
    expect((await card(l.id)).reading).toMatchObject({
      original: null,
      blankPages: [2, 3],
    });
    for (const pages of [undefined, [2], [1, 3]]) {
      const r = await close(l.id, pages);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('blank_pages_unconfirmed');
    }
    expect((await close(l.id, [2])).body.error).toContain(
      'No text was found on page 3: look at the scan'
    );
    expect((await close(l.id, [2, 3])).status).toBe(200);
  });

  it('that has text after all: the German reader decides', async () => {
    await setting({ enabled: true });
    const c = await newCase();
    const l = await clientLetter(c, [c.letter, '']);
    await check('manager', l.id, 'legible_copy');
    const r = await close(l.id, [2]);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('legible copy');
    expect((await card(l.id)).reading.original).toBe('legible_copy');
    await check('manager', l.id);
    expect((await close(l.id)).status).toBe(200);
  });

  it('holds nothing up while the rule is not active', async () => {
    const c = await newCase();
    const l = await clientLetter(c, [c.letter, '']);
    expect((await card(l.id)).reading.blankPages).toEqual([]);
    expect((await close(l.id)).status).toBe(200);
  });
});

describe('the setting cannot be loaded', () => {
  /** Only the query of the settings fails. */
  async function withoutSettings(fn: () => Promise<void>) {
    const select = db.select.bind(db) as any;
    const spy = vi.spyOn(db, 'select').mockImplementation(((fields: any) => {
      if (fields?.updatedByEmail) throw new Error('Database away');
      return select(fields);
    }) as any);
    clearOpsSettingsCache();
    try {
      await fn();
    } finally {
      spy.mockRestore();
      clearOpsSettingsCache();
    }
  }

  it('the block and its task stay, and the message says why', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await withoutSettings(async () => {
      await age(l.id);
      await sweepLetterReading();
      expect((await original(l.id)).status).toBe('open');
      const r = await complete(l.id);
      expect(r.status).toBe(409);
      expect(r.body.error).toContain('could not be loaded');
      expect((await original(l.id)).status).toBe('open');
      expect(sent).toEqual([]);
    });
    await setting({});
    expect((await complete(l.id)).status).toBe(200);
  });

  it('a saved value nobody can read counts as not loaded', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await db
      .update(opsSettings)
      .set({ value: { enabled: 'maybe' } })
      .where(eq(opsSettings.key, 'letter_translation'));
    clearOpsSettingsCache();
    expect((await complete(l.id)).status).toBe(409);
  });

  it('a letter without the rule is not held up by it', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await withoutSettings(async () => {
      expect((await complete(l.id)).status).toBe(200);
    });
  });
});

describe('a letter that cannot be stored', () => {
  it('is read three times with a growing wait, then one task is open', async () => {
    // The sweep looks at the whole database. Letters another test left
    // unread, here one that is due a little sooner, are not counted below.
    const other = await clientLetter(await newCase(), null);
    await db
      .update(letterTexts)
      .set({ readAfter: new Date(Date.now() + 10 * 60_000) })
      .where(eq(letterTexts.letterId, other.id));

    const c = await newCase();
    const ocr = vi.fn(async () => 'Text mit \0 darin');
    const real = deps.ocr;
    // PostgreSQL stores no NUL: the reading fails after the paid OCR.
    deps.ocr = async (file) =>
      w.texts.get(file.name) === c.letter ? ocr() : real(file);
    try {
      const l = await clientLetter(c, c.letter);
      const minutes = async () => {
        const { readAfter, updatedAt } = await textRow(l.id);
        return Math.round((+readAfter - +updatedAt) / 60_000);
      };
      expect(await textRow(l.id)).toMatchObject({ pages: null });
      expect(ocr).toHaveBeenCalledTimes(1);
      expect(await minutes()).toBe(15);
      await sweepLetterReading();
      expect(ocr).toHaveBeenCalledTimes(1);

      const later = () =>
        sweepLetterReading(new Date(Date.now() + 16 * 60_000));
      await later();
      expect((await textRow(other.id)).readAttempts).toBe(2);
      expect(ocr).toHaveBeenCalledTimes(2);
      expect(await minutes()).toBe(60);
      await later();
      expect(ocr).toHaveBeenCalledTimes(2);

      for (let i = 0; i < 3; i++) {
        await age(l.id);
        await sweepLetterReading();
      }
      expect(ocr).toHaveBeenCalledTimes(3);
      expect(await textRow(l.id)).toMatchObject({
        readAttempts: 3,
        translationStatus: 'failed',
        translationError: 'The letter could not be read',
      });
      expect(
        await one(lawFirmLetters, eq(lawFirmLetters.id, l.id))
      ).toMatchObject({ ocrStatus: 'failed', matchReason: 'ocr_failed' });
      const task = await original(l.id);
      expect(task).toMatchObject({ status: 'open' });
      expect(task.detail).toContain('could not be read');

      // Staff try again, and it works: the task goes.
      deps.ocr = real;
      const again = await call(
        'case_manager',
        'POST',
        `/admin/letters/${l.id}/read`
      );
      expect(again.status).toBe(200);
      expect((await textRow(l.id)).pages).toHaveLength(1);
      expect((await original(l.id)).status).toBe('cancelled');
    } finally {
      deps.ocr = real;
    }
  });
});

describe('stuck letters', () => {
  it('takes up a run that broke off, without the pages it has', async () => {
    const c = await newCase();
    const l = await clientLetter(c, [c.letter, 'Zweite Seite mit Text dazu.']);
    await setting({ enabled: true });
    await age(l.id, {
      translationStatus: 'running',
      translationAttempts: 1,
      translationStartedAt: longAgo,
      translation: [{ page: 1, text: 'EN one', problems: [] }],
    });
    expect((await sweepLetterReading()).translated).toBeGreaterThan(0);
    expect(sent).toContain('Zweite Seite mit Text dazu.');
    expect(sent).not.toContain(c.letter);
    expect(await textRow(l.id)).toMatchObject({
      translationStatus: 'done',
      translationAttempts: 2,
    });
  });

  it('gives up when both tries are used, and leaves one that still works', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const busy = {
      translationStatus: 'running' as const,
      translationAttempts: 2,
      translationStartedAt: longAgo,
    };
    await db
      .update(letterTexts)
      .set({ ...busy, updatedAt: new Date() })
      .where(eq(letterTexts.letterId, l.id));
    await sweepLetterReading();
    expect((await textRow(l.id)).translationStatus).toBe('running');
    await age(l.id, busy);
    await sweepLetterReading();
    expect((await textRow(l.id)).translationStatus).toBe('failed');
    expect((await original(l.id)).status).toBe('open');
  });

  it('reads a letter that was never read, and opens a missing task', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await db
      .delete(staffTasks)
      .where(eq(staffTasks.dedupeKey, `letter_original:${l.id}`));
    await age(l.id);
    await sweepLetterReading();
    expect((await original(l.id)).status).toBe('open');

    await age(l.id, { pages: null, translationStatus: 'waiting' });
    await sweepLetterReading();
    await readingDone();
    expect((await textRow(l.id)).pages).toHaveLength(1);
  });
});

describe('the sweep', () => {
  it('neither repeats nor counts letters of other services', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const bav = await newCase({ caseType: 'bav_cashout' });
    await db
      .update(lawFirmLetters)
      .set({ claimId: bav.id })
      .where(eq(lawFirmLetters.id, l.id));
    await readers();
    await age(l.id, { checkRequired: true });
    await sweepLetterReading();
    expect((await sweepLetterReading()).tasks).toBe(0);
    expect(await original(l.id)).toBeUndefined();
  });
});

describe('what stays as it was', () => {
  it('a letter from before has no row, no task and no block', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    await db.delete(letterTexts).where(eq(letterTexts.letterId, l.id));
    await db
      .delete(staffTasks)
      .where(eq(staffTasks.dedupeKey, `letter_original:${l.id}`));
    await sweepLetterReading();
    expect(await original(l.id)).toBeUndefined();
    const { review } = (
      await call('case_manager', 'GET', `/admin/letters/${l.id}/review`)
    ).body;
    expect(review.translation.status).toBeNull();
    expect(review.pages).toEqual([
      expect.objectContaining({ page: null, original: c.letter }),
    ]);
    expect((await check('manager', l.id)).status).toBe(409);
    expect((await complete(l.id, 'case_manager')).status).toBe(200);
  });

  it('a letter on a claim of another service needs no check', async () => {
    await readers();
    const c = await newCase();
    // Only the firm's letters can belong to another service.
    const form = new FormData();
    const file = w.pdf(c.letter);
    form.append('file', file);
    expect((await call('firm', 'POST', '/law-firm/letters', form)).status).toBe(
      201
    );
    const l = await one(lawFirmLetters, eq(lawFirmLetters.fileName, file.name));
    expect((await original(l.id)).status).toBe('open');
    const bav = await newCase({ caseType: 'bav_cashout' });
    const moved = await call(
      'manager',
      'POST',
      `/admin/letters/${l.id}/assign`,
      { claimId: bav.id, note: 'Belongs to the company pension' }
    );
    expect(moved.status).toBe(200);
    expect(moved.body.letter.reading.original).toBeNull();
    expect((await original(l.id)).status).toBe('cancelled');
    expect((await complete(l.id)).status).toBe(200);
  });

  const dismiss = (id: string, note = 'Advertising') =>
    call('case_manager', 'POST', `/admin/letters/${id}/dismiss`, { note });

  it('a letter that was read is dismissed as unrelated, without a check', async () => {
    const c = await newCase();
    const l = await clientLetter(c, 'Ohne Bezug, nur Werbung für Sie.');
    expect(l.status).toBe('needs_review');
    expect((await dismiss(l.id)).status).toBe(200);
  });

  it.each([
    ['could not be read', null],
    ['has only pages without text', ['', ' - 2 - ']],
    ['is only a picture', ['![img-0.jpeg](img-0.jpeg)', '']],
  ])(
    'a letter that %s is dismissed only once a person read it',
    async (_what, pages) => {
      // No translation and no German reader: the rule itself is off.
      const c = await newCase();
      const l = await clientLetter(c, pages);
      expect(l.claimId).toBeNull();
      const refused = await dismiss(l.id);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: 'original_unchecked' });
      // "Not readable" is no reading either.
      expect((await check('manager', l.id, 'legible_copy')).status).toBe(200);
      expect((await dismiss(l.id)).status).toBe(409);
      expect((await check('manager', l.id, 'checked')).status).toBe(200);
      expect((await dismiss(l.id)).status).toBe(200);
    }
  );

  it('an unread letter from before texts were kept needs the check too, without a task', async () => {
    const c = await newCase();
    const old = async (pages: string[] | null) => {
      const l = await clientLetter(c, pages);
      await db.delete(letterTexts).where(eq(letterTexts.letterId, l.id));
      await db
        .delete(staffTasks)
        .where(eq(staffTasks.dedupeKey, `letter_original:${l.id}`));
      return l;
    };
    const l = await old(null);
    expect((await dismiss(l.id)).status).toBe(409);
    expect(await textRow(l.id)).toBeUndefined();
    expect((await check('manager', l.id, 'legible_copy')).status).toBe(200);
    expect((await dismiss(l.id)).status).toBe(409);
    expect((await check('manager', l.id)).status).toBe(200);
    await sweepLetterReading();
    expect(await original(l.id)).toBeUndefined();
    expect((await dismiss(l.id)).status).toBe(200);
    // One that was read is dismissed as before.
    const read = await old(['Ohne Bezug, nur Werbung für Sie.']);
    expect((await dismiss(read.id)).status).toBe(200);
  });

  it('under the rule, dismissing waits for the translation or the check', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, 'Ohne Bezug, nur Werbung für Sie.');
    expect(l.status).toBe('needs_review');
    const refused = await dismiss(l.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('no complete translation');
    expect((await original(l.id)).status).toBe('open');
    await db
      .update(letterTexts)
      .set({ translationStatus: 'done' })
      .where(eq(letterTexts.letterId, l.id));
    expect((await dismiss(l.id)).status).toBe(200);
    expect((await original(l.id)).status).toBe('done');
  });
});

describe('values read from the letter', () => {
  const late = (c: { letter: string }) => [
    c.letter,
    'Bitte senden Sie uns die Unterlagen bis zum 15.01.2027 zurück.',
  ];

  it('shows the deadline in the queue before a case is assigned', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, [
      'Allgemeines Schreiben ohne Namen.',
      late(c)[1],
    ]);
    expect(l.status).toBe('needs_review');
    const page = await w.queue('&tab=needs_matching');
    const card = page.letters.find((x: any) => x.id === l.id);
    expect(card.case).toBeNull();
    expect(card.reading).toEqual({
      deadline: '2027-01-15',
      deadlineConfirmed: false,
      original: 'needed',
      blankPages: [],
    });
    expect((await taskOf(`drv_letter:${l.id}`)).hardDeadline).toBeNull();
  });

  it('dates nothing until a person confirmed it, and then only the task', async () => {
    const c = await newCase();
    const l = await clientLetter(c, late(c));
    const key = `drv_letter:${l.id}`;
    const before = await taskOf(key);
    const claim = await one(claimsTable, eq(claimsTable.id, c.id));
    expect(before.hardDeadline).toBeNull();

    const res = await fact(l.id, { field: 'deadline', value: '2027-01-15' });
    expect(res.status).toBe(200);
    expect(
      res.body.review.facts.find((f: any) => f.field === 'deadline')
    ).toMatchObject({
      suggested: '2027-01-15',
      decided: { value: '2027-01-15', corrected: false },
    });
    const after = await taskOf(key);
    expect(after.hardDeadline).toBe('2027-01-15');
    expect(after.dueDate).toBe(before.dueDate);

    // Corrected to "no deadline": the confirmed date goes again.
    await fact(l.id, { field: 'deadline', value: null, note: 'Not for us' });
    expect((await taskOf(key)).hardDeadline).toBeNull();
    const rows = await db
      .select()
      .from(letterFacts)
      .where(eq(letterFacts.letterId, l.id))
      .orderBy(letterFacts.decidedAt);
    expect(rows.map((r: any) => [r.value, r.corrected])).toEqual([
      ['2027-01-15', false],
      [null, true],
    ]);

    // Office and requests are recorded; the claim and the client stay.
    await fact(l.id, {
      field: 'office',
      value: 'Deutsche Rentenversicherung Nord',
    });
    await fact(l.id, {
      field: 'requests',
      value: [
        { item: 'Passport or ID card', person: 'client', mandatory: true },
      ],
    });
    const now = await one(claimsTable, eq(claimsTable.id, c.id));
    expect(now).toEqual(claim);
    for (const table of [clientRequests, clientUpdateTasks])
      expect(
        await db.select().from(table).where(eq(table.claimId, c.id))
      ).toEqual([]);
  });

  it('a deadline staff set themselves is not taken away', async () => {
    const c = await newCase();
    const l = await clientLetter(c, late(c));
    const key = `drv_letter:${l.id}`;
    await db
      .update(staffTasks)
      .set({ hardDeadline: '2027-02-01' })
      .where(eq(staffTasks.dedupeKey, key));
    await fact(l.id, { field: 'deadline', value: null });
    expect((await taskOf(key)).hardDeadline).toBe('2027-02-01');
  });

  it('the kind follows the person; away from a rejection only a manager', async () => {
    const c = await newCase();
    const l = await clientLetter(
      c,
      `${c.letter}\n\nIhr Antrag wird abgelehnt.`
    );
    const type = async () =>
      (await one(lawFirmLetters, eq(lawFirmLetters.id, l.id))).letterType;
    expect(await type()).toBe('rejection');
    const change = { field: 'kind', value: 'document_request', note: 'Page 2' };
    const refused = await fact(l.id, change);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('role_forbidden');
    expect((await fact(l.id, { ...change, note: '' }, 'manager')).status).toBe(
      409
    );
    expect(await type()).toBe('rejection');
    expect((await fact(l.id, change, 'manager')).status).toBe(200);
    expect(await type()).toBe('document_request');
    // Towards a rejection everybody can.
    expect(
      (await fact(l.id, { field: 'kind', value: 'rejection' })).status
    ).toBe(200);
    expect(await type()).toBe('rejection');
  });

  it('reading again keeps what a person confirmed', async () => {
    const c = await newCase();
    const l = await clientLetter(c, [
      'Bescheid über die Erstattung von Beiträgen. Ihrem Antrag wird entsprochen.',
      'Bitte antworten Sie bis zum 15.01.2027.',
    ]);
    expect(l.status).toBe('needs_review');
    expect(l.letterType).toBe('refund_decision');
    await fact(l.id, { field: 'kind', value: 'rejection', note: 'Page 1' });
    await fact(l.id, { field: 'deadline', value: '2027-01-20' });
    const again = await call(
      'case_manager',
      'POST',
      `/admin/letters/${l.id}/read`
    );
    expect(again.status).toBe(200);
    expect(
      (await one(lawFirmLetters, eq(lawFirmLetters.id, l.id))).letterType
    ).toBe('rejection');
    expect((await taskOf(`drv_letter:${l.id}`)).hardDeadline).toBe(
      '2027-01-20'
    );
    const { review } = (
      await call('case_manager', 'GET', `/admin/letters/${l.id}/review`)
    ).body;
    const of = (field: string) =>
      review.facts.find((f: any) => f.field === field);
    expect(of('kind')).toMatchObject({
      suggested: 'refund_decision',
      decided: { value: 'rejection' },
    });
    expect(of('deadline')).toMatchObject({
      suggested: '2027-01-15',
      decided: { value: '2027-01-20' },
    });
  });

  it('confirms the case apart from the kind, and only the one it is on', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const other = await newCase();
    expect((await fact(l.id, { field: 'case', value: other.id })).status).toBe(
      409
    );
    const res = await fact(l.id, { field: 'case', value: c.id });
    expect(res.status).toBe(200);
    const of = (field: string) =>
      res.body.review.facts.find((f: any) => f.field === field).decided;
    expect(of('case')).toEqual({ value: c.id, corrected: false });
    expect(of('kind')).toBeNull();
  });

  it('refuses unknown values, and changes on a closed letter', async () => {
    await readers();
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    for (const body of [
      { field: 'deadline', value: '15.01.2027' },
      { field: 'office', value: 'Deutsche Rentenversicherung Atlantis' },
      { field: 'kind', value: 'invoice' },
      { field: 'other', value: 1 },
    ])
      expect((await fact(l.id, body)).status).toBe(400);
    await check('manager', l.id);
    await complete(l.id);
    expect((await fact(l.id, { field: 'deadline', value: null })).status).toBe(
      409
    );
    expect(
      (await fact(l.id, { field: 'reply_date', value: '2026-12-20' })).status
    ).toBe(200);
    expect((await check('manager', l.id)).status).toBe(409);
  });
});
