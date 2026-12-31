/**
 * Two paper originals (launch handover v1.2 ch. 03, 04 and 11) through the
 * routes, against PostgreSQL. Storage and e-mail are fakes.
 */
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
import { eq, inArray, like } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import * as opsMail from '../email';
import * as send from '../payout-emails/send';
import { AuthService } from '../../utils/auth';
import {
  auditLogs,
  lawFirmMembers,
  lawFirms,
  users,
} from '../../drizzle/schema/shared';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { claimsTable } from '../../drizzle/schema/claims';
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
import { openRequestTasks } from './index';
import { sendDueReceiptMails } from './receipt-mail';

const tag = `po${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/law-firm/originals', firmOriginals);
app.route('/api/law-firm', lawFirm);
app.route('/api/admin/paper-originals', adminOriginals);
app.route('/api/account/originals', accountOriginals);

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
const receipt = (id: string, receivedOn = today, as = member.token) =>
  firm(id, 'receipt', { receivedOn }, as);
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
    const id = await makeClaim();
    expect((await detail(id)).originals).toEqual({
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
    expect((await detail(id)).originals).toEqual({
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
    // Staff look at it first.
    expect((await account(id)).body.originals).toBeNull();

    const asked = await admin(id, '/ask', {});
    expect(asked.body.sent).toBe(true);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe(`${tag}-client@example.com`);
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
    expect((await receipt(id)).status).toBe(200);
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
    const id = await makeClaim();
    await receipt(id, addDaysIso(today, -1));
    await db.insert(identityCorrections).values({
      claimId: id,
      person: 'applicant',
      changes: [{ field: 'lastName', before: 'Specimen', after: 'Example' }],
      reason: 'test',
      stage: 'with_firm',
      affectedDocuments: [],
      signedDocuments: [],
    });
    expect((await detail(id)).originals.state).toBe('awaited');
    expect((await receipt(id, addDaysIso(today, -1))).status).toBe(400);
  });

  it('keeps an early envelope by reference and tells nothing about the case', async () => {
    const early = await makeClaim({ lawFirmReleasedAt: null });
    const send = (reference: string) =>
      call(member.token, 'POST', '/api/law-firm/originals/by-reference', {
        reference,
        receivedOn: today,
      });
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
    await receipt(id);
    await sendDueReceiptMails();
    expect(
      mails.filter((m) => m.to === `${tag}-client@example.com`)
    ).toHaveLength(1);
  });
});
