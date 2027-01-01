/**
 * Versions of the law firm's submission pack against PostgreSQL (launch
 * handover v1.2 ch. 11 and ch. 03): what the firm may download, which
 * version counts as posted, and that nothing of the history is lost.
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
import { readFileSync } from 'fs';
import { join } from 'path';
import { eq, inArray, sql } from 'drizzle-orm';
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
  users,
} from '../drizzle/schema/shared';
import {
  claimDocuments,
  claimWorkflowStates,
  claimsTable,
} from '../drizzle/schema/claims';
import { submissionPackVersions } from '../drizzle/schema/submission-packs';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import {
  firmHoldsOldPack,
  packVersionLines,
} from '../../../../apps/admin/lib/pack-version-rules';
import { ClaimsApplicationService } from '../services/claims-application';
import { ClaimReviewService } from '../services/claim-review';
import { dateA1002, passChecks } from '../test/review-checks';
import { CorrectionHoldsService } from '../services/correction-holds';
import { LawFirmService } from '../services/law-firm';
import { isoToday } from '../services/claim-review-rules';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import files from './files';
import lawFirm from './law-firm';
import packVersions from './pack-versions-admin';
import eligibility from './eligibility-decisions-admin';

const tag = `pv${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/law-firm', lawFirm);
app.route('/api/admin/pack-versions', packVersions);
app.route('/api/admin/eligibility-decisions', eligibility);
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
const firm = (id: string, path = '', init: RequestInit = {}) =>
  call(`/api/law-firm/claims/${id}${path}`, init);
const download = async (id: string) => {
  const r = await firm(id, '/package');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return new URL(r.body.downloadUrl).pathname;
};
const saveAz = (id: string, lawFirmRef: string) =>
  firm(id, '/reference', {
    method: 'PUT',
    body: JSON.stringify({ lawFirmRef }),
  });
const post = (id: string, packVersion?: number, date = '2026-09-10') =>
  firm(id, '/events', {
    method: 'POST',
    body: JSON.stringify({
      event: 'submitted',
      date,
      packVersion,
    }),
  });
const opened = async (link: string) => (await app.request(link)).status;
const rowsOf = (id: string) =>
  db
    .select()
    .from(submissionPackVersions)
    .where(eq(submissionPackVersions.claimId, id))
    .orderBy(submissionPackVersions.version);
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const patch = (id: string, set: Partial<typeof claimsTable.$inferInsert>) =>
  db.update(claimsTable).set(set).where(eq(claimsTable.id, id));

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
  await db.delete(documents).where(inArray(documents.id, docIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('on hold', () => {
  it('refuses a new pack, the one already built, its copy and old links', async () => {
    const fresh = await makeClaim({
      submissionHold: 'manual_submission_required',
    });
    const r = await firm(fresh, '/package');
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Versand gesperrt/);
    expect(await rowsOf(fresh)).toEqual([]);

    const id = await makeClaim({ copyPdfS3Key: `test/${tag}/copy.pdf` });
    const link = await download(id);
    const copy = new URL((await firm(id, '/copy')).body.downloadUrl).pathname;
    expect([await opened(link), await opened(copy)]).toEqual([200, 200]);

    await patch(id, { submissionHold: 'manual_submission_required' });
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await firm(id, '/copy')).status).toBe(400);
    expect([await opened(link), await opened(copy)]).toEqual([403, 403]);
    const { claim } = (await firm(id)).body;
    expect(claim).toMatchObject({
      onHold: true,
      packStopped: false,
      download: { allowed: false },
    });
    expect((await post(id)).status).toBe(400);
    // The pack itself is kept.
    expect((await rowsOf(id))[0].supersededAt).toBeNull();

    // Released again, the same version is there.
    await patch(id, { submissionHold: null });
    expect(await opened(await download(id))).toBe(200);
    expect(await rowsOf(id)).toHaveLength(1);
  });

  it('set while the pack is built: nothing is handed out or stored', async () => {
    const id = await makeClaim();
    vi.mocked(s3.uploadFile).mockImplementation(async (key) => {
      stored.add(key);
      await patch(id, { submissionHold: 'manual_submission_required' });
    });
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await claimOf(id)).submissionPackS3Key).toBeNull();
    expect((await claimOf(id)).lawFirmDownloadedAt).toBeNull();
    expect(await rowsOf(id)).toEqual([]);
    expect(stored.size).toBe(0);
  });

  it('after the posting the pack stays available for its 24 hours', async () => {
    const id = await makeClaim();
    await download(id);
    expect((await post(id)).status).toBe(200);
    await patch(id, { submissionHold: 'manual_submission_required' });
    expect(await opened(await download(id))).toBe(200);
  });
});

describe('versions', () => {
  it('a download again is the same version; two at once build one', async () => {
    const id = await makeClaim();
    const [a, b] = await Promise.all([download(id), download(id)]);
    expect(await opened(a)).toBe(200);
    expect(await opened(b)).toBe(200);
    await download(id);
    const rows = await rowsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 1, lawFirmRef: 'AZ-1' });
    expect(rows[0].firstDownloadedAt).not.toBeNull();
    // The file of the slower one is not left behind.
    expect([...stored]).toEqual([rows[0].s3Key]);
    expect((await claimOf(id)).submissionPackS3Key).toBe(rows[0].s3Key);
  });

  it('a changed Aktenzeichen: new version, old link closed, stale page refused', async () => {
    const id = await makeClaim();
    const old = await download(id);
    expect((await firm(id)).body.claim.pack.version).toBe(1);
    expect((await saveAz(id, 'AZ-2')).status).toBe(200);
    expect(await opened(old)).toBe(403);

    // Not downloaded yet, then downloaded by a colleague: the page opened
    // before still names version 1.
    expect((await post(id, 1)).status).toBe(400);
    await download(id);
    const stale = await post(id, 1);
    expect(stale.status).toBe(400);
    expect(stale.body.error).toMatch(/download the submission package before/);
    expect((await claimOf(id)).lawFirmSubmittedAt).toBeNull();

    // Only the Aktenzeichen differs: a date before version 2 is possible.
    expect((await post(id, 2)).status).toBe(200);
    const rows = await rowsOf(id);
    expect(
      rows.map((r) => [r.version, r.lawFirmRef, r.supersededReason])
    ).toEqual([
      [1, 'AZ-1', 'reference_changed'],
      [2, 'AZ-2', null],
    ]);
    expect(rows.map((r) => !!r.postedRecordedAt)).toEqual([false, true]);
    const [log] = await db
      .select({ details: auditLogs.details })
      .from(auditLogs)
      .where(
        sql`${auditLogs.resourceId} = ${id} and ${auditLogs.action} = 'law_firm_case_submitted'`
      );
    expect(log.details).toMatchObject({ packVersion: 2, s3Key: rows[1].s3Key });
  });

  /** Held, as the firm had the pack: answered, approved and resumed. */
  async function givenBack(id: string) {
    const manager = { id: managerId, role: 'manager' } as never;
    const holdId = (await CorrectionHoldsService.state(id, manager)).open!.id;
    await CorrectionHoldsService.answer(
      id,
      { holdId, answer: 'not_posted', copiesSetAside: true, note: 'By phone' },
      manager
    );
    await passChecks(id, managerId);
    await ClaimReviewService.approve(id, managerId);
    await CorrectionHoldsService.resume(id, { holdId }, manager);
  }

  it('every way to take a pack back is on record, a posted one stays', async () => {
    const id = await makeClaim();
    await download(id);
    await LawFirmService.resetSubmissionPack(
      id,
      managerId,
      'passport replaced'
    );
    await givenBack(id);
    await download(id);
    await LawFirmService.withdrawRelease(id, managerId, 'correction asked');
    await givenBack(id);
    await download(id);
    await ClaimsApplicationService.setHandlingRoute(id, managerId, {
      handlingRoute: 'law_firm',
      lawFirmRef: 'AZ-9',
    });
    expect((await claimOf(id)).submissionPackS3Key).toBeNull();
    await givenBack(id);
    await download(id);
    expect(
      (await rowsOf(id)).map((r) => [r.supersededReason, r.supersededNote])
    ).toEqual([
      ['release_withdrawn', 'passport replaced'],
      ['release_withdrawn', 'correction asked'],
      ['release_withdrawn', 'The Aktenzeichen was changed by ATLAES'],
      [null, null],
    ]);
    expect((await post(id, 4, todayBerlin())).status).toBe(200);
    await expect(
      LawFirmService.resetSubmissionPack(id, managerId, 'late')
    ).rejects.toThrow(/already sent/);
    await ClaimsApplicationService.setHandlingRoute(id, managerId, {
      handlingRoute: 'law_firm',
      lawFirmRef: 'AZ-10',
    });
    const last = (await rowsOf(id))[3];
    expect(last.supersededAt).toBeNull();
    expect((await claimOf(id)).submissionPackS3Key).toBe(last.s3Key);
  });

  it('the direct route closes the firm version', async () => {
    const id = await makeClaim();
    await download(id);
    // Refused until the firm's answer is recorded; the pack is stopped.
    await expect(
      ClaimsApplicationService.setHandlingRoute(id, managerId, {
        handlingRoute: 'direct',
      })
    ).rejects.toThrow(/Record its answer/);
    expect((await rowsOf(id))[0].supersededReason).toBe('release_withdrawn');
  });

  it('ended after a changed number: the version the firm had is the posted one', async () => {
    const id = await makeClaim();
    await download(id);
    await saveAz(id, 'AZ-2');
    await patch(id, { status: 'rejected' });
    expect((await post(id)).status).toBe(200);
    const [row] = await rowsOf(id);
    expect(row.postedRecordedAt).not.toBeNull();
  });
});

describe('stopped after the download', () => {
  const later = addDaysIso(todayBerlin(), 200);
  const decide = (id: string, path: string, body: object) =>
    call(
      `/api/admin/eligibility-decisions/claims/${id}/${path}`,
      { method: 'POST', body: JSON.stringify({ reason: 'Checked', ...body }) },
      managerToken
    );
  const wait = (id: string) =>
    decide(id, 'decisions', {
      outcome: 'eligible_later',
      earliestFilingDate: later,
    });
  const close = (id: string) =>
    decide(id, 'decisions', { outcome: 'closed_ineligible', confirmed: true });
  const reopen = (id: string) =>
    decide(id, 'reopen', { nextAction: 'Check the record' });
  const openTasks = async (id: string) =>
    (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter((t) => t.status === 'open');
  const ASK = 'Ask the law firm whether it posted the pack';

  const ways: [string, (id: string) => Promise<void>][] = [
    [
      'eligible later',
      async (id) => {
        expect((await wait(id)).status).toBe(200);
      },
    ],
    [
      'closed and opened again',
      async (id) => {
        expect((await close(id)).status).toBe(200);
        expect((await reopen(id)).status).toBe(200);
      },
    ],
  ];

  it.each(ways)(
    '%s: the firm keeps the case with the stop and can record a posting',
    async (_, stop) => {
      const id = await makeClaim();
      const link = await download(id);
      const releasedAt = (await claimOf(id)).lawFirmReleasedAt;
      await stop(id);

      const { claims } = (await call('/api/law-firm/claims?limit=100')).body;
      expect(claims.find((c: any) => c.id === id)).toMatchObject({
        onHold: true,
      });
      const { claim } = (await firm(id)).body;
      expect(claim).toMatchObject({
        onHold: true,
        dataCheck: true,
        blocked: null,
        download: { allowed: false },
      });
      expect((await firm(id, '/package')).body.error).toMatch(
        /Versand gesperrt/
      );
      expect(await opened(link)).toBe(403);
      expect((await saveAz(id, 'AZ-2')).status).toBe(400);
      expect((await openTasks(id)).map((t) => t.title)).toContain(ASK);

      expect((await post(id)).status).toBe(200);
      const [v1, ...more] = await rowsOf(id);
      expect(more).toEqual([]);
      expect(v1.postedRecordedAt).not.toBeNull();
      expect(await claimOf(id)).toMatchObject({
        lawFirmReleasedAt: releasedAt,
        submissionPackS3Key: v1.s3Key,
        lawFirmSubmittedAt: new Date('2026-09-10T12:00:00Z'),
      });
      const titles = (await openTasks(id)).map((t) => t.title);
      expect(titles).not.toContain(ASK);
      expect(titles).toContain('Posted although stopped: decide how to go on');
      // What it sent, never a new one.
      expect(await opened(await download(id))).toBe(200);
      expect(await rowsOf(id)).toHaveLength(1);
    }
  );

  it('ends only by "Resume submission", with a new download', async () => {
    const id = await makeClaim();
    await download(id);
    const releasedAt = (await claimOf(id)).lawFirmReleasedAt;
    await wait(id);
    const theDay = new Date(`${addDaysIso(later, 1)}T12:00:00Z`);
    await ClaimReviewService.runDaily(theDay);
    expect((await claimOf(id)).lawFirmStoppedAt).not.toBeNull();
    await passChecks(id, managerId);
    await ClaimReviewService.approve(id, managerId);
    await ClaimReviewService.runDaily(theDay);
    expect((await claimOf(id)).lawFirmStoppedAt).not.toBeNull();
    expect((await firm(id)).body.claim.onHold).toBe(true);
    await dateA1002(id, theDay);
    // Not on the date either: the firm did not say whether it posted.
    await ClaimReviewService.runDaily(theDay);
    expect((await claimOf(id)).lawFirmStoppedAt).not.toBeNull();
    const manager = { id: managerId, role: 'manager' } as never;
    const holdId = (await CorrectionHoldsService.state(id, manager)).open!.id;
    await CorrectionHoldsService.answer(
      id,
      { holdId, answer: 'not_posted', copiesSetAside: true, note: 'By phone' },
      manager
    );
    const resume = () => CorrectionHoldsService.resume(id, { holdId }, manager);
    await expect(resume()).rejects.toThrow(/can only be filed from/);
    // This date is compared with the day in UTC.
    await patch(id, { fileFrom: isoToday() });
    await dateA1002(id, new Date());
    await resume();
    expect(await claimOf(id)).toMatchObject({
      lawFirmStoppedAt: null,
      lawFirmReleasedAt: releasedAt,
      lawFirmRef: 'AZ-1',
    });
    expect((await post(id)).status).toBe(400);
    await download(id);
    expect((await post(id, 2)).status).toBe(400);
    expect((await post(id, 2, todayBerlin())).status).toBe(200);
  });

  it('a correction asked while stopped does not hide the case', async () => {
    const id = await makeClaim();
    await download(id);
    await wait(id);
    await LawFirmService.withdrawRelease(id, managerId, 'correction asked');
    expect((await firm(id)).body.claim.onHold).toBe(true);
  });

  it('a pack that was replaced counts as well: the firm still has it', async () => {
    const id = await makeClaim();
    await download(id);
    await LawFirmService.resetSubmissionPack(id, managerId, 'new passport');
    await wait(id);
    expect((await firm(id)).body.claim.onHold).toBe(true);
  });

  it('never downloaded: the case leaves the portal', async () => {
    const id = await makeClaim();
    await wait(id);
    expect((await firm(id)).status).toBe(404);
  });

  /** Something else happens right before the next transaction starts. */
  const meanwhile = (run: () => Promise<unknown>) => {
    const original = db.transaction.bind(db);
    const spy = vi.spyOn(db, 'transaction');
    spy.mockImplementationOnce((async (...args: any[]) => {
      spy.mockRestore();
      await run();
      return (original as any)(...args);
    }) as any);
  };
  const postings = async (id: string) =>
    (
      await db
        .select()
        .from(auditLogs)
        .where(
          sql`${auditLogs.resourceId} = ${id} and ${auditLogs.action} = 'law_firm_case_submitted'`
        )
    ).length;

  it('posted at the same moment: a clean conflict and one posting', async () => {
    const id = await makeClaim();
    await download(id);
    meanwhile(() => post(id));
    expect(await wait(id)).toMatchObject({
      status: 409,
      body: { code: 'filing_state_changed' },
    });
    const claim = await claimOf(id);
    expect(claim).toMatchObject({ fileFrom: null, lawFirmStoppedAt: null });
    expect(claim.lawFirmSubmittedAt).not.toBeNull();
    expect(await postings(id)).toBe(1);

    const closed = await makeClaim();
    await download(closed);
    await close(closed);
    meanwhile(() => post(closed));
    expect((await reopen(closed)).status).toBe(409);
    expect((await claimOf(closed)).status).toBe('rejected');
    expect(await postings(closed)).toBe(1);
  });

  it('another Aktenzeichen by staff while the firm posts: the posted pack stays', async () => {
    const id = await makeClaim();
    await download(id);
    meanwhile(() => post(id));
    await ClaimsApplicationService.setHandlingRoute(id, managerId, {
      handlingRoute: 'law_firm',
      lawFirmRef: 'AZ-9',
    });
    const [v1] = await rowsOf(id);
    expect(v1.supersededAt).toBeNull();
    expect((await claimOf(id)).submissionPackS3Key).toBe(v1.s3Key);
  });

  it('a posted claim never gets a new pack', async () => {
    const id = await makeClaim();
    await download(id);
    await saveAz(id, 'AZ-2');
    await close(id);
    expect((await post(id)).status).toBe(200);
    await LawFirmService.rereleaseToFirm(id, managerId);
    await download(id);
    const rows = await rowsOf(id);
    expect(rows).toHaveLength(1);
    expect((await claimOf(id)).submissionPackS3Key).toBe(rows[0].s3Key);

    // Posted, and no pack on file: refused.
    const lost = await makeClaim({
      lawFirmDownloadedAt: new Date(),
      lawFirmSubmittedAt: new Date(),
      lawFirmSubmissionSavedAt: new Date(),
    });
    expect((await firm(lost, '/package')).status).toBe(400);
    expect(await rowsOf(lost)).toEqual([]);
  });
});

describe('packs from before', () => {
  const migration = readFileSync(
    join(__dirname, '../drizzle/migrations/0088_submission_pack_versions.sql'),
    'utf8'
  ).split('--> statement-breakpoint');
  const migrate = async () => {
    for (const part of migration) await db.execute(sql.raw(part));
  };

  it('the migration names the current and the replaced pack, once', async () => {
    const downloaded = new Date('2026-09-08T09:00:00Z');
    const id = await makeClaim({
      lawFirmRef: 'AZ-2',
      submissionPackS3Key: `test/${tag}/new.pdf`,
      submissionPackGeneratedAt: new Date('2026-09-09T09:00:00Z'),
      submissionPackManifest: { totalPages: 12 },
      lawFirmDownloadedAt: downloaded,
      lawFirmSubmittedAt: new Date('2026-09-10T12:00:00Z'),
      lawFirmSubmissionSavedAt: new Date('2026-09-10T13:00:00Z'),
    });
    await db.insert(claimWorkflowStates).values({
      claimId: id,
      state: 'processing',
      triggeredBy: 'law_firm',
      metadata: {
        type: 'law_firm_event',
        event: 'reference_set',
        previousRef: 'AZ-1',
        supersededPack: {
          s3Key: `test/${tag}/old.pdf`,
          generatedAt: downloaded.toISOString(),
        },
      },
    });
    const direct = await makeClaim({
      handlingRoute: 'direct',
      submissionPackS3Key: `test/${tag}/direct.pdf`,
      submissionPackManifest: { route: 'direct' },
    });
    const before = await claimOf(id);
    await migrate();
    await migrate();
    const rows = await rowsOf(id);
    expect(rows).toMatchObject([
      { version: 1, lawFirmRef: 'AZ-1', supersededReason: 'reference_changed' },
      { version: 2, lawFirmRef: 'AZ-2', supersededReason: null },
    ]);
    expect(rows[0].postedRecordedAt).toBeNull();
    expect(rows[1].postedRecordedAt?.toISOString()).toBe(
      '2026-09-10T13:00:00.000Z'
    );
    expect(await rowsOf(direct)).toEqual([]);
    expect(await claimOf(id)).toEqual(before);
  });

  it('a pack without a row gets one when it is replaced', async () => {
    const id = await makeClaim({
      submissionPackS3Key: `test/${tag}/unlisted.pdf`,
      submissionPackGeneratedAt: new Date(),
      lawFirmDownloadedAt: new Date(),
    });
    await saveAz(id, 'AZ-2');
    expect(await rowsOf(id)).toMatchObject([
      { version: 1, lawFirmRef: 'AZ-1', supersededReason: 'reference_changed' },
    ]);
  });
});

describe('for staff', () => {
  const list = async (id: string, as = managerToken) =>
    call(`/api/admin/pack-versions/claims/${id}`, {}, as);
  const file = (id: string, versionId: string, as: string) =>
    call(`/api/admin/pack-versions/claims/${id}/${versionId}/file`, {}, as);

  it('lists contents, downloads and the reason, and opens an old version', async () => {
    const id = await makeClaim();
    const link = await download(id);
    await opened(link);
    await opened(link);
    await saveAz(id, 'AZ-2');
    const { body } = await list(id, caseToken);
    expect(JSON.stringify(body)).not.toContain('submission-pack/');
    const [v] = body.versions;
    expect(v).toMatchObject({
      version: 1,
      state: 'superseded',
      downloads: 2,
      supersededReason: 'reference_changed',
      lawFirmRef: 'AZ-1',
    });
    expect(v.documents.map((d: any) => d.key)).toContain('v0901');
    expect(firmHoldsOldPack(body.versions)).toBe(true);
    const lines = packVersionLines(v, (iso) => iso.slice(0, 10));
    expect(lines[1]).toMatch(/^Downloaded 2 times/);
    expect(lines[2]).toMatch(/the Aktenzeichen changed/);

    const r = await file(id, v.id, caseToken);
    expect(r.status).toBe(200);
    expect(r.body.fileName).toMatch(/_v1\.pdf$/);
    expect(await opened(new URL(r.body.downloadUrl).pathname)).toBe(200);
    // Staff opening it is not a download by the firm.
    expect((await list(id)).body.versions[0].downloads).toBe(2);

    const other = await makeClaim();
    expect((await file(other, v.id, managerToken)).status).toBe(404);
  });

  it('is closed to the firm and the caller; closed cases need a manager', async () => {
    const id = await makeClaim();
    await download(id);
    const [v] = (await list(id)).body.versions;
    expect((await list(id, token)).status).toBe(403);
    expect((await list(id, callerToken)).status).toBe(403);
    await patch(id, { status: 'rejected' });
    expect((await list(id, caseToken)).status).toBe(200);
    expect((await file(id, v.id, caseToken)).status).toBe(403);
    expect((await file(id, v.id, managerToken)).status).toBe(200);
  });
});
