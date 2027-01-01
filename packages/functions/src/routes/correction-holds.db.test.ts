/**
 * Hold and resume of a released case for a correction, against PostgreSQL
 * (launch handover v1.2 ch. 03 and ch. 11): what the firm can no longer do,
 * what ends the hold and what does not, and what stays as it was.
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
import { claimCase } from '../services/client-updates/case-columns';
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
import { correctionHolds as holdRows } from '../drizzle/schema/correction-holds';
import { clientUpdateTasks } from '../drizzle/schema/client-updates';
import { payoutReleases } from '../drizzle/schema/payout';
import { submissionPackVersions } from '../drizzle/schema/submission-packs';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { identityWindows } from '../drizzle/schema/identity-windows';
import { ClaimsApplicationService } from '../services/claims-application';
import { ClientUpdatesService } from '../services/client-updates';
import { ClaimReviewService } from '../services/claim-review';
import { FollowUpsService } from '../services/follow-ups';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { formatLongDate } from '../services/client-updates/schedule';
import { EligibilityDecisionsService } from '../services/eligibility-decisions';
import { releaseByPerson } from '../services/firm-release';
import { LawFirmService } from '../services/law-firm';
import { addClaimFile, dateA1002, passChecks } from '../test/review-checks';
import files from './files';
import lawFirm from './law-firm';
import clientUpdatesAdmin from './client-updates-admin';
import correctionHolds from './correction-holds-admin';

const tag = `ch${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/law-firm', lawFirm);
app.route('/api/admin/correction-holds', correctionHolds);
app.route('/api/files', files);
app.route('/api/admin/client-updates', clientUpdatesAdmin);

const userIds: string[] = [];
const claimIds: string[] = [];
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
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

const admin = (
  id: string,
  path = '',
  body?: Record<string, unknown>,
  as = caseToken
) =>
  call(
    `/api/admin/correction-holds/claims/${id}${path}`,
    body ? { method: 'POST', body: JSON.stringify(body) } : {},
    as
  );
const hold = async (id: string, as = caseToken) => {
  const r = await admin(id, '/open', { reason: 'Birth date is wrong' }, as);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.correctionHold.open.id as string;
};
const notPosted = {
  answer: 'not_posted',
  copiesSetAside: true,
  note: 'Phoned the office, copies destroyed',
};
const approve = async (id: string) => {
  await passChecks(id, managerId);
  return ClaimReviewService.approve(id, managerId);
};
const openTasks = async (id: string) =>
  (await db.select().from(staffTasks).where(eq(staffTasks.claimId, id)))
    .filter((t) => t.status === 'open')
    .map((t) => t.title);
const firmMails = () => vi.mocked(mail.sendOpsLawFirmActivityEmail).mock.calls;

describe('hold', () => {
  it('stops the download, the old link, the number and the posting', async () => {
    const id = await makeClaim();
    const link = await download(id);
    const before = await claimOf(id);
    await hold(id);

    expect((await firm(id, '/package')).status).toBe(400);
    expect(await opened(link)).toBe(403);
    expect((await saveAz(id, 'AZ-2')).status).toBe(400);
    // Also from a page that was open before the hold.
    const r = await post(id, 1);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/put this case on hold/);

    const now = await claimOf(id);
    expect(now).toMatchObject({
      lawFirmSubmittedAt: null,
      lawFirmReleasedAt: before.lawFirmReleasedAt,
      lawFirmRef: 'AZ-1',
      lawFirmDownloadedAt: before.lawFirmDownloadedAt,
      submissionPackS3Key: null,
      reviewStatus: 'pending',
      submissionHold: null,
    });
    // Still in the portal, and it says why.
    expect((await firm(id)).body.claim).toMatchObject({
      onHold: true,
      dataCheck: true,
      postingOpen: false,
      dataCorrected: false,
    });
    const [v1] = await rowsOf(id);
    expect(v1.supersededAt).not.toBeNull();
    expect(await openTasks(id)).toContain(
      'Ask the law firm whether it posted the pack'
    );
  });

  it('tells staff, not the firm', async () => {
    const id = await makeClaim();
    await download(id);
    await hold(id);
    expect(firmMails()).toHaveLength(1);
    expect(firmMails()[0][0].detailLines.join(' ')).toMatch(
      /has not been e-mailed/
    );
  });

  it('is set once, for released GPR cases, not by callers', async () => {
    const id = await makeClaim();
    expect(
      (await admin(id, '/open', { reason: 'x' }, callerToken)).status
    ).toBe(403);
    expect((await admin(id, '/open', { reason: '  ' })).status).toBe(400);
    const both = await Promise.all([
      admin(id, '/open', { reason: 'one' }),
      admin(id, '/open', { reason: 'two' }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const fresh = await makeClaim({
      lawFirmReleasedAt: null,
      reviewStatus: 'pending',
    });
    expect((await admin(fresh, '/open', { reason: 'x' })).status).toBe(409);
    const bav = await makeClaim({ caseType: 'bav_cashout' });
    expect((await admin(bav, '/open', { reason: 'x' })).status).toBe(400);
  });

  it('leaves payouts as they are', async () => {
    const id = await makeClaim();
    await db.insert(payoutReleases).values({
      claimId: id,
      amountReceivedEur: '100.00',
      valueDate: '2026-09-01',
      feeEur: '10.00',
      lawFirmFeeEur: '5.00',
      atlaesShareEur: '5.00',
      clientAmountEur: '90.00',
    });
    const payout = () =>
      db.select().from(payoutReleases).where(eq(payoutReleases.claimId, id));
    const before = await payout();
    await hold(id);
    expect(await payout()).toEqual(before);
  });

  it('keeps "documents ready" away from the client meanwhile', async () => {
    const id = await makeClaim();
    const { taskId } = (await ClientUpdatesService.onHandedToLawFirm(id))!;
    await db
      .update(clientUpdateTasks)
      .set({ draftSubject: 'Ready', draftBody: 'Your documents are ready.' })
      .where(eq(clientUpdateTasks.id, taskId));
    await hold(id);
    const send = () =>
      ClientUpdatesService.sendTask(taskId, {
        id: managerId,
        email: 'm@example.com',
      } as never);
    const r = await send();
    expect(r.sent).toBe(false);
    expect(r.problems.join()).toMatch(/not with the law firm yet/);
  });
});

describe('what does not end it', () => {
  it('the approval, the daily run, a cleared filing hold, "Release"', async () => {
    const id = await makeClaim();
    await download(id);
    await hold(id);
    expect(await approve(id)).toEqual({
      released: false,
      block: 'correction_hold',
    });
    await ClaimReviewService.runDaily();
    await LawFirmService.releaseAfterHoldCleared(id, managerId);
    await expect(LawFirmService.releaseToFirm(id, managerId)).rejects.toThrow(
      /held for a correction/
    );
    expect((await claimOf(id)).lawFirmStoppedAt).not.toBeNull();
    expect((await firm(id, '/package')).status).toBe(400);
  });

  it('another handling route is refused once the firm has a pack', async () => {
    const id = await makeClaim();
    await download(id);
    await hold(id);
    await expect(
      ClaimsApplicationService.setHandlingRoute(id, managerId, {
        handlingRoute: 'direct',
        note: 'x',
      } as never)
    ).rejects.toThrow(/Record its answer/);
  });
});

describe('resume', () => {
  it('needs the check, the answer and the copies set aside', async () => {
    const id = await makeClaim();
    await download(id);
    const holdId = await hold(id);
    const resume = () => admin(id, '/resume', { holdId });
    expect((await resume()).status).toBe(409);
    await admin(id, '/answer', {
      holdId,
      ...notPosted,
      copiesSetAside: false,
    });
    expect((await resume()).body.error).toMatch(/copies/);
    await admin(id, '/answer', { holdId, ...notPosted });
    expect((await resume()).body.error).toMatch(/ATLAES check/);
    await approve(id);
    // On hold for filing as well: that one is not cleared.
    await patch(id, { submissionHold: 'manual_submission_required' });
    expect((await resume()).status).toBe(409);
    await patch(id, { submissionHold: null });
    const r = await resume();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.correctionHold.open).toBeNull();
    expect(r.body.correctionHold.history[0]).toMatchObject({
      endKind: 'resumed',
      firmAnswer: 'not_posted',
      firmAnswerNote: notPosted.note,
    });
    // Twice: the page is stale.
    expect((await resume()).status).toBe(409);
  });

  it('same release and number, a new version, one handoff', async () => {
    const id = await makeClaim();
    await ClientUpdatesService.onHandedToLawFirm(id);
    const before = await claimOf(id);
    const old = await download(id);
    const holdId = await hold(id);
    await admin(id, '/answer', { holdId, ...notPosted });
    await approve(id);
    await admin(id, '/resume', { holdId });

    const now = await claimOf(id);
    expect(now.lawFirmReleasedAt).toEqual(before.lawFirmReleasedAt);
    expect(now.lawFirmRef).toBe('AZ-1');
    // The old pack cannot be posted; the page asks to download again.
    expect((await firm(id)).body.claim).toMatchObject({
      onHold: false,
      dataCheck: false,
      dataCorrected: true,
      download: { allowed: true },
    });
    expect((await post(id, 1)).status).toBe(400);
    const link = await download(id);
    expect(link).not.toBe(old);
    expect(await opened(old)).toBe(403);
    expect((await firm(id)).body.claim.dataCorrected).toBe(false);
    expect((await rowsOf(id)).map((v) => v.version)).toEqual([1, 2]);
    expect((await post(id, 1)).status).toBe(400);
    expect((await post(id, 2)).status).toBe(400);
    expect((await post(id, 2, todayBerlin())).status).toBe(200);
    const handoffs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, id));
    expect(
      handoffs.filter((a) => a.action === 'law_firm_case_released')
    ).toHaveLength(0);
  });

  it('never downloaded: no question to the firm, no notice', async () => {
    const id = await makeClaim();
    const holdId = await hold(id);
    expect((await firm(id)).body.claim).toMatchObject({ onHold: true });
    expect((await admin(id, '/answer', { holdId, ...notPosted })).status).toBe(
      409
    );
    await approve(id);
    expect((await admin(id, '/resume', { holdId })).status).toBe(200);
    expect((await firm(id)).body.claim).toMatchObject({
      dataCorrected: false,
      download: { allowed: true },
    });
  });
});

describe('resume goes through the release checks', () => {
  const ready = async () => {
    const id = await makeClaim();
    await download(id);
    const holdId = await hold(id);
    await admin(id, '/answer', { holdId, ...notPosted });
    await approve(id);
    return { id, resume: () => admin(id, '/resume', { holdId }) };
  };
  const refused = async (id: string, r: { status: number; body: any }) => {
    expect(r.status).toBe(409);
    expect((await claimOf(id)).lawFirmStoppedAt).not.toBeNull();
    expect((await admin(id)).body.correctionHold.open).not.toBeNull();
    expect((await firm(id, '/package')).status).toBe(400);
  };

  it('waits until staff checked a change the client reported', async () => {
    const { id, resume } = await ready();
    await db.insert(identityWindows).values({
      claimId: id,
      waited: true,
      answeredAt: new Date(),
      changes: { residence: true, citizenship: false, work: false, note: null },
    });
    const r = await resume();
    await refused(id, r);
    expect(r.body.error).toBe(
      'The client reported a change. Check it before the case goes on.'
    );
    expect((await admin(id)).body.correctionHold).toMatchObject({
      resumeBlock: r.body.error,
      allowed: { resume: false },
    });
    await db
      .update(identityWindows)
      .set({ checkedAt: new Date() })
      .where(eq(identityWindows.claimId, id));
    expect((await resume()).status).toBe(200);
  });

  it('not with a certified form that is too old by now', async () => {
    const { id, resume } = await ready();
    const { lawFirmReleasedAt, lawFirmReleasedBy } = await claimOf(id);
    await dateA1002(id, new Date('2020-01-01T12:00:00Z'));
    const r = await resume();
    await refused(id, r);
    expect(r.body.error).toMatch(/^The certified A1002 is older than/);

    await dateA1002(id, new Date());
    expect((await resume()).status).toBe(200);
    // The first release stays; there is no second one.
    expect(await claimOf(id)).toMatchObject({
      lawFirmStoppedAt: null,
      lawFirmReleasedAt,
      lawFirmReleasedBy,
    });
    const log = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, id));
    const count = (action: string) =>
      log.filter((a) => a.action === action).length;
    expect(count('law_firm_case_released')).toBe(0);
    expect(count('law_firm_case_resumed')).toBe(1);
    const steps = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, id));
    expect(
      steps.filter((s) => (s.metadata as any)?.action === 'released_to_firm')
    ).toEqual([]);
  });

  it('a file changed after the approval: back to the check', async () => {
    const { id, resume } = await ready();
    await addClaimFile(id, 'passport');
    // Offered, so that staff are not stuck with an approved case.
    expect((await admin(id)).body.correctionHold.allowed.resume).toBe(true);
    const r = await resume();
    await refused(id, r);
    expect(r.body.error).toMatch(/^A file changed after the approval/);
    expect((await claimOf(id)).reviewStatus).toBe('pending');
    await approve(id);
    expect((await resume()).status).toBe(200);
  });

  it('the reminder names the button that is there', async () => {
    const { id } = await ready();
    await dateA1002(id, new Date('2020-01-01T12:00:00Z'));
    await ClaimReviewService.runDaily();
    const [task] = (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter((t) => t.status === 'open' && t.type === 'firm_release');
    expect(task.detail).toContain('Certified A1002 is too old.');
    expect(task.detail).toContain('“Ask the client for a correction”');
    expect(task.detail).not.toContain('The button in the ATLAES check');
  });

  it('closes the reminder to release it', async () => {
    const { id, resume } = await ready();
    await ClaimReviewService.runDaily();
    const reminder = async () =>
      (
        await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
      ).filter((t) => t.type === 'firm_release');
    expect(await reminder()).toMatchObject([
      { status: 'open', detail: expect.stringMatching(/Resume submission/) },
    ]);
    expect((await resume()).status).toBe(200);
    expect(await reminder()).toMatchObject([{ status: 'done' }]);
  });
});

describe('the next update promised to the client', () => {
  const TITLE = 'Set the next update date';
  const day = (n: number) => addDaysIso(todayBerlin(), n);
  const owner = `${tag}-case@example.com`;
  /** Promised for last week, then held. */
  const late = async () => {
    const id = await makeClaim();
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: day(-7), communicationOwnerEmail: owner })
      .where(eq(claimCase.id, id));
    await download(id);
    return id;
  };
  const nextTasks = async (id: string) =>
    (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter((t) => t.title === TITLE);
  const resume = async (id: string, holdId: string) => {
    await admin(id, '/answer', { holdId, ...notPosted });
    await approve(id);
    const r = await admin(id, '/resume', { holdId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const chased = async (id: string) => {
    const page = await ClientUpdatesService.getAdminCase(id);
    const overdue = (w: { kind: string }) =>
      w.kind === 'customer_update_overdue';
    const daily = await ClientUpdatesService.runDaily();
    const list = await FollowUpsService.list('client', 'all', new Date(), {
      claimId: id,
    });
    return {
      date: page!.case.nextClientUpdateDue,
      warned: page!.warnings.some(overdue),
      alerted: daily.warnings.some((w) => w.claimId === id && overdue(w)),
      listed: list.items.some((i) => i.kind === 'client_update'),
    };
  };
  const chase = { date: day(-7), warned: true, alerted: true, listed: true };

  const write = (id: string, text: string, promisedUpdateDate?: string) =>
    call(
      `/api/admin/client-updates/claims/${id}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          subject: 'Your application',
          body: `Dear Asha,\n\n${text}`,
          promisedUpdateDate,
        }),
      },
      caseToken
    );

  it('stays due while the case is held, and nothing is prepared', async () => {
    const id = await late();
    expect(await chased(id)).toEqual(chase);
    const holdId = await hold(id);
    expect(await chased(id)).toEqual(chase);
    expect(await chased(id)).toEqual(chase);
    expect(
      await db
        .select()
        .from(clientUpdateTasks)
        .where(eq(clientUpdateTasks.claimId, id))
    ).toEqual([]);
    await resume(id, holdId);
    expect(await chased(id)).toEqual(chase);
    // The date has passed: one person has to settle it.
    expect(await nextTasks(id)).toMatchObject([{ status: 'open' }]);
  });

  it.each([
    ['passed', -7],
    ['ahead', 30],
  ])(
    'held, not downloaded, then eligible later, date %s: one owned task',
    async (_name, n) => {
      const id = await makeClaim();
      await db
        .update(claimCase)
        .set({ nextClientUpdateDue: day(n), communicationOwnerEmail: owner })
        .where(eq(claimCase.id, id));
      await hold(id);
      expect((await claimOf(id)).lawFirmReleasedAt).not.toBeNull();
      expect(await nextTasks(id)).toEqual([]);
      await EligibilityDecisionsService.decide(
        id,
        {
          outcome: 'eligible_later',
          reason: 'The waiting period is still running',
          earliestFilingDate: day(90),
        },
        { id: managerId, role: 'manager' } as any
      );
      expect((await claimOf(id)).lawFirmReleasedAt).toBeNull();
      // The daily run does not look at it: the task is what is left.
      const { warnings } = await ClientUpdatesService.runDaily();
      expect(warnings.filter((w) => w.claimId === id)).toEqual([]);
      const tasks = await nextTasks(id);
      expect(tasks).toMatchObject([{ status: 'open' }]);
      expect(tasks[0].ownerId).toBeTruthy();
      if (n > 0) {
        expect(tasks[0].dueDate! > day(0)).toBe(true);
        expect(tasks[0].dueDate! <= day(n)).toBe(true);
      }
    }
  );

  it('staff promise a new date during the hold', async () => {
    const id = await late();
    vi.spyOn(mail, 'sendClientMessageEmail').mockResolvedValue(true);
    const holdId = await hold(id);
    const r = await write(
      id,
      `Next update: ${formatLongDate(day(8))}.`,
      day(8)
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const settled = {
      date: day(8),
      warned: false,
      alerted: false,
      // Planned, no longer overdue.
      listed: true,
    };
    expect(await chased(id)).toEqual(settled);
    await resume(id, holdId);
    expect(await chased(id)).toEqual(settled);
    expect(await nextTasks(id)).toEqual([]);
  });

  it('without a date: one task when it resumes, until there is one', async () => {
    const id = await late();
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: null })
      .where(eq(claimCase.id, id));
    const toClient = vi
      .spyOn(mail, 'sendClientMessageEmail')
      .mockResolvedValue(true);
    const holdId = await hold(id);
    vi.mocked(mail.sendOpsLawFirmActivityEmail).mockClear();
    await resume(id, holdId);
    const [ownerRow] = await db
      .select()
      .from(users)
      .where(eq(users.email, owner));
    expect(await nextTasks(id)).toMatchObject([
      { status: 'open', type: 'customer_update', ownerId: ownerRow.id },
    ]);
    expect(toClient).not.toHaveBeenCalled();
    expect(firmMails()).toEqual([]);

    // Held once more: nothing to set now; one again when that ends.
    const again = await hold(id);
    expect((await nextTasks(id)).map((t) => t.status)).toEqual(['cancelled']);
    await resume(id, again);
    const open = async () =>
      (await nextTasks(id)).filter((t) => t.status === 'open').length;
    expect(await open()).toBe(1);

    expect((await write(id, 'Thank you, we have it.')).status).toBe(200);
    expect(await open()).toBe(1);
    const r = await write(
      id,
      `Next update: ${formatLongDate(day(8))}.`,
      day(8)
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await nextTasks(id)).map((t) => t.status).sort()).toEqual([
      'cancelled',
      'done',
    ]);
  });

  it('the client keeps reading the date while the case is held', async () => {
    const id = await late();
    const date = day(9);
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: date })
      .where(eq(claimCase.id, id));
    await db.insert(clientUpdateTasks).values({
      claimId: id,
      kind: 'client_update_draft',
      trigger: 'contact',
      assignedTo: 'Team',
      dueDate: day(-1),
      status: 'sent',
      sentAt: new Date(),
      sentSubject: 'Your application',
      sentBody: 'We write again soon.',
      promisedUpdateDate: date,
    });
    const [{ userId }] = await db
      .select({ userId: claimsTable.userId })
      .from(claimsTable)
      .where(eq(claimsTable.id, id));
    const shown = async () => {
      const page = await ClientUpdatesService.getAccountCase(userId!);
      expect(page!.claimId).toBe(id);
      return page!.nextUpdate.date;
    };
    expect(await shown()).toBe(date);
    const holdId = await hold(id);
    expect(await shown()).toBe(date);
    await resume(id, holdId);
    expect(await shown()).toBe(date);
  });

  const heldAndPosted = async (id: string) =>
    admin(id, '/answer', {
      holdId: await hold(id),
      answer: 'posted',
      postedVersion: 1,
      note: 'Phoned the office',
    });

  it('a posting ends the hold too and sets the date itself', async () => {
    const id = await late();
    await heldAndPosted(id);
    expect((await post(id, 1)).status).toBe(200);
    expect(await nextTasks(id)).toMatchObject([{ status: 'done' }]);
    const page = await ClientUpdatesService.getAdminCase(id);
    expect(page!.case.nextClientUpdateDue).not.toBe(day(-7));
  });

  it('no task for a case that ended meanwhile', async () => {
    const id = await late();
    await heldAndPosted(id);
    await patch(id, { status: 'rejected' });
    expect((await post(id, 1)).status).toBe(200);
    expect(await nextTasks(id)).toEqual([]);
  });
});

describe('posted after all', () => {
  it('the firm records the date for the version it sent, once', async () => {
    const id = await makeClaim();
    await download(id);
    await saveAz(id, 'AZ-2');
    await download(id);
    const holdId = await hold(id);
    const posted = {
      holdId,
      answer: 'posted',
      postedVersion: 1,
      note: 'Phoned the office',
    };
    expect(
      (await admin(id, '/answer', { ...posted, postedVersion: 9 })).status
    ).toBe(400);
    expect((await admin(id, '/answer', posted)).status).toBe(200);
    // Never a new pack, whatever staff do now.
    await approve(id);
    expect((await admin(id, '/resume', { holdId })).status).toBe(409);
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await firm(id)).body.claim).toMatchObject({
      dataCheck: true,
      postingOpen: true,
    });
    expect(
      (await admin(id, '/settle', { holdId, outcome: 'x' }, managerToken))
        .status
    ).toBe(409);

    // The page says version 2; ATLAES recorded version 1.
    expect((await post(id, 2)).status).toBe(200);
    const versions = await rowsOf(id);
    expect(versions.map((v) => !!v.postedRecordedAt)).toEqual([true, false]);
    expect((await claimOf(id)).submissionPackS3Key).toBe(versions[0].s3Key);

    // Still shown; a manager records the outcome.
    const state = (await admin(id)).body.correctionHold;
    expect(state).toMatchObject({ posted: true, open: { id: holdId } });
    expect(
      (await admin(id, '/settle', { holdId, outcome: 'Letter to the DRV' }))
        .status
    ).toBe(403);
    const done = await admin(
      id,
      '/settle',
      { holdId, outcome: 'Letter to the DRV' },
      managerToken
    );
    expect(done.body.correctionHold.history[0]).toMatchObject({
      endKind: 'settled',
      endNote: 'Letter to the DRV',
    });
    expect(await openTasks(id)).not.toContain(
      'Posted before the correction: decide how to correct it'
    );
  });

  it('only a manager takes "posted" back', async () => {
    const id = await makeClaim();
    await download(id);
    const holdId = await hold(id);
    await admin(id, '/answer', { holdId, answer: 'posted', note: 'Mail' });
    const back = { holdId, ...notPosted };
    expect((await admin(id, '/answer', back)).status).toBe(403);
    expect(
      (await admin(id, '/answer', { ...back, note: ' ' }, managerToken)).status
    ).toBe(400);
    const before = (await admin(id)).body.correctionHold.open;
    expect(before.postedRecorded).toEqual({
      by: before.firmAnsweredBy,
      at: expect.any(String),
    });
    const taken = await admin(id, '/answer', back, managerToken);
    expect(taken.status).toBe(200);
    // Still shown who had recorded it.
    expect(taken.body.correctionHold.open).toMatchObject({
      firmAnswer: 'not_posted',
      postedRecorded: before.postedRecorded,
    });
    expect((await post(id)).status).toBe(400);
  });

  it('already posted: recorded for a manager, nothing changes at the firm', async () => {
    const id = await makeClaim();
    await download(id);
    await post(id);
    const before = await claimOf(id);
    const versions = await rowsOf(id);
    const holdId = await hold(id);
    expect(await claimOf(id)).toEqual(before);
    expect(await rowsOf(id)).toEqual(versions);
    expect((await firm(id)).body.claim).toMatchObject({ onHold: false });
    expect((await admin(id, '/resume', { holdId })).status).toBe(409);
    expect(await openTasks(id)).toContain(
      'Posted before the correction: decide how to correct it'
    );
  });

  it('a posting and a hold at the same moment: one of them wins', async () => {
    const id = await makeClaim();
    await download(id);
    const [p, h] = await Promise.all([
      post(id, 1),
      admin(id, '/open', { reason: 'x' }),
    ]);
    expect(h.status).toBe(200);
    const [row] = await db
      .select()
      .from(holdRows)
      .where(eq(holdRows.claimId, id));
    expect(row.filingState).toBe(p.status === 200 ? 'posted' : 'downloaded');
  });
});

describe('a correction asked from the client', () => {
  it('after the download: held in the portal, not taken out of it', async () => {
    const id = await makeClaim();
    await download(id);
    vi.spyOn(mail, 'sendClaimCorrectionRequestEmail').mockResolvedValue(true);
    await ClaimReviewService.requestCorrection(id, managerId, {
      message: 'Please send the passport again.',
    });
    const now = await claimOf(id);
    expect(now.reviewStatus).toBe('changes_requested');
    expect(now.lawFirmReleasedAt).not.toBeNull();
    expect((await firm(id)).body.claim).toMatchObject({ dataCheck: true });
    expect((await admin(id)).body.correctionHold.open).not.toBeNull();
  });

  const askBeforeDownload = async () => {
    const id = await makeClaim();
    vi.spyOn(mail, 'sendClaimCorrectionRequestEmail').mockResolvedValue(true);
    const asked = await ClaimReviewService.requestCorrection(id, managerId, {
      message: 'Please send the passport again.',
    });
    expect(asked.withdrawn).toBe(true);
    return id;
  };
  const openHold = async (id: string) =>
    (await admin(id)).body.correctionHold.open;

  it('the internal e-mail says what the firm can do', async () => {
    const text = () => {
      const m = firmMails().at(-1)![0];
      return [m.summary, ...m.detailLines].join(' ');
    };
    const id = await askBeforeDownload();
    expect(text()).toMatch(/had not downloaded a pack/);
    expect(text()).toMatch(/neither download a pack nor record a posting/);
    expect(text()).not.toMatch(/can still record|earlier pack/);

    const had = await makeClaim();
    await download(had);
    await hold(had);
    expect(text()).toMatch(/downloaded the earlier pack on/);
    expect(text()).toMatch(/cannot record a posting until/);
  });

  it('before the download: held as well, and resumed with its first release date', async () => {
    const id = await askBeforeDownload();
    const { lawFirmReleasedAt } = await claimOf(id);
    expect(lawFirmReleasedAt).toEqual(new Date('2026-08-20T10:00:00Z'));
    const { open } = (await admin(id)).body.correctionHold;
    expect(open).toMatchObject({
      cause: 'correction',
      filingState: 'released',
      downloadedVersion: null,
    });
    expect((await firm(id)).body.claim).toMatchObject({ dataCheck: true });
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await post(id)).status).toBe(400);
    // The firm has no copy, so there is nothing to ask it.
    expect(await openTasks(id)).not.toContain(
      'Ask the law firm whether it posted the pack'
    );

    await ClaimReviewService.closeCorrection(id, managerId);
    await approve(id);
    const r = await admin(id, '/resume', { holdId: open.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await claimOf(id)).toMatchObject({
      lawFirmReleasedAt,
      lawFirmStoppedAt: null,
    });
    await download(id);
  });

  it('asked twice: one hold', async () => {
    const id = await askBeforeDownload();
    const { id: first } = await openHold(id);
    await ClaimReviewService.requestCorrection(id, managerId, {
      message: 'The A1002 as well, please.',
    });
    expect((await openHold(id)).id).toBe(first);
    expect((await admin(id)).body.correctionHold.history).toEqual([]);
  });

  const manager = () => ({ id: managerId, role: 'manager' }) as never;
  const waitUntil = (id: string, n = 30) =>
    EligibilityDecisionsService.decide(
      id,
      {
        outcome: 'eligible_later',
        reason: 'x',
        earliestFilingDate: addDaysIso(todayBerlin(), n),
      },
      manager()
    );
  const close = (id: string) =>
    EligibilityDecisionsService.decide(
      id,
      { outcome: 'closed_ineligible', reason: 'x', confirmed: true },
      manager()
    );
  const nextTasks = async (id: string) =>
    (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter((t) => t.title === 'Set the next update date');
  /** The firm neither sees nor fetches nor posts it. */
  const outOfThePortal = async (id: string) => {
    expect((await claimOf(id)).lawFirmReleasedAt).toBeNull();
    for (const path of ['', '/package'])
      expect((await firm(id, path)).status, path).toBe(404);
    const posted = await post(id);
    expect(posted.status).toBe(400);
    expect(posted.body.error).toMatch(/not released to you/);
    expect((await claimOf(id)).lawFirmSubmittedAt).toBeNull();
  };

  it.each(['eligible later', 'closed and opened again'])(
    'held before the download, then %s: taken back, and a person releases it again',
    async (what) => {
      const id = await askBeforeDownload();
      const before = await openHold(id);
      const first = (await claimOf(id)).lawFirmReleasedAt!;
      const later = new Date(Date.now() + 31 * 86_400_000);
      await db
        .update(claimCase)
        .set({ nextClientUpdateDue: addDaysIso(todayBerlin(), 20) })
        .where(eq(claimCase.id, id));
      vi.mocked(mail.sendClaimCorrectionRequestEmail).mockClear();
      if (what === 'eligible later') {
        await waitUntil(id);
        // Once more: nothing is left to take back.
        await waitUntil(id, 29);
      } else {
        await close(id);
        await EligibilityDecisionsService.reopen(
          id,
          { reason: 'x', nextAction: 'Check again' },
          manager()
        );
      }
      await outOfThePortal(id);
      expect(mail.sendClaimCorrectionRequestEmail).not.toHaveBeenCalled();

      // The date promised to the client has one owner. Opened again, it is
      // the next action that somebody has.
      if (what === 'eligible later') {
        const promised = await nextTasks(id);
        expect(promised).toMatchObject([{ status: 'open' }]);
        expect(promised[0].ownerId).toBeTruthy();
      } else expect(await openTasks(id)).toContain('Check again');

      // Neither the hold nor the question to the client is lost.
      expect((await openHold(id)).id).toBe(before.id);
      expect((await claimOf(id)).reviewStatus).not.toBe('approved');
      await expect(approve(id)).rejects.toThrow();
      await ClaimReviewService.closeCorrection(id, managerId);
      await approve(id);
      const held = (await admin(id)).body.correctionHold;
      expect(held.allowed.resume).toBe(false);
      const r = await admin(id, '/resume', { holdId: before.id });
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(/Release it again/);

      if (what === 'eligible later') {
        expect(await releaseByPerson(id, managerId)).toMatchObject({
          released: false,
          block: 'file_from',
        });
        // Nobody writes to the client about the date during the hold.
        const told = vi.spyOn(mail, 'sendFileFromConfirmEmail');
        await ClaimReviewService.runDaily();
        expect(told).not.toHaveBeenCalled();
        // The date alone does not send it.
        await ClaimReviewService.runDaily(later);
        await outOfThePortal(id);
      }
      expect(
        await releaseByPerson(
          id,
          managerId,
          what === 'eligible later' ? later : undefined
        )
      ).toMatchObject({ released: true, alreadyReleased: false });
      const after = await claimOf(id);
      expect(after.lawFirmReleasedAt!.getTime()).toBeGreaterThan(
        first.getTime()
      );
      expect(after.lawFirmStoppedAt).toBeNull();
      const { open, history } = (await admin(id)).body.correctionHold;
      expect(open).toBeNull();
      expect(history).toMatchObject([{ id: before.id, endKind: 'resumed' }]);
      await download(id);
      // A second correction holds it again.
      expect(await hold(id)).not.toBe(before.id);
    }
  );

  it('eligible later without a hold: taken back, no task for a date', async () => {
    const id = await makeClaim();
    await waitUntil(id);
    await outOfThePortal(id);
    expect((await admin(id)).body.correctionHold.open).toBeNull();
    expect(await nextTasks(id)).toEqual([]);
  });

  it('taken back with a posting date on the claim: that is cleared up first', async () => {
    const id = await makeClaim();
    await hold(id);
    await waitUntil(id);
    await patch(id, { fileFrom: null });
    await db
      .update(claimCase)
      .set({ submissionDate: '2026-09-10' })
      .where(eq(claimCase.id, id));
    await approve(id);
    const { open, allowed } = (await admin(id)).body.correctionHold;
    expect(allowed).toMatchObject({ answer: true, resume: false });
    expect(await releaseByPerson(id, managerId)).toMatchObject({
      released: false,
    });
    expect(await openHold(id)).toMatchObject({ id: open.id });
  });

  it('downloaded, held, then eligible later: stays stopped with its hold', async () => {
    const id = await makeClaim();
    await download(id);
    const holdId = await hold(id);
    const before = await claimOf(id);
    await waitUntil(id);
    const after = await claimOf(id);
    expect(after.lawFirmReleasedAt).toEqual(before.lawFirmReleasedAt);
    expect(after.lawFirmStoppedAt).toEqual(before.lawFirmStoppedAt);
    expect((await openHold(id)).id).toBe(holdId);
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await post(id, 1)).status).toBe(400);
    expect(await nextTasks(id)).toEqual([]);
    await approve(id);
    expect(await releaseByPerson(id, managerId)).toMatchObject({
      released: false,
    });
  });

  it('held before the download, then not eligible: gone from the portal', async () => {
    const id = await askBeforeDownload();
    await close(id);
    expect((await firm(id)).status).toBe(404);
    expect((await firm(id, '/package')).status).not.toBe(200);
    expect(await nextTasks(id)).toEqual([]);
    expect(await releaseByPerson(id, managerId)).toMatchObject({
      released: false,
    });
  });

  it('eligible later, then eligible: recorded, and nothing goes out by itself', async () => {
    const id = await askBeforeDownload();
    await waitUntil(id);
    await EligibilityDecisionsService.decide(
      id,
      { outcome: 'eligible', reason: 'x', nextAction: 'Check again' },
      manager()
    );
    await outOfThePortal(id);
    expect(await openHold(id)).not.toBeNull();
  });
});

describe('stopped for another reason after the download', () => {
  const manager = () => ({ id: managerId, role: 'manager' }) as never;
  const day = (n: number) =>
    new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const eligibleLater = async () => {
    const id = await makeClaim();
    await download(id);
    await EligibilityDecisionsService.decide(
      id,
      {
        outcome: 'eligible_later',
        reason: 'Two years are not over',
        earliestFilingDate: day(30),
      },
      manager()
    );
    await patch(id, { fileFrom: day(-1) });
    return id;
  };

  it('neither the approval nor the date sends it back without the answer', async () => {
    const id = await eligibleLater();
    expect(await approve(id)).toEqual({
      released: false,
      block: 'correction_hold',
    });
    await ClaimReviewService.runDaily();
    await expect(LawFirmService.releaseToFirm(id, managerId)).rejects.toThrow(
      /Resume submission/
    );
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await firm(id)).body.claim).toMatchObject({
      dataCheck: true,
      postingOpen: true,
    });

    const { open } = (await admin(id)).body.correctionHold;
    expect(open).toMatchObject({ cause: 'stopped', downloadedVersion: 1 });
    const resume = () => admin(id, '/resume', { holdId: open.id });
    expect((await resume()).body.error).toMatch(/whether the law firm posted/);
    await admin(id, '/answer', { holdId: open.id, ...notPosted });
    expect((await resume()).status).toBe(200);
    // The copy it has is not valid any more, until it has the new pack.
    expect((await firm(id)).body.claim).toMatchObject({
      onHold: false,
      dataCorrected: true,
      download: { allowed: true },
    });
    expect((await post(id, 1)).status).toBe(400);
    await download(id);
    expect((await firm(id)).body.claim.dataCorrected).toBe(false);
  });

  it('the firm records the posting itself: no second pack', async () => {
    const id = await eligibleLater();
    expect((await post(id, 1)).status).toBe(200);
    expect((await admin(id)).body.correctionHold).toMatchObject({
      posted: true,
      open: { firmAnswer: 'posted', postedVersion: 1 },
    });
    expect(await openTasks(id)).toContain(
      'Posted although stopped: decide how to go on'
    );
    expect(await openTasks(id)).not.toContain(
      'Ask the law firm whether it posted the pack'
    );
  });

  it('closed and opened again: the same', async () => {
    const id = await makeClaim();
    await download(id);
    await EligibilityDecisionsService.decide(
      id,
      { outcome: 'closed_ineligible', reason: 'x', confirmed: true },
      manager()
    );
    await EligibilityDecisionsService.reopen(
      id,
      { reason: 'New proof', nextAction: 'Check it' },
      manager()
    );
    expect(await approve(id)).toMatchObject({ released: false });
    expect((await firm(id, '/package')).status).toBe(400);
  });

  it('a stop from before the holds waits as well', async () => {
    const id = await eligibleLater();
    await db.delete(holdRows).where(eq(holdRows.claimId, id));
    expect(await approve(id)).toEqual({
      released: false,
      block: 'correction_hold',
    });
    // Staff set the hold, then record the answer.
    const holdId = await hold(id);
    await admin(id, '/answer', { holdId, ...notPosted });
    await approve(id);
    expect((await admin(id, '/resume', { holdId })).status).toBe(200);
  });
});

describe('to direct filing', () => {
  const toDirect = (id: string) =>
    ClaimsApplicationService.setHandlingRoute(id, managerId, {
      handlingRoute: 'direct',
      note: 'x',
    } as never);

  it('the firm has the pack: it sees the stop until it answered', async () => {
    const id = await makeClaim();
    await download(id);
    await expect(toDirect(id)).rejects.toThrow(/Record its answer/);
    expect((await firm(id)).body.claim).toMatchObject({ dataCheck: true });
    expect((await firm(id, '/package')).status).toBe(400);
    expect(await openTasks(id)).toContain(
      'Ask the law firm whether it posted the pack'
    );
    await expect(toDirect(id)).rejects.toThrow(/Record its answer/);

    const { open } = (await admin(id)).body.correctionHold;
    await admin(id, '/answer', { holdId: open.id, ...notPosted });
    await toDirect(id);
    expect((await claimOf(id)).handlingRoute).toBe('direct');
    expect((await admin(id)).body.correctionHold.history[0]).toMatchObject({
      endKind: 'route_changed',
      copiesSetAside: true,
    });
  });

  it('also when the pack was reset since', async () => {
    const id = await makeClaim();
    await download(id);
    await LawFirmService.resetSubmissionPack(id, managerId, 'x');
    await expect(toDirect(id)).rejects.toThrow(/Record its answer/);
    expect((await firm(id)).body.claim).toMatchObject({ dataCheck: true });
  });

  const askForCorrection = async (id: string) => {
    vi.spyOn(mail, 'sendClaimCorrectionRequestEmail').mockResolvedValue(true);
    await ClaimReviewService.requestCorrection(id, managerId, {
      message: 'Please send the passport again.',
    });
  };

  it.each(['asked from the client', 'set by staff'])(
    'held without a download (%s): changed, and out of the portal',
    async (how) => {
      const id = await makeClaim();
      if (how === 'set by staff') await hold(id);
      else await askForCorrection(id);
      await toDirect(id);
      expect(await claimOf(id)).toMatchObject({
        handlingRoute: 'direct',
        lawFirmId: null,
        lawFirmReleasedAt: null,
        lawFirmStoppedAt: null,
        submissionPackS3Key: null,
      });
      const { open, history } = (await admin(id)).body.correctionHold;
      expect(open).toBeNull();
      expect(history).toHaveLength(1);
      expect(history[0].endKind).toBe('route_changed');
      for (const r of [
        await firm(id),
        await firm(id, '/package'),
        await post(id),
        await saveAz(id, 'AZ-2'),
      ])
        expect(r.status).toBe(404);
      expect((await claimOf(id)).lawFirmSubmittedAt).toBeNull();
      expect(await rowsOf(id)).toEqual([]);
    }
  );

  it('held after the download: refused until the firm answered', async () => {
    const id = await makeClaim();
    await download(id);
    await askForCorrection(id);
    await expect(toDirect(id)).rejects.toThrow(/Record its answer/);
    // Also when the pack was downloaded before an earlier hold ended.
    const { open } = (await admin(id)).body.correctionHold;
    await admin(id, '/answer', { holdId: open.id, ...notPosted });
    await ClaimReviewService.closeCorrection(id, managerId);
    await approve(id);
    await admin(id, '/resume', { holdId: open.id });
    await hold(id);
    await expect(toDirect(id)).rejects.toThrow(/Record its answer/);
    expect(await claimOf(id)).toMatchObject({
      handlingRoute: 'law_firm',
      lawFirmStoppedAt: expect.any(Date),
    });
  });

  it('held without a download, but with a posting date: refused', async () => {
    const id = await makeClaim();
    await hold(id);
    await db
      .update(claimCase)
      .set({ submissionDate: '2026-09-10' })
      .where(eq(claimCase.id, id));
    await expect(toDirect(id)).rejects.toThrow(/end that hold first/);
  });

  it('no download: changed at once', async () => {
    const id = await makeClaim();
    await toDirect(id);
    expect((await claimOf(id)).handlingRoute).toBe('direct');
  });
});

describe('closed after the download', () => {
  const close = (id: string) =>
    ClaimsApplicationService.updateClaimStatus(id, 'rejected', managerId, 'x');

  it('pack reset before: the firm sees the stop notice', async () => {
    const id = await makeClaim();
    await download(id);
    await LawFirmService.resetSubmissionPack(id, managerId, 'x');
    await close(id);
    expect((await firm(id)).body.claim.blocked).not.toBeNull();
    expect(firmMails().at(-1)![0].subject).toMatch(/firm has the pack/);
    expect((await post(id, 1)).status).toBe(200);
  });

  it('resumed before: the same', async () => {
    const id = await makeClaim();
    await download(id);
    const holdId = await hold(id);
    await admin(id, '/answer', { holdId, ...notPosted });
    await approve(id);
    expect((await admin(id, '/resume', { holdId })).status).toBe(200);
    await close(id);
    expect((await firm(id)).body.claim.blocked).not.toBeNull();
  });

  it('held: the firm still records that it posted, staff get a task', async () => {
    const id = await makeClaim();
    await download(id);
    await hold(id);
    await close(id);
    expect((await firm(id)).body.claim.postingOpen).toBe(true);
    const r = await post(id, 1);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await rowsOf(id))[0].postedRecordedAt).not.toBeNull();
    expect(await openTasks(id)).toContain(
      'Posted before the correction: decide how to correct it'
    );
    expect((await admin(id)).body.correctionHold.open).toMatchObject({
      firmAnswer: 'posted',
      postedVersion: 1,
    });
  });
});

describe('held before the firm downloaded it, with a posting date', () => {
  const state = async (id: string) => (await admin(id)).body.correctionHold;
  const ready = async (posted: boolean) => {
    const id = await makeClaim();
    const holdId = await hold(id);
    if (posted)
      await ClientUpdatesService.recordSubmission(
        id,
        { date: '2026-09-10' },
        { id: managerId, email: 'manager@example.com' }
      );
    await approve(id);
    return { id, holdId };
  };

  it('"not posted" can be recorded, and the case goes on', async () => {
    const { id, holdId } = await ready(true);
    expect(await state(id)).toMatchObject({
      resumeBlock: expect.stringMatching(/If the date is wrong/),
      allowed: { answer: true, resume: false },
    });
    expect((await admin(id, '/resume', { holdId })).status).toBe(409);
    // "Posted" is refused: the firm had nothing to post.
    const yes = { answer: 'posted', note: 'By phone', holdId };
    expect((await admin(id, '/answer', yes)).status).toBe(409);
    expect(
      (await admin(id, '/answer', { ...notPosted, holdId }, callerToken)).status
    ).toBe(403);

    const said = await admin(id, '/answer', { ...notPosted, holdId });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
    expect(said.body.correctionHold).toMatchObject({
      open: { firmAnswer: 'not_posted', copiesSetAside: false },
      resumeBlock: null,
      allowed: { answer: false, resume: true },
    });
    const resumed = await admin(id, '/resume', { holdId });
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    await download(id);
  });

  it('without a date there is still nothing to answer', async () => {
    const { id, holdId } = await ready(false);
    expect((await state(id)).allowed).toMatchObject({
      answer: false,
      resume: true,
    });
    expect((await admin(id, '/answer', { ...notPosted, holdId })).status).toBe(
      409
    );
  });
});
