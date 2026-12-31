/**
 * Filing again after a rejection (launch task 96, part b) against
 * PostgreSQL: the follow-up, the second release and the posting by the firm.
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
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';

vi.mock('../utils/s3', async (original) => ({
  ...(await original<typeof import('../utils/s3')>()),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  deleteFile: vi.fn(),
}));
vi.mock('../services/email', async (original) => {
  const real = await original<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(real).map(([k, v]) => [
      k,
      /^send/.test(k) ? vi.fn(async () => true) : v,
    ])
  );
});

import * as email from '../services/email';
import * as s3 from '../utils/s3';
import { db } from '../utils/db';
import { letterWorld } from '../test/letters';
import { claimRefilings } from '../drizzle/schema/claim-refilings';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { documents } from '../drizzle/schema/shared';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClientUpdatesService } from '../services/client-updates';
import { addDays } from '../services/client-updates/schedule';
import { filingsOf } from '../services/filings';
import { LawFirmService } from '../services/law-firm';
import { OpsSettingsService } from '../services/ops-settings';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { RefilingsService } from '../services/refilings';

const w = letterWorld();
const today = todayBerlin();
const FIRST = addDays(today, -250);
const at = (day: string) => new Date(`${day}T12:00:00Z`);
const stored = new Map<string, Buffer>();
let onePage: Buffer;

const setting = (over: object = {}) =>
  OpsSettingsService.set(
    'refiling',
    {
      releaseEnabled: true,
      letterText:
        'TEST {{client}} {{reference}} {{firstFiledOn}}\n{{attachments}}',
      ...over,
    },
    { id: w.ids.manager }
  );

beforeAll(async () => {
  await w.start();
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]).drawText('x');
  onePage = Buffer.from(await doc.save());
});
beforeEach(async () => {
  vi.mocked(s3.uploadFile).mockImplementation(async (key, body) => {
    stored.set(key, body);
  });
  vi.mocked(s3.deleteFile).mockImplementation(async (key) => {
    stored.delete(key);
  });
  vi.mocked(s3.downloadFile).mockImplementation(
    async (key) => stored.get(key) ?? onePage
  );
  await setting();
});
afterAll(async () => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'refiling'));
  await db.delete(staffTasks).where(eq(staffTasks.sourceType, 'drv_rejection'));
  await w.stop();
});

async function rejected(over: { resubmitFrom?: string } = {}) {
  const c = await w.newCase({
    lawFirmSubmittedAt: at(FIRST),
    lawFirmSubmissionSavedAt: at(FIRST),
    lawFirmSubmissionChannel: 'post',
    lawFirmDownloadedAt: at(addDays(FIRST, -1)),
    submissionPackS3Key: 'packs/first.pdf',
    lawFirmRef: 'AZ-1',
  });
  await ClientUpdatesService.onSubmitted(c.id, FIRST);
  const letter = await w.clientLetter(
    c,
    c.letter.replace(/Bitte senden.*/, 'Ihr Antrag wird abgelehnt.')
  );
  let row = await w.one(drvRejections, eq(drvRejections.letterId, letter.id));
  if (!row) {
    const open = await w.call(
      'manager',
      'GET',
      `/admin/rejections/letters/${letter.id}`
    );
    row = open.body.rejection;
  }
  const r = await w.call(
    'manager',
    'POST',
    `/admin/rejections/letters/${letter.id}/record`,
    {
      version: row?.version ?? null,
      decisionDate: addDays(today, -100),
      filedOn: FIRST,
      filingReference: 'AZ-1',
      reason: 'waiting_period',
      nextAction: 'schedule_resubmission',
      ownerId: w.ids.case_manager,
      nextDate: today,
      resubmitFrom: over.resubmitFrom ?? addDays(today, 30),
    }
  );
  expect(r.body.error).toBeUndefined();
  // The waiting period is over by now.
  if (!over.resubmitFrom)
    await db
      .update(drvRejections)
      .set({ resubmitFrom: today })
      .where(eq(drvRejections.claimId, c.id));
  const [doc] = await db
    .insert(documents)
    .values({
      userId: c.userId,
      fileName: 'declaration.pdf',
      fileType: 'application/pdf',
      fileSize: 10,
      s3Key: `docs/${c.id}.pdf`,
      status: 'completed',
    })
    .returning();
  await db
    .insert(claimDocuments)
    .values({ claimId: c.id, documentId: doc.id, documentRole: 'passport' });
  return { ...c, documentId: doc.id as string };
}

const path = (id: string, what = '') =>
  `/admin/refilings/claims/${id}${what ? `/${what}` : ''}`;
const view = async (id: string) =>
  (await w.call('manager', 'GET', path(id))).body;
const contact = (over: object = {}) => ({
  version: 0,
  contactedOn: today,
  channel: 'phone',
  answers: 'Nothing changed since the first application.',
  changes: 'none',
  declarationRequested: false,
  ...over,
});

/** Everything done but the release. */
async function ready() {
  const c = await rejected();
  const steps = [
    ['case_manager', 'POST', 'contact', contact()],
    ['manager', 'POST', 'review', { version: 1, note: null }],
    [
      'case_manager',
      'PUT',
      'enclosures',
      { version: 2, documentIds: [c.documentId], fullPackReason: null },
    ],
  ] as const;
  for (const [who, method, what, body] of steps)
    expect((await w.call(who, method, path(c.id, what), body)).status).toBe(
      200
    );
  return c;
}
const release = (id: string, version = 3) =>
  w.call('manager', 'POST', path(id, 'release'), { version });
const clockOf = async (id: string) =>
  (await ClientUpdatesService.getCase(id))!.submissionDate;

describe('before the release', () => {
  it('is off with an empty text until a manager enters both', async () => {
    await db.delete(opsSettings).where(eq(opsSettings.key, 'refiling'));
    expect(await OpsSettingsService.refiling()).toEqual({
      releaseEnabled: false,
      letterText: '',
    });
    await expect(setting({ letterText: ' ' })).rejects.toThrow(
      /approved letter text/
    );
    await expect(setting({ letterText: '{{nonsense}}' })).rejects.toThrow(
      /Unknown placeholder: nonsense/
    );
    const c = await ready();
    const r = await release(c.id);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/switched off/);
    expect([...stored.keys()].filter((k) => k.includes('/refilings/'))).toEqual(
      []
    );
  });

  it('asks for the contact, the review, the enclosures and the waiting period', async () => {
    const c = await rejected({ resubmitFrom: addDays(today, 5) });
    const v = await view(c.id);
    expect(v.filings).toMatchObject([{ number: 1, filedOn: FIRST }]);
    expect(v.refiling).toMatchObject({
      version: 0,
      state: 'preparing',
      waitingPeriodEnd: addDays(today, 5),
      problems: [
        `The waiting period ends on ${addDays(today, 5)}`,
        'Contact the client and record the answers',
        'A manager has to check the changed circumstances',
        'Choose the enclosures',
      ],
    });
  });

  it('a new answer has to be reviewed again; a change needs a reason', async () => {
    const c = await ready();
    const r = await w.call(
      'case_manager',
      'POST',
      path(c.id, 'contact'),
      contact({
        version: 3,
        changes: 'insured_abroad',
        answers: 'Works in Turkey',
      })
    );
    expect(r.body.refiling.review).toBeNull();
    expect((await release(c.id, 4)).body.error).toMatch(
      /changed circumstances/
    );
    const review = (note: string | null) =>
      w.call('manager', 'POST', path(c.id, 'review'), { version: 4, note });
    expect((await review(null)).status).toBe(400);
    expect((await review('No effect on the claim')).status).toBe(200);
    expect((await release(c.id, 5)).status).toBe(200);
  });

  it('a contact before the follow-up date does not count', async () => {
    const c = await ready();
    await db
      .update(claimRefilings)
      .set({ contactedOn: addDays(today, -1) })
      .where(eq(claimRefilings.claimId, c.id));
    expect((await release(c.id)).body.error).toMatch(/before the follow-up/);
  });

  it('an enclosed A1002 without a certification date stops it', async () => {
    const c = await ready();
    await db
      .update(claimDocuments)
      .set({ documentRole: 'certified_id_form' })
      .where(eq(claimDocuments.claimId, c.id));
    expect((await release(c.id)).body.error).toMatch(/certification date/);
  });

  it('keeps roles, versions and holds', async () => {
    const c = await ready();
    expect((await w.call('caller', 'GET', path(c.id))).status).toBe(403);
    for (const [what, body] of [
      ['release', { version: 3 }],
      ['review', { version: 3, note: 'x' }],
      ['posted', { version: 3, filedOn: today, evidenceNote: 'x' }],
      ['take-back', { version: 3, reason: 'x', firmDidNotPost: true }],
      ['filing-date', { filedOn: today, reason: 'x' }],
    ] as const)
      expect(
        (await w.call('case_manager', 'POST', path(c.id, what), body)).status
      ).toBe(403);
    expect((await release(c.id, 2)).status).toBe(409);
    await db
      .update(claimsTable)
      .set({ submissionHold: 'manual_submission_required' })
      .where(eq(claimsTable.id, c.id));
    expect((await release(c.id)).body.error).toMatch(/on hold/);
    const other = await w.newCase();
    expect(
      (
        await w.call('case_manager', 'PUT', path(c.id, 'enclosures'), {
          version: 3,
          documentIds: [other.id],
          fullPackReason: null,
        })
      ).status
    ).toBe(400);
  });
});

describe('release and posting', () => {
  it('a release is no filing; the posting of the firm is, once', async () => {
    const c = await ready();
    vi.mocked(email.sendOpsLawFirmActivityEmail).mockClear();
    const first = await w.one(claimsTable, eq(claimsTable.id, c.id));
    const r = await release(c.id);
    expect(r.status).toBe(200);
    expect(r.body.refiling).toMatchObject({
      state: 'released',
      contents: ['declaration.pdf'],
      downloadedAt: null,
    });
    expect(await clockOf(c.id)).toBe(FIRST);
    expect(await filingsOf(c.id)).toHaveLength(1);
    expect((await release(c.id, 4)).status).toBe(409);

    const list = await w.call('firm', 'GET', '/law-firm/refilings');
    const mine = list.body.refilings.find((x: any) => x.claimId === c.id);
    expect(mine).toMatchObject({ lawFirmRef: 'AZ-1', blocked: false });

    const posted = (date: string) =>
      w.call('firm', 'POST', `/law-firm/refilings/${c.id}/posted`, { date });
    expect((await posted(today)).body.code).toBe('no_download');
    const file = await RefilingsService.fileForFirm(
      w.firmId(),
      c.id,
      w.ids.firm
    );
    // The letter and the enclosure.
    expect((await PDFDocument.load(file)).getPageCount()).toBe(2);
    expect(await clockOf(c.id)).toBe(FIRST);

    expect((await posted(addDays(today, -1))).status).toBe(400);
    expect((await posted(addDays(today, 1))).status).toBe(400);
    expect((await posted(today)).status).toBe(200);
    expect((await posted(today)).status).toBe(404);
    expect(await clockOf(c.id)).toBe(today);
    expect(await filingsOf(c.id)).toMatchObject([
      { number: 1, filedOn: FIRST, packS3Key: 'packs/first.pdf' },
      { number: 2, filedOn: today, route: 'law_firm', channel: 'post' },
    ]);
    // The first pack is as closed as before.
    const now = await w.one(claimsTable, eq(claimsTable.id, c.id));
    for (const k of [
      'lawFirmSubmittedAt',
      'lawFirmSubmissionSavedAt',
      'lawFirmDownloadedAt',
      'submissionPackS3Key',
      'lawFirmCaseState',
    ])
      expect(now[k]).toEqual(first[k]);
    expect(
      await LawFirmService.getDownloadForFirm(
        w.firmId(),
        c.id,
        w.ids.firm,
        'package'
      )
    ).toBeNull();
    // Nothing more to prepare, and nobody was written to.
    expect((await view(c.id)).refiling).toBeNull();
    expect(email.sendOpsLawFirmActivityEmail).not.toHaveBeenCalled();
  });

  it('two postings at once make one filing', async () => {
    const c = await ready();
    await release(c.id);
    await RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm);
    const firm = w.call('firm', 'POST', `/law-firm/refilings/${c.id}/posted`, {
      date: today,
    });
    const staff = w.call('manager', 'POST', path(c.id, 'posted'), {
      version: 4,
      filedOn: today,
      evidenceNote: 'Receipt 1',
    });
    const done = await Promise.all([firm, staff]);
    expect(done.filter((d) => d.status === 200)).toHaveLength(1);
    expect(await filingsOf(c.id)).toHaveLength(2);
  });

  it('is taken back only after the firm was asked', async () => {
    const c = await ready();
    await release(c.id);
    await RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm);
    const back = (firmDidNotPost: boolean) =>
      w.call('manager', 'POST', path(c.id, 'take-back'), {
        version: 4,
        reason: 'Wrong enclosure',
        firmDidNotPost,
      });
    expect((await back(false)).body.code).toBe('maybe_posted');
    expect((await back(true)).status).toBe(200);
    await expect(
      RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm)
    ).rejects.toThrow(/not found/);
    expect((await release(c.id, 5)).status).toBe(200);
  });

  it('is closed to the firm while the case is held or the setting is off', async () => {
    const c = await ready();
    await release(c.id);
    const get = () =>
      RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm);
    await setting({ releaseEnabled: false });
    await expect(get()).rejects.toThrow(/do not send/);
    await setting();
    await db
      .update(claimsTable)
      .set({ submissionHold: 'manual_submission_required' })
      .where(eq(claimsTable.id, c.id));
    await expect(get()).rejects.toThrow(/do not send/);
    await expect(
      RefilingsService.fileForFirm(
        '00000000-0000-4000-8000-000000000009',
        c.id,
        w.ids.firm
      )
    ).rejects.toThrow(/not found/);
    expect((await w.call('client', 'GET', '/law-firm/refilings')).status).toBe(
      403
    );
  });

  it('a wrong posting date is corrected by a manager', async () => {
    const c = await ready();
    await release(c.id);
    // Released two days ago, so an earlier day is possible.
    await db
      .update(claimRefilings)
      .set({ releasedAt: at(addDays(today, -2)) })
      .where(eq(claimRefilings.claimId, c.id));
    expect(
      (
        await w.call('manager', 'POST', path(c.id, 'posted'), {
          version: 4,
          filedOn: today,
          evidenceNote: 'Receipt 1',
        })
      ).status
    ).toBe(200);
    const r = await w.call('manager', 'POST', path(c.id, 'filing-date'), {
      filedOn: addDays(today, -1),
      reason: 'The receipt says so',
    });
    expect(r.body.filings[1].filedOn).toBe(addDays(today, -1));
    expect(await clockOf(c.id)).toBe(addDays(today, -1));
  });
});
