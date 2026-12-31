/**
 * Survivor packs against PostgreSQL (launch task 182): off, nothing of a
 * surviving spouse reaches the law firm; on, the claim goes the way of
 * every other one; off again, the firm cannot take the pack.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import * as mail from '../services/email';
import { AuthService } from '../utils/auth';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { opsSettings } from '../drizzle/schema/ops-settings';
import {
  auditLogs,
  documents,
  lawFirms,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import * as drvPack from '../services/drv-pack/pack';
import { ClaimReviewService } from '../services/claim-review';
import { ask, state as signingState } from '../services/document-signing';
import { packOutOfDate } from '../services/document-signing/pack-current';
import { recordOrderSignature } from '../services/document-signing/store';
import { DrvPackDataService } from '../services/drv-pack-data-admin';
import { releaseByPerson } from '../services/firm-release';
import { getLateSpouse } from '../services/late-spouse-admin';
import { LawFirmService } from '../services/law-firm';
import { readyToRelease } from '../services/staff-tasks/release-ready';
import { V0901AnswersService } from '../services/v0901-answers-admin';
import { addClaimFile, passChecks } from '../test/review-checks';
import survivorPack from './survivor-pack-admin';

const tag = `sp${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/admin/survivor-pack', survivorPack);

const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};
const claimIds: string[] = [];
let firmId = '';
let pdf: Buffer;

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const LATE_SPOUSE = {
  firstName: 'Ravi',
  lastName: 'Muster',
  dateOfBirth: '1985-05-20',
  placeOfBirth: 'Mumbai',
  nationality: 'IN',
  gender: 'male' as const,
  dateOfDeath: '2025-08-09',
  causeOfDeath: 'Test cause',
  deathFromAccident: false,
};
const CERTIFICATES = [
  'death_certificate',
  'marriage_certificate',
  'deceased_passport',
];

const turn = async (enabled: boolean | null) => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'survivor_packs'));
  if (enabled !== null)
    await db
      .insert(opsSettings)
      .values({ key: 'survivor_packs', value: { enabled } });
};
const row = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];

/** Everything on the claim, checked and approved; not released. */
async function makeClaim(
  extra: Partial<typeof claimsTable.$inferInsert> = {},
  files = CERTIFICATES
): Promise<string> {
  const signedAt = new Date();
  const [signature] = await db
    .insert(signatures)
    .values({ userId: ids.client, signatureData: PNG, createdAt: signedAt })
    .returning();
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      claimType: 'surviving_spouse',
      lateSpouse: LATE_SPOUSE,
      marriageCertificateIssueDate: '2025-09-01',
      status: 'submitted',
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
      vsnr: '65200585M512',
      sex: 'female',
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      reviewStatus: 'pending',
      reviewStatusAt: signedAt,
      submittedAt: signedAt,
      signatureId: signature.id,
      ...extra,
    })
    .returning();
  claimIds.push(claim.id);
  await db.transaction((tx: any) => recordOrderSignature(tx, claim, signedAt));
  for (const role of ['passport', 'certified_id_form', ...files])
    await addClaimFile(claim.id, role, signedAt);
  await passChecks(claim.id, ids.manager);
  await ClaimReviewService.approve(claim.id, ids.manager);
  return claim.id;
}
const manager = () => ({
  id: ids.manager,
  role: 'manager' as const,
  email: `${tag}-manager@example.com`,
});
const release = async (id: string) => {
  const r = await releaseByPerson(id, ids.manager);
  await db
    .update(claimsTable)
    .set({ lawFirmRef: 'AZ-1' })
    .where(eq(claimsTable.id, id));
  return r;
};
const download = (id: string) =>
  LawFirmService.getDownloadForFirm(firmId, id, ids.manager, 'package');
async function call(as: string, method: string, id: string, body?: object) {
  const res = await app.request(`/api/admin/survivor-pack/claims/${id}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[as]}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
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
  for (const name of ['client', 'manager', 'caller']) {
    const role = name === 'client' ? 'user' : 'admin';
    const [u] = await db
      .insert(users)
      .values({
        email: `${tag}-${name}@example.com`,
        emailVerified: true,
        authProvider: 'magic_link',
        role,
      })
      .returning();
    ids[name] = u.id;
    tokens[name] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken;
  }
  await db.insert(staffRoles).values({ userId: ids.caller, role: 'caller' });
});
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(true);
  vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockResolvedValue(true);
  vi.spyOn(mail, 'sendClaimCorrectionRequestEmail').mockResolvedValue(true);
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  vi.spyOn(s3, 'deleteFile').mockResolvedValue(undefined as never);
  vi.spyOn(s3, 'downloadFile').mockImplementation(async () => pdf);
  vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://files.example/x');
  await turn(null);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await turn(null);
  await db
    .delete(claimDocuments)
    .where(inArray(claimDocuments.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(eq(documents.userId, ids.client));
  await db.delete(signatures).where(eq(signatures.userId, ids.client));
  const all = Object.values(ids);
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, all));
});

it.each([null, false])(
  'off (%s): by hand, not released, no task, nothing to sign',
  async (enabled) => {
    await turn(enabled);
    const id = await makeClaim();
    expect(await release(id)).toMatchObject({
      released: false,
      block: 'survivor_pack',
    });
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
    expect(await readyToRelease(db, id)).toBe(false);
    expect((await ClaimReviewService.getState(id)).release.block).toBe(
      'survivor_pack'
    );
    await expect(
      LawFirmService.buildPack(await row(id), ids.manager, {
        aktenzeichen: 'AZ-1',
        date: new Date(),
        preview: true,
      })
    ).rejects.toThrow();
    await expect(
      ask(id, { message: 'Please sign again.' }, manager())
    ).rejects.toThrow(/by hand/);
    expect((await getLateSpouse(id)).packByHand).toBe(true);
    expect((await DrvPackDataService.get(id)).lateSpouseIsInsured).toBe(false);
    expect((await call('manager', 'GET', id)).body.applicable).toBe(false);
  }
);

it('on: released after the check, and the firm gets the survivor pack', async () => {
  await turn(true);
  const id = await makeClaim();
  expect(await readyToRelease(db, id)).toBe(true);
  expect(await release(id)).toMatchObject({ released: true });

  const build = vi.spyOn(drvPack, 'buildSubmissionPack');
  expect((await download(id))?.fileName).toContain('Specimen');
  const input = build.mock.calls[0][0];
  expect(input.client.survivor).toMatchObject({
    firstName: 'Ravi',
    dateOfDeath: '2025-08-09',
  });
  expect(input.extraDocuments?.map((d) => d.label)).toEqual([
    'Sterbeurkunde',
    'Heiratsurkunde',
    'Kopie des Reisepasses der verstorbenen Person',
  ]);
  const { manifest } = await build.mock.results[0].value;
  expect(manifest.replyType).toBe('none');
  expect((await row(id)).submissionPackS3Key).toBeTruthy();
  expect(await packOutOfDate(id)).toBe(false);

  const signing = await signingState(id, manager());
  expect(signing.documents.map((d) => d.paper)).not.toContain('reply');
  expect((await getLateSpouse(id)).packByHand).toBe(false);
  expect(await DrvPackDataService.get(id)).toMatchObject({
    lateSpouseIsInsured: true,
    missing: [],
  });

  // Another late spouse's detail: the pack the firm has is an old one.
  await db
    .update(claimsTable)
    .set({ lateSpouse: { ...LATE_SPOUSE, dateOfDeath: '2025-08-10' } })
    .where(eq(claimsTable.id, id));
  expect(await packOutOfDate(id)).toBe(true);
});

it('switched off again: the firm cannot take the pack it had', async () => {
  await turn(true);
  const id = await makeClaim();
  await release(id);
  await download(id);
  await turn(false);
  expect(await packOutOfDate(id)).toBe(true);
  await expect(download(id)).rejects.toThrow(/^Invalid download/);
  await turn(true);
  expect(await packOutOfDate(id)).toBe(false);
});

it('switched off between release and first download: refused', async () => {
  await turn(true);
  const id = await makeClaim();
  await release(id);
  await turn(false);
  await expect(download(id)).rejects.toThrow();
  expect((await row(id)).submissionPackS3Key).toBeNull();
});

it('a certificate that is missing or unreadable stops the download', async () => {
  await turn(true);
  const id = await makeClaim({}, ['death_certificate', 'deceased_passport']);
  await release(id);
  await expect(download(id)).rejects.toThrow(
    /^Invalid download: .*marriage certificate/
  );
  expect((await row(id)).submissionPackS3Key).toBeNull();
  // Staff can still look at it, and are told.
  const preview = await LawFirmService.buildPack(await row(id), ids.manager, {
    aktenzeichen: 'AZ-1',
    date: new Date(),
    preview: true,
  });
  expect((preview as any).manifest.warnings.join()).toContain(
    'marriage certificate'
  );

  await addClaimFile(id, 'marriage_certificate');
  vi.spyOn(s3, 'downloadFile').mockImplementation(async (key) => {
    if (key.includes('death_certificate')) throw new Error('gone');
    return pdf;
  });
  await expect(download(id)).rejects.toThrow(/death certificate/);
});

it('the direct route stays closed for a surviving spouse', async () => {
  await turn(true);
  const id = await makeClaim();
  await db
    .update(claimsTable)
    .set({ handlingRoute: 'direct' })
    .where(eq(claimsTable.id, id));
  expect((await getLateSpouse(id)).packByHand).toBe(true);
  expect((await call('manager', 'GET', id)).body.applicable).toBe(false);
});

it('staff answer the two questions until the pack is frozen', async () => {
  await turn(true);
  const id = await makeClaim();
  await V0901AnswersService.update(id, ids.manager, {
    foreignContributions: true,
  });
  const answers = { maritalStatus: 'Test', otherSurvivors: false };
  expect((await call('caller', 'PUT', id, answers)).status).toBe(403);
  expect((await call('client', 'GET', id)).status).toBe(403);
  expect(
    (await call('manager', 'PUT', id, { maritalStatus: 'Test' })).status
  ).toBe(400);
  const saved = await call('manager', 'PUT', id, answers);
  expect(saved.status).toBe(200);
  expect(saved.body).toMatchObject({ applicable: true, ...answers });
  // Next to the other answers, which stay; and the other way round.
  expect((await row(id)).v0901Answers).toEqual({
    foreignContributions: true,
    survivor: answers,
  });
  await V0901AnswersService.update(id, ids.manager, {
    foreignContributions: null,
  });
  expect((await call('manager', 'GET', id)).body).toMatchObject(answers);
  const logged = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.resourceId, id));
  expect(
    logged.filter((l) => l.action === 'claim_v0901_answers_updated')
  ).toHaveLength(3);

  await release(id);
  await download(id);
  const frozen = await call('manager', 'PUT', id, answers);
  expect(frozen.status).toBe(409);
  expect(frozen.body.error).toMatch(/frozen/);
  await turn(false);
  expect((await call('manager', 'PUT', id, answers)).status).toBe(409);
});

it('an own refund does not notice the setting', async () => {
  const id = await makeClaim(
    { claimType: 'own_refund', lateSpouse: null, germanContributionMonths: 38 },
    []
  );
  await release(id);
  await download(id);
  await turn(true);
  expect(await packOutOfDate(id)).toBe(false);
  await turn(false);
  expect(await packOutOfDate(id)).toBe(false);
  expect(
    (
      await call('manager', 'PUT', id, {
        maritalStatus: null,
        otherSurvivors: null,
      })
    ).status
  ).toBe(409);
});
