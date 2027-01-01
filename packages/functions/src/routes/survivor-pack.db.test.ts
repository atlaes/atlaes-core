/**
 * Survivor packs against PostgreSQL (launch task 182): off, nothing of a
 * surviving spouse reaches the law firm; on, the claim goes the way of
 * every other one; off again, the firm cannot take the pack.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { and, eq, inArray } from 'drizzle-orm';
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
import { staffTasks } from '../drizzle/schema/staff-tasks';
import * as coverLetter from '../services/drv-pack/cover-letter';
import * as drvPack from '../services/drv-pack/pack';
import { SURVIVOR_ITEM } from '../services/claim-check-rules';
import { ClaimReviewService } from '../services/claim-review';
import {
  ask,
  confirm,
  signingFor,
  state as signingState,
} from '../services/document-signing';
import { packOutOfDate } from '../services/document-signing/pack-current';
import { recordOrderSignature } from '../services/document-signing/store';
import { DrvPackDataService } from '../services/drv-pack-data-admin';
import { OTHER_COUNTRIES_FROM } from '../services/manual-application/rules';
import { recordManualApplication } from '../services/manual-application';
import {
  formOpen,
  syncManualTasks,
} from '../services/manual-application/state';
import { releaseByPerson } from '../services/firm-release';
import { getLateSpouse } from '../services/late-spouse-admin';
import { LawFirmService } from '../services/law-firm';
import { setUpdateStart } from '../test/update-start';
import { watchReleases } from '../services/a1002-watch';
import { readyToRelease } from '../services/staff-tasks/release-ready';
import { V0901AnswersService } from '../services/v0901-answers-admin';
import { addClaimFile, checksFor, passChecks } from '../test/review-checks';
import * as abmeldungOcr from '../services/abmeldung-ocr';
import { AbmeldungAdminService } from '../services/abmeldung-admin';
import { packWarnings } from '../../../../apps/admin/lib/pack-warnings';
import { corsMiddleware } from '../middleware/cors';
import claimReview from './claim-review-admin';
import integrations from './integrations-admin';
import survivorPack from './survivor-pack-admin';

const tag = `sp${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.use('*', corsMiddleware);
app.route('/api/admin/survivor-pack', survivorPack);
app.route('/api/admin/review', claimReview);
app.route('/api/admin/integrations', integrations);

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
  svNummer: '65200585M512',
  germanStreet: 'Musterstraße 1',
  germanPostalCode: '10115',
  germanCity: 'Berlin',
  moveOutDate: '2023-01-31',
};
/** The client's own data, from an own refund begun first. */
const CLIENTS_OWN = {
  svNummer: '65120390S512',
  vsnr: '65120390S512',
  germanStreet: 'Clientweg 9',
  germanPostalCode: '20095',
  germanCity: 'Hamburg',
  moveOutDate: '2024-06-30',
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
      ...CLIENTS_OWN,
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
  await checkAgain(claim.id);
  return claim.id;
}
async function checkAgain(id: string) {
  await passChecks(id, ids.manager);
  await ClaimReviewService.approve(id, ids.manager);
}
const patchSpouse = async (
  id: string,
  extra: Partial<Record<keyof typeof LATE_SPOUSE, undefined | string>>
) =>
  db
    .update(claimsTable)
    .set({ lateSpouse: { ...LATE_SPOUSE, ...extra } as never })
    .where(eq(claimsTable.id, id));
const pointOf = async (id: string) =>
  (await checksFor(id)).states.find((s) => s.key === SURVIVOR_ITEM);
const tasksOf = (id: string) =>
  db.select().from(staffTasks).where(eq(staffTasks.claimId, id));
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

// As on staging: the update came before the wider rule.
const STAGING_START = new Date(OTHER_COUNTRIES_FROM.getTime() - 3 * 86_400_000);
let startBefore: Date | null = null;
beforeAll(async () => {
  startBefore = await setUpdateStart(STAGING_START);
});
afterAll(async () => {
  await setUpdateStart(startBefore);
});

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
  expect(input.client).toMatchObject({
    vsnr: '65200585M512',
    lastGermanAddress: 'Musterstraße 1, 10115 Berlin',
    dateLeftGermany: '2023-01-31',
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

it('a missing or unreadable certificate stops the release and the download', async () => {
  await turn(true);
  const id = await makeClaim({}, ['death_certificate', 'deceased_passport']);
  const refused = await release(id);
  expect(refused).toMatchObject({
    released: false,
    block: 'enclosures_missing',
  });
  expect(refused.message).toMatch(/marriage certificate/);
  // The reason is on the claim page before anybody tries.
  expect((await ClaimReviewService.getState(id)).release).toMatchObject({
    block: 'enclosures_missing',
    blockMessage: expect.stringMatching(/marriage certificate/),
  });

  // No daily reminder to release what cannot be released.
  expect(await readyToRelease(db, id)).toBe(false);
  await watchReleases();
  const reminders = async () =>
    (await tasksOf(id)).filter(
      (t) => t.type === 'firm_release' && t.status === 'open'
    );
  expect(await reminders()).toHaveLength(0);
  await addClaimFile(id, 'marriage_certificate');
  await watchReleases();
  expect(await reminders()).toHaveLength(1);
  await db
    .delete(claimDocuments)
    .where(
      and(
        eq(claimDocuments.claimId, id),
        eq(claimDocuments.documentRole, 'marriage_certificate')
      )
    );

  const broken = await makeClaim();
  const read = vi.spyOn(s3, 'downloadFile').mockRejectedValue(new Error('x'));
  expect(await release(broken)).toMatchObject({
    released: false,
    block: 'enclosures_missing',
  });
  read.mockImplementation(async () => pdf);

  // Lost after the release: the firm is refused, and ATLAES is told.
  await db
    .update(claimsTable)
    .set({ lawFirmReleasedAt: new Date() })
    .where(eq(claimsTable.id, id));
  await expect(download(id)).rejects.toThrow(
    /^Invalid download: .*marriage certificate/
  );
  expect((await row(id)).submissionPackS3Key).toBeNull();
  const notices = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.resourceId, id));
  expect(
    notices.find((n) => n.action === 'law_firm_notice_data_missing')?.details
  ).toMatchObject({ key: expect.stringMatching(/marriage certificate/) });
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

  // The answers changed what the pack warns about: checked again first.
  expect(await release(id)).toMatchObject({ block: 'files_changed' });
  expect((await row(id)).reviewStatus).toBe('pending');
  await checkAgain(id);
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

it('never prints the client’s own number, address or date for the late spouse', async () => {
  await turn(true);
  const id = await makeClaim();
  const released = await release(id);
  expect(released.released).toBe(true);
  // The case screen and the list of the firm say whose number it is.
  const detail: any = await LawFirmService.getCaseDetailForFirm(firmId, id, {
    letters: true,
    payouts: false,
  } as never);
  const field = (key: string) =>
    [
      ...detail.claim.copyFields.details,
      ...detail.claim.copyFields.german,
    ].find((f: any) => f.key === key);
  expect(field('identifier')).toMatchObject({
    label: expect.stringMatching(/versicherten Person/),
    value: '65200585M512',
  });
  expect(field('leftGermany')).toMatchObject({
    label: expect.stringMatching(/versicherten Person/),
    value: '31.01.2023',
  });

  for (const [empty, words] of [
    ['svNummer', 'insurance number'],
    ['germanStreet', 'last German address'],
    ['germanPostalCode', 'postal code of the last German address'],
    ['moveOutDate', 'date of leaving Germany'],
  ] as const) {
    const other = await makeClaim();
    await patchSpouse(other, { [empty]: undefined });
    const r = await release(other);
    // The signed A1310 shows the number: without it that comes first.
    expect(r).toMatchObject({
      released: false,
      block: empty === 'svNummer' ? 'signatures_missing' : 'pack_data_missing',
    });
    expect((await DrvPackDataService.get(other)).missing).toEqual([
      expect.stringContaining(`late spouse: ${words}`),
    ]);
    expect((await pointOf(other))?.incomplete).toBe(true);
  }
});

it('staff complete the late spouse’s data without touching the client’s', async () => {
  await turn(true);
  const id = await makeClaim();
  await patchSpouse(id, { germanStreet: undefined, moveOutDate: undefined });
  const saved = await DrvPackDataService.update(id, ids.manager, {
    germanStreet: 'Neue Straße 2',
    leftGermanyUnknown: true,
  });
  expect(saved).toMatchObject({
    missing: [],
    leftGermanyUnknown: true,
    values: { germanStreet: 'Neue Straße 2', moveOutDate: null },
  });
  const after = await row(id);
  expect(after.lateSpouse).toMatchObject({ germanStreet: 'Neue Straße 2' });
  expect(after).toMatchObject({
    germanStreet: CLIENTS_OWN.germanStreet,
    moveOutDate: CLIENTS_OWN.moveOutDate,
  });
});

it('the warnings are in the preview and have to be checked before the approval', async () => {
  await turn(true);
  const id = await makeClaim();
  const res = await app.request(`/api/admin/review/claims/${id}/preview-pack`, {
    headers: {
      Authorization: `Bearer ${tokens.manager}`,
      Origin: 'http://localhost:3000',
    },
  });
  expect(res.status).toBe(200);
  // Without this the browser hides the header from the claim page.
  expect(res.headers.get('access-control-expose-headers')).toMatch(
    /X-Pack-Warnings/i
  );
  const warnings = packWarnings(res.headers.get('x-pack-warnings'));
  expect(warnings.join('\n')).toContain('marital status is empty');
  const point = await pointOf(id);
  expect(point?.label).toContain('marital status is empty');
  expect(point?.label).toContain('65200585M512');

  // Another number: the approval is not worth anything for it.
  await DrvPackDataService.update(id, ids.manager, { vsnr: '65120390S512' });
  expect((await pointOf(id))?.answer).toBeNull();
  expect(await release(id)).toMatchObject({
    released: false,
    block: 'signatures_missing',
  });
});

it('approval is refused while the point is open', async () => {
  await turn(false);
  const id = await makeClaim({ vsnr: null, svNummer: null });
  expect(await pointOf(id)).toBeUndefined();
  await turn(true);
  expect(await release(id)).toMatchObject({ block: 'files_changed' });
  await expect(ClaimReviewService.approve(id, ids.manager)).rejects.toThrow(
    /not checked yet/
  );
  await checkAgain(id);
  expect(await release(id)).toMatchObject({ released: true });
});

it('sign again: changed data, asked, signed by the client, released, downloaded', async () => {
  await turn(true);
  const id = await makeClaim();
  await DrvPackDataService.update(id, ids.manager, { vsnr: '65200585M520' });
  expect(await release(id)).toMatchObject({ block: 'signatures_missing' });

  const { requestId, papers } = await ask(
    id,
    { message: 'Please sign again.' },
    manager()
  );
  expect(papers).toEqual(['a1310']);
  const shown = await signingFor(ids.client, requestId);
  expect(shown.state).toBe('open');
  const signed = await confirm(
    ids.client,
    requestId,
    shown.documents.map((d) => d.id)
  );
  expect(signed.state).toBe('signed');

  await checkAgain(id);
  expect(await release(id)).toMatchObject({ released: true });
  const build = vi.spyOn(drvPack, 'buildSubmissionPack');
  expect(await download(id)).toBeTruthy();
  expect(build.mock.calls[0][0].client.vsnr).toBe('65200585M520');
  expect(await packOutOfDate(id)).toBe(false);
});

it('switching off takes the request to sign back and tells staff about the pack', async () => {
  await turn(true);
  const waiting = await makeClaim();
  await DrvPackDataService.update(waiting, ids.manager, {
    vsnr: '65200585M520',
  });
  const { requestId } = await ask(
    waiting,
    { message: 'Please sign again.' },
    manager()
  );
  const built = await makeClaim();
  await release(built);
  await download(built);

  vi.mocked(mail.sendClaimCorrectionRequestEmail).mockClear();
  // As a manager does it on the settings page.
  const set = await app.request(
    '/api/admin/integrations/ops-settings/survivor_packs',
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${tokens.manager}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ enabled: false }),
    }
  );
  expect(set.status).toBe(200);
  await expect(signingFor(ids.client, requestId)).resolves.toMatchObject({
    state: 'outdated',
  });
  expect((await tasksOf(built)).map((t) => t.title)).toContainEqual(
    expect.stringMatching(/switched off/)
  );
  // The firm reads the real reason, not that details changed.
  await expect(download(built)).rejects.toThrow(/switched off/);
  expect(mail.sendClaimCorrectionRequestEmail).not.toHaveBeenCalled();
});

it('a deregistration certificate does not fill in the client’s address', async () => {
  await turn(true);
  const id = await makeClaim();
  await patchSpouse(id, { germanStreet: undefined, moveOutDate: undefined });
  vi.spyOn(abmeldungOcr, 'extractAbmeldungData').mockResolvedValue({
    success: true,
    data: { streetAddress: 'Clientweg 9', city: 'Hamburg' },
  } as never);
  const r = await AbmeldungAdminService.attach(
    id,
    ids.manager,
    new File([new Uint8Array(pdf)], 'a.pdf', { type: 'application/pdf' })
  );
  expect(r.filled).toEqual([]);
  expect(r.packNote).toMatch(/late spouse’s/);
  expect((await DrvPackDataService.get(id)).values.germanStreet).toBeNull();
});

it('a waived number: the release takes the client’s own off the claim', async () => {
  await turn(true);
  const id = await makeClaim({
    lateSpouse: { ...LATE_SPOUSE, svNummer: undefined },
    vsnrWaivedAt: new Date(),
  });
  expect((await row(id)).vsnr).toBe(CLIENTS_OWN.vsnr);
  expect(await release(id)).toMatchObject({ released: true });
  expect((await row(id)).vsnr).toBeNull();
});

it('two claims for one late spouse: staff read it, and no approval is lost', async () => {
  await turn(true);
  // Not the late spouse of the other tests here.
  const theirs = {
    ...LATE_SPOUSE,
    lastName: 'Doppel',
    svNummer: '65200585D512',
  };
  const first = await makeClaim({ lateSpouse: theirs });
  const hint = /Another open claim names the same late spouse/;
  expect((await pointOf(first))?.label).not.toMatch(hint);
  // Same number, or the same person without one.
  const second = await makeClaim({
    lateSpouse: { ...theirs, svNummer: undefined },
    vsnrWaivedAt: new Date(),
    firstName: 'Bela',
  });
  expect((await pointOf(second))?.label).toMatch(
    /names the same late spouse: Asha Specimen/
  );
  const seen = await pointOf(first);
  expect(seen?.label).toMatch(/names the same late spouse: Bela Specimen/);
  expect(seen?.answer).toBe('ok');
  expect(await release(first)).toMatchObject({ released: true });
});

// With the guard for Turkish citizens abroad (launch task 181).
const manualSwitch = async (enabled: boolean | null) => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'manual_application'));
  if (enabled !== null)
    await db
      .insert(opsSettings)
      .values({ key: 'manual_application', value: { enabled } });
};
const people = (client: string, spouse: string, country = 'TR') => ({
  nationality: client,
  currentCountry: country,
  lateSpouse: { ...LATE_SPOUSE, nationality: spouse },
  submittedAt: OTHER_COUNTRIES_FROM,
});
const preview = async (id: string) =>
  LawFirmService.buildPack(await row(id), ids.manager, {
    aktenzeichen: 'AZ-1',
    date: new Date(),
    preview: true,
  });
const openTasks = async (id: string) =>
  (await tasksOf(id)).filter((t) => t.status === 'open').map((t) => t.type);
async function recordForm(id: string, outcome: 'by_hand' | 'ordinary_form') {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([595.28, 841.89]).drawText('Form');
  const form = await doc.save();
  vi.spyOn(s3, 'downloadFile').mockImplementation(async (key) =>
    key.includes('/manual-application/') ? Buffer.from(form) : pdf
  );
  await recordManualApplication(id, ids.manager, {
    outcome,
    reason: 'Test',
    formName: 'E5816',
    file: new File([new Uint8Array(form)], 'form.pdf', {
      type: 'application/pdf',
    }),
  });
}

it.each([
  ['the client is Turkish', 'TR', 'IN', 'TR'],
  ['the late spouse was Turkish', 'IN', 'TR', 'TR'],
  ['they live in another country', 'TR', 'TR', 'IN'],
])('abroad, %s: no survivor pack', async (_, client, spouse, country) => {
  await turn(true);
  const id = await makeClaim(people(client, spouse, country));
  const sent = Object.keys(mail)
    .filter((k) => k.startsWith('send'))
    .map((k) => vi.spyOn(mail, k as never).mockResolvedValue(true as never));

  await expect(preview(id)).rejects.toThrow(/prepares this .*by hand/);
  expect(await release(id)).toMatchObject({
    released: false,
    block: 'manual_application',
  });
  for (let i = 0; i < 2; i++) {
    await watchReleases();
    await syncManualTasks();
  }
  expect(await openTasks(id)).toEqual(['application_by_hand']);

  // Released before the guard was there: the firm's download is refused.
  await db
    .update(claimsTable)
    .set({ lawFirmReleasedAt: new Date() })
    .where(eq(claimsTable.id, id));
  await expect(download(id)).rejects.toThrow(/prepares this .*by hand/);
  expect((await row(id)).submissionPackS3Key).toBeNull();
  for (const mailFn of sent) expect(mailFn).not.toHaveBeenCalled();
});

it.each([
  ['nobody is Turkish', 'IN', 'IN', 'TR'],
  ['nobody is Turkish, elsewhere', 'IN', 'IN', 'US'],
])('%s: the survivor pack as always', async (_, client, spouse, country) => {
  await turn(true);
  const id = await makeClaim(people(client, spouse, country));
  await syncManualTasks();
  expect(await openTasks(id)).not.toContain('application_by_hand');
  expect(await release(id)).toMatchObject({ released: true });
  const cover = vi.spyOn(coverLetter, 'renderCoverLetter');
  await download(id);
  expect(cover.mock.calls[0][1].intro).toContain('(V0901, Ziffer 1.2)');
  const m = (await row(id)).submissionPackManifest as any;
  expect(m.ownFormId).toBeUndefined();
  expect(m.warnings.join()).toContain('V0901 section 9.2');
});

it.each([
  [false, true, 'survivor_pack'],
  [false, false, 'survivor_pack'],
  [true, true, 'manual_application'],
  [true, false, null],
])('survivor packs %s, guard %s: %s', async (packs, guard, block) => {
  await turn(packs);
  await manualSwitch(guard);
  try {
    const id = await makeClaim(people('TR', 'TR'));
    await syncManualTasks();
    expect(await release(id)).toMatchObject({ released: !block, block });
    expect(await openTasks(id)).toEqual(guard ? ['application_by_hand'] : []);
  } finally {
    await manualSwitch(null);
  }
});

it('a form made by hand is in the survivor pack once, instead of the V0901', async () => {
  await turn(true);
  const id = await makeClaim(people('IN', 'TR'));
  expect((await pointOf(id))?.label).not.toContain('V0901 section');
  await recordForm(id, 'by_hand');
  // What was approved before the form came stays approved.
  expect((await pointOf(id))?.answer).toBe('ok');
  expect(await openTasks(id)).toEqual(['firm_release']);
  expect(await release(id)).toMatchObject({ released: true });

  const cover = vi.spyOn(coverLetter, 'renderCoverLetter');
  await download(id);
  expect(cover.mock.calls[0][1].intro).toContain('im Ausland (E5816) sowie');
  expect(cover.mock.calls[0][1].intro).not.toContain('V0901');
  const m = (await row(id)).submissionPackManifest as any;
  expect(m.ownFormId).toBeTruthy();
  expect(m.replyType).toBe('none');
  expect(m.documents.filter((d: any) => d.key === 'v0901')).toEqual([
    { key: 'v0901', label: 'E5816 Antrag auf Beitragserstattung', pages: 3 },
  ]);
  expect(m.documents.map((d: any) => d.label)).toEqual(
    expect.arrayContaining([
      'Sterbeurkunde',
      'Heiratsurkunde',
      'Kopie des Reisepasses der verstorbenen Person',
    ])
  );
  expect(m.warnings.join()).not.toContain('V0901 section');
  expect(m.warnings.join()).toContain('contribution time is not recorded');
  expect(await packOutOfDate(id)).toBe(false);
});

it('the recorded form ends with a change of the late spouse, not with the setting', async () => {
  await turn(false);
  const id = await makeClaim(people('IN', 'TR'));
  await recordForm(id, 'by_hand');
  for (const on of [true, false, true]) {
    await turn(on);
    expect(await formOpen(await row(id))).toBe(false);
  }
  await db
    .update(claimsTable)
    .set({
      lateSpouse: {
        ...LATE_SPOUSE,
        nationality: 'TR',
        dateOfDeath: '2025-08-10',
      },
    })
    .where(eq(claimsTable.id, id));
  expect(await formOpen(await row(id))).toBe(true);
});

it('“the V0901 is right” ends with another nationality of the late spouse', async () => {
  await turn(true);
  const id = await makeClaim(people('TR', 'IN'));
  await recordForm(id, 'ordinary_form');
  const now = async () => formOpen(await row(id));
  expect(await now()).toBe(false);
  await patchSpouse(id, { dateOfDeath: '2025-08-10' });
  expect(await now()).toBe(false);
  await patchSpouse(id, { nationality: 'TR' });
  expect(await now()).toBe(true);
});
