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
import { and, eq } from 'drizzle-orm';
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
import { addClaimFile, dateA1002 } from '../test/review-checks';
import { correctionHolds } from '../drizzle/schema/correction-holds';
import { claimRefilings } from '../drizzle/schema/claim-refilings';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { clientUpdateTasks } from '../drizzle/schema/client-updates';
import { drvObjections } from '../drizzle/schema/drv-objections';
import {
  drvRejectionMessages,
  drvRejections,
} from '../drizzle/schema/drv-rejections';
import { identityCorrections } from '../drizzle/schema/identity-corrections';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { fundsReceipts } from '../drizzle/schema/payout-queue';
import { auditLogs, documents } from '../drizzle/schema/shared';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClientUpdatesService } from '../services/client-updates';
import { claimCase } from '../services/client-updates/case-columns';
import { addDays } from '../services/client-updates/schedule';
import { hasRecordedRejection } from '../services/drv-rejections/lookup';
import { ClaimsListService } from '../services/claims-list';
import { filingsOf } from '../services/filings';
import { refilingObjections } from '../services/filings/rejections';
import { LawFirmService } from '../services/law-firm';
import { OpsSettingsService } from '../services/ops-settings';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { RefilingsService } from '../services/refilings';
import * as refilingLetter from '../services/refilings/letter';
import { StaffTasksService } from '../services/staff-tasks';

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
  // Chosen by staff; without it nothing is filed again (S9).
  await db
    .update(drvRejections)
    .set({ disposition: 'no_objection' })
    .where(eq(drvRejections.claimId, c.id));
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
    const c = await rejected();
    // Nothing can be prepared either, and nothing is stored.
    const off = async (what: string, body: object, method = 'POST') => {
      const r = await w.call('manager', method, path(c.id, what), body);
      expect(r.status, what).toBe(409);
      expect(r.body.error, what).toMatch(/switched off/);
    };
    await off('contact', contact());
    await off('review', { version: 0, note: 'x' });
    await off(
      'enclosures',
      { version: 0, documentIds: [c.documentId], fullPackReason: null },
      'PUT'
    );
    await off('release', { version: 0 });
    expect(
      await db
        .select()
        .from(claimRefilings)
        .where(eq(claimRefilings.claimId, c.id))
    ).toEqual([]);
    expect((await view(c.id)).releaseEnabled).toBe(false);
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

  it('is for GPR claims only', async () => {
    const c = await w.newCase({ caseType: 'bav_cashout' });
    const r = await w.call('manager', 'GET', path(c.id));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('not_gpr');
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
      ['review', { version: 3, note: 'x' }],
      ['posted', { version: 3, filedOn: today, evidenceNote: 'x' }],
      ['take-back', { version: 3, reason: 'x', firmDidNotPost: true }],
      ['filing-date', { filedOn: today, reason: 'x' }],
    ] as const)
      expect(
        (await w.call('case_manager', 'POST', path(c.id, what), body)).status
      ).toBe(403);
    expect(
      (await w.call('caller', 'POST', path(c.id, 'release'), { version: 3 }))
        .status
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
  it('a case manager releases it, like a first application; no more than that', async () => {
    const c = await ready();
    const view = async (who: 'manager' | 'case_manager') =>
      (await w.call(who, 'GET', path(c.id))).body.allowed;
    expect(await view('case_manager')).toMatchObject({
      release: true,
      decide: false,
    });
    expect(await view('manager')).toMatchObject({
      release: true,
      decide: true,
    });
    const r = await w.call('case_manager', 'POST', path(c.id, 'release'), {
      version: 3,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.refiling.released.by.id).toBe(w.ids.case_manager);
    expect(
      (
        await w.call('case_manager', 'POST', path(c.id, 'take-back'), {
          version: 4,
          reason: 'x',
          firmDidNotPost: true,
        })
      ).status
    ).toBe(403);
  });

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

/** What must not go out now, on a claim that is ready but for this. */
const objection =
  (disposition: 'objection_submitted' | 'under_review' | 'no_objection') =>
  (c: { id: string }) =>
    db
      .update(drvRejections)
      .set({ disposition })
      .where(eq(drvRejections.claimId, c.id));
const BLOCKS: [string, RegExp, (c: { id: string }) => Promise<unknown>][] = [
  [
    'a pending objection',
    /objection is pending/,
    objection('objection_submitted'),
  ],
  ['an objection under review', /Whether to object/, objection('under_review')],
  [
    'a later end of the waiting period',
    /waiting period ends on/,
    (c) =>
      db
        .update(drvRejections)
        .set({ resubmitFrom: addDays(today, 365) })
        .where(eq(drvRejections.claimId, c.id)),
  ],
  [
    'another next step in the rejection',
    /planned/,
    (c) =>
      db
        .update(drvRejections)
        .set({ nextAction: 'refer' })
        .where(eq(drvRejections.claimId, c.id)),
  ],
  [
    'an open correction hold',
    /correction/,
    (c) =>
      db.insert(correctionHolds).values({
        claimId: c.id,
        reason: 'Wrong name',
        filingState: 'posted',
      }),
  ],
  [
    'a published decision',
    /decision/,
    (c) =>
      db.insert(payoutDecisions).values({
        claimId: c.id,
        receivedAt: today,
        clientReviewBy: today,
        publishedAt: new Date(),
      }),
  ],
  [
    'a decision nobody checked',
    /waits to be checked/,
    (c) =>
      db.insert(payoutDecisions).values({
        claimId: c.id,
        receivedAt: today,
        clientReviewBy: today,
      }),
  ],
  [
    'a decision on file',
    /decision is on file/,
    (c) =>
      db
        .update(claimCase)
        .set({ decisionReceivedAt: new Date() })
        .where(eq(claimCase.id, c.id)),
  ],
  [
    'a payout',
    /payout/,
    (c) =>
      db.insert(payoutReleases).values({
        claimId: c.id,
        amountReceivedEur: '100',
        valueDate: today,
        feeEur: '10',
        lawFirmFeeEur: '1',
        atlaesShareEur: '9',
        clientAmountEur: '90',
      }),
  ],
  [
    'money received',
    /payout/,
    (c) =>
      db.insert(fundsReceipts).values({
        claimId: c.id,
        amountReceived: '100',
        valueDate: today,
        fee: '10',
        lawFirmFee: '1',
        atlaesShare: '9',
        clientAmount: '90',
        feeConfig: {},
      }),
  ],
];

/** Released and downloaded by the firm. */
async function atFirm() {
  const c = await ready();
  expect((await release(c.id)).status).toBe(200);
  await RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm);
  return c;
}
/** With a second rejection the newest one is prepared; from the start. */
async function prepareNewest(c: { id: string; documentId: string }) {
  const { version } = (await view(c.id)).refiling;
  if (!version) {
    await w.call('manager', 'POST', path(c.id, 'contact'), contact());
    await w.call('manager', 'POST', path(c.id, 'review'), {
      version: 1,
      note: null,
    });
    await w.call('manager', 'PUT', path(c.id, 'enclosures'), {
      version: 2,
      documentIds: [c.documentId],
      fullPackReason: null,
    });
  }
  expect((await release(c.id)).body.error).toBeUndefined();
}
const firmPosted = (id: string, date = today) =>
  w.call('firm', 'POST', `/law-firm/refilings/${id}/posted`, { date });
const goOn = (id: string, reason = 'Settled by phone', who = 'manager') =>
  w.call(who as 'manager', 'POST', path(id, 'resume-updates'), { reason });
const postedTask = async (id: string) =>
  (await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))).find(
    (t: any) => t.dedupeKey?.startsWith('refiling_posted_although:')
  );
/** On record with its date; staff are told; nobody writes to the client. */
async function heldPosting(id: string, reason: RegExp) {
  expect(await filingsOf(id)).toHaveLength(2);
  expect(await clockOf(id)).toBe(today);
  expect((await ClientUpdatesService.getCase(id))!.clientUpdateStopReason).toBe(
    'office_rejection'
  );
  const task = await postedTask(id);
  expect(task).toMatchObject({ priority: 'urgent', status: 'open' });
  expect(task!.detail).toMatch(reason);
  const drafts = await db
    .select()
    .from(clientUpdateTasks)
    .where(eq(clientUpdateTasks.claimId, id));
  expect(
    drafts.filter((d: any) => d.status === 'open' && d.trigger !== 'contact')
  ).toEqual([]);
}

describe('what must wait', () => {
  afterAll(() =>
    db.delete(fundsReceipts).where(eq(fundsReceipts.amountReceived, '100.00'))
  );

  it.each(BLOCKS)('%s stops the release', async (_, reason, block) => {
    const c = await ready();
    await block(c);
    const r = await release(c.id);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(reason);
    // Staff read it before they try. Without a plan there is no refiling.
    expect(
      (await view(c.id)).refiling?.problems.join('. ') ?? 'not planned'
    ).toMatch(reason);
  });

  it.each([
    [
      'submitted, no outcome',
      'objection_submitted',
      'pending',
      null,
      'is pending',
    ],
    [
      'submitted before its record began',
      'objection_submitted',
      null,
      null,
      'is pending',
    ],
    [
      'taken back by mistake',
      'objection_submitted',
      'cancelled',
      null,
      'is pending',
    ],
    ['under review', 'under_review', null, null, 'Whether to object'],
    [
      'under review again after one',
      'under_review',
      'resolved',
      'rejected',
      'Whether to object',
    ],
    [
      'upheld',
      'objection_submitted',
      'resolved',
      'upheld',
      'agreed to the objection',
    ],
    [
      'partly upheld',
      'objection_submitted',
      'resolved',
      'partly_upheld',
      'agreed to part of the objection',
    ],
    ['rejected', 'objection_submitted', 'resolved', 'rejected', null],
    ['withdrawn', 'objection_submitted', 'resolved', 'withdrawn', null],
    [
      'ended in another way',
      'objection_submitted',
      'resolved',
      'other',
      'another outcome',
    ],
  ] as const)(
    'an objection that is %s',
    async (_, disposition, state, outcome, blocks) => {
      const c = await ready();
      await objection(disposition)(c);
      const [r] = await db
        .select()
        .from(drvRejections)
        .where(eq(drvRejections.claimId, c.id));
      if (state)
        await db.insert(drvObjections).values({
          rejectionId: r.id,
          state,
          ...(outcome ? { outcome, outcomeOn: today } : {}),
        });
      const released = await release(c.id);
      expect(released.status).toBe(blocks ? 409 : 200);
      if (blocks) {
        expect(released.body.error).toContain(blocks);
        return;
      }
      await RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm);
      expect((await firmPosted(c.id)).status).toBe(200);
      expect(await postedTask(c.id)).toBeUndefined();
      expect((await view(c.id)).updatesHeld).toBeNull();
    }
  );

  // One rule (filings/rejections.ts) for the release and for every screen.
  it.each([
    ['nobody has chosen', null, null, null],
    ['decided against one', 'no_objection', null, null],
    ['under review', 'under_review', null, null],
    ['submitted, without a record', 'objection_submitted', null, null],
    ['pending', 'objection_submitted', 'pending', null],
    ['upheld', 'objection_submitted', 'resolved', 'upheld'],
    ['partly upheld', 'objection_submitted', 'resolved', 'partly_upheld'],
    ['rejected', 'objection_submitted', 'resolved', 'rejected'],
    ['withdrawn', 'objection_submitted', 'resolved', 'withdrawn'],
    ['ended in another way', 'objection_submitted', 'resolved', 'other'],
    ['another way, then "no objection"', 'no_objection', 'resolved', 'other'],
  ] as const)(
    'objection %s: the screens say what the release does',
    async (_, disposition, state, outcome) => {
      const c = await ready();
      const [r] = await db
        .update(drvRejections)
        .set({ disposition })
        .where(eq(drvRejections.claimId, c.id))
        .returning();
      if (state)
        await db.insert(drvObjections).values({
          rejectionId: r.id,
          state,
          ...(outcome ? { outcome, outcomeOn: today } : {}),
        });
      const place = async () =>
        (await ClaimsListService.list({ ids: [c.id] })).claims[0].work;
      const problems = (await view(c.id)).refiling.problems;
      const why = await refilingObjections(c.id);
      const work = await place();
      // The message to the client that announces the new application.
      const text = await w.call(
        'manager',
        'POST',
        `/admin/rejections/${r.id}/message`,
        { promisedDate: addDays(today, 20) }
      );
      const draft = text.body.rejection?.message?.draft;
      const [written] = await db
        .select({ kind: drvRejectionMessages.kind })
        .from(drvRejectionMessages)
        .where(eq(drvRejectionMessages.rejectionId, r.id));
      const sent =
        written?.kind === 'waiting_period'
          ? await w.call(
              'manager',
              'POST',
              `/admin/rejections/${r.id}/message/send`,
              { version: draft.version }
            )
          : null;

      const goes = (await release(c.id)).status === 200;
      expect(problems).toEqual(why);
      expect(why).toHaveLength(goes ? 0 : 1);
      expect(work.stage === 'New application to prepare').toBe(goes);
      if (!goes) expect(work.reason).not.toMatch(/Possible since/);
      if (sent)
        expect(
          /announces a new application/.test(sent.body.problems.join())
        ).toBe(!goes && disposition !== null);
      if (['under_review', 'other'].includes(outcome ?? disposition ?? ''))
        expect(sent).not.toBeNull();
      if (goes)
        expect((await place()).stage).toBe(
          'New application: released, not downloaded'
        );
    }
  );

  it.each(BLOCKS)(
    '%s after the release stops the download, not a true posting',
    async (name, reason, block) => {
      const c = await atFirm();
      await block(c);
      const list = await w.call('firm', 'GET', '/law-firm/refilings');
      expect(
        list.body.refilings.find((x: any) => x.claimId === c.id).blocked
      ).toBe(true);
      await expect(
        RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm)
      ).rejects.toThrow(/do not send/);
      // Staff read why.
      expect((await view(c.id)).refiling.problems.join('. ')).toMatch(reason);
      vi.mocked(email.sendOpsLawFirmActivityEmail).mockClear();
      expect((await firmPosted(c.id)).status).toBe(200);
      await heldPosting(c.id, reason);
      expect(email.sendOpsLawFirmActivityEmail).not.toHaveBeenCalled();
      // A rejection under objection is not answered by it.
      const [r] = await db
        .select()
        .from(drvRejections)
        .where(eq(drvRejections.claimId, c.id));
      expect((await filingsOf(c.id))[1].answeredRejections).toEqual(
        /objection/.test(name) ? [] : [r.id]
      );
    }
  );

  it.each(BLOCKS)(
    '%s does not stop staff from recording a true posting',
    async (_, reason, block) => {
      const c = await atFirm();
      await block(c);
      const r = await w.call('manager', 'POST', path(c.id, 'posted'), {
        version: 4,
        filedOn: today,
        evidenceNote: 'Receipt 1',
      });
      expect(r.status).toBe(200);
      expect(r.body.updatesHeld).not.toBeNull();
      await heldPosting(c.id, reason);
    }
  );

  it('a posting on a claim that ended meanwhile is recorded too', async () => {
    const c = await atFirm();
    await db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, c.id));
    await ClientUpdatesService.onStatusChanged(c.id, 'rejected');
    expect((await firmPosted(c.id)).status).toBe(200);
    expect(await clockOf(c.id)).toBe(today);
    expect(await postedTask(c.id)).toMatchObject({ priority: 'urgent' });
  });

  it('a posting is recorded although the rejection turned out to be none', async () => {
    const c = await atFirm();
    await db
      .update(drvRejections)
      .set({ state: 'dismissed' })
      .where(eq(drvRejections.claimId, c.id));
    expect((await firmPosted(c.id)).status).toBe(200);
    await heldPosting(c.id, /planned/);
  });

  it('an A1002 that ran out since the release stops the download, with one task', async () => {
    const c = await atFirm();
    await db
      .update(claimDocuments)
      .set({ documentRole: 'certified_id_form' })
      .where(eq(claimDocuments.claimId, c.id));
    await dateA1002(c.id, at(today));
    const file = () =>
      RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm);
    expect((await file()).length).toBeGreaterThan(0);
    await dateA1002(c.id, at(addDays(today, -200)));
    await expect(file()).rejects.toThrow(/do not send/);
    await expect(file()).rejects.toThrow(/do not send/);
    expect((await view(c.id)).refiling.problems.join()).toMatch(
      /The A1002 could be filed until/
    );
    const tasks = await db
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, c.id),
          eq(staffTasks.createdByRule, 'refiling_a1002')
        )
      );
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ status: 'open', priority: 'urgent' });
    // A posting that happened is a fact: recorded, and not held for this.
    expect((await firmPosted(c.id)).status).toBe(200);
    expect(await postedTask(c.id)).toBeUndefined();
  });

  it('taking back stays possible while something stops it', async () => {
    const c = await atFirm();
    await objection('objection_submitted')(c);
    const r = await w.call('manager', 'POST', path(c.id, 'take-back'), {
      version: 4,
      reason: 'Has to wait',
      firmDidNotPost: true,
    });
    expect(r.status).toBe(200);
  });

  it('a posting that nothing stops needs no task and starts the updates', async () => {
    const c = await atFirm();
    expect((await firmPosted(c.id)).status).toBe(200);
    expect(await postedTask(c.id)).toBeUndefined();
    expect((await view(c.id)).updatesHeld).toBeNull();
    expect(
      (await ClientUpdatesService.getCase(c.id))!.clientUpdateStoppedAt
    ).toBeNull();
  });

  it('a manager lets held updates go on, once nothing is open', async () => {
    const c = await atFirm();
    await objection('objection_submitted')(c);
    await firmPosted(c.id);
    const go = (who = 'manager') => goOn(c.id, 'Settled by phone', who);
    expect((await go('case_manager')).status).toBe(403);
    expect((await go()).body.error).toMatch(/objection is pending/);
    expect((await view(c.id)).updatesHeld.waitsFor).toMatch(/objection/);
    await db
      .update(drvRejections)
      .set({ disposition: 'no_objection' })
      .where(eq(drvRejections.claimId, c.id));
    // Still no third application: the second is not decided.
    const plan = (await view(c.id)).refiling;
    expect(plan.problems.join('. ')).toMatch(/not decided/);
    const r = await go();
    expect(r.status).toBe(200);
    expect(r.body.updatesHeld).toBeNull();
    expect(await hasRecordedRejection(c.id)).toBe(false);
    expect(await ClientUpdatesService.getCase(c.id)).toMatchObject({
      submissionDate: today,
      clientUpdateStoppedAt: null,
      clientUpdateStopReason: null,
    });
    expect((await postedTask(c.id))!.status).toBe('done');
    expect((await go()).status).toBe(409);
    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, c.id),
          eq(auditLogs.action, 'claim_filing_updates_resumed')
        )
      );
    expect(entry.details).toMatchObject({ reason: 'Settled by phone' });
  });

  it('letting them go on does not send a text that is out of date', async () => {
    const c = await atFirm();
    await db
      .update(claimsTable)
      .set({ drvOffice: 'DRV Bund' })
      .where(eq(claimsTable.id, c.id));
    await objection('objection_submitted')(c);
    await firmPosted(c.id);
    await objection('no_objection')(c);
    // Written before the reply of the office came.
    const [text] = await db
      .insert(clientUpdateTasks)
      .values({
        claimId: c.id,
        kind: 'client_update_draft',
        trigger: 'contact',
        templateKey: 'M4',
        assignedTo: 'Team',
        dueDate: today,
        status: 'open',
        draftSubject: 'Your refund application',
        draftBody: "We haven't received any further correspondence.",
        variables: { __chosenBy: 'staff' },
      })
      .returning();
    const actor = { id: w.ids.manager } as never;
    await ClientUpdatesService.logContact(
      c.id,
      {
        contactDate: today,
        channel: 'email',
        type: 'office_reply',
        outcome: 'Still being processed',
        summaryEn: 'it is being processed',
      } as never,
      actor
    );
    expect((await goOn(c.id)).status).toBe(200);
    const due = (await ClientUpdatesService.getCase(c.id))!.nextClientUpdateDue;
    const r = await ClientUpdatesService.sendTask(text.id, actor, {
      promisedUpdateDate: due,
    });
    expect(r.sent).toBe(false);
    expect(r.problems.join()).toMatch(/says that none did/);
  });

  it('letting them go on needs a reason', async () => {
    const c = await atFirm();
    await objection('under_review')(c);
    await firmPosted(c.id);
    await objection('no_objection')(c);
    expect((await goOn(c.id, ' ')).status).toBe(400);
    expect((await goOn(c.id)).status).toBe(200);
  });

  it.each([
    ...BLOCKS.filter(([n]) => /correction|decision|payout|money/.test(n)),
    [
      'a hold on the claim',
      /on hold/,
      (c: { id: string }) =>
        db
          .update(claimsTable)
          .set({ submissionHold: 'manual_submission_required' })
          .where(eq(claimsTable.id, c.id)),
    ],
  ] as typeof BLOCKS)(
    '%s keeps held updates on hold',
    async (_, reason, block) => {
      const c = await atFirm();
      await objection('under_review')(c);
      await firmPosted(c.id);
      await objection('no_objection')(c);
      await block(c);
      expect((await view(c.id)).updatesHeld.waitsFor).toMatch(reason);
      const r = await goOn(c.id);
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(reason);
      // Nothing untrue is written, and the question to staff stays.
      await heldPosting(c.id, /Whether to object/);
      // Settled another way, the manager closes the task by hand.
      await StaffTasksService.close(
        (await postedTask(c.id))!.id,
        { note: 'Nothing to correct' },
        { id: w.ids.manager, role: 'manager' } as never
      );
      expect((await postedTask(c.id))!.status).toBe('done');
    }
  );

  describe('two rejections of one application', () => {
    async function secondRejection(id: string, over: object = {}) {
      const [own] = await db
        .select()
        .from(drvRejections)
        .where(eq(drvRejections.claimId, id));
      const { id: _id, letterId: _letter, ...copy } = own;
      const [other] = await db
        .insert(drvRejections)
        .values({ ...copy, ...over })
        .returning();
      return { own: own.id as string, other: other.id as string };
    }

    it('one posting answers both; the updates go on; no third application', async () => {
      const c = await ready();
      const ids = await secondRejection(c.id);
      await prepareNewest(c);
      await RefilingsService.fileForFirm(w.firmId(), c.id, w.ids.firm);
      expect((await firmPosted(c.id)).status).toBe(200);
      expect((await filingsOf(c.id))[1].answeredRejections.sort()).toEqual(
        [ids.own, ids.other].sort()
      );
      expect(await hasRecordedRejection(c.id)).toBe(false);
      expect(await ClientUpdatesService.getCase(c.id)).toMatchObject({
        submissionDate: today,
        clientUpdateStoppedAt: null,
        clientUpdateStopReason: null,
      });
      const v = await view(c.id);
      expect(v.refiling).toBeNull();
      expect(v.filings).toHaveLength(2);
      expect((await release(c.id, 0)).body.code).toBe('not_planned');
    });

    it('a late rejection of the first application plans no third one', async () => {
      const c = await atFirm();
      await firmPosted(c.id);
      await secondRejection(c.id);
      const contacted = await w.call(
        'manager',
        'POST',
        path(c.id, 'contact'),
        contact()
      );
      expect(contacted.body.refiling.problems.join('. ')).toMatch(
        /not decided/
      );
      expect((await release(c.id, 1)).body.error).toMatch(/not decided/);
    });

    it('a rejection of the second application is a new case for one', async () => {
      const c = await atFirm();
      // Posted some days ago, rejected today.
      const day = addDays(today, -5);
      await db
        .update(claimRefilings)
        .set({ releasedAt: at(day) })
        .where(eq(claimRefilings.claimId, c.id));
      await firmPosted(c.id, day);
      await secondRejection(c.id, { filedOn: day, decisionDate: today });
      const v = await view(c.id);
      expect(v.refiling.problems.join('. ')).not.toMatch(/not decided/);
      expect(v.refiling.version).toBe(0);
    });

    it.each([0, 1])(
      'so does one that names the first filing date, decided %s days after the posting',
      async (days) => {
        const c = await atFirm();
        const day = addDays(today, -5);
        await db
          .update(claimRefilings)
          .set({ releasedAt: at(day) })
          .where(eq(claimRefilings.claimId, c.id));
        // The posting was not on record yet, so staff saw only the first date.
        const ids = await secondRejection(c.id, {
          decisionDate: addDays(day, days),
        });
        expect((await firmPosted(c.id, day)).status).toBe(200);
        expect((await filingsOf(c.id))[1].answeredRejections).toEqual([
          ids.own,
        ]);
        expect(await hasRecordedRejection(c.id)).toBe(true);
        expect(await ClientUpdatesService.getCase(c.id)).toMatchObject({
          submissionDate: day,
          clientUpdateStopReason: 'office_rejection',
        });
        // Staff read which one the button would close.
        expect((await view(c.id)).updatesHeld.closes).toEqual([
          { decisionDate: addDays(day, days), filedOn: FIRST },
        ]);
      }
    );

    it('a rejection of the new application stays open', async () => {
      const c = await atFirm();
      const day = addDays(today, -5);
      await db
        .update(claimRefilings)
        .set({ releasedAt: at(day) })
        .where(eq(claimRefilings.claimId, c.id));
      // The office was faster than the firm with its entry.
      const ids = await secondRejection(c.id, {
        filedOn: day,
        decisionDate: today,
      });
      expect((await firmPosted(c.id, day)).status).toBe(200);
      expect((await filingsOf(c.id))[1].answeredRejections).toEqual([ids.own]);
      expect(await hasRecordedRejection(c.id)).toBe(true);
      expect(
        (await ClientUpdatesService.getCase(c.id))!.clientUpdateStopReason
      ).toBe('office_rejection');
    });
  });

  it('switched off: no new release, but what happened is recorded', async () => {
    const back = await atFirm();
    const sent = await atFirm();
    const prepared = await ready();
    await setting({ releaseEnabled: false });
    expect((await release(prepared.id)).body.error).toMatch(/switched off/);
    expect(
      (
        await w.call('manager', 'POST', path(back.id, 'take-back'), {
          version: 4,
          reason: 'Not needed',
          firmDidNotPost: true,
        })
      ).status
    ).toBe(200);
    expect((await release(back.id, 5)).body.error).toMatch(/switched off/);
    await db
      .update(claimRefilings)
      .set({ releasedAt: at(addDays(today, -2)) })
      .where(eq(claimRefilings.claimId, sent.id));
    expect((await firmPosted(sent.id)).status).toBe(200);
    // The switch says nothing about this claim: no task, nothing is held.
    expect(await postedTask(sent.id)).toBeUndefined();
    expect(await ClientUpdatesService.getCase(sent.id)).toMatchObject({
      submissionDate: today,
      clientUpdateStoppedAt: null,
    });
    const day = addDays(today, -1);
    const fixed = await w.call(
      'manager',
      'POST',
      path(sent.id, 'filing-date'),
      { filedOn: day, reason: 'The receipt says so' }
    );
    expect(fixed.status).toBe(200);
    expect(await clockOf(sent.id)).toBe(day);
  });

  it('a corrected date is after the rejection and the release', async () => {
    const c = await ready();
    await release(c.id);
    await w.call('manager', 'POST', path(c.id, 'posted'), {
      version: 4,
      filedOn: today,
      evidenceNote: 'Receipt 1',
    });
    const fix = (filedOn: string) =>
      w.call('manager', 'POST', path(c.id, 'filing-date'), {
        filedOn,
        reason: 'x',
      });
    // The decision was 100 days ago, the release is from today.
    expect((await fix(addDays(today, -200))).body.error).toMatch(/rejection/);
    expect((await fix(addDays(today, -1))).body.error).toMatch(/released on/);
    expect((await fix(addDays(today, 1))).status).toBe(400);
    expect(await clockOf(c.id)).toBe(today);
  });

  it.each<[string, (id: string) => Promise<unknown>, boolean]>([
    ['nothing new', async () => undefined, true],
    [
      'a decision on file',
      (id) =>
        ClientUpdatesService.onDecision(id, new Date(), null, {
          keepSequence: true,
        }),
      false,
    ],
    [
      'a decision nobody checked',
      (id) =>
        db.insert(payoutDecisions).values({
          claimId: id,
          receivedAt: today,
          clientReviewBy: today,
        }),
      false,
    ],
  ])('an M0 that is already written, then %s', async (_, happens, goes) => {
    const c = await atFirm();
    await db
      .update(claimsTable)
      .set({ drvOffice: 'DRV Bund' })
      .where(eq(claimsTable.id, c.id));
    expect((await firmPosted(c.id)).status).toBe(200);
    const m0 = (
      await db
        .select()
        .from(clientUpdateTasks)
        .where(eq(clientUpdateTasks.claimId, c.id))
    ).find((d: any) => d.status === 'open' && d.templateKey === 'M0')!;
    await happens(c.id);
    const due = (await ClientUpdatesService.getCase(c.id))!.nextClientUpdateDue;
    const r = await ClientUpdatesService.sendTask(
      m0.id,
      { id: w.ids.manager } as never,
      { promisedUpdateDate: due }
    );
    expect(r.sent).toBe(goes);
  });
});

describe('the full application', () => {
  const DATA = {
    dateOfBirth: '1990-03-12',
    nationality: 'IN',
    passportNumber: 'X0000000',
    placeOfBirth: 'Pune',
    currentAddressLine1: '1 Example Road',
    currentCity: 'Pune',
    currentPostalCode: '411001',
    currentCountry: 'IN',
    germanStreet: 'Musterstrasse 1',
    germanPostalCode: '10115',
    germanCity: 'Berlin',
    moveOutDate: '2023-01-31',
    vsnr: '65120390S512',
    sex: 'female',
    germanContributionMonths: 38,
  };
  async function full(data: object = DATA) {
    const c = await ready();
    await db.update(claimsTable).set(data).where(eq(claimsTable.id, c.id));
    await dateA1002(c.id, at(today));
    const r = await w.call('case_manager', 'PUT', path(c.id, 'enclosures'), {
      version: 3,
      documentIds: [],
      fullPackReason: 'The DRV asked for it',
    });
    expect(r.status).toBe(200);
    return c;
  }

  it('is built from the data of today, not from the first pack', async () => {
    const c = await full();
    const build = vi.spyOn(LawFirmService, 'buildPack');
    vi.mocked(s3.downloadFile).mockClear();
    const r = await release(c.id, 4);
    expect(r.body.error).toBeUndefined();
    expect(vi.mocked(s3.downloadFile).mock.calls.flat()).not.toContain(
      'packs/first.pdf'
    );
    expect(build.mock.calls[0][0]).toMatchObject({
      id: c.id,
      currentCity: 'Pune',
    });
    expect(build.mock.calls[0][2]).toMatchObject({ preview: true });
    const pack = (await build.mock.results[0].value)!;
    const pages = async (b: Uint8Array) =>
      (await PDFDocument.load(b)).getPageCount();
    const file = await RefilingsService.fileForFirm(
      w.firmId(),
      c.id,
      w.ids.firm
    );
    expect(await pages(file)).toBe((await pages(pack.bytes)) + 1);
    // The first pack on the claim is as it was.
    expect(
      (await w.one(claimsTable, eq(claimsTable.id, c.id))).submissionPackS3Key
    ).toBe('packs/first.pdf');
    build.mockRestore();
  });

  it('surviving spouse: the letter names both people, and no certificate may lack', async () => {
    await db
      .insert(opsSettings)
      .values({ key: 'survivor_packs', value: { enabled: true } });
    try {
      await setting({
        letterText: 'TEST {{client}} {{insuranceNumber}}',
      });
      const c = await full({
        ...DATA,
        claimType: 'surviving_spouse',
        lateSpouse: {
          firstName: 'Ravi',
          lastName: 'Muster',
          dateOfBirth: '1985-05-20',
          placeOfBirth: 'Mumbai',
          nationality: 'IN',
          gender: 'male',
          dateOfDeath: '2025-08-09',
          causeUnknown: true,
          deathFromAccident: false,
          svNummer: '65200585M512',
          germanStreet: 'Musterweg 2',
          germanPostalCode: '10115',
          germanCity: 'Berlin',
          moveOutDate: '2023-01-31',
        },
      });
      const wanted = /Sterbeurkunde|death certificate/;
      expect((await view(c.id)).refiling.problems.join()).toMatch(wanted);
      expect((await release(c.id, 4)).body.error).toMatch(wanted);
      const viewer = { id: w.ids.manager, role: 'manager' } as never;
      await expect(RefilingsService.file(c.id, viewer)).rejects.toThrow(wanted);

      const written = vi.spyOn(refilingLetter, 'buildRefilingPack');
      for (const role of [
        'death_certificate',
        'marriage_certificate',
        'deceased_passport',
      ])
        await addClaimFile(c.id, role);
      await RefilingsService.file(c.id, viewer);
      expect(written.mock.calls[0][0]).toMatch(
        /antragstellende hinterbliebene Person\) 65200585M512 \(versicherte Person: Ravi Muster, geboren am 20\.05\.1985, verstorben am 09\.08\.2025\)/
      );
      written.mockRestore();
    } finally {
      await db.delete(opsSettings).where(eq(opsSettings.key, 'survivor_packs'));
    }
  });

  it.each([
    ['an Australian', { nationality: 'AU' }],
    ['a number of Oldenburg-Bremen', { vsnr: '28120390S512' }],
  ])('%s: refused while it needs paper originals', async (_, data) => {
    const c = await full({ ...DATA, ...data });
    expect((await release(c.id, 4)).body.error).toMatch(/paper originals/);
    // The letter with enclosures needs none.
    await w.call('case_manager', 'PUT', path(c.id, 'enclosures'), {
      version: 4,
      documentIds: [c.documentId],
      fullPackReason: null,
    });
    expect((await release(c.id, 5)).status).toBe(200);
  });

  it('says what it needs, and waits for a new signature', async () => {
    const poor = await full({ ...DATA, placeOfBirth: null });
    expect((await release(poor.id, 4)).body.error).toMatch(/place of birth/);
    const c = await full();
    await db.insert(identityCorrections).values({
      claimId: c.id,
      person: 'applicant',
      changes: [{ field: 'lastName', before: 'Old', after: 'New' }],
      reason: 'Passport',
      stage: 'posted',
      affectedDocuments: ['a1002'],
      signedDocuments: [
        {
          key: 'a1002',
          settledAt: null,
          settledBy: null,
          evidenceDocumentId: null,
          note: null,
        },
      ],
    });
    expect((await release(c.id, 4)).body.error).toMatch(/sign again/);
  });
});
