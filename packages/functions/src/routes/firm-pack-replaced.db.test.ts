/**
 * What the law firm sees and may do, against PostgreSQL: a downloaded pack
 * is replaced (it must not post the old one), a posting date before the
 * release, events on a case it cannot open, and what the answer leaves out.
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
import { eq, inArray } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import * as mail from '../services/email';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import {
  claimDocuments,
  claimWorkflowStates,
  claimsTable,
} from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { clientTaskDocuments } from '../drizzle/schema/client-updates';
import { correctionHolds as holdRows } from '../drizzle/schema/correction-holds';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimReviewService } from '../services/claim-review';
import { CorrectionHoldsService } from '../services/correction-holds';
import { StaffRequests } from '../services/client-requests/staff';
import { LawFirmService } from '../services/law-firm';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { passChecks } from '../test/review-checks';
import lawFirm from './law-firm';

const tag = `fp${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/law-firm', lawFirm);

const userIds: string[] = [];
const claimIds: string[] = [];
let firmId = '';
let clientId = '';
let managerId = '';
let token = '';
let pdf: Buffer;
const HOUR = 3_600_000;
const RELEASED = new Date('2026-12-01T10:00:00Z');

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
  return u;
}

async function addFile(claimId: string, name: string) {
  const [d] = await db
    .insert(documents)
    .values({
      userId: clientId,
      fileName: name,
      fileType: 'application/pdf',
      fileSize: 100,
      s3Key: `test/${claimId}/${name}`,
      documentType: 'passport',
    })
    .returning();
  return d.id;
}

async function makeClaim(
  extra: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: clientId,
      caseType: 'drv_refund',
      status: 'processing',
      firstName: 'Asha',
      lastName: 'Specimen',
      dateOfBirth: '1990-03-12',
      nationality: 'IN',
      passportNumber: 'X0000000',
      placeOfBirth: 'Pune',
      currentAddressLine1: '1 Example Road',
      currentCity: 'Pune',
      currentPostalCode: '411001',
      currentCountry: 'IN',
      germanStreet: 'Musterstraße 1',
      germanPostalCode: '10115',
      germanCity: 'Berlin',
      moveOutDate: '2023-01-31',
      vsnr: '65120390S512',
      taxId: '00000000000',
      sex: 'female',
      germanContributionMonths: 38,
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      lawFirmRef: 'AZ-1',
      reviewStatus: 'approved',
      lawFirmAssignedAt: RELEASED,
      lawFirmReleasedAt: RELEASED,
      submittedAt: RELEASED,
      ...extra,
    })
    .returning();
  claimIds.push(claim.id);
  await db.insert(claimDocuments).values({
    claimId: claim.id,
    documentId: await addFile(claim.id, 'passport.pdf'),
    documentRole: 'passport',
  });
  return claim.id;
}

async function firm(id: string, path = '', body?: object) {
  const res = await app.request(`/api/law-firm/claims/${id}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const download = async (id: string) => {
  const r = await firm(id, '/package');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const post = (id: string, date: string) =>
  firm(id, '/events', { event: 'submitted', date });
const seen = async (id: string) => (await firm(id)).body.claim;
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const holdsOf = (id: string) =>
  db.select().from(holdRows).where(eq(holdRows.claimId, id));
const patch = (id: string, set: Partial<typeof claimsTable.$inferInsert>) =>
  db.update(claimsTable).set(set).where(eq(claimsTable.id, id));
const actor = () => ({ id: managerId, role: 'manager' }) as never;

/** A request the client answered with two files. */
async function answered(claimId: string, state: 'received' | 'accepted') {
  const [r] = await db
    .insert(clientRequests)
    .values({
      claimId,
      kind: 'evidence',
      text: 'Please send your passport again',
      button: 'Upload',
      documentRole: 'passport',
      state,
      receivedAt: new Date(),
    })
    .returning();
  const ids = [
    await addFile(claimId, `${r.id}-1.pdf`),
    await addFile(claimId, `${r.id}-2.pdf`),
  ];
  await db.insert(clientTaskDocuments).values(
    ids.map((documentId) => ({
      claimId,
      customerTaskId: r.id,
      documentId,
      uploadedBy: clientId,
    }))
  );
  return { id: r.id, files: ids };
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
  clientId = (await makeUser('client', 'user')).id;
  managerId = (await makeUser('manager', 'admin')).id;
  const member = await makeUser('firm', 'law_firm');
  token = AuthService.generateTokens({
    userId: member.id,
    email: member.email,
    emailVerified: true,
    role: 'law_firm',
    mfa: Math.floor(Date.now() / 1000),
  }).accessToken;
  await db
    .insert(lawFirmMembers)
    .values({ lawFirmId: firmId, userId: member.id });
});
beforeEach(() => {
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(true);
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  vi.spyOn(s3, 'deleteFile').mockResolvedValue(undefined as never);
  vi.spyOn(s3, 'downloadFile').mockImplementation(async () => pdf);
  vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://example.com/f');
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

const replacePassport = (id: string) =>
  ClaimReviewService.replaceDocument(
    id,
    managerId,
    new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' }),
    'passport'
  );

/** The four places where staff change a pack the firm may have. */
const WAYS: [string, (id: string) => Promise<unknown>][] = [
  ['staff replace a document', replacePassport],
  [
    'staff discard the pack',
    (id) => ClaimReviewService.resetPack(id, managerId, 'new scan'),
  ],
  [
    'staff accept a file of the client',
    async (id) => {
      const r = await answered(id, 'received');
      await StaffRequests.accept(r.id, { makeCurrent: true }, actor());
    },
  ],
  [
    'staff take out a file of the client',
    async (id) => {
      const r = await answered(id, 'accepted');
      await db.insert(claimDocuments).values({
        claimId: id,
        documentId: r.files[0],
        documentRole: 'passport',
      });
      await StaffRequests.removeFile(
        r.id,
        r.files[0],
        { reason: 'Wrong person' },
        actor()
      );
    },
  ],
];

describe('the pack is replaced', () => {
  it.each(WAYS)('%s: downloaded before, so held', async (_, change) => {
    const id = await makeClaim();
    await download(id);
    await change(id);

    expect(await seen(id)).toMatchObject({
      onHold: true,
      dataCheck: true,
      postingOpen: false,
      pack: { frozen: false },
    });
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await post(id, todayBerlin())).status).toBe(400);
    expect(await claimOf(id)).toMatchObject({
      lawFirmSubmittedAt: null,
      lawFirmReleasedAt: RELEASED,
      reviewStatus: 'pending',
    });
    expect(await holdsOf(id)).toMatchObject([
      { cause: 'correction', filingState: 'downloaded', downloadedVersion: 1 },
    ]);
    const titles = (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).map((t) => t.title);
    expect(titles).toContain('Ask the law firm whether it posted the pack');
    // One internal e-mail, none that says the firm just downloads again.
    const subjects = vi
      .mocked(mail.sendOpsLawFirmActivityEmail)
      .mock.calls.map((c) => c[0].subject);
    expect(subjects.filter((s) => /^Stopped at/.test(s))).toHaveLength(1);
    expect(subjects.some((s) => /pack reset/.test(s))).toBe(false);
  });

  it.each(WAYS)('%s: never downloaded, so no hold', async (_, change) => {
    const id = await makeClaim();
    await change(id);
    expect(await holdsOf(id)).toEqual([]);
    expect(await seen(id)).toMatchObject({
      onHold: false,
      dataCorrected: false,
    });
    expect((await claimOf(id)).reviewStatus).toBe('approved');
  });

  it('goes back with the notice after the answer and a new check', async () => {
    const id = await makeClaim();
    await download(id);
    expect(await replacePassport(id)).toMatchObject({
      held: true,
      packReset: true,
    });
    const [hold] = await holdsOf(id);
    await CorrectionHoldsService.answer(
      id,
      {
        holdId: hold.id,
        answer: 'not_posted',
        copiesSetAside: true,
        note: 'Phoned the office',
      },
      actor()
    );
    await passChecks(id, managerId);
    await ClaimReviewService.approve(id, managerId);
    await CorrectionHoldsService.resume(id, { holdId: hold.id }, actor());
    expect(await seen(id)).toMatchObject({
      onHold: false,
      dataCorrected: true,
    });
    // Its copies are set aside: changed once more, nothing to ask.
    expect(await replacePassport(id)).toMatchObject({ held: false });
    await download(id);
    expect((await seen(id)).dataCorrected).toBe(false);
  });

  it('a second change while it is held opens no second hold', async () => {
    const id = await makeClaim();
    await download(id);
    await replacePassport(id);
    expect(await replacePassport(id)).toMatchObject({ held: false });
    expect(await holdsOf(id)).toHaveLength(1);
  });

  it('discarded without a hold: the notice until the next download', async () => {
    const id = await makeClaim();
    await download(id);
    await LawFirmService.resetSubmissionPack(id, null, 'by the system');
    expect((await seen(id)).dataCorrected).toBe(true);
    await download(id);
    expect((await seen(id)).dataCorrected).toBe(false);
  });
});

describe('posting date', () => {
  it('not before the day of the release, in Berlin', async () => {
    // 23:30 UTC is the next day in Berlin.
    const id = await makeClaim({
      lawFirmReleasedAt: new Date('2026-12-01T23:30:00Z'),
    });
    await download(id);
    for (const date of ['2025-12-20', '2026-12-01']) {
      const r = await post(id, date);
      expect(r.status).toBe(400);
      // The portal has a German text for this answer.
      expect(r.body.error).toMatch(/submission date is not a valid date/);
    }
    expect((await claimOf(id)).lawFirmSubmittedAt).toBeNull();
    expect((await post(id, '2026-12-02')).status).toBe(200);
  });

  it('released again after the download: the older download counts', async () => {
    const id = await makeClaim();
    await download(id);
    const today = todayBerlin();
    await patch(id, {
      lawFirmReleasedAt: new Date(Date.now() + 48 * HOUR),
    });
    expect((await post(id, addDaysIso(today, -1))).status).toBe(400);
    expect((await post(id, today)).status).toBe(200);
  });
});

describe('other events', () => {
  const events = ['closed', 'response_received', 'downloaded'];

  it('not on a case that is not released', async () => {
    const id = await makeClaim({
      lawFirmReleasedAt: null,
      lawFirmCaseState: 'submitted',
    });
    for (const event of events)
      expect((await firm(id, '/events', { event })).status).toBe(404);
    expect((await claimOf(id)).lawFirmCaseState).toBe('submitted');
  });

  it('not after the 24 hours', async () => {
    const id = await makeClaim({
      lawFirmCaseState: 'submitted',
      lawFirmSubmittedAt: new Date('2026-12-02T12:00:00Z'),
      lawFirmSubmissionSavedAt: new Date(Date.now() - 25 * HOUR),
    });
    for (const event of events)
      expect((await firm(id, '/events', { event })).status).toBe(404);
    await patch(id, { lawFirmSubmissionSavedAt: new Date() });
    expect((await firm(id, '/events', { event: 'closed' })).status).toBe(200);
  });
});

it('the answer has no e-mail address, tax ID or history the screen does not show', async () => {
  const id = await makeClaim();
  await db.insert(claimWorkflowStates).values({
    claimId: id,
    state: 'processing',
    triggeredBy: 'admin',
    metadata: { type: 'law_firm_event', event: 'rereleased', note: 'internal' },
  });
  await download(id);
  const { body } = await firm(id);
  expect(body.claim.claimant).toMatchObject({ email: null, taxId: null });
  expect(JSON.stringify(body)).not.toContain(`${tag}-client@example.com`);
  expect(JSON.stringify(body)).not.toContain('00000000000');
  expect(body.events.map((e: any) => e.event)).toEqual(['downloaded']);
  expect(JSON.stringify(body.events)).not.toContain('internal');
});
