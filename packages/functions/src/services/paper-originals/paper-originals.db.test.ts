/**
 * Two paper originals (launch handover v1.2 ch. 03, 04 and 11) through the
 * routes, against PostgreSQL. Storage and e-mail are fakes.
 */
import { readFileSync } from 'node:fs';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Hono } from 'hono';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import * as opsMail from '../email';
import * as send from '../payout-emails/send';
import { AuthService } from '../../utils/auth';
import {
  auditLogs,
  lawFirmMembers,
  documents,
  lawFirms,
  signatures,
  users,
} from '../../drizzle/schema/shared';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import {
  claimDocuments,
  claimsTable,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import { identityCorrections } from '../../drizzle/schema/identity-corrections';
import {
  paperOriginalEvents,
  paperOriginalGuides,
  paperOriginals,
} from '../../drizzle/schema/paper-originals';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { originalsReference } from '../../utils/paper-originals-rules';
import { ClientUpdatesService } from '../client-updates';
import { OpsSettingsService, clearOpsSettingsCache } from '../ops-settings';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import lawFirm from '../../routes/law-firm';
import {
  accountOriginals,
  adminOriginals,
  firmOriginals,
} from '../../routes/paper-originals';
import { signaturesMissing } from '../identity-correction-state';
import { SIGN_AGAIN_TASK } from '../identity-signature-task';
import * as signing from '../document-signing';
import { recordOrderSignature } from '../document-signing/store';
import { syncReleaseTask } from '../a1002-watch';
import { syncSignatureTask } from '../identity-signature-task';
import { originalsOf, packFits } from './state';
import { releaseByPerson } from '../firm-release';
import { ClaimReviewService } from '../claim-review';
import { LawFirmService } from '../law-firm';
import { LawFirmMonitorService } from '../law-firm-monitor';
import { passChecks } from '../../test/review-checks';
import correctionHolds from '../../routes/correction-holds-admin';
import identityRoutes from '../../routes/identity-corrections-admin';
import { ClientDetailsService } from '../client-details-admin';
import { DrvPackDataService } from '../drv-pack-data-admin';
import { CorrectionHoldsService } from '../correction-holds';
import { runPaperOriginalsDaily } from './daily';
import { openSignatureTasks } from './exits';
import { openRequestTasks, resetStalePacks } from './index';
import { openStuckMailTasks } from './receipt-mail';
import { sendDueReceiptMails } from './receipt-mail';

const tag = `po${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/law-firm/originals', firmOriginals);
app.route('/api/law-firm', lawFirm);
app.route('/api/admin/paper-originals', adminOriginals);
app.route('/api/account/originals', accountOriginals);
app.route('/api/admin/correction-holds', correctionHolds);
app.route('/api/admin/identity-corrections', identityRoutes);

const userIds: string[] = [];
const claimIds: string[] = [];
let firmId = '';
let client = { id: '', token: '' };
let other = { id: '', token: '' };
let manager = { id: '', token: '' };
let caseManager = { id: '', token: '' };
let caller = { id: '', token: '' };
let member = { id: '', token: '' };
let lettersOnly = { id: '', token: '' };
let pdf: Buffer;
let mails: send.RawMail[];
let mailWorks: boolean;

const today = todayBerlin();
const ADDRESS = ['Example Law Firm', 'Example Street 1', '00000 Example Town'];

async function makeUser(name: string, role: string) {
  const [u] = await db
    .insert(users)
    .values({
      email: `${tag}-${name}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(u.id);
  return {
    id: u.id,
    token: AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken,
  };
}

/** Goes to Oldenburg-Bremen; released to the firm unless told otherwise. */
async function makeClaim(
  extra: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: client.id,
      caseType: 'drv_refund',
      status: 'processing',
      firstName: 'Asha',
      lastName: 'Specimen',
      dateOfBirth: '1990-03-12',
      nationality: 'AU',
      passportNumber: 'X0000000',
      placeOfBirth: 'Perth',
      currentAddressLine1: '1 Example Road',
      currentCity: 'Perth',
      currentPostalCode: '6000',
      currentCountry: 'AU',
      germanStreet: 'Musterstraße 1',
      germanPostalCode: '10115',
      germanCity: 'Berlin',
      moveOutDate: '2023-01-31',
      vsnr: '28120390S512',
      sex: 'female',
      germanContributionMonths: 38,
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      lawFirmRef: `AZ-${claimIds.length}`,
      reviewStatus: 'approved',
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date(),
      submittedAt: new Date(),
      ...extra,
    })
    .returning();
  claimIds.push(claim.id);
  return claim.id;
}

async function call(as: string, method: string, path: string, body?: unknown) {
  const form = body instanceof FormData;
  const res = await app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${as}`,
      ...(form ? {} : { 'Content-Type': 'application/json' }),
    },
    body: form ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (res.headers.get('content-type') ?? '').includes('json');
  return { status: res.status, body: (json ? await res.json() : null) as any };
}
const firm = (id: string, path: string, body: object, as = member.token) =>
  call(as, 'POST', `/api/law-firm/originals/claims/${id}/${path}`, body);
const receipt = (
  id: string,
  receivedOn = today,
  as = member.token,
  papers = ['poa', 'payment']
) => firm(id, 'receipt', { papers, receivedOn }, as);
const got = (id: string, ...papers: string[]) =>
  receipt(id, today, member.token, papers);
const byReference = (
  reference: string,
  papers: string[] = ['poa', 'payment'],
  receivedOn = today,
  as = member.token
) =>
  call(as, 'POST', '/api/law-firm/originals/by-reference', {
    reference,
    papers,
    receivedOn,
  });
const detail = async (id: string) =>
  (await call(member.token, 'GET', `/api/law-firm/claims/${id}`)).body.claim;
const download = (id: string) =>
  call(member.token, 'GET', `/api/law-firm/claims/${id}/package`);
const post = (id: string) =>
  call(member.token, 'POST', `/api/law-firm/claims/${id}/events`, {
    event: 'submitted',
    date: today,
  });
const admin = (id: string, path = '', body?: object, as = caseManager.token) =>
  call(
    as,
    body ? 'POST' : 'GET',
    `/api/admin/paper-originals/claims/${id}${path}`,
    body
  );
const account = (id: string, path = '', as = client.token) =>
  call(as, 'GET', `/api/account/originals/${id}${path}`);
const rowOf = async (id: string) =>
  (
    await db.select().from(paperOriginals).where(eq(paperOriginals.claimId, id))
  )[0];
const tasksOf = (id: string) =>
  db.select().from(staffTasks).where(eq(staffTasks.claimId, id));

const set = (value: object) =>
  OpsSettingsService.set('paper_originals', value, { id: manager.id });
const uploadGuide = (as = manager.token, approval = 'Approved by the team') => {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(pdf)], 'Guide.pdf'));
  form.set('approval', approval);
  return call(as, 'POST', '/api/admin/paper-originals/guide', form);
};
async function switchOn(extra: object = {}) {
  await set({ firmAddress: ADDRESS, startsOn: today, ...extra });
  expect((await uploadGuide()).status).toBe(200);
}
/** The flow began ten days ago: orders of the last days count. */
async function startedEarlier() {
  await db
    .update(opsSettings)
    .set({ value: { firmAddress: ADDRESS, startsOn: addDaysIso(today, -10) } })
    .where(eq(opsSettings.key, 'paper_originals'));
  clearOpsSettingsCache();
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const older = () => ({
  submittedAt: daysAgo(5),
  lawFirmReleasedAt: daysAgo(3),
});
const change = (id: string, set: Partial<typeof claimsTable.$inferInsert>) =>
  db.update(claimsTable).set(set).where(eq(claimsTable.id, id));
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const corrected = (id: string, before: string, after: string) =>
  db.insert(identityCorrections).values({
    claimId: id,
    person: 'applicant',
    changes: [{ field: 'lastName', before, after }],
    reason: 'test',
    stage: 'with_firm',
    affectedDocuments: [],
    signedDocuments: [],
  });

/** AU, but another office: staff decide either way. */
const toCheck = {
  nationality: 'AU',
  currentCountry: 'IN',
  vsnr: '65120390S512',
};
/** "Not needed" for Oldenburg-Bremen, from when staff could record it. */
async function recordedBefore(id: string) {
  const claim = await claimOf(id);
  const { facts } = (await originalsOf([claim])).get(id)!;
  const row = {
    needed: false,
    source: 'staff' as const,
    reason: 'Office asked',
    decidedBy: manager.id,
    decidedAt: new Date(),
    decidedFor: facts,
  };
  await db
    .insert(paperOriginals)
    .values({ claimId: id, ...row })
    .onConflictDoUpdate({ target: paperOriginals.claimId, set: row });
  await db
    .update(staffTasks)
    .set({ status: 'done' })
    .where(
      and(eq(staffTasks.claimId, id), like(staffTasks.title, 'Decide whether%'))
    );
  await syncSignatureTask(db, id, manager.id);
  if (!packFits(claim, false))
    await LawFirmService.resetSubmissionPack(id, manager.id, 'Not needed');
}

async function switchOff() {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'paper_originals'));
  await db.delete(paperOriginalGuides);
  clearOpsSettingsCache();
}

beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 300]).drawText('Specimen');
  pdf = Buffer.from(await doc.save());
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, active: true })
    .returning();
  firmId = f.id;
  client = await makeUser('client', 'user');
  other = await makeUser('other', 'user');
  manager = await makeUser('manager', 'admin');
  caseManager = await makeUser('case', 'admin');
  caller = await makeUser('caller', 'admin');
  member = await makeUser('firm', 'law_firm');
  lettersOnly = await makeUser('letters', 'law_firm');
  await db.insert(staffRoles).values([
    { userId: caseManager.id, role: 'case_manager' },
    { userId: caller.id, role: 'caller' },
  ]);
  await db.insert(lawFirmMembers).values([
    { lawFirmId: firmId, userId: member.id },
    { lawFirmId: firmId, userId: lettersOnly.id, rightFiling: false },
  ]);
});

beforeEach(async () => {
  mails = [];
  mailWorks = true;
  vi.spyOn(opsMail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(true);
  vi.spyOn(ClientUpdatesService, 'onSubmitted').mockResolvedValue(
    undefined as never
  );
  vi.spyOn(send, 'sendRawPayoutEmail').mockImplementation(async (m) => {
    if (mailWorks) mails.push(m);
    return mailWorks;
  });
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined);
  vi.spyOn(s3, 'deleteFile').mockResolvedValue(undefined);
  vi.spyOn(s3, 'downloadFile').mockImplementation(async () => pdf);
  vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://example.com/x');
  await switchOff();
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await switchOff();
  await db
    .delete(staffTasks)
    .where(like(staffTasks.dedupeKey, 'paper_originals_early:%'));
  await db
    .delete(paperOriginalEvents)
    .where(eq(paperOriginalEvents.lawFirmId, firmId));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('switched off', () => {
  it('nothing changes for a claim that would need originals', async () => {
    const id = await makeClaim();
    expect((await detail(id)).originals).toBeNull();
    expect((await account(id)).body.originals).toBeNull();
    expect((await account(id, '/forms')).status).toBe(409);
    expect((await admin(id, '/ask', {})).status).toBe(409);
    expect(
      (await admin(id, '/decision', { needed: true, reason: 'x' })).status
    ).toBe(409);
    expect(await openRequestTasks()).toBe(0);
    expect((await download(id)).status).toBe(200);
    expect((await post(id)).status).toBe(200);
    expect(await rowOf(id)).toBeUndefined();
  });

  it.each([
    ['the address', { firmAddress: [], startsOn: today }, true],
    ['the guide', { firmAddress: ADDRESS, startsOn: today }, false],
    ['the start day', { firmAddress: ADDRESS, startsOn: null }, true],
    [
      'a start day that has come',
      { firmAddress: ADDRESS, startsOn: addDaysIso(today, 1) },
      true,
    ],
  ])('stays off without %s', async (_what, value, guide) => {
    await set(value);
    if (guide) await uploadGuide();
    const id = await makeClaim();
    expect((await detail(id)).originals).toBeNull();
    expect((await account(id)).body.originals).toBeNull();
  });

  it('an order from before the start day is not held back', async () => {
    await switchOn();
    const id = await makeClaim({
      submittedAt: new Date(Date.now() - 2 * 86_400_000),
    });
    expect((await detail(id)).originals).toBeNull();
    await download(id);
    expect((await post(id)).status).toBe(200);
  });

  it('a pack downloaded before the flow was on stays postable', async () => {
    const id = await makeClaim();
    await download(id);
    await switchOn();
    expect((await detail(id)).originals).toBeNull();
    expect((await post(id)).status).toBe(200);
  });

  it('refuses a start day in the past, keeps one that stands', async () => {
    const past = addDaysIso(today, -1);
    await expect(set({ receiptMailFrom: past })).rejects.toThrow(/past/);
    await expect(set({ startsOn: past })).rejects.toThrow(/past/);
  });
});

describe('at the law firm', () => {
  beforeEach(() => switchOn());

  it('downloads, but posts only once both originals are here', async () => {
    await startedEarlier();
    const id = await makeClaim(older());
    expect((await detail(id)).originals).toMatchObject({
      state: 'awaited',
      receivedOn: null,
    });
    expect((await download(id)).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ needed: true, source: 'rule' });
    const refused = await post(id);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/paper originals/);

    const yesterday = addDaysIso(today, -1);
    expect((await receipt(id, yesterday)).status).toBe(200);
    expect((await detail(id)).originals).toMatchObject({
      state: 'received',
      receivedOn: yesterday,
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({
      completedOn: yesterday,
      completedBy: member.id,
    });
    expect(todayBerlin(row.completedAt!)).toBe(today);
    expect((await post(id)).status).toBe(200);
    // Not after the posting.
    expect((await receipt(id)).status).toBe(409);
  });

  it('keeps the block of a downloaded pack when the settings are emptied', async () => {
    const id = await makeClaim();
    await download(id);
    await set({ firmAddress: [] });
    expect((await post(id)).status).toBe(400);
    expect((await account(id)).body.originals).toBeNull();
  });

  it('a partial envelope is no receipt; only the missing paper is asked for', async () => {
    await set({
      firmAddress: ADDRESS,
      startsOn: today,
      receiptMailFrom: today,
    });
    const id = await makeClaim();
    await download(id);
    const bad = await firm(id, 'problem', {
      papers: ['payment'],
      receivedOn: today,
      note: 'Signature missing',
    });
    expect(bad.status).toBe(200);
    expect((await detail(id)).originals.state).toBe('incomplete');
    expect((await post(id)).status).toBe(400);
    expect((await rowOf(id)).completedAt).toBeNull();
    expect(mails).toHaveLength(0);
    const [task] = await tasksOf(id);
    expect(task).toMatchObject({ priority: 'urgent', status: 'open' });
    expect(task.detail).toContain('payment declaration');
    expect(task.detail).not.toContain('power of attorney,');
    expect((await rowOf(id)).poaState).toBe('awaited');
    expect((await got(id, 'poa')).status).toBe(200);
    // Staff look at it first.
    expect((await account(id)).body.originals).toBeNull();

    const asked = await admin(id, '/ask', {});
    expect(asked.body.sent).toBe(true);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe(`${tag}-client@example.com`);
    expect(mails[0].replyTo).toBe('refund@germanypensionrefund.com');
    expect(mails[0].text).toContain('Payment declaration');
    expect(mails[0].text).not.toContain('Power of attorney');
    expect(mails[0].text).toContain(ADDRESS[1]);
    expect(mails[0].attachments).toHaveLength(1);
    expect((await account(id)).body.originals).toMatchObject({
      papers: ['payment'],
      address: ADDRESS,
      reference: originalsReference(id),
    });

    // The replacement completes it: the first receipt of both.
    expect((await got(id, 'payment')).status).toBe(200);
    expect(mails).toHaveLength(2);
    expect((await post(id)).status).toBe(200);
  });

  it('checks the day, the right and the firm', async () => {
    const id = await makeClaim();
    expect((await receipt(id, addDaysIso(today, 1))).status).toBe(400);
    expect((await receipt(id, 'soon')).status).toBe(400);
    expect((await receipt(id, today, lettersOnly.token)).status).toBe(403);
    expect((await receipt(id, today, client.token)).status).toBe(403);
    const hidden = await makeClaim({ lawFirmReleasedAt: null });
    expect((await receipt(hidden)).status).toBe(404);
    expect(await rowOf(hidden)).toBeUndefined();
  });

  it('two receipts at the same moment are one', async () => {
    const id = await makeClaim();
    await Promise.all([receipt(id), receipt(id)]);
    const events = await db
      .select()
      .from(paperOriginalEvents)
      .where(eq(paperOriginalEvents.claimId, id));
    expect(events.map((e) => e.event)).toEqual(['received']);
  });

  it('a corrected name makes the originals out of date', async () => {
    await startedEarlier();
    const id = await makeClaim(older());
    await receipt(id, addDaysIso(today, -1));
    await change(id, { lastName: 'Example' });
    await corrected(id, 'Specimen', 'Example');
    expect((await detail(id)).originals.state).toBe('awaited');
    expect((await receipt(id, addDaysIso(today, -1))).status).toBe(400);
  });

  it('keeps an early envelope by reference and tells nothing about the case', async () => {
    const early = await makeClaim({ lawFirmReleasedAt: null });
    const send = byReference;
    const known = await send(originalsReference(early).toLowerCase());
    const unknown = await send('FFFFFFFF');
    expect(known).toEqual(unknown);
    expect(known.body).toEqual({ success: true });
    expect((await rowOf(early)).completedOn).toBe(today);
    const lost = await db
      .select()
      .from(staffTasks)
      .where(like(staffTasks.dedupeKey, 'paper_originals_early:%'));
    expect(lost).toHaveLength(1);
    expect(lost[0].claimId).toBeNull();
  });
});

describe('staff', () => {
  beforeEach(() => switchOn());

  it('decides after checking the office; the pack is built again', async () => {
    const id = await makeClaim({ nationality: 'IN', currentCountry: 'IN' });
    const before = (await admin(id)).body.originals;
    await download(id);
    const on = await admin(id, '/decision', {
      needed: !before.needed,
      reason: 'Letter of the office',
    });
    expect(on.body.originals.needed).toBe(!before.needed);
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, id));
    expect(claim.submissionPackS3Key).toBeNull();
    expect(
      (await admin(id, '/decision', { needed: false, reason: ' ' })).status
    ).toBe(400);
    expect((await admin(id, '', undefined, caller.token)).status).toBe(403);
  });

  it('opens one task per claim to ask the client, and mails nobody', async () => {
    const id = await makeClaim();
    await openRequestTasks();
    await openRequestTasks();
    expect(await tasksOf(id)).toHaveLength(1);
    expect(mails).toHaveLength(0);
  });

  it('only a manager handles the guide, and says who approved it', async () => {
    expect((await uploadGuide(caseManager.token)).status).toBe(403);
    expect((await uploadGuide(manager.token, ' ')).status).toBe(400);
    const off = await call(
      manager.token,
      'DELETE',
      '/api/admin/paper-originals/guide'
    );
    expect(off.body.flow).toEqual({ active: false, missing: ['guide'] });
  });
});

describe('the client', () => {
  it('sees the papers, the address and the files of their own claim', async () => {
    await switchOn();
    const id = await makeClaim();
    expect((await account(id)).body.originals).toMatchObject({
      papers: ['poa', 'payment'],
      formsReady: true,
    });
    expect((await account(id, '/forms')).status).toBe(200);
    expect((await account(id, '/guide')).status).toBe(200);
    for (const path of ['', '/forms', '/guide'])
      expect((await account(id, path, other.token)).status).toBe(404);
  });
});

describe('postal receipt e-mail', () => {
  it('is off without a date and never sent for a receipt from before it', async () => {
    await switchOn();
    const id = await makeClaim();
    await receipt(id);
    expect(mails).toHaveLength(0);
    await db
      .update(paperOriginals)
      .set({ completedAt: new Date(Date.now() - 3 * 86_400_000) })
      .where(eq(paperOriginals.claimId, id));
    await set({
      firmAddress: ADDRESS,
      startsOn: today,
      receiptMailFrom: today,
    });
    await sendDueReceiptMails();
    expect((await rowOf(id)).receiptMailStatus).toBeNull();
  });

  it('goes out once, in the approved words, and is tried again after a failure', async () => {
    await switchOn({ receiptMailFrom: today });
    const id = await makeClaim();
    mailWorks = false;
    expect((await receipt(id)).status).toBe(200);
    expect((await rowOf(id)).receiptMailStatus).toBe('failed');
    mailWorks = true;
    await sendDueReceiptMails();
    await sendDueReceiptMails();
    const mine = mails.filter((m) => m.to === `${tag}-client@example.com`);
    expect(mine.map((m) => m.replyTo)).toEqual(
      mine.map(() => 'refund@germanypensionrefund.com')
    );
    expect(mine).toHaveLength(1);
    expect(mine[0].subject).toBe('We’ve received your original documents');
    expect(mine[0].text).toContain(
      'We’ve received your original power of attorney and payment declaration by post. We’ll let you know when your claim has been sent to the German pension office.'
    );
    expect(await rowOf(id)).toMatchObject({
      receiptMailStatus: 'sent',
      receiptMailAttempts: 2,
    });
    // A second receipt after a problem sends no second one.
    await firm(id, 'problem', { papers: ['poa'], receivedOn: today });
    await got(id, 'poa');
    await sendDueReceiptMails();
    expect(
      mails.filter((m) => m.to === `${tag}-client@example.com`)
    ).toHaveLength(1);
  });

  it('goes out once more after a new request, not after a mere replacement', async () => {
    await switchOn({ receiptMailFrom: today });
    const id = await makeClaim();
    const receipts = () =>
      mails.filter((m) => m.subject.startsWith('We’ve received')).length;
    const broken = () =>
      firm(id, 'problem', { papers: ['poa'], receivedOn: today });
    await receipt(id);
    expect(receipts()).toBe(1);
    const first = await rowOf(id);
    await broken();
    // The request did not go out: nothing was asked for.
    mailWorks = false;
    expect((await admin(id, '/ask', {})).body.sent).toBe(false);
    mailWorks = true;
    await got(id, 'poa');
    await sendDueReceiptMails();
    expect(receipts()).toBe(1);

    await broken();
    expect((await admin(id, '/ask', {})).body.sent).toBe(true);
    await sendDueReceiptMails();
    expect(receipts()).toBe(1);
    await got(id, 'poa');
    await got(id, 'poa');
    await sendDueReceiptMails();
    expect(receipts()).toBe(2);
    // The first receipt of both keeps its date.
    expect(await rowOf(id)).toMatchObject({
      receiptMailStatus: 'sent',
      receiptMailAttempts: 1,
      completedAt: first.completedAt,
    });
  });

  it('a request from after the start date counts, the receipt before it does not', async () => {
    await switchOn();
    const id = await makeClaim();
    await receipt(id);
    await set({
      firmAddress: ADDRESS,
      startsOn: today,
      receiptMailFrom: today,
    });
    await db
      .update(paperOriginals)
      .set({ completedAt: daysAgo(3) })
      .where(eq(paperOriginals.claimId, id));
    await firm(id, 'problem', { papers: ['payment'], receivedOn: today });
    await admin(id, '/ask', {});
    mails = [];
    mailWorks = false;
    await got(id, 'payment');
    expect((await rowOf(id)).receiptMailStatus).toBe('failed');
    // Also by the daily run.
    mailWorks = true;
    await sendDueReceiptMails();
    expect(mails).toHaveLength(1);
  });

  it('waits while a contract withdrawal is undecided', async () => {
    await switchOn({ receiptMailFrom: today });
    const id = await makeClaim();
    mailWorks = false;
    await receipt(id);
    mailWorks = true;
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: (await claimOf(id)).userId!,
      policyVersion: 'test',
      declarationText: 'I withdraw from the contract.',
      applicationAlreadySubmitted: false,
    });
    await sendDueReceiptMails();
    expect(mails).toHaveLength(0);
    expect((await rowOf(id)).receiptMailAttempts).toBe(1);
    await db
      .update(contractWithdrawals)
      .set({ notEffectiveAt: new Date() })
      .where(eq(contractWithdrawals.claimId, id));
    await sendDueReceiptMails();
    expect(mails).toHaveLength(1);
  });

  it('a retry waits while a problem is open, then goes out once', async () => {
    await switchOn({ receiptMailFrom: today });
    const id = await makeClaim();
    mailWorks = false;
    await receipt(id);
    expect((await rowOf(id)).receiptMailStatus).toBe('failed');
    await firm(id, 'problem', { papers: ['poa'], receivedOn: today });
    mailWorks = true;
    await sendDueReceiptMails();
    expect(mails).toHaveLength(0);
    expect((await rowOf(id)).receiptMailAttempts).toBe(1);
    await got(id, 'poa');
    await sendDueReceiptMails();
    expect(mails).toHaveLength(1);
  });
});

/** The cases of the independent review. */
describe('each paper on its own', () => {
  beforeEach(() => switchOn());
  const problem = (id: string, ...papers: string[]) =>
    firm(id, 'problem', { papers, receivedOn: today });
  const states = async (id: string) => (await admin(id)).body.originals.papers;

  it('a second report leaves the first paper as it was', async () => {
    const id = await makeClaim();
    await download(id);
    await problem(id, 'poa');
    await problem(id, 'payment');
    expect(await states(id)).toEqual({ poa: 'problem', payment: 'problem' });
    await got(id, 'payment');
    expect(await states(id)).toEqual({ poa: 'problem', payment: 'received' });
    expect((await post(id)).status).toBe(400);
    await got(id, 'poa');
    expect((await post(id)).status).toBe(200);
  });

  it('a paper asked for again does not arrive with a report about the other', async () => {
    const id = await makeClaim();
    await problem(id, 'poa');
    expect((await admin(id, '/ask', {})).body.sent).toBe(true);
    await problem(id, 'payment');
    expect(await states(id)).toEqual({ poa: 'awaited', payment: 'problem' });
    expect((await rowOf(id)).poaReceivedOn).toBeNull();
  });

  it('a receipt has to name its papers', async () => {
    const id = await makeClaim();
    expect((await firm(id, 'receipt', { receivedOn: today })).status).toBe(400);
    await got(id, 'poa');
    expect((await detail(id)).originals).toMatchObject({
      state: 'incomplete',
      papers: {
        poa: { state: 'received', receivedOn: today },
        payment: { state: 'awaited', receivedOn: null },
      },
    });
    expect((await rowOf(id)).completedAt).toBeNull();
  });

  it('a reference on an envelope counts for the papers named only', async () => {
    const id = await makeClaim();
    await problem(id, 'poa');
    await byReference(originalsReference(id), ['payment']);
    expect(await states(id)).toEqual({ poa: 'problem', payment: 'received' });
    // Named itself, it is the replacement.
    await byReference(originalsReference(id), ['poa']);
    expect(await states(id)).toEqual({ poa: 'received', payment: 'received' });
  });
});

const replacePack = (id: string) =>
  LawFirmService.resetSubmissionPack(id, manager.id, 'Details changed');
/** The firm had the pack, so the case is held: answered and given back. */
async function givenBack(id: string) {
  const staff = { id: manager.id, role: 'manager' } as never;
  const holdId = (await CorrectionHoldsService.state(id, staff)).open!.id;
  await CorrectionHoldsService.answer(
    id,
    { holdId, answer: 'not_posted', copiesSetAside: true, note: 'By phone' },
    staff
  );
  await passChecks(id, manager.id);
  await ClaimReviewService.approve(id, manager.id);
  await CorrectionHoldsService.resume(id, { holdId }, staff);
}

describe('a decision is for its office and details', () => {
  beforeEach(() => switchOn());
  const decide = (id: string, needed: boolean) =>
    admin(id, '/decision', { needed, reason: 'Office asked' });

  it('"not needed" ends when the office becomes Oldenburg-Bremen', async () => {
    // Number of an office in the north, client in India.
    const id = await makeClaim({
      nationality: 'IN',
      currentCountry: 'IN',
      vsnr: '65120390S512',
    });
    await decide(id, false);
    await download(id);
    expect((await admin(id)).body.originals).toMatchObject({ needed: false });
    await change(id, {
      nationality: 'AU',
      currentCountry: 'AU',
      vsnr: '28120390S512',
    });
    const now = (await admin(id)).body.originals;
    expect(now.need).toBe('required');
    expect(now.needed).toBe(true);
    expect(now.decision.lapsed).toEqual(
      expect.arrayContaining(['pension office', 'nationality'])
    );
    // The pack with the online signature can no longer go out.
    expect((await post(id)).status).toBe(400);
    await replacePack(id);
    await givenBack(id);
    await download(id);
    expect((await claimOf(id)).submissionPackManifest).toMatchObject({
      paperOriginals: true,
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({ needed: true, source: 'rule' });
    expect(row.reason).toContain('nationality');
    // Staff are asked to look again.
    expect((await post(id)).status).toBe(400);
    await receipt(id);
    expect((await post(id)).status).toBe(200);
  });

  it('staff get a task when their decision lapsed', async () => {
    const id = await makeClaim();
    await recordedBefore(id);
    await openRequestTasks();
    expect(await tasksOf(id)).toHaveLength(0);
    await change(id, { nationality: 'NZ' });
    await openRequestTasks();
    const titles = (await tasksOf(id)).map((t) => t.title);
    expect(titles).toContain(
      'Decide whether the client has to post paper originals'
    );
  });

  it('"needed" by staff stays when a detail or the office changes', async () => {
    const id = await makeClaim({
      nationality: 'IN',
      currentCountry: 'IN',
      vsnr: '65120390S512',
    });
    await decide(id, true);
    await download(id);
    expect((await post(id)).status).toBe(400);
    const office = (await admin(id)).body.originals.office;
    await change(id, { currentCountry: 'LK' });
    let now = (await admin(id)).body.originals;
    if (now.office === office) expect(now.decision.lapsed).toEqual([]);
    expect(now.needed).toBe(true);
    await replacePack(id);
    await givenBack(id);
    expect((await download(id)).status).toBe(200);
    expect((await claimOf(id)).submissionPackManifest).toMatchObject({
      paperOriginals: true,
    });
    expect((await post(id)).status).toBe(400);
    // Another office: staff look again, until then the originals are needed.
    await db
      .update(paperOriginals)
      .set({
        decidedFor: {
          ...(await rowOf(id)).decidedFor!,
          carrier: 'OLB',
        },
      })
      .where(eq(paperOriginals.claimId, id));
    now = (await admin(id)).body.originals;
    expect(now.decision.lapsed).toEqual(['pension office']);
    expect(now.needed).toBe(true);
    expect((await post(id)).status).toBe(400);
    const open = async () =>
      (await tasksOf(id)).filter(
        (t) => t.status === 'open' && /^Decide whether/.test(t.title)
      );
    // Opened by the refused posting; the daily run adds none.
    expect(await open()).toHaveLength(1);
    expect((await open())[0].detail).toContain('stay needed');
    await openRequestTasks();
    expect(await open()).toHaveLength(1);
    // Also while the flow is off.
    await switchOff();
    expect((await post(id)).status).toBe(400);
    await decide(id, false);
    expect(await open()).toHaveLength(0);
    await givenBack(id);
    expect((await download(id)).status).toBe(200);
    expect((await post(id)).status).toBe(200);
  });

  const elsewhere = {
    nationality: 'IN',
    currentCountry: 'IN',
    vsnr: '65120390S512',
  };
  const checks = async (id: string) =>
    (await tasksOf(id)).filter((t) => /^Decide whether/.test(t.title));

  it('an older order with a lapsed "not needed" needs them at Oldenburg-Bremen', async () => {
    const old = { ...older(), ...elsewhere };
    const id = await makeClaim(old);
    const untouched = await makeClaim(old);
    await decide(id, false);
    for (const c of [id, untouched])
      await change(c, {
        nationality: 'AU',
        currentCountry: 'AU',
        vsnr: '28120390S512',
      });
    expect((await admin(id)).body.originals).toMatchObject({
      need: 'required',
      needed: true,
    });
    expect((await download(id)).status).toBe(200);
    expect((await claimOf(id)).submissionPackManifest).toMatchObject({
      paperOriginals: true,
    });
    expect((await post(id)).status).toBe(400);
    expect(await checks(id)).toHaveLength(1);
    await receipt(id);
    expect((await post(id)).status).toBe(200);
    // Nobody ever decided about it: it goes on as before the flow.
    await download(untouched);
    expect((await post(untouched)).status).toBe(200);
  });

  it.each(['the case page', 'the download', 'the posting'])(
    'a lapse the rule answers with "not needed" opens its task at %s',
    async (where) => {
      const id = await makeClaim(elsewhere);
      await decide(id, false);
      if (where === 'the posting') await download(id);
      await change(id, { currentCountry: 'AU' });
      expect((await admin(id)).body.originals).toMatchObject({
        need: 'check',
        needed: false,
      });
      if (where === 'the case page') await detail(id);
      if (where === 'the download')
        expect((await download(id)).status).toBe(200);
      // The country changed: the pack the firm has is out of date.
      if (where === 'the posting') expect((await post(id)).status).toBe(400);
      expect(await checks(id)).toHaveLength(1);
      await openRequestTasks();
      expect(await checks(id)).toHaveLength(1);
    }
  );

  it.each([
    [
      'the client details',
      (id: string) =>
        ClientDetailsService.update(id, manager.id, { currentCountry: 'AU' }),
    ],
    [
      'the pack data',
      (id: string) =>
        DrvPackDataService.update(id, manager.id, { vsnr: '28120390S512' }),
    ],
  ])('a change of %s opens the task at once', async (_t, edit) => {
    const id = await makeClaim(elsewhere);
    await decide(id, false);
    await edit(id);
    expect(await checks(id)).toHaveLength(1);
    // Without a decision nothing is opened.
    const other = await makeClaim(elsewhere);
    await edit(other);
    expect(await checks(other)).toHaveLength(0);
  });

  it('every lapse opens a task: back and forth, and when the rule takes over', async () => {
    const id = await makeClaim();
    const open = async () =>
      (await tasksOf(id)).filter(
        (t) => t.status === 'open' && /^Decide whether/.test(t.title)
      );
    await recordedBefore(id);
    for (const nationality of ['NZ', 'AU', 'NZ']) {
      await change(id, { nationality });
      await openRequestTasks();
      expect(await open(), nationality).toHaveLength(1);
      await recordedBefore(id);
      expect(await open(), nationality).toHaveLength(0);
    }
    // The next download writes the rule's answer over the decision.
    await change(id, { nationality: 'AU' });
    expect((await admin(id)).body.originals.need).toBe('required');
    expect((await download(id)).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ source: 'rule', needed: true });
    expect(await open()).toHaveLength(1);
    await openRequestTasks();
    expect(await open()).toHaveLength(1);
  });

  it('a copied link does not open a pack that is out of date', async () => {
    const id = await makeClaim();
    await decide(id, false);
    await download(id);
    const key = (await claimOf(id)).submissionPackS3Key!;
    const opens = () => LawFirmService.fileStillOpen(firmId, id, key);
    expect(await opens()).toBe(true);
    await change(id, { nationality: 'NZ' });
    expect((await admin(id)).body.originals.needed).toBe(true);
    expect(await opens()).toBe(false);
    await replacePack(id);
    await download(id);
    expect((await claimOf(id)).submissionPackS3Key).not.toBe(key);
    expect(await opens()).toBe(false);
  });

  it('"needed" by the rule ends when the office changes away', async () => {
    const id = await makeClaim();
    await download(id);
    expect((await post(id)).status).toBe(400);
    await change(id, {
      nationality: 'IN',
      currentCountry: 'IN',
      vsnr: '65120390S512',
    });
    const s = (await admin(id)).body.originals;
    expect(s.need).not.toBe('required');
    expect(s.needed).toBe(false);
    expect((await detail(id)).originals).toBeNull();
    // Not with the crossed-out pack: staff replace it, not the daily run.
    expect((await post(id)).status).toBe(400);
    expect((await download(id)).status).toBe(400);
    await resetStalePacks();
    expect((await claimOf(id)).submissionPackS3Key).not.toBeNull();
    expect(
      (await tasksOf(id)).filter((t) => /^Replace the pack/.test(t.title))
    ).toHaveLength(1);
    // Nor when staff recorded that it was posted: it is the posted one.
    const day = (d: string | null) =>
      db.execute(
        sql`update claims.claims set submission_date = ${d} where id = ${id}`
      );
    await day('2026-06-15');
    await resetStalePacks();
    expect((await claimOf(id)).submissionPackS3Key).not.toBeNull();
    await day(null);
    await replacePack(id);
    await givenBack(id);
    expect((await download(id)).status).toBe(200);
    expect((await claimOf(id)).submissionPackManifest).not.toHaveProperty(
      'paperOriginals'
    );
    expect((await post(id)).status).toBe(200);
  });

  it.each([
    ['not needed', false],
    ['needed', true],
  ])('"%s" saved while a pack is built is not lost', async (_t, needed) => {
    const id = await makeClaim(toCheck);
    await decide(id, !needed);
    const real = LawFirmService.buildPack.bind(LawFirmService);
    vi.spyOn(LawFirmService, 'buildPack').mockImplementationOnce(
      async (...args) => {
        const built = await real(...args);
        expect((await decide(id, needed)).status).toBe(200);
        return built;
      }
    );
    expect((await download(id)).status).not.toBe(200);
    expect((await claimOf(id)).submissionPackS3Key).toBeNull();
    expect((await rowOf(id)).needed).toBe(needed);
    expect((await download(id)).status).toBe(200);
    expect((await post(id)).status).toBe(needed ? 400 : 200);
  });

  it('a reset that failed is made up for', async () => {
    const id = await makeClaim(toCheck);
    await decide(id, true);
    await download(id);
    vi.spyOn(LawFirmService, 'resetSubmissionPack').mockRejectedValueOnce(
      new Error('down')
    );
    expect((await decide(id, false)).status).toBe(500);
    expect((await post(id)).status).toBe(400);
    expect((await decide(id, false)).status).toBe(200);
    expect((await claimOf(id)).submissionPackS3Key).toBeNull();
  });

  it('a case to check gets one task, closed by the decision', async () => {
    const id = await makeClaim({
      currentCountry: 'IN',
      vsnr: '65120390S512',
    });
    expect((await admin(id)).body.originals.need).toBe('check');
    await openRequestTasks();
    await openRequestTasks();
    const [task, ...more] = await tasksOf(id);
    expect(more).toHaveLength(0);
    expect(task.title).toMatch(/^Decide whether/);
    await decide(id, false);
    expect((await tasksOf(id))[0].status).toBe('done');
    await openRequestTasks();
    expect(await tasksOf(id)).toHaveLength(1);
  });
});

describe('after a correction', () => {
  beforeEach(() => switchOn());
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  async function signed(extra: Partial<typeof claimsTable.$inferInsert> = {}) {
    const [sig] = await db
      .insert(signatures)
      .values({ userId: client.id, signatureData: PNG })
      .returning();
    const id = await makeClaim({ signatureId: sig.id, ...extra });
    const [doc] = await db
      .insert(documents)
      .values({
        userId: client.id,
        fileName: 'passport.pdf',
        fileType: 'application/pdf',
        fileSize: 100,
        s3Key: `test/${id}/passport.pdf`,
        documentType: 'passport',
      })
      .returning();
    await db.insert(claimDocuments).values({
      claimId: id,
      documentId: doc.id,
      documentRole: 'passport',
    });
    return { id, evidence: doc.id };
  }
  const rename = async (c: { id: string; evidence: string }) => {
    const res = await call(
      manager.token,
      'POST',
      `/api/admin/identity-corrections/claims/${c.id}`,
      {
        reason: 'As in the passport',
        evidenceDocumentId: c.evidence,
        person: 'applicant',
        values: { lastName: 'Example' },
        shown: { lastName: 'Specimen' },
      }
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const approve = async (id: string) => {
    await passChecks(id, manager.id);
    return ClaimReviewService.approve(id, manager.id);
  };
  const signatureTasks = async (id: string) =>
    (await tasksOf(id)).filter((t) => t.title === SIGN_AGAIN_TASK);

  it('no scan is asked for the two papers; the release goes on', async () => {
    const c = await signed({ lawFirmReleasedAt: null });
    await rename(c);
    expect(await signaturesMissing(c.id)).toBe(false);
    expect(await signatureTasks(c.id)).toHaveLength(0);
    expect(await approve(c.id)).not.toMatchObject({
      block: 'signatures_missing',
    });
    expect(await releaseByPerson(c.id, manager.id)).toMatchObject({
      released: true,
    });
    // The posting still waits for the originals.
    await download(c.id);
    expect((await post(c.id)).status).toBe(400);
  });

  it('Oldenburg-Bremen: no first release with online signatures, whatever the settings', async () => {
    const release = (id: string) => releaseByPerson(id, manager.id);
    const blocked = { released: false, block: 'originals_missing' };
    const c = await signed({
      lawFirmReleasedAt: null,
      reviewStatus: 'pending',
      submittedAt: daysAgo(5),
    });
    await approve(c.id);
    // Flow off.
    await switchOff();
    const off = await release(c.id);
    expect(off).toMatchObject(blocked);
    expect(off.message).toMatch(/Oldenburg-Bremen only accepts/);
    expect(mails).toHaveLength(0);
    expect((await claimOf(c.id)).lawFirmReleasedAt).toBeNull();
    await db.transaction((tx: any) => syncReleaseTask(tx, c.id));
    const [task] = (await tasksOf(c.id)).filter(
      (t) => t.type === 'firm_release'
    );
    expect(task.detail).toMatch(/^Not yet: DRV Oldenburg-Bremen/);
    // Flow on, but the order is older than its start day.
    await switchOn();
    expect(await release(c.id)).toMatchObject(blocked);
    // "Not needed" by staff does not count for this office.
    await recordedBefore(c.id);
    expect(await release(c.id)).toMatchObject(blocked);
    // On the paper route it goes on; the posting waits for the originals.
    expect((await decide(c.id, true)).status).toBe(200);
    expect(await release(c.id)).toMatchObject({ released: true });
    await download(c.id);
    expect((await post(c.id)).status).toBe(400);
  });

  it('both originals confirmed: released, also when the flow goes off', async () => {
    const c = await signed({
      lawFirmReleasedAt: null,
      reviewStatus: 'pending',
    });
    await approve(c.id);
    await byReference(originalsReference(c.id));
    await switchOff();
    await db
      .update(paperOriginals)
      .set({ needed: false, source: 'staff' })
      .where(eq(paperOriginals.claimId, c.id));
    expect(await releaseByPerson(c.id, manager.id)).toMatchObject({
      released: true,
    });
  });

  it('"not needed" cannot be recorded for Oldenburg-Bremen, before or after the release', async () => {
    const c = await releasedByPost();
    const refused = await decide(c.id, false);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/always needs the paper originals/);
    expect(await rowOf(c.id)).toMatchObject({ needed: true });
    await download(c.id);
    expect((await post(c.id)).status).toBe(400);
    // What was recorded before stays as it was.
    const old = await makeClaim();
    await recordedBefore(old);
    expect((await admin(old)).body.originals).toMatchObject({
      needed: false,
      holdsRelease: false,
    });
    await download(old);
    expect((await post(old)).status).toBe(200);
  });

  it('a posted claim without a release date does not say that it cannot go to the firm', async () => {
    await switchOff();
    const id = await makeClaim({ lawFirmReleasedAt: null });
    expect((await admin(id)).body.originals.holdsRelease).toBe(true);
    await db
      .update(claimsTable)
      .set({ lawFirmSubmittedAt: new Date() })
      .where(eq(claimsTable.id, id));
    expect((await admin(id)).body.originals).toMatchObject({
      posted: true,
      holdsRelease: false,
    });
  });

  it('the release writes the paper route down: switching the flow off changes nothing', async () => {
    const c = await signed({
      lawFirmReleasedAt: null,
      reviewStatus: 'pending',
    });
    await approve(c.id);
    expect(await releaseByPerson(c.id, manager.id)).toMatchObject({
      released: true,
    });
    expect(await rowOf(c.id)).toMatchObject({ needed: true, source: 'rule' });
    await switchOff();
    expect((await download(c.id)).status).toBe(200);
    expect((await claimOf(c.id)).submissionPackManifest).toMatchObject({
      paperOriginals: true,
    });
    expect((await post(c.id)).status).toBe(400);
  });

  it('a case corrected to Oldenburg-Bremen does not go back without originals', async () => {
    await switchOff();
    const c = await signed(elsewhere);
    await download(c.id);
    const staff = { id: manager.id, role: 'manager' } as never;
    await CorrectionHoldsService.open(c.id, { reason: 'Wrong number' }, staff);
    await change(c.id, {
      nationality: 'AU',
      currentCountry: 'AU',
      vsnr: '28120390S512',
    });
    await expect(givenBack(c.id)).rejects.toThrow(/Oldenburg-Bremen/);
    expect((await claimOf(c.id)).lawFirmStoppedAt).not.toBeNull();
    expect((await admin(c.id)).body.originals.holdsRelease).toBe(true);
    // On the paper route it goes back; the posting waits.
    await switchOn();
    const holdId = (await CorrectionHoldsService.state(c.id, staff)).open!.id;
    await CorrectionHoldsService.resume(c.id, { holdId }, staff);
    expect((await claimOf(c.id)).lawFirmStoppedAt).toBeNull();
    expect(await rowOf(c.id)).toMatchObject({ needed: true, source: 'rule' });
    await switchOff();
    await download(c.id);
    expect((await post(c.id)).status).toBe(400);
  });

  it('another office, and a case the firm had before, are not held', async () => {
    await switchOff();
    const c = await signed({
      lawFirmReleasedAt: null,
      reviewStatus: 'pending',
      ...elsewhere,
    });
    await approve(c.id);
    expect(await releaseByPerson(c.id, manager.id)).toMatchObject({
      released: true,
    });
    const before = await makeClaim();
    expect(await releaseByPerson(before, manager.id)).toMatchObject({
      released: true,
      alreadyReleased: true,
    });
    const { releaseOriginalsBlock } = await import('./state');
    expect(await releaseOriginalsBlock(await claimOf(before))).toBeNull();
  });

  /** Corrected and released while the two papers come by post. */
  const releasedByPost = async (office: object = {}) => {
    const c = await signed({ lawFirmReleasedAt: null, ...office });
    if (office === toCheck) await decide(c.id, true);
    await rename(c);
    await approve(c.id);
    expect(await releaseByPerson(c.id, manager.id)).toMatchObject({
      released: true,
    });
    return c;
  };
  const elsewhere = {
    nationality: 'IN',
    currentCountry: 'IN',
    vsnr: '65120390S512',
  };
  const decide = (id: string, needed: boolean) =>
    admin(id, '/decision', { needed, reason: 'Office asked' });
  const scan = async (id: string) => {
    const [row] = await db
      .select()
      .from(identityCorrections)
      .where(eq(identityCorrections.claimId, id));
    for (const key of ['poa', 'a1310']) {
      const [doc] = await db
        .insert(documents)
        .values({
          userId: client.id,
          fileName: `${key}.pdf`,
          fileType: 'application/pdf',
          fileSize: 100,
          s3Key: `test/${id}/${key}.pdf`,
          documentType: 'other',
        })
        .returning();
      await db
        .insert(claimDocuments)
        .values({ claimId: id, documentId: doc.id, documentRole: 'other' });
      const res = await call(
        manager.token,
        'POST',
        `/api/admin/identity-corrections/claims/${id}/${row.id}/papers`,
        { key, evidenceDocumentId: doc.id, note: 'Checked', opened: true }
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
  };

  it.each(['before', 'after'])(
    'the paper route ends by a decision %s the download: nothing goes out unsigned',
    async (when) => {
      const c = await releasedByPost(toCheck);
      if (when === 'after') expect((await download(c.id)).status).toBe(200);
      const key = (await claimOf(c.id)).submissionPackS3Key;
      expect((await decide(c.id, false)).status).toBe(200);
      const [task, ...more] = await signatureTasks(c.id);
      expect(more).toHaveLength(0);
      expect(task).toMatchObject({ status: 'open' });
      const refused = await download(c.id);
      expect(refused.status).toBe(400);
      expect(refused.body.error).toMatch(
        when === 'after' ? /Versand gesperrt/ : /has to sign papers/
      );
      expect((await claimOf(c.id)).submissionPackS3Key).toBeNull();
      expect((await post(c.id)).status).toBe(400);
      if (key)
        expect(await LawFirmService.fileStillOpen(firmId, c.id, key)).toBe(
          false
        );
      // The scans open it again.
      await scan(c.id);
      expect((await signatureTasks(c.id))[0].status).toBe('done');
      if (when === 'after') await givenBack(c.id);
      expect((await download(c.id)).status).toBe(200);
      expect((await post(c.id)).status).toBe(200);
    }
  );

  it('the paper route ends with another office: refused, one task', async () => {
    const c = await releasedByPost();
    await download(c.id);
    await change(c.id, elsewhere);
    const refused = await post(c.id);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/out of date/);
    expect((await download(c.id)).status).toBe(400);
    expect((await detail(c.id)).download).toMatchObject({ allowed: false });
    expect(await signatureTasks(c.id)).toHaveLength(1);
    // Needed again: the papers come by post, no scan is asked for.
    expect((await decide(c.id, true)).status).toBe(200);
    expect((await signatureTasks(c.id))[0].status).toBe('done');
    // The number is another one: staff replace the pack.
    expect((await download(c.id)).status).toBe(400);
    await replacePack(c.id);
    await givenBack(c.id);
    expect((await download(c.id)).status).toBe(200);
  });

  /** As a new order: the online signature is kept with what it was for. */
  const ordered = async (
    extra: Partial<typeof claimsTable.$inferInsert> = {}
  ) => {
    const c = await signed({
      lawFirmReleasedAt: null,
      reviewStatus: 'pending',
      ...extra,
    });
    await db.transaction(async (tx: any) =>
      recordOrderSignature(tx, await claimOf(c.id), new Date())
    );
    return c;
  };
  const move = (id: string, currentAddressLine1: string) =>
    ClientDetailsService.update(id, manager.id, { currentAddressLine1 });
  const open = async (id: string) =>
    (await signatureTasks(id)).filter((t) => t.status === 'open');
  const viewer = () => ({ id: manager.id, role: 'manager' as const });

  it('papers by post: an address change does not stop the release', async () => {
    const c = await ordered();
    await move(c.id, '2 Example Road');
    expect(await signaturesMissing(c.id)).toBe(false);
    expect(await open(c.id)).toHaveLength(0);
    await approve(c.id);
    expect(await releaseByPerson(c.id, manager.id)).toMatchObject({
      released: true,
    });
    expect((await download(c.id)).status).toBe(200);
    expect((await claimOf(c.id)).submissionPackManifest).toMatchObject({
      paperOriginals: true,
      content: expect.any(Object),
    });
    expect((await post(c.id)).status).toBe(400); // originals not here
    expect((await receipt(c.id)).status).toBe(200);
    // Changed again: the A1310 that came is old, and so is the pack.
    await move(c.id, '3 Example Road');
    expect((await detail(c.id)).originals.papers.payment.state).toBe('awaited');
    expect((await download(c.id)).status).toBe(400);
    expect((await post(c.id)).status).toBe(400);
    await replacePack(c.id);
    await givenBack(c.id);
    expect((await download(c.id)).status).toBe(200);
    expect((await post(c.id)).status).toBe(400);
    expect((await got(c.id, 'payment')).status).toBe(200);
    expect((await post(c.id)).status).toBe(200);
  });

  it('changed after signing: no download, release or posting without originals', async () => {
    const online = await ordered(elsewhere);
    await move(online.id, '2 Example Road');
    expect(await signaturesMissing(online.id)).toBe(true);
    expect(await open(online.id)).toHaveLength(1);
    expect(await approve(online.id)).toMatchObject({
      block: 'signatures_missing',
    });
    expect(await releaseByPerson(online.id, manager.id)).toMatchObject({
      released: false,
      block: 'signatures_missing',
    });
    // Released and downloaded before the change.
    const c = await ordered(elsewhere);
    await approve(c.id);
    await releaseByPerson(c.id, manager.id);
    expect((await download(c.id)).status).toBe(200);
    const key = (await claimOf(c.id)).submissionPackS3Key!;
    await move(c.id, '2 Example Road');
    for (const pack of ['on file', 'reset']) {
      expect((await download(c.id)).status, pack).toBe(400);
      expect((await post(c.id)).status, pack).toBe(400);
      await replacePack(c.id);
    }
    expect(await LawFirmService.fileStillOpen(firmId, c.id, key)).toBe(false);
    expect((await claimOf(c.id)).lawFirmSubmittedAt).toBeNull();
  });

  it('by post, released, then no longer by post: refused like the others', async () => {
    const c = await ordered(toCheck);
    await decide(c.id, true);
    await move(c.id, '2 Example Road');
    await approve(c.id);
    await releaseByPerson(c.id, manager.id);
    expect((await download(c.id)).status).toBe(200);
    await decide(c.id, false);
    expect(await open(c.id)).toHaveLength(1);
    expect((await download(c.id)).status).toBe(400);
    expect((await post(c.id)).status).toBe(400);
  });

  it('the daily run finds a change without a correction', async () => {
    const c = await ordered(elsewhere);
    await change(c.id, { currentAddressLine1: '2 Example Road' });
    expect(await open(c.id)).toHaveLength(0);
    await openSignatureTasks();
    await openSignatureTasks();
    expect(await open(c.id)).toHaveLength(1);
  });

  it('“Sign again” shows a paper by post and asks for nothing online', async () => {
    const c = await ordered();
    const status = async () =>
      Object.fromEntries(
        (await signing.state(c.id, viewer())).documents.map((d) => [
          d.paper,
          d.status,
        ])
      );
    // Not changed: nothing to do here, the originals have their own card.
    expect(await status()).toMatchObject({ a1310: 'signed', poa: 'signed' });
    await move(c.id, '2 Example Road');
    expect(await status()).toMatchObject({ a1310: 'needs_original' });
    await expect(
      signing.ask(c.id, { message: 'Please sign' }, viewer() as any)
    ).rejects.toMatchObject({ code: 'paper_original' });
    await approve(c.id);
    await releaseByPerson(c.id, manager.id);
    expect((await receipt(c.id)).status).toBe(200);
    expect(await status()).toMatchObject({ a1310: 'signed' });
  });

  it('the task “Sign again” names the papers not to ask for online', async () => {
    const byPost = await ordered(elsewhere);
    await decide(byPost.id, true);
    const online = await ordered(elsewhere);
    for (const { id } of [byPost, online])
      await DrvPackDataService.update(id, manager.id, { vsnr: '65120390S520' });
    // By post: only the reply form is left to sign.
    const [task, ...more] = await open(byPost.id);
    expect(more).toHaveLength(0);
    expect(task.detail).toContain('missing on: Reply form');
    expect(task.detail).toMatch(
      /Do not ask for these online: they come by post as paper originals \(([^)]*A1310[^)]*, Power of attorney|Power of attorney, [^)]*A1310[^)]*)\)/
    );
    // Without the paper route all are asked for online.
    const [other] = await open(online.id);
    expect(other.detail).toMatch(/A1310/);
    expect(other.detail).not.toContain('Do not ask for these online');
  });

  it('no scan is taken for a paper that comes by post', async () => {
    const c = await signed({ lawFirmReleasedAt: null });
    await rename(c);
    const [row] = await db
      .select()
      .from(identityCorrections)
      .where(eq(identityCorrections.claimId, c.id));
    const res = await call(
      manager.token,
      'POST',
      `/api/admin/identity-corrections/claims/${c.id}/${row.id}/papers`,
      { key: 'poa', evidenceDocumentId: c.evidence, note: 'x', opened: true }
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/comes by post/);
  });

  it('an envelope from before an address change holds the old form', async () => {
    await startedEarlier();
    const c = await signed(older());
    await move(c.id, '2 Example Road');
    const before = addDaysIso(today, -1);
    expect((await receipt(c.id, before, undefined, ['poa'])).status).toBe(200);
    expect((await receipt(c.id, before, undefined, ['payment'])).status).toBe(
      400
    );
    expect((await got(c.id, 'payment')).status).toBe(200);
  });

  it('the daily run opens the task, also with the flow switched off', async () => {
    const c = await releasedByPost();
    // Released before the release wrote the route down.
    await db.delete(paperOriginals).where(eq(paperOriginals.claimId, c.id));
    await switchOff();
    expect(await signatureTasks(c.id)).toHaveLength(0);
    await openSignatureTasks();
    await openSignatureTasks();
    expect(await signatureTasks(c.id)).toHaveLength(1);
    expect((await download(c.id)).status).toBe(400);
    const problems: string[] = [];
    await runPaperOriginalsDaily((what) => void problems.push(what));
    expect(problems).toEqual([]);
    expect(await signatureTasks(c.id)).toHaveLength(1);
  });

  it('decided while the pack is built: the unsigned pack is not kept', async () => {
    const c = await releasedByPost(toCheck);
    const real = LawFirmService.buildPack.bind(LawFirmService);
    vi.spyOn(LawFirmService, 'buildPack').mockImplementationOnce(
      async (...args) => {
        await decide(c.id, false);
        return real(...args);
      }
    );
    expect((await download(c.id)).status).toBe(400);
    expect((await claimOf(c.id)).submissionPackS3Key).toBeNull();
  });

  it('a correction that ends a decision opens the task at once', async () => {
    const c = await signed(elsewhere);
    await decide(c.id, false);
    const res = await call(
      manager.token,
      'POST',
      `/api/admin/identity-corrections/claims/${c.id}`,
      {
        reason: 'As in the passport',
        evidenceDocumentId: c.evidence,
        person: 'applicant',
        values: { nationality: 'AU' },
        shown: { nationality: 'IN' },
      }
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(
      (await tasksOf(c.id)).filter((t) => /^Decide whether/.test(t.title))
    ).toHaveLength(1);
  });

  it('a claim without paper originals still needs the scans', async () => {
    const c = await signed({
      lawFirmReleasedAt: null,
      nationality: 'IN',
      currentCountry: 'IN',
      vsnr: '65120390S512',
    });
    await rename(c);
    expect(await signaturesMissing(c.id)).toBe(true);
    expect(await approve(c.id)).toMatchObject({ block: 'signatures_missing' });
  });

  it('a held case resumes without scans', async () => {
    const c = await signed();
    await download(c.id);
    await rename(c);
    const hold = (path: string, body: object) =>
      call(
        manager.token,
        'POST',
        `/api/admin/correction-holds/claims/${c.id}/${path}`,
        body
      );
    const [{ holdId }] = await db
      .select()
      .from(identityCorrections)
      .where(eq(identityCorrections.claimId, c.id));
    const said = await hold('answer', {
      holdId,
      note: 'x',
      answer: 'not_posted',
      copiesSetAside: true,
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
    await approve(c.id);
    const resumed = await hold('resume', { holdId });
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
  });

  it.each([
    ['the insurance number', { vsnr: '28120390S529' }, 'payment'],
    ['the street', { currentAddressLine1: '2 Example Road' }, 'payment'],
    ['the postal code', { currentPostalCode: '6001' }, 'payment'],
    ['the passport number', { passportNumber: 'X1111111' }, 'poa'],
    ['the town', { currentCity: 'Hobart' }, 'both'],
  ])(
    'another %s makes the paper that prints it out of date',
    async (_t, set, hit) => {
      const id = await makeClaim();
      await receipt(id);
      await change(id, set);
      expect((await admin(id)).body.originals.papers).toEqual({
        poa: hit === 'payment' ? 'received' : 'awaited',
        payment: hit === 'poa' ? 'received' : 'awaited',
      });
    }
  );

  it('capitals and spaces do not', async () => {
    const id = await makeClaim({ lastName: 'SPECIMEN' });
    await receipt(id);
    await change(id, { lastName: 'Specimen', vsnr: '28 120390 S 512' });
    await corrected(id, 'SPECIMEN', 'Specimen');
    expect((await detail(id)).originals.state).toBe('received');
  });

  it('staff are told to ask again; forms with old details do not count', async () => {
    const id = await makeClaim();
    await admin(id, '/ask', {});
    await openRequestTasks();
    expect(await tasksOf(id)).toHaveLength(0);
    await change(id, { currentAddressLine1: '2 Example Road' });
    expect((await admin(id)).body.originals.askAgain).toBe(true);
    await openRequestTasks();
    await openRequestTasks();
    const tasks = await tasksOf(id);
    expect(tasks.map((t) => t.title)).toEqual([
      'Ask the client again for paper originals: details changed',
    ]);
    // Printed before the change: the payment declaration only.
    expect((await got(id, 'poa')).status).toBe(200);
    expect((await got(id, 'payment')).status).toBe(400);
    // The client prints the new form from the account.
    expect((await account(id, '/forms')).status).toBe(200);
    expect((await admin(id)).body.originals.askAgain).toBe(false);
    expect((await got(id, 'payment')).status).toBe(200);
  });
});

describe('limits', () => {
  beforeEach(() => switchOn());

  it('a receipt may be older than the release, not than the order', async () => {
    await startedEarlier();
    const id = await makeClaim(older());
    for (const path of ['receipt', 'problem'])
      for (const day of ['2001-01-01', addDaysIso(today, -6)])
        expect(
          (await firm(id, path, { papers: ['poa'], receivedOn: day })).status
        ).toBe(400);
    await byReference(originalsReference(id), undefined, addDaysIso(today, -6));
    expect(await rowOf(id)).toBeUndefined();
    // One paper in an envelope from before the release: the true day.
    const day = addDaysIso(today, -4);
    expect((await receipt(id, day, undefined, ['poa'])).status).toBe(200);
    expect((await rowOf(id)).poaReceivedOn).toBe(day);
    await download(id);
    expect((await post(id)).status).toBe(400);
  });

  it('the reference form records the papers that came, not both', async () => {
    const id = await makeClaim();
    expect((await byReference(originalsReference(id), [])).status).toBe(400);
    await byReference(originalsReference(id), ['poa']);
    expect((await detail(id)).originals).toMatchObject({
      state: 'incomplete',
      papers: { payment: { state: 'awaited' } },
    });
    await download(id);
    expect((await post(id)).status).toBe(400);
  });

  it('the reference form has its own limit', async () => {
    const own = await makeUser('busy', 'law_firm');
    await db
      .insert(lawFirmMembers)
      .values({ lawFirmId: firmId, userId: own.id });
    let last = 0;
    for (let i = 0; i < 61; i++)
      last = (await byReference('', [], today, own.token)).status;
    expect(last).toBe(429);
    const id = await makeClaim();
    expect((await receipt(id, today, own.token)).status).toBe(200);
  });

  it('a double click on the reference form is one task', async () => {
    const send = byReference;
    await Promise.all([send('EEEE EEEE'), send('eeee-eeee')]);
    await send('EEEEEEEE');
    const tasks = await db
      .select()
      .from(staffTasks)
      .where(
        like(staffTasks.dedupeKey, `paper_originals_early:${firmId}:%:EEEEEEEE`)
      );
    expect(tasks).toHaveLength(1);
  });

  it('a guide has to be a PDF that opens', async () => {
    const upload = (text: string) => {
      const form = new FormData();
      form.set('file', new File([text], 'Guide.pdf'));
      form.set('approval', 'Approved');
      return call(
        manager.token,
        'POST',
        '/api/admin/paper-originals/guide',
        form
      );
    };
    expect((await upload('%PDF-<script>not a pdf')).status).toBe(400);
    expect((await upload('%PDF-1.7\n%%EOF')).status).toBe(400);
    expect((await upload('<html>')).status).toBe(400);
    expect((await uploadGuide()).status).toBe(200);
  });
});

it('a receipt e-mail that stopped while sending is shown and gets one task', async () => {
  await switchOn({ receiptMailFrom: today });
  const id = await makeClaim();
  await receipt(id);
  const sending = (receiptMailTakenAt: Date) =>
    db
      .update(paperOriginals)
      .set({ receiptMailStatus: 'sending', receiptMailTakenAt })
      .where(eq(paperOriginals.claimId, id));
  await sending(new Date());
  await openStuckMailTasks();
  expect(await tasksOf(id)).toHaveLength(0);
  await sending(new Date(Date.now() - 2 * 3_600_000));
  await openStuckMailTasks();
  await openStuckMailTasks();
  expect(await tasksOf(id)).toHaveLength(1);
  expect((await admin(id)).body.originals.receiptMail.stuck).toBe(true);
  // Never sent a second time by itself.
  await sendDueReceiptMails();
  expect(await rowOf(id)).toMatchObject({
    receiptMailStatus: 'sending',
    receiptMailAttempts: 1,
  });
});

it('managers see a case that waits for originals apart from late posting', async () => {
  await switchOn();
  await startedEarlier();
  vi.spyOn(LawFirmService, 'getDefaultFirm').mockResolvedValue({
    id: firmId,
    name: 'Firm',
  } as never);
  const id = await makeClaim({
    submittedAt: daysAgo(9),
    lawFirmReleasedAt: daysAgo(9),
  });
  const late = await makeClaim({
    submittedAt: daysAgo(9),
    lawFirmReleasedAt: daysAgo(9),
    nationality: 'IN',
    currentCountry: 'IN',
    vsnr: '65120390S512',
  });
  const lists = async (claimId: string) => {
    const out: string[] = [];
    for (const list of ['awaiting', 'overdue', 'originals'] as const)
      if (
        (await LawFirmMonitorService.records(list)).cases.some(
          (c) => c.claimId === claimId
        )
      )
        out.push(list);
    return out;
  };
  expect(await lists(id)).toEqual(['originals']);
  expect(await lists(late)).toEqual(['awaiting', 'overdue']);
  await receipt(id);
  // Ready since today: awaiting, and not late yet.
  expect(await lists(id)).toEqual(['awaiting']);
});

it('migration 0126 completes the table of an earlier draft, also twice', async () => {
  const file = readFileSync(
    new URL(
      '../../drizzle/migrations/0126_paper_originals.sql',
      import.meta.url
    ),
    'utf8'
  );
  const added = [
    'client_prints',
    'decided_for',
    'payment_print',
    'poa_print',
    'receipt_mail_taken_at',
  ];
  const undo = new Error('undo');
  await expect(
    db.transaction(async (tx: any) => {
      for (const c of added)
        await tx.execute(
          sql.raw(`ALTER TABLE "claims"."paper_originals" DROP COLUMN "${c}"`)
        );
      for (let run = 0; run < 2; run++)
        for (const statement of file.split('--> statement-breakpoint'))
          await tx.execute(sql.raw(statement));
      // Reads every column of the schema.
      await tx.select().from(paperOriginals).limit(1);
      throw undo;
    })
  ).rejects.toBe(undo);
});

describe('a full second application', () => {
  it('waits for originals although the flow does not ask for them', async () => {
    await switchOn(); // starts today
    const { mayNeedPaperOriginals } =
      await import('../refilings/paper-originals');
    const { originalsOf } = await import('./state');
    const view = async (id: string) =>
      (await originalsOf([await claimOf(id)])).get(id)!;
    const ask = async (id: string) => ({
      need: (await view(id)).need,
      needed: (await view(id)).needed,
      refused: await mayNeedPaperOriginals(await claimOf(id), db),
    });
    // All ordered before the start day.
    const oldenburg = await makeClaim(older());
    const check = await makeClaim({ vsnr: '65120390S512', ...older() });
    const usual = await makeClaim({
      nationality: 'IN',
      currentCountry: 'IN',
      vsnr: '65120390S512',
      ...older(),
    });
    expect(await ask(oldenburg)).toEqual({
      need: 'required',
      needed: false,
      refused: true,
    });
    expect(await ask(check)).toEqual({
      need: 'check',
      needed: false,
      refused: true,
    });
    expect(await ask(usual)).toEqual({
      need: 'normal',
      needed: false,
      refused: false,
    });
    // Staff verified the office: none needed, until the details change.
    await db.insert(paperOriginals).values({
      claimId: check,
      needed: false,
      source: 'staff',
      decidedFor: (await view(check)).facts,
    });
    expect((await ask(check)).refused).toBe(false);
    await change(check, { vsnr: '28120390S512' });
    expect((await ask(check)).refused).toBe(true);
  });
});
