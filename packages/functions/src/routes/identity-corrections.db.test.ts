/**
 * Staff correct name, birth date and passport details, against PostgreSQL
 * (launch handover v1.2 ch. 03): who may, what is recorded, and what a
 * correction does before the release, at the law firm and after posting.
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
import { currentFileAudience, fileLinkUrl } from '../utils/file-link';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  signatures,
  users,
} from '../drizzle/schema/shared';
import {
  claimDocuments,
  claimWorkflowStates,
  claimsTable,
  type ClaimDocumentRole,
} from '../drizzle/schema/claims';
import { identityCorrections } from '../drizzle/schema/identity-corrections';
import { submissionPackVersions } from '../drizzle/schema/submission-packs';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimReviewService } from '../services/claim-review';
import { DirectSubmissionService } from '../services/direct-submission';
import { ClaimsApplicationService } from '../services/claims-application';
import * as directPack from '../services/drv-pack/direct-pack';
import * as drvPack from '../services/drv-pack/pack';
import { signaturesMissing } from '../services/identity-correction-state';
import { LawFirmService } from '../services/law-firm';
import { releaseByPerson } from '../services/firm-release';
import { ClientUpdatesService } from '../services/client-updates';
import { passChecks } from '../test/review-checks';
import files from './files';
import lawFirm from './law-firm';
import correctionHolds from './correction-holds-admin';
import identityCorrectionsRoutes from './identity-corrections-admin';

const tag = `ic${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/law-firm', lawFirm);
app.route('/api/admin/correction-holds', correctionHolds);
app.route('/api/admin/identity-corrections', identityCorrectionsRoutes);
app.route('/api/files', files);

const userIds: string[] = [];
const claimIds: string[] = [];
const docIds: string[] = [];
let firmId = '';
let clientId = '';
let token = '';
let managerToken = '';
let managerId = '';
let caseToken = '';
let callerToken = '';
let pdf: Buffer;
/** Keys written and removed in storage. */
let stored: Set<string>;
/** The passport on file, by claim. */
const evidence = new Map<string, string>();

const approve = async (id: string) => {
  await passChecks(id, managerId);
  return ClaimReviewService.approve(id, managerId);
};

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
      sex: 'female',
      germanContributionMonths: 38,
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      lawFirmRef: 'AZ-1',
      reviewStatus: 'approved',
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date('2026-08-20T10:00:00Z'),
      submittedAt: new Date(),
      ...extra,
    })
    .returning();
  claimIds.push(claim.id);
  const [d] = await db
    .insert(documents)
    .values({
      userId: clientId,
      fileName: 'passport.pdf',
      fileType: 'application/pdf',
      fileSize: 100,
      s3Key: `test/${claim.id}/passport.pdf`,
      documentType: 'passport',
    })
    .returning();
  docIds.push(d.id);
  await db
    .insert(claimDocuments)
    .values({ claimId: claim.id, documentId: d.id, documentRole: 'passport' });
  evidence.set(claim.id, d.id);
  return claim.id;
}

async function call(path: string, init: RequestInit = {}, as = token) {
  const res = await app.request(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${as}`,
      'Content-Type': 'application/json',
    },
  });
  return { status: res.status, body: (await res.json()) as any };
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
  const member = await makeUser('firm', 'law_firm');
  token = member.token;
  const manager = await makeUser('manager', 'admin');
  managerId = manager.id;
  managerToken = manager.token;
  const caseManager = await makeUser('case', 'admin');
  caseToken = caseManager.token;
  const caller = await makeUser('caller', 'admin');
  callerToken = caller.token;
  await db.insert(staffRoles).values([
    { userId: caseManager.id, role: 'case_manager' },
    { userId: caller.id, role: 'caller' },
  ]);
  await db
    .insert(lawFirmMembers)
    .values({ lawFirmId: firmId, userId: member.id });
});

beforeEach(() => {
  stored = new Set();
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(true);
  vi.spyOn(s3, 'uploadFile').mockImplementation(async (key) => {
    stored.add(key);
  });
  vi.spyOn(s3, 'deleteFile').mockImplementation(async (key) => {
    stored.delete(key);
  });
  vi.spyOn(s3, 'downloadFile').mockImplementation(async () => pdf);
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key, expiresIn = 3600, name) =>
      fileLinkUrl(currentFileAudience()!, key, expiresIn, name)
  );
  vi.spyOn(s3, 'openFile').mockImplementation(async () => ({
    stream: new Blob(['%PDF']).stream() as ReadableStream,
    size: 4,
    contentType: 'application/pdf',
  }));
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const patch = (id: string, set: Partial<typeof claimsTable.$inferInsert>) =>
  db.update(claimsTable).set(set).where(eq(claimsTable.id, id));
const firm = (id: string, path = '', init: RequestInit = {}) =>
  call(`/api/law-firm/claims/${id}${path}`, init);
const admin = (id: string, path = '', body?: object, as = caseToken) =>
  call(
    `/api/admin/identity-corrections/claims/${id}${path}`,
    body ? { method: 'POST', body: JSON.stringify(body) } : {},
    as
  );
const birth = {
  person: 'applicant',
  values: { dateOfBirth: '1990-03-21' },
  shown: { dateOfBirth: '1990-03-12' },
};
const correct = (id: string, change: object = birth, as = caseToken) =>
  admin(
    id,
    '',
    {
      reason: 'The passport shows the 21st',
      evidenceDocumentId: evidence.get(id),
      ...change,
    },
    as
  );
const saved = async (id: string, change: object = birth) => {
  const r = await correct(id, change);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.identity;
};
const rowsOf = (id: string) =>
  db
    .select()
    .from(identityCorrections)
    .where(eq(identityCorrections.claimId, id));
const openTasks = async (id: string) =>
  (await db.select().from(staffTasks).where(eq(staffTasks.claimId, id)))
    .filter((t) => t.status === 'open')
    .map((t) => t.title);
const waiting = { lawFirmReleasedAt: null } as const;

/** One transparent pixel. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
async function sign() {
  const [row] = await db
    .insert(signatures)
    .values({ userId: clientId, signatureData: PNG })
    .returning();
  return row.id;
}
async function addFile(
  id: string,
  role: ClaimDocumentRole,
  extra: Partial<typeof documents.$inferInsert> = {}
) {
  const [d] = await db
    .insert(documents)
    .values({
      userId: clientId,
      fileName: `${role}.pdf`,
      fileType: 'application/pdf',
      fileSize: 100,
      s3Key: `test/${id}/${role}-${docIds.length}.pdf`,
      ...extra,
    })
    .returning();
  docIds.push(d.id);
  await db
    .insert(claimDocuments)
    .values({ claimId: id, documentId: d.id, documentRole: role });
  return d.id;
}

/** What staff confirm with a scan. */
const seen = { note: 'Came by post', opened: true };

describe('before the release', () => {
  it('changes the claim, starts the check again and records who and why', async () => {
    const id = await makeClaim(waiting);
    const other = await makeClaim(waiting);
    const state = await saved(id);

    expect(await claimOf(id)).toMatchObject({
      dateOfBirth: '1990-03-21',
      reviewStatus: 'pending',
      lawFirmStoppedAt: null,
    });
    // Another claim of the same client keeps its data.
    expect(await claimOf(other)).toMatchObject({
      dateOfBirth: '1990-03-12',
      reviewStatus: 'approved',
    });
    expect(state.history).toHaveLength(1);
    expect(state.history[0]).toMatchObject({
      person: 'applicant',
      changes: [
        { field: 'dateOfBirth', before: '1990-03-12', after: '1990-03-21' },
      ],
      reason: 'The passport shows the 21st',
      evidence: { documentId: evidence.get(id) },
      stage: 'before_release',
      by: { email: `${tag}-case@example.com` },
    });
  });

  it('keeps the values out of the timeline and the audit log', async () => {
    const id = await makeClaim(waiting);
    await saved(id);
    const audit = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, id));
    const timeline = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, id));
    expect(audit.map((a) => a.action)).toContain('client_identity_corrected');
    const text = JSON.stringify([
      audit.map((a) => a.details),
      timeline.map((t) => t.metadata),
    ]);
    expect(text).toContain('dateOfBirth');
    expect(text).not.toMatch(/1990-03|passport shows/);
  });

  it('refuses stale, empty, impossible and unproven changes', async () => {
    const id = await makeClaim(waiting);
    const stale = await correct(id, {
      ...birth,
      shown: { dateOfBirth: '1980-01-01' },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('changed');
    for (const change of [
      { values: { dateOfBirth: '1990-03-12' } },
      { values: { dateOfBirth: null } },
      { values: { dateOfBirth: '1990-02-30' } },
      { values: { dateOfBirth: '2999-01-01' } },
      { reason: ' ' },
      { evidenceDocumentId: undefined },
      { evidenceDocumentId: crypto.randomUUID() },
      { person: 'deceased' },
      { values: { accountHolderName: 'X' } },
    ])
      expect((await correct(id, { ...birth, ...change })).status).toBe(400);
    const unread = await addFile(id, 'payslip', {
      uncheckedReason: 'partly_read',
    });
    expect(
      (await correct(id, { ...birth, evidenceDocumentId: unread })).status
    ).toBe(409);
    expect((await claimOf(id)).dateOfBirth).toBe('1990-03-12');
    expect(await rowsOf(id)).toHaveLength(0);
  });

  it('only one of two people at once is saved', async () => {
    const id = await makeClaim(waiting);
    const both = await Promise.all([
      correct(id),
      correct(id, { ...birth, values: { dateOfBirth: '1990-03-22' } }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await rowsOf(id)).toHaveLength(1);
  });

  it('is for managers and case managers, GPR claims, after submission', async () => {
    const id = await makeClaim(waiting);
    expect((await correct(id, birth, callerToken)).status).toBe(403);
    expect((await admin(id, '', undefined, token)).status).toBe(403);
    expect((await correct(id, birth, managerToken)).status).toBe(200);
    const draft = await makeClaim({ ...waiting, status: 'draft' });
    expect((await correct(draft)).status).toBe(409);
    const bav = await makeClaim({ ...waiting, caseType: 'bav_cashout' });
    expect((await correct(bav)).status).toBe(400);
  });
});

describe('preview', () => {
  it('names the papers and the next step and changes nothing', async () => {
    const id = await makeClaim({ signatureId: await sign() });
    await addFile(id, 'certified_id_form');
    const r = await admin(id, '/preview', birth);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.identity).toMatchObject({
      stage: 'with_firm',
      rebuilt: ['Cover letter', 'V0901 application'],
      signed: [
        'Power of attorney',
        'A1002 certificate of life and nationality',
      ],
      nextStep: expect.stringMatching(/held at once/),
      warnings: [
        expect.stringMatching(/eligibility check used the old date of birth/),
        expect.stringMatching(/VSNR/),
      ],
    });
    expect((await claimOf(id)).dateOfBirth).toBe('1990-03-12');
    expect(await rowsOf(id)).toHaveLength(0);
  });
});

describe('new signatures', () => {
  it('the pack never puts the old signature under the new data', async () => {
    const build = vi.spyOn(drvPack, 'buildSubmissionPack');
    const id = await makeClaim({ signatureId: await sign() });
    await addFile(id, 'certified_id_form');
    const { history } = await saved(id);
    const preview = async () => {
      await LawFirmService.buildPack(await claimOf(id), managerId, {
        aktenzeichen: 'AZ-1',
        date: new Date(),
        preview: true,
      });
      return build.mock.lastCall![0];
    };
    const before = await preview();
    // Only the power of attorney shows the birth date.
    expect(before.renewed).toEqual({ poa: null });
    expect(before.certifiedA1002Pdf).toBeNull();
    for (const [key, role] of [
      ['poa', 'other'],
      ['a1002', 'certified_id_form'],
    ] as const) {
      const r = await admin(id, `/${history[0].id}/papers`, {
        key,
        evidenceDocumentId: await addFile(id, role),
        ...seen,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const after = await preview();
    expect(after.renewed?.poa).toBeInstanceOf(Uint8Array);
    expect(after.certifiedA1002Pdf).not.toBeNull();
  });

  it('a later online signature covers its papers, not the A1002', async () => {
    const id = await makeClaim({ ...waiting, signatureId: await sign() });
    await saved(id);
    expect(await signaturesMissing(id)).toBe(true);
    await patch(id, { signatureId: await sign() });
    expect(await signaturesMissing(id)).toBe(false);
  });

  it('block the release until each new paper is on file', async () => {
    const id = await makeClaim({ ...waiting, signatureId: await sign() });
    await addFile(id, 'certified_id_form');
    const { history } = await saved(id);
    const correctionId = history[0].id;
    expect(await openTasks(id)).toContain(
      'Sign again: the signed documents changed'
    );
    const approved = await approve(id);
    expect(approved).toEqual({ released: false, block: 'signatures_missing' });

    const paper = (key: string, evidenceDocumentId?: string) =>
      admin(id, `/${correctionId}/papers`, {
        key,
        evidenceDocumentId,
        ...seen,
      });
    // The old file is no proof, and an A1002 is the certified form only.
    expect((await paper('poa', evidence.get(id))).status).toBe(400);
    const poa = await addFile(id, 'other');
    expect((await paper('a1002', poa)).status).toBe(400);
    expect((await paper('poa', poa)).status).toBe(200);
    expect((await paper('poa', poa)).status).toBe(409);
    expect((await paper('a1310', poa)).status).toBe(404);
    const form = await addFile(id, 'certified_id_form');
    expect((await paper('a1002', form)).status).toBe(200);
    expect(await openTasks(id)).not.toContain(
      'Sign again: the signed documents changed'
    );
    // The new files are not in the approval yet; then a person releases it.
    expect(await releaseByPerson(id, managerId)).toMatchObject({
      released: false,
      block: 'files_changed',
    });
    await approve(id);
    expect(await releaseByPerson(id, managerId)).toMatchObject({
      released: true,
    });
  });

  it('block the direct route too', async () => {
    const id = await makeClaim({
      ...waiting,
      handlingRoute: 'direct',
      signatureId: await sign(),
    });
    await saved(id);
    await expect(
      DirectSubmissionService.release(id, { id: managerId } as never)
    ).rejects.toThrow(/newly signed or certified paper/);
  });
});

describe('with the law firm', () => {
  it('holds the case; the firm gets a new version, the old one stays', async () => {
    const id = await makeClaim();
    expect((await firm(id, '/package')).status).toBe(200);
    const state = await saved(id);
    expect(state.stage).toBe('with_firm');
    expect(state.history[0].supersededVersion).toBe(1);
    const [row] = await rowsOf(id);
    expect(row.holdId).not.toBeNull();
    expect((await firm(id, '/package')).status).toBe(400);

    // A second correction uses the same hold.
    await saved(id, {
      person: 'applicant',
      values: { passportNumber: 'X1111111' },
      shown: { passportNumber: 'X0000000' },
    });
    const holdId = (await rowsOf(id)).map((r) => r.holdId);
    expect(new Set(holdId).size).toBe(1);

    const holds = (path: string, body: object) =>
      call(
        `/api/admin/correction-holds/claims/${id}/${path}`,
        { method: 'POST', body: JSON.stringify(body) },
        caseToken
      );
    await holds('answer', {
      holdId: row.holdId,
      answer: 'not_posted',
      copiesSetAside: true,
      note: 'By phone',
    });
    await approve(id);
    const resumed = await holds('resume', { holdId: row.holdId });
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    expect((await firm(id)).body.claim.dataCorrected).toBe(true);
    expect((await firm(id, '/package')).status).toBe(200);
    const versions = await db
      .select()
      .from(submissionPackVersions)
      .where(eq(submissionPackVersions.claimId, id))
      .orderBy(submissionPackVersions.version);
    expect(versions.map((v) => [v.version, !!v.supersededAt])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(stored.has(versions[0].s3Key!)).toBe(true);
  });

  it('a posted application keeps pack, date and approval', async () => {
    const id = await makeClaim({ signatureId: await sign() });
    await firm(id, '/package');
    const at = new Date('2026-09-10T00:00:00Z');
    await patch(id, { lawFirmSubmittedAt: at });
    const before = await claimOf(id);
    const state = await saved(id);
    expect(state.history[0]).toMatchObject({ stage: 'posted', signed: [] });
    expect(await claimOf(id)).toMatchObject({
      dateOfBirth: '1990-03-21',
      lawFirmSubmittedAt: at,
      submissionPackS3Key: before.submissionPackS3Key,
      reviewStatus: 'approved',
      lawFirmStoppedAt: null,
    });
    expect(await openTasks(id)).toContain(
      'Posted before the correction: decide how to correct it'
    );
  });
});

describe('posted, recorded by staff only', () => {
  const POSTED = 'Posted before the correction: decide how to correct it';
  const record = (id: string) =>
    ClientUpdatesService.recordSubmission(
      id,
      { date: '2026-06-15' },
      { id: managerId, email: 'manager@example.com' }
    );

  it('keeps pack, release and approval; a manager decides', async () => {
    const id = await makeClaim({ signatureId: await sign() });
    await firm(id, '/package');
    await record(id);
    const before = await claimOf(id);
    const preview = await admin(id, '/preview', birth);
    expect(preview.body.identity).toMatchObject({
      stage: 'posted',
      signed: [],
    });
    const state = await saved(id);
    expect(state.stage).toBe('posted');
    expect(state.history[0]).toMatchObject({ stage: 'posted', signed: [] });
    expect(await claimOf(id)).toMatchObject({
      dateOfBirth: '1990-03-21',
      lawFirmSubmittedAt: null,
      lawFirmReleasedAt: before.lawFirmReleasedAt,
      submissionPackS3Key: before.submissionPackS3Key,
      reviewStatus: 'approved',
      lawFirmStoppedAt: null,
    });
    const [{ holdId }] = await rowsOf(id);
    expect(holdId).toBeNull();
    const tasks = await openTasks(id);
    expect(tasks.filter((t) => t === POSTED)).toHaveLength(1);
    expect(tasks).not.toContain(TASK);
  });

  it('also while the case is held and the firm did not answer', async () => {
    const id = await makeClaim({ signatureId: await sign() });
    await firm(id, '/package');
    await saved(id);
    await record(id);
    await patch(id, { reviewStatus: 'approved' });
    const state = await saved(id, newName);
    expect(state.history[0]).toMatchObject({ stage: 'posted', signed: [] });
    expect((await claimOf(id)).reviewStatus).toBe('approved');
    const tasks = await openTasks(id);
    expect(tasks.filter((t) => t === POSTED)).toHaveLength(1);
    expect(tasks).not.toContain(TASK);
  });
});

it('a new name leaves the payout alone and opens a task', async () => {
  const id = await makeClaim({
    ...waiting,
    accountHolderName: 'Asha Specimen',
  });
  await saved(id, {
    person: 'applicant',
    values: { lastName: 'Example' },
    shown: { lastName: 'Specimen' },
  });
  expect(await claimOf(id)).toMatchObject({
    lastName: 'Example',
    accountHolderName: 'Asha Specimen',
  });
  expect(await openTasks(id)).toContain(
    'Name corrected: check the payout details'
  );
});

it('keeps the applicant and the late spouse apart', async () => {
  const id = await makeClaim({
    ...waiting,
    claimType: 'surviving_spouse',
    lateSpouse: {
      firstName: 'Ravi',
      lastName: 'Specimen',
      dateOfBirth: '1985-01-02',
    } as never,
  });
  const state = await saved(id, {
    person: 'deceased',
    values: { dateOfBirth: '1985-02-01' },
    shown: { dateOfBirth: '1985-01-02' },
  });
  expect(state.persons.map((p: { person: string }) => p.person)).toEqual([
    'applicant',
    'deceased',
  ]);
  const now = await claimOf(id);
  expect(now.dateOfBirth).toBe('1990-03-12');
  expect(now.lateSpouse).toEqual({
    firstName: 'Ravi',
    lastName: 'Specimen',
    dateOfBirth: '1985-02-01',
  });
  const passport = await correct(id, {
    person: 'deceased',
    values: { passportNumber: 'X2' },
    shown: { passportNumber: null },
  });
  expect(passport.status).toBe(400);
});

const TASK = 'Sign again: the signed documents changed';
const newName = {
  person: 'applicant',
  values: { lastName: 'Example' },
  shown: { lastName: 'Specimen' },
};
const confirm = async (id: string, correctionId: string, key: string) =>
  admin(id, `/${correctionId}/papers`, {
    ...seen,
    key,
    evidenceDocumentId: await addFile(
      id,
      key === 'a1002' ? 'certified_id_form' : 'other'
    ),
  });
const route = (id: string, handlingRoute: 'direct' | 'law_firm') =>
  ClaimsApplicationService.setHandlingRoute(id, managerId, {
    handlingRoute,
    note: 'x',
  } as never);
const actor = () => ({ id: managerId }) as never;
/** Sample bank details as in the tests of the direct pack. */
const bank = {
  bankName: 'Commerzbank',
  bankCity: 'Köln',
  iban: 'DE89370400440532013000',
};

describe('an old signature on another route or paper', () => {
  it('scans for the law firm do not open the direct pack', async () => {
    const id = await makeClaim({
      ...waiting,
      ...bank,
      accountHolderName: 'Asha Example',
      signatureId: await sign(),
    });
    await addFile(id, 'certified_id_form');
    const { history } = await saved(id, newName);
    await confirm(id, history[0].id, 'a1310');
    await confirm(id, history[0].id, 'poa');
    await admin(id, `/${history[0].id}/papers`, {
      key: 'a1002',
      evidenceDocumentId: await addFile(id, 'certified_id_form'),
      ...seen,
    });
    expect(await signaturesMissing(id)).toBe(false);

    await route(id, 'direct');
    expect(await signaturesMissing(id)).toBe(true);
    const build = vi.spyOn(directPack, 'buildDirectSubmissionPack');
    const state = await DirectSubmissionService.generate(id, actor());
    expect(build.mock.lastCall![0].client).toMatchObject({
      lastName: 'Example',
      signaturePng: null,
    });
    expect(state.pack?.signed).toBe(false);
    await expect(DirectSubmissionService.release(id, actor())).rejects.toThrow(
      /newly signed or certified paper/
    );
    // Visibly stuck, and the task says what staff can do today.
    const [task] = (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter((t) => t.status === 'open' && t.title === TASK);
    expect(task.detail).toMatch(/under “Sign again”/);
    const now = (await admin(id)).body.identity.history[0].signed;
    expect(
      now.filter((d: { settledAt: string | null }) => !d.settledAt)
    ).toEqual([expect.objectContaining({ key: 'direct_forms' })]);

    // Back at the law firm the confirmed scans count again.
    await route(id, 'law_firm');
    expect(await signaturesMissing(id)).toBe(false);
    expect(await openTasks(id)).not.toContain(TASK);
  });

  it('another nationality needs a signature on the new reply form', async () => {
    const id = await makeClaim({
      ...waiting,
      nationality: 'TH',
      signatureId: await sign(),
    });
    const change = {
      person: 'applicant',
      values: { nationality: 'IN' },
      shown: { nationality: 'TH' },
    };
    const preview = (await admin(id, '/preview', change)).body.identity;
    expect(preview.signed).toEqual([expect.stringMatching(/Reply form/)]);
    expect(preview.warnings.join()).toMatch(/eligibility check/);

    const { history } = await saved(id, change);
    expect(await openTasks(id)).toContain(TASK);
    const build = vi.spyOn(drvPack, 'buildSubmissionPack');
    const pack = async () => {
      await LawFirmService.buildPack(await claimOf(id), managerId, {
        aktenzeichen: 'AZ-1',
        date: new Date(),
        preview: true,
      });
      return build.mock.lastCall![0];
    };
    expect((await pack()).renewed).toEqual({ reply: null });
    expect(await approve(id)).toEqual({
      released: false,
      block: 'signatures_missing',
    });
    expect((await confirm(id, history[0].id, 'reply')).status).toBe(200);
    expect((await pack()).renewed?.reply).toBeInstanceOf(Uint8Array);
    expect(await signaturesMissing(id)).toBe(false);
    expect(await openTasks(id)).not.toContain(TASK);
  });

  it('corrected while closed: opened again it still needs them', async () => {
    const id = await makeClaim({
      ...waiting,
      status: 'rejected',
      signatureId: await sign(),
    });
    expect((await correct(id, newName, managerToken)).status).toBe(200);
    expect(await openTasks(id)).not.toContain(TASK);
    await patch(id, { status: 'processing' });
    expect(await signaturesMissing(id)).toBe(true);
    const { history } = (await admin(id)).body.identity;
    for (const { key } of history[0].signed)
      expect((await confirm(id, history[0].id, key)).status).toBe(200);
    expect(await signaturesMissing(id)).toBe(false);
  });
});

describe('posted, and the date is still missing', () => {
  const answer = (id: string, holdId: string, body: object) =>
    call(
      `/api/admin/correction-holds/claims/${id}/answer`,
      { method: 'POST', body: JSON.stringify({ holdId, note: 'x', ...body }) },
      managerToken
    );

  it('asks for no signature and starts no check', async () => {
    const id = await makeClaim({ signatureId: await sign() });
    await firm(id, '/package');
    await saved(id);
    const [{ holdId }] = await rowsOf(id);
    expect(await openTasks(id)).toContain(TASK);
    expect((await answer(id, holdId!, { answer: 'posted' })).status).toBe(200);
    expect(await openTasks(id)).not.toContain(TASK);
    await patch(id, { reviewStatus: 'approved' });

    const state = await saved(id, newName);
    expect(state.stage).toBe('posted');
    expect(state.history[0]).toMatchObject({ stage: 'posted', signed: [] });
    expect((await claimOf(id)).reviewStatus).toBe('approved');
    expect(await openTasks(id)).not.toContain(TASK);

    // Taken back: a new pack is due after all, and so are the signatures.
    await answer(id, holdId!, { answer: 'not_posted', copiesSetAside: true });
    expect(await openTasks(id)).toContain(TASK);
  });

  it('taken back after a correction: a new ATLAES check before resuming', async () => {
    const id = await makeClaim({ signatureId: await sign() });
    await firm(id, '/package');
    const hold = (path: string, body: object) =>
      call(
        `/api/admin/correction-holds/claims/${id}/${path}`,
        { method: 'POST', body: JSON.stringify(body) },
        managerToken
      );
    const opened = await hold('open', { reason: 'x' });
    const holdId = opened.body.correctionHold.open.id;
    await approve(id);
    await answer(id, holdId, { answer: 'posted' });
    const { history } = await saved(id, newName);
    expect((await claimOf(id)).reviewStatus).toBe('approved');

    const no = { answer: 'not_posted', copiesSetAside: true };
    expect((await answer(id, holdId, no)).status).toBe(200);
    expect(await claimOf(id)).toMatchObject({
      reviewStatus: 'pending',
      reviewApprovedBy: null,
    });
    const missing = (await admin(id)).body.identity.history[0].signed;
    expect(missing.length).toBeGreaterThan(0);
    for (const { key } of missing)
      expect((await confirm(id, history[0].id, key)).status).toBe(200);
    const early = await hold('resume', { holdId });
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/ATLAES check/);
    await approve(id);
    // The same answer again does not start another check.
    await answer(id, holdId, no);
    expect((await hold('resume', { holdId })).status).toBe(200);
  });

  it('the recorded posting closes the task', async () => {
    const id = await makeClaim({ signatureId: await sign() });
    await firm(id, '/package');
    await saved(id);
    await db.delete(staffTasks).where(eq(staffTasks.claimId, id));
    const [{ holdId }] = await rowsOf(id);
    await answer(id, holdId!, { answer: 'not_posted' });
    expect(await openTasks(id)).toContain(TASK);
    await answer(id, holdId!, { answer: 'posted' });
    const r = await firm(id, '/events', {
      method: 'POST',
      body: JSON.stringify({ event: 'submitted', date: '2026-09-10' }),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await openTasks(id)).not.toContain(TASK);
  });
});

it('a correction and a direct release at once: never both', async () => {
  for (let i = 0; i < 5; i++) {
    const id = await makeClaim({
      ...waiting,
      ...bank,
      accountHolderName: 'Asha Specimen',
      handlingRoute: 'direct',
      signatureId: await sign(),
    });
    await addFile(id, 'certified_id_form');
    await DirectSubmissionService.generate(id, actor());
    const [released, corrected] = await Promise.all([
      DirectSubmissionService.release(id, actor()).then(
        () => true,
        (e: Error) => e.message
      ),
      correct(id, newName).then((r) => r.status),
    ]);
    expect([released === true, corrected === 200]).toEqual(
      corrected === 200 ? [false, true] : [true, false]
    );
  }
});
