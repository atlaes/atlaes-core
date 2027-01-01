/**
 * Applications prepared by hand against PostgreSQL (launch task 181): a
 * Turkish citizen who lives outside Germany gets no pack with the V0901, on
 * neither route, until a manager recorded the form; what existed before
 * stays as it is. Made-up data; no file or mail leaves the test.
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
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFRawStream,
  PDFRef,
} from 'pdf-lib';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { claimRefilings } from '../drizzle/schema/claim-refilings';
import { claimsTable } from '../drizzle/schema/claims';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { manualApplications } from '../drizzle/schema/manual-applications';
import { opsSettings } from '../drizzle/schema/ops-settings';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimReviewService } from '../services/claim-review';
import { DirectSubmissionService } from '../services/direct-submission';
import { claimCase } from '../services/client-updates/case-columns';
import { ClientDetailsService } from '../services/client-details-admin';
import {
  ask,
  confirm,
  signingFor,
  state as signingState,
} from '../services/document-signing';
import { recordOrderSignature } from '../services/document-signing/store';
import { LawFirmService } from '../services/law-firm';
import { watchReleases } from '../services/a1002-watch';
import {
  OTHER_COUNTRIES_FROM,
  PREPARED_BY_HAND,
} from '../services/manual-application/rules';
import {
  formOpen,
  syncManualTasks,
} from '../services/manual-application/state';
import { OpsSettingsService } from '../services/ops-settings';
import { listOwnDocuments } from '../services/own-documents';
import { RefilingsService } from '../services/refilings';
import { blockedReasons } from '../services/refilings/blocked';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { addClaimFile, dateA1002, passChecks } from '../test/review-checks';
import { setUpdateStart } from '../test/update-start';
import admin from './admin';
import lawFirm from './law-firm';
import manual from './manual-applications-admin';

const tag = `ma${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/admin/manual-applications', manual);
app.route('/api/admin', admin);
app.route('/api/law-firm', lawFirm);

type Name = 'client' | 'manager' | 'case_manager' | 'firm';
const ids = {} as Record<Name, string>;
const tokens = {} as Record<Name, string>;
const claimIds: string[] = [];
let firmId = '';
let signatureId = '';
let pdf: Buffer;
let ownForm: Buffer;
const stored = new Map<string, Buffer>();

const pdfOf = async (pages: number, size: [number, number]) => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage(size).drawText('Specimen');
  return Buffer.from(await doc.save());
};

async function makeClaim(
  extra: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      signatureId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Deniz',
      lastName: 'Specimen',
      dateOfBirth: '1990-03-12',
      nationality: 'Turkish',
      passportNumber: 'U0000000',
      placeOfBirth: 'Izmir',
      currentAddressLine1: '1 Example Caddesi',
      currentCity: 'Izmir',
      currentPostalCode: '35000',
      currentCountry: 'TR',
      germanStreet: 'Musterstraße 1',
      germanPostalCode: '10115',
      germanCity: 'Berlin',
      moveOutDate: '2023-01-31',
      vsnr: '65120390S512',
      sex: 'female',
      germanContributionMonths: 38,
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      lawFirmRef: `${tag}-${claimIds.length}`,
      lawFirmAssignedAt: new Date(),
      reviewStatus: 'pending',
      reviewStatusAt: new Date(),
      submittedAt: new Date(),
      ...extra,
    })
    .returning();
  claimIds.push(claim.id);
  await addClaimFile(claim.id, 'passport');
  await addClaimFile(claim.id, 'certified_id_form');
  await dateA1002(claim.id, new Date());
  return claim.id;
}
/** Approved by the ATLAES check; nothing released. */
async function approved(extra: Parameters<typeof makeClaim>[0] = {}) {
  const id = await makeClaim(extra);
  await passChecks(id, ids.case_manager);
  await ClaimReviewService.approve(id, ids.case_manager);
  return id;
}
const released = (extra: Parameters<typeof makeClaim>[0] = {}) =>
  makeClaim({
    reviewStatus: 'approved',
    status: 'processing',
    lawFirmReleasedAt: new Date(),
    ...extra,
  });
const direct = {
  handlingRoute: 'direct',
  accountHolderName: 'Deniz Specimen',
  bankName: 'Specimen Bank',
  bankCity: 'Berlin',
  // The published example number.
  iban: 'DE89370400440532013000',
} as const;

const row = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const tasks = (id: string) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, id),
        eq(staffTasks.type, 'application_by_hand')
      )
    );
const openTypes = async (id: string) =>
  (
    await db
      .select({ type: staffTasks.type })
      .from(staffTasks)
      .where(and(eq(staffTasks.claimId, id), eq(staffTasks.status, 'open')))
  ).map((t: { type: string }) => t.type);
const setSwitch = (enabled: boolean) =>
  db
    .insert(opsSettings)
    .values({ key: 'manual_application', value: { enabled } })
    .onConflictDoUpdate({
      target: opsSettings.key,
      set: { value: { enabled } },
    });

async function call(who: Name, method: string, path: string, body?: FormData) {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[who]}` },
    body,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const release = (id: string) =>
  call('case_manager', 'POST', `/admin/claims/${id}/law-firm/release`);
const download = (id: string) =>
  call('firm', 'GET', `/law-firm/claims/${id}/package`);
const view = async (id: string) =>
  (await call('case_manager', 'GET', `/admin/manual-applications/claims/${id}`))
    .body.application;
function record(
  id: string,
  fields: {
    outcome?: string;
    reason?: string;
    formName?: string | null;
    file?: Buffer | null;
  } = {},
  who: Name = 'manager'
) {
  const form = new FormData();
  form.append('outcome', fields.outcome ?? 'by_hand');
  form.append('reason', fields.reason ?? 'Prepared on the other form');
  if (fields.formName !== null)
    form.append('formName', fields.formName ?? 'E5816');
  const file = fields.file === undefined ? ownForm : fields.file;
  if (file)
    form.append(
      'file',
      new File([new Uint8Array(file)], 'form.pdf', { type: 'application/pdf' })
    );
  return call(who, 'POST', `/admin/manual-applications/claims/${id}`, form);
}
const manifest = async (id: string) =>
  (await row(id)).submissionPackManifest as {
    ownFormId?: string;
    documents: { key: string; label: string; pages: number }[];
  };
const form = async (id: string) =>
  (await manifest(id)).documents.find((d) => d.key === 'v0901');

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
  pdf = await pdfOf(1, [400, 300]);
  // Three pages: no page count of the V0901.
  ownForm = await pdfOf(3, [595.28, 841.89]);
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, active: true })
    .returning();
  firmId = firm.id;
  for (const name of ['client', 'manager', 'case_manager', 'firm'] as const) {
    const role =
      name === 'client' ? 'user' : name === 'firm' ? 'law_firm' : 'admin';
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
    if (role === 'admin')
      await db.insert(staffRoles).values({ userId: u.id, role: name });
    tokens[name] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken;
  }
  await db
    .insert(lawFirmMembers)
    .values({ lawFirmId: firmId, userId: ids.firm });
  const [sig] = await db
    .insert(signatures)
    .values({
      userId: ids.client,
      signatureData:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    })
    .returning();
  signatureId = sig.id;
});

beforeEach(async () => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'manual_application'));
  vi.spyOn(s3, 'uploadFile').mockImplementation((async (
    key: string,
    bytes: Buffer
  ) => {
    stored.set(key, bytes);
  }) as never);
  vi.spyOn(s3, 'deleteFile').mockImplementation(async (key) => {
    stored.delete(key);
  });
  vi.spyOn(s3, 'downloadFile').mockImplementation(
    async (key) => stored.get(key) ?? pdf
  );
  vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://example.com/f');
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'manual_application'));
  await db.delete(staffTasks).where(inArray(staffTasks.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(eq(documents.userId, ids.client));
  await db.delete(signatures).where(eq(signatures.id, signatureId));
  const all = Object.values(ids);
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, all));
});

describe('the stop, on by default', () => {
  it('the case is not released, with the reason, and staff see why', async () => {
    const id = await approved();
    const r = await release(id);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({
      released: false,
      block: 'manual_application',
      error: `Invalid release: ${PREPARED_BY_HAND}`,
    });
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
    expect((await ClaimReviewService.getState(id)).release.block).toBe(
      'manual_application'
    );
    expect(await view(id)).toMatchObject({
      needed: true,
      state: 'open',
      held: true,
      locked: null,
      record: null,
    });
  });

  it('no pack is built, for a preview neither', async () => {
    const id = await approved();
    await expect(
      LawFirmService.buildPack(await row(id), ids.manager, {
        aktenzeichen: 'X',
        date: new Date(),
        preview: true,
      })
    ).rejects.toThrow(`Invalid download: ${PREPARED_BY_HAND}`);
  });

  it('a Turkish citizen in another country waits for the form too', async () => {
    const id = await approved({
      currentCountry: 'CH',
      submittedAt: OTHER_COUNTRIES_FROM,
    });
    expect(await view(id)).toMatchObject({ needed: true, held: true });
    expect((await release(id)).body.released).toBe(false);
    // A manager can still choose the V0901.
    await record(id, { outcome: 'ordinary_form' });
    expect((await release(id)).body.released).toBe(true);
  });

  describe('another country, submitted before the rule was widened', () => {
    const before = {
      currentCountry: 'CH',
      submittedAt: new Date(OTHER_COUNTRIES_FROM.getTime() - 5 * 86_400_000),
    };
    it('keeps its release task through the daily runs, and is released', async () => {
      const id = await approved(before);
      await watchReleases();
      expect(await openTypes(id)).toContain('firm_release');
      await watchReleases();
      await syncManualTasks();
      await StaffTaskSources.closeStale();
      expect(await openTypes(id)).toContain('firm_release');
      expect(await tasks(id)).toEqual([]);
      expect(await view(id)).toMatchObject({ needed: false, held: false });
      expect((await release(id)).body.released).toBe(true);
    });

    it('released without a pack: the firm still downloads it', async () => {
      const id = await released(before);
      expect((await download(id)).status).toBe(200);
      expect((await form(id))!.label).toBe(
        'V0901 Antrag auf Beitragserstattung'
      );
    });
  });

  // Production: the release, and with it the update start, comes later.
  describe('another country, the update start is after the wider rule', () => {
    const updated = new Date('2027-01-12T08:00:00Z');
    const abroad = (day: string) => ({
      currentCountry: 'CH',
      submittedAt: new Date(`${day}T08:00:00Z`),
    });
    const daily = async () => {
      await watchReleases();
      await syncManualTasks();
      await StaffTaskSources.closeStale();
    };
    afterEach(async () => {
      await setUpdateStart(STAGING_START);
    });

    it('submitted between the two: goes on with the V0901', async () => {
      await setUpdateStart(updated);
      const id = await approved(abroad('2027-01-05'));
      await daily();
      await daily();
      expect(await openTypes(id)).toEqual(['firm_release']);
      expect(await tasks(id)).toEqual([]);
      expect((await release(id)).body.released).toBe(true);

      const withFirm = await released(abroad('2027-01-05'));
      expect((await download(withFirm)).status).toBe(200);
      expect((await form(withFirm))!.label).toBe(
        'V0901 Antrag auf Beitragserstattung'
      );
    });

    it('submitted after both: the task "by hand" takes over', async () => {
      // No update start recorded: the wider rule applies to nobody.
      await setUpdateStart(null);
      const id = await approved(abroad('2027-01-13'));
      await daily();
      expect(await openTypes(id)).toEqual(['firm_release']);
      await setUpdateStart(updated);
      await daily();
      expect(await openTypes(id)).toEqual(['application_by_hand']);
      expect((await release(id)).body.released).toBe(false);
    });
  });

  it('another client is released and gets the V0901 as before', async () => {
    const id = await approved({ nationality: 'Indian', currentCountry: 'CH' });
    expect(await view(id)).toMatchObject({ needed: false, held: false });
    expect((await release(id)).body.released).toBe(true);
    expect((await download(id)).status).toBe(200);
    expect((await form(id))!.label).toBe('V0901 Antrag auf Beitragserstattung');
    expect((await manifest(id)).ownFormId).toBeUndefined();
    expect(await tasks(id)).toEqual([]);
  });

  it('off in the settings: everything goes on with the V0901', async () => {
    const id = await approved();
    await setSwitch(false);
    expect((await release(id)).body.released).toBe(true);
    expect((await download(id)).status).toBe(200);
    expect((await form(id))!.label).toMatch(/^V0901/);
    expect((await view(id)).state).toBe('off');
  });

  it('a setting that cannot be read counts as on', async () => {
    const id = await approved();
    await db
      .insert(opsSettings)
      .values({ key: 'manual_application', value: { enabled: 'x' } });
    expect((await release(id)).body.block).toBe('manual_application');
  });

  it('holds before its migration ran, and the check still opens', async () => {
    const id = await approved();
    await db.execute(
      sql`alter table claims.manual_applications rename to manual_applications_x`
    );
    try {
      expect((await release(id)).body.block).toBe('manual_application');
      expect((await view(id)).state).toBe('open');
      expect((await record(id)).status).toBe(503);
    } finally {
      await db.execute(
        sql`alter table claims.manual_applications_x rename to manual_applications`
      );
    }
  });
});

describe('the task', () => {
  it('is one per claim, whatever finds it first, and closes with the record', async () => {
    const id = await makeClaim();
    await StaffTaskSources.reviewStarted(db, id, null);
    await syncManualTasks();
    await syncManualTasks();
    await passChecks(id, ids.case_manager);
    await ClaimReviewService.approve(id, ids.case_manager);
    await release(id);
    expect(await tasks(id)).toMatchObject([
      { status: 'open', title: 'Prepare the application by hand' },
    ]);
    // It stands instead of "Release to the law firm".
    await ClaimReviewService.runDaily();
    const all = await db
      .select()
      .from(staffTasks)
      .where(
        and(eq(staffTasks.claimId, id), eq(staffTasks.type, 'firm_release'))
      );
    expect(all).toEqual([]);
    await record(id);
    expect(await tasks(id)).toMatchObject([
      { status: 'done', closedBy: ids.manager },
    ]);
  });

  it('closes when the client turns out to live in Germany', async () => {
    const id = await makeClaim();
    await syncManualTasks();
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
    await db
      .update(claimsTable)
      .set({ currentCountry: 'DE' })
      .where(eq(claimsTable.id, id));
    await StaffTaskSources.closeStale();
    expect(await tasks(id)).toMatchObject([{ status: 'done' }]);
  });

  it('waits for the filing date', async () => {
    const id = await makeClaim({ fileFrom: '2099-01-01' });
    await syncManualTasks();
    expect(await tasks(id)).toEqual([]);
  });
});

describe('the record', () => {
  it('is a manager’s, with a reason and a readable PDF', async () => {
    const id = await approved();
    expect((await record(id, {}, 'case_manager')).status).toBe(403);
    expect((await record(id, { reason: '  ' })).status).toBe(400);
    expect((await record(id, { file: null })).status).toBe(400);
    expect((await record(id, { file: Buffer.from('no pdf') })).status).toBe(
      400
    );
    expect((await record(id, { outcome: 'other' })).status).toBe(400);
    expect(await formOpen(await row(id))).toBe(true);
    expect(
      await db
        .select()
        .from(manualApplications)
        .where(eq(manualApplications.claimId, id))
    ).toEqual([]);
  });

  it('lifts the stop, and the form goes into the pack', async () => {
    const id = await approved();
    const r = await record(id);
    expect(r.status).toBe(200);
    expect(r.body.application).toMatchObject({
      state: 'by_hand',
      held: false,
      record: {
        reason: 'Prepared on the other form',
        formName: 'E5816',
        fileName: 'form.pdf',
        by: `${tag}-manager@example.com`,
        counts: true,
      },
    });
    expect(
      await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.resourceId, id),
            eq(auditLogs.action, 'manual_application_recorded')
          )
        )
    ).toHaveLength(1);
    expect((await release(id)).body.released).toBe(true);
    expect((await download(id)).status).toBe(200);
    expect(await form(id)).toEqual({
      key: 'v0901',
      label: 'E5816 Antrag auf Beitragserstattung',
      pages: 3,
    });
    expect((await manifest(id)).ownFormId).toBeTruthy();
    // Built now: another form needs the pack discarded first.
    expect((await record(id)).status).toBe(409);
    // Not a file of the client's.
    const own = await listOwnDocuments(ids.client);
    expect(own.map((d: { fileName: string }) => d.fileName)).not.toContain(
      'form.pdf'
    );
  });

  it('"the V0901 is right" lifts it for this claim only', async () => {
    const id = await approved();
    const other = await approved();
    expect(
      (await record(id, { outcome: 'ordinary_form', file: null })).status
    ).toBe(200);
    expect((await release(id)).body.released).toBe(true);
    expect((await download(id)).status).toBe(200);
    expect((await form(id))!.label).toMatch(/^V0901/);
    expect((await release(other)).body.block).toBe('manual_application');
  });

  it('no longer counts when the details or the route change', async () => {
    const id = await approved();
    await record(id);
    await db
      .update(claimsTable)
      .set({ currentCity: 'Ankara' })
      .where(eq(claimsTable.id, id));
    expect((await release(id)).body.block).toBe('manual_application');
    expect((await view(id)).record.counts).toBe(false);
    await db
      .update(claimsTable)
      .set({ currentCity: 'Izmir' })
      .where(eq(claimsTable.id, id));
    expect(await formOpen(await row(id))).toBe(false);
    expect(
      await formOpen({ ...(await row(id)), handlingRoute: 'direct' })
    ).toBe(true);
  });

  it('is not for a claim that uses the V0901', async () => {
    const id = await makeClaim({ nationality: 'IN' });
    expect((await record(id)).status).toBe(409);
  });

  it('a form replaced while the pack is built does not get lost', async () => {
    const id = await released();
    await record(id);
    vi.mocked(s3.uploadFile).mockImplementationOnce((async () => {
      await record(id, { reason: 'A better one' });
    }) as never);
    const r = await download(id);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/form changed at the same moment/);
    expect((await row(id)).submissionPackS3Key).toBeNull();
    expect((await download(id)).status).toBe(200);
  });
});

describe('what exists when this goes live', () => {
  const old = {
    submissionPackS3Key: 'claims/x/submission-pack/old.pdf',
    submissionPackGeneratedAt: new Date('2026-12-01T10:00:00Z'),
  };
  /** Everything that runs by itself, or because somebody looks. */
  const settle = async (id: string) => {
    await syncManualTasks();
    await ClaimReviewService.runDaily();
    await StaffTaskSources.closeStale();
    await view(id);
    await ClaimReviewService.getState(id);
  };

  it('a built pack is still downloaded; claim, release and pack stay', async () => {
    const id = await released({
      ...old,
      submissionPackManifest: { route: 'law_firm', documents: [] },
    });
    const before = await row(id);
    await settle(id);
    expect(await row(id)).toEqual(before);
    expect(await tasks(id)).toEqual([]);
    expect(await view(id)).toMatchObject({ held: false, state: 'open' });
    expect((await download(id)).status).toBe(200);
    expect((await row(id)).submissionPackS3Key).toBe(old.submissionPackS3Key);
  });

  it('a released case without a pack stays released; its pack is refused', async () => {
    const id = await released();
    const before = await row(id);
    await settle(id);
    expect(await row(id)).toEqual(before);
    const page = await call('firm', 'GET', `/law-firm/claims/${id}`);
    expect(page.body.claim.download).toEqual({
      allowed: false,
      reason: PREPARED_BY_HAND,
    });
    const r = await download(id);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(`Invalid download: ${PREPARED_BY_HAND}`);
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
    expect((await row(id)).lawFirmReleasedAt).toEqual(before.lawFirmReleasedAt);
    await record(id);
    expect((await download(id)).status).toBe(200);
  });

  it('a posted case is left alone', async () => {
    const id = await released({ lawFirmSubmittedAt: new Date() });
    const before = await row(id);
    await settle(id);
    expect(await row(id)).toEqual(before);
    expect(await tasks(id)).toEqual([]);
    expect((await view(id)).held).toBe(false);
  });

  it('a pack discarded later is not built again with the V0901', async () => {
    const id = await released(old);
    await LawFirmService.resetSubmissionPack(id, ids.manager, 'Test');
    expect((await download(id)).status).toBe(400);
    expect((await row(id)).submissionPackS3Key).toBeNull();
  });
});

/** What a page of a PDF says, without line breaks. */
async function textOf(bytes: Uint8Array | Buffer, page = 0): Promise<string> {
  const doc = await PDFDocument.load(new Uint8Array(bytes));
  const contents = doc.getPage(page).node.Contents();
  const parts =
    contents instanceof PDFArray
      ? contents.asArray().map((r) => doc.context.lookup(r as PDFRef))
      : [contents];
  const code = parts
    .map((s) =>
      Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString(
        'latin1'
      )
    )
    .join('\n');
  return [...code.matchAll(/<([0-9A-Fa-f]*)> Tj/g)]
    .map((m) => Buffer.from(m[1], 'hex').toString('latin1'))
    .join(' ');
}
const packText = async (id: string) =>
  textOf(stored.get((await row(id)).submissionPackS3Key!)!);
const releaseTasks = (id: string) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(eq(staffTasks.claimId, id), eq(staffTasks.type, 'firm_release'))
    );

describe('the cover letter names the form that is enclosed', () => {
  it('needs its short name with the record', async () => {
    const id = await approved();
    for (const formName of [null, ' ', 'V0901', 'x'.repeat(31), 'E\n5816'])
      expect((await record(id, { formName })).status, `${formName}`).toBe(400);
    expect(await formOpen(await row(id))).toBe(true);
  });

  it('law firm route', async () => {
    const id = await released();
    await record(id);
    expect((await download(id)).status).toBe(200);
    const text = await packText(id);
    expect(text).toContain('(E5816)');
    expect(text).not.toContain('V0901');
  });

  it('direct route, and the V0901 where that is enclosed', async () => {
    const id = await makeClaim(direct);
    await record(id);
    await DirectSubmissionService.generate(id, { id: ids.manager });
    const text = await packText(id);
    expect(text).toContain('Antrag E5816');
    expect(text).toContain('im E5816');
    expect(text).not.toContain('V0901');
    const other = await makeClaim({ ...direct, nationality: 'Indian' });
    await DirectSubmissionService.generate(other, { id: ids.manager });
    expect(await packText(other)).toContain('Antrag V0901');
  });
});

describe('direct route: a correction after the form was recorded', () => {
  const viewer = { id: '', role: 'manager', email: 'x@example.com' } as const;
  const staff = () => ({ ...viewer, id: ids.manager });
  const askToSign = (id: string) =>
    ask(id, { message: 'Please sign' }, staff());

  /** With the signature of the order on record. */
  const signed = async () => {
    const id = await makeClaim(direct);
    const claim = await row(id);
    await db.transaction((tx: any) =>
      recordOrderSignature(tx, claim, new Date(Date.now() - 60_000))
    );
    return id;
  };

  it('goes round: by hand again, sign again, generate, release', async () => {
    const id = await signed();
    const actor = { id: ids.manager };
    await record(id);
    await DirectSubmissionService.generate(id, actor);
    expect(await tasks(id)).toEqual([]);

    await ClientDetailsService.update(id, ids.manager, {
      currentAddressLine1: '2 Example Caddesi',
    });
    // At once, not with the next daily run; and the page says why.
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
    expect(await view(id)).toMatchObject({
      state: 'open',
      held: true,
      locked: null,
      record: { counts: false },
    });
    expect(
      (await DirectSubmissionService.getState(id)).releaseBlockers
    ).toContain(`Not possible yet: ${PREPARED_BY_HAND}.`);
    expect((await signingState(id, staff())).blocked).toMatch(/by hand first/);
    await expect(askToSign(id)).rejects.toThrow(/by hand first/);

    expect((await record(id, { formName: 'E5816 neu' })).status).toBe(200);
    expect(await tasks(id)).toMatchObject([{ status: 'done' }]);
    expect(await signingState(id, staff())).toMatchObject({
      blocked: null,
      allowed: { ask: true },
    });
    const { requestId } = await askToSign(id);
    const shown = await signingFor(ids.client, requestId);
    expect(shown.state).toBe('open');
    // The client reads the letter with the new name, and no V0901.
    const [read] = [...stored]
      .filter(([k]) => k.startsWith(`claims/${id}/signing/`))
      .map(([, bytes]) => bytes);
    expect(await textOf(read)).toContain('E5816 neu');
    const pages = (await PDFDocument.load(new Uint8Array(read))).getPageCount();
    expect(pages).toBeLessThan(5);

    await confirm(
      ids.client,
      requestId,
      shown.documents.map((d) => d.id)
    );
    await DirectSubmissionService.generate(id, actor);
    expect(await packText(id)).toContain('E5816 neu');
    expect(
      (await DirectSubmissionService.release(id, actor)).release
    ).toBeTruthy();
  });

  it('another form in between: the client is asked again', async () => {
    const id = await signed();
    await record(id);
    await ClientDetailsService.update(id, ids.manager, {
      currentAddressLine1: '3 Example Caddesi',
    });
    await record(id);
    const { requestId } = await askToSign(id);
    const before = await signingFor(ids.client, requestId);
    expect(before.state).toBe('open');
    await record(id, { formName: 'E5817' });
    expect((await signingFor(ids.client, requestId)).state).toBe('outdated');
    await expect(
      confirm(
        ids.client,
        requestId,
        before.documents.map((d) => d.id)
      )
    ).rejects.toThrow();
    const again = await askToSign(id);
    expect((await signingFor(ids.client, again.requestId)).state).toBe('open');
  });

  it('a V0901 pack from before that must be made anew opens the task', async () => {
    const id = await signed();
    await setSwitch(false);
    await DirectSubmissionService.generate(id, { id: ids.manager });
    await setSwitch(true);
    await syncManualTasks();
    expect(await tasks(id)).toEqual([]);
    await ClientDetailsService.update(id, ids.manager, {
      currentAddressLine1: '4 Example Caddesi',
    });
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
    await expect(
      DirectSubmissionService.generate(id, { id: ids.manager })
    ).rejects.toThrow(PREPARED_BY_HAND);
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
  });
});

describe('the setting never removes a recorded form', () => {
  it('off after the record: the form is in the pack', async () => {
    const id = await released();
    await record(id);
    await setSwitch(false);
    expect((await view(id)).state).toBe('by_hand');
    expect((await download(id)).status).toBe(200);
    expect(await form(id)).toMatchObject({ pages: 3 });
    expect((await manifest(id)).ownFormId).toBeTruthy();
  });

  it('off, and the details change: the form is prepared again', async () => {
    const id = await released();
    await record(id);
    await setSwitch(false);
    await db
      .update(claimsTable)
      .set({ currentCity: 'Ankara' })
      .where(eq(claimsTable.id, id));
    expect((await view(id)).state).toBe('open');
    expect((await download(id)).status).toBe(400);
  });
});

describe('the release task', () => {
  it('closes while the form is awaited and comes back as the same task', async () => {
    const id = await approved();
    await setSwitch(false);
    await ClaimReviewService.runDaily();
    const [first] = await releaseTasks(id);
    expect(first.status).toBe('open');
    await setSwitch(true);
    await ClaimReviewService.runDaily();
    await StaffTaskSources.closeStale();
    await syncManualTasks();
    expect(await releaseTasks(id)).toMatchObject([
      { id: first.id, status: 'done' },
    ]);
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);

    await record(id);
    expect(await tasks(id)).toMatchObject([{ status: 'done' }]);
    // With what has to be checked on the form before the release.
    expect(await releaseTasks(id)).toMatchObject([
      {
        id: first.id,
        status: 'open',
        detail: expect.stringMatching(/Aktenzeichen and every signature/),
      },
    ]);
  });
});

describe('what staff read about the form', () => {
  it('Aktenzeichen and signature, on the page and in the task', async () => {
    const id = await approved();
    await syncManualTasks();
    expect((await tasks(id))[0].detail).toMatch(
      /neither the Aktenzeichen of the law firm nor a signature/
    );
    expect((await view(id)).warning).toBeNull();
    await record(id);
    expect((await view(id)).warning).toMatch(
      new RegExp(`every signature.*${(await row(id)).lawFirmRef}`)
    );
    const noRef = await approved({ lawFirmRef: null });
    await record(noRef);
    expect((await view(noRef)).warning).toMatch(/not entered its Aktenzeichen/);
  });
});

describe('"the V0901 is right", taken back', () => {
  const ordinary = (id: string) =>
    record(id, { outcome: 'ordinary_form', file: null, formName: null });
  const takeBack = (id: string, who: Name = 'manager', reason = 'A mistake') =>
    record(
      id,
      { outcome: 'taken_back', reason, file: null, formName: null },
      who
    );

  it('by a manager, with a reason; the claim waits again', async () => {
    const id = await approved();
    expect((await takeBack(id)).status).toBe(409);
    await ordinary(id);
    expect((await view(id)).takeBack).toEqual({ locked: null });
    expect((await takeBack(id, 'case_manager')).status).toBe(403);
    expect((await takeBack(id, 'manager', ' ')).status).toBe(400);
    const r = await takeBack(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.application).toMatchObject({
      state: 'open',
      held: true,
      takeBack: null,
      record: { outcome: 'taken_back', reason: 'A mistake' },
    });
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
    expect((await release(id)).body.block).toBe('manual_application');
    await record(id);
    expect((await release(id)).body.released).toBe(true);
  });

  it('a pack built with the V0901 is put aside with it', async () => {
    const id = await released();
    await ordinary(id);
    expect((await download(id)).status).toBe(200);
    expect((await takeBack(id)).status).toBe(200);
    const now = await row(id);
    expect(now.submissionPackS3Key).toBeNull();
    expect(now.lawFirmReleasedAt).toBeTruthy();
    expect((await download(id)).status).toBe(400);
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
  });

  it('nor does a new Aktenzeichen bring that V0901 back', async () => {
    const id = await released();
    await ordinary(id);
    await download(id);
    await LawFirmService.setFirmReference(firmId, id, ids.firm, 'N-1/27');
    expect((await takeBack(id)).status).toBe(200);
    expect((await download(id)).status).toBe(400);
  });

  it('direct route: the generated V0901 pack is not released', async () => {
    const id = await makeClaim(direct);
    const actor = { id: ids.manager };
    await ordinary(id);
    await DirectSubmissionService.generate(id, actor);
    await takeBack(id);
    expect(
      (await DirectSubmissionService.getState(id)).releaseBlockers
    ).toContain(`Not possible yet: ${PREPARED_BY_HAND}.`);
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
  });

  it('not once the application is posted', async () => {
    const id = await released();
    await ordinary(id);
    await download(id);
    await db
      .update(claimsTable)
      .set({ lawFirmSubmittedAt: new Date() })
      .where(eq(claimsTable.id, id));
    expect((await view(id)).takeBack.locked).toMatch(/posted/);
    expect((await takeBack(id)).status).toBe(409);
    expect((await row(id)).submissionPackS3Key).toBeTruthy();
  });
});

describe('a new Aktenzeichen', () => {
  const withOldPack = async () => {
    const id = await released();
    await setSwitch(false);
    expect((await download(id)).status).toBe(200);
    await setSwitch(true);
    return id;
  };
  const newRef = (id: string) =>
    LawFirmService.setFirmReference(
      firmId,
      id,
      ids.firm,
      `N-${id.slice(0, 4)}`
    );

  it('does not take away the pack the firm could download', async () => {
    const id = await withOldPack();
    await newRef(id);
    expect((await row(id)).submissionPackS3Key).toBeNull();
    const page = await call('firm', 'GET', `/law-firm/claims/${id}`);
    expect(page.body.claim.download.allowed).toBe(true);
    await syncManualTasks();
    expect(await tasks(id)).toEqual([]);
    expect((await download(id)).status).toBe(200);
    expect((await form(id))!.label).toMatch(/^V0901/);
  });

  it('but does not let the V0901 out with other details', async () => {
    const id = await withOldPack();
    await newRef(id);
    await db
      .update(claimsTable)
      .set({ currentCity: 'Ankara' })
      .where(eq(claimsTable.id, id));
    expect((await download(id)).status).toBe(400);
  });

  it('nor after the release was withdrawn', async () => {
    const id = await withOldPack();
    await newRef(id);
    await db
      .update(claimsTable)
      .set({ lawFirmReleasedAt: null, status: 'submitted' })
      .where(eq(claimsTable.id, id));
    expect((await view(id)).held).toBe(true);
  });
});

describe('small points', () => {
  it('a posting date and no pack: the page says what the download says', async () => {
    const id = await released();
    await db
      .update(claimCase)
      .set({ submissionDate: '2026-12-20' })
      .where(eq(claimCase.id, id));
    const page = await call('firm', 'GET', `/law-firm/claims/${id}`);
    expect(page.body.claim.download.allowed).toBe(false);
    expect((await download(id)).status).toBe(400);
  });

  it('the list of a waiting pack does not name the V0901', async () => {
    const id = await released();
    const labels = async () =>
      JSON.stringify(
        (await call('firm', 'GET', `/law-firm/claims/${id}`)).body.claim
      );
    expect(await labels()).not.toContain('V0901 Antrag');
    await record(id);
    expect(await labels()).toContain('E5816 Antrag auf Beitragserstattung');
  });

  it('typed-in values that would get lost are refused', async () => {
    const fillable = async (size: [number, number]) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage(size);
      const field = doc.getForm().createTextField('name');
      field.setText('Deniz');
      field.addToPage(page);
      return Buffer.from(await doc.save());
    };
    const id = await approved();
    const letter = await record(id, { file: await fillable([612, 792]) });
    expect(letter.status).toBe(400);
    expect(letter.body.error).toMatch(/not A4/);
    expect(
      (await record(id, { file: await fillable([595.28, 841.89]) })).status
    ).toBe(200);
  });
});

describe('direct route', () => {
  it('no pack before the record; then the form is in it', async () => {
    const id = await makeClaim(direct);
    const actor = { id: ids.manager };
    await expect(
      DirectSubmissionService.generate(id, actor)
    ).rejects.toMatchObject({
      status: 409,
      message: `The direct pack cannot be built: ${PREPARED_BY_HAND}`,
    });
    expect(
      (await DirectSubmissionService.getState(id)).releaseBlockers
    ).toContain(`Not possible yet: ${PREPARED_BY_HAND}.`);
    expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
    await record(id);
    const s = await DirectSubmissionService.generate(id, actor);
    expect(s.pack!.documents.find((d) => d.key === 'v0901')).toEqual({
      key: 'v0901',
      label: 'Antrag auf Beitragserstattung (E5816)',
      pages: 3,
    });
    expect(s.pack!.anlagen).not.toContain(
      'Antrag auf Beitragserstattung (V0901)'
    );
    expect(s.releaseBlockers).toEqual([]);
  });

  it('a pack generated before can still be released', async () => {
    const id = await makeClaim(direct);
    await setSwitch(false);
    const actor = { id: ids.manager };
    await DirectSubmissionService.generate(id, actor);
    await setSwitch(true);
    expect(
      (await DirectSubmissionService.release(id, actor)).release
    ).toBeTruthy();
    expect((await record(id)).status).toBe(409);
  });

  it('the client is not asked to sign the V0901 online', async () => {
    const id = await makeClaim(direct);
    const viewer = { id: ids.manager, role: 'manager' } as const;
    expect((await signingState(id, viewer)).blocked).toMatch(
      /prepared by hand first/
    );
  });
});

describe('a full second application', () => {
  it('waits for the form, too', async () => {
    const id = await released({ lawFirmSubmittedAt: new Date() });
    const reasons = async () =>
      blockedReasons(
        {
          claim: await row(id),
          ended: null,
          submissionDate: '2026-01-05',
          pensionOffice: null,
          rejection: { resubmitFrom: '2026-06-01' },
          row: { documentIds: [], fullPackReason: 'Nothing on file' },
          filings: [],
        } as never,
        []
      );
    const text = `Not yet: ${PREPARED_BY_HAND}`;
    expect(await reasons()).toContain(text);
    expect((await record(id)).status).toBe(200);
    expect(await reasons()).not.toContain(text);
  });

  it('staff get no file with the V0901 either, but a task', async () => {
    const id = await released();
    await setSwitch(false);
    expect((await download(id)).status).toBe(200);
    await setSwitch(true);
    await db
      .update(claimsTable)
      .set({ lawFirmSubmittedAt: new Date('2026-01-05T12:00:00Z') })
      .where(eq(claimsTable.id, id));
    const [rejection] = await db
      .insert(drvRejections)
      .values({
        claimId: id,
        state: 'recorded',
        nextAction: 'schedule_resubmission',
        resubmitFrom: '2026-06-01',
      } as never)
      .returning();
    await db.insert(claimRefilings).values({
      claimId: id,
      rejectionId: rejection.id,
      fullPackReason: 'Nothing on file',
    });
    await OpsSettingsService.set(
      'refiling',
      { releaseEnabled: true, letterText: 'TEST {{attachments}}' },
      { id: ids.manager }
    );
    const file = () =>
      RefilingsService.file(id, { id: ids.manager, role: 'manager' });
    try {
      await expect(file()).rejects.toThrow(
        `The full application: ${PREPARED_BY_HAND}`
      );
      expect(await tasks(id)).toMatchObject([{ status: 'open' }]);
      expect((await record(id)).status).toBe(200);
      expect(await tasks(id)).toMatchObject([{ status: 'done' }]);
      expect((await file()).length).toBeGreaterThan(0);
    } finally {
      await db.delete(opsSettings).where(eq(opsSettings.key, 'refiling'));
    }
  });
});
