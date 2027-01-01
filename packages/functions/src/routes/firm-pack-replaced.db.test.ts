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
import { execFileSync } from 'child_process';
import { resolve } from 'path';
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
  contractWithdrawals,
} from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { clientTaskDocuments } from '../drizzle/schema/client-updates';
import { correctionHolds as holdRows } from '../drizzle/schema/correction-holds';
import { submissionPackVersions } from '../drizzle/schema/submission-packs';
import { paperOriginals } from '../drizzle/schema/paper-originals';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimHoldService } from '../services/claim-holds';
import { ClaimReviewService } from '../services/claim-review';
import { ClaimsApplicationService } from '../services/claims-application';
import { claimCase } from '../services/client-updates/case-columns';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { CorrectionHoldsService } from '../services/correction-holds';
import { StaffRequests } from '../services/client-requests/staff';
import { LawFirmService } from '../services/law-firm';
import { recordManualApplication } from '../services/manual-application';
import { decideOriginals, resetStalePacks } from '../services/paper-originals';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { PackVersionsService } from '../services/pack-versions';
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

/** Turkish client: staff decided that the V0901 is the right form. */
const V0901 = {
  claim: { nationality: 'TR', currentCountry: 'TR' },
  before: (id: string) =>
    recordManualApplication(id, managerId, {
      outcome: 'ordinary_form',
      reason: 'Checked',
    }),
};
/** Staff decide whether the office needs originals; crossed-out pages. */
const ORIGINALS = {
  claim: { nationality: 'AU', currentCountry: 'IN', vsnr: '65120390S512' },
  before: async (id: string) => {
    await db
      .insert(paperOriginals)
      .values({ claimId: id, needed: true, source: 'staff', reason: 'x' });
  },
};
const notNeeded = (id: string) =>
  db
    .update(paperOriginals)
    .set({ needed: false })
    .where(eq(paperOriginals.claimId, id));

/** Every way in which something else than the firm discards its pack. */
const WAYS: [
  string,
  (id: string) => Promise<unknown>,
  {
    claim: Partial<typeof claimsTable.$inferInsert>;
    before: (id: string) => Promise<unknown>;
  }?,
][] = [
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
  [
    'a manager takes back "the V0901 is right"',
    (id) =>
      recordManualApplication(id, managerId, {
        outcome: 'taken_back',
        reason: 'A mistake',
      }),
    V0901,
  ],
  [
    'staff decide on the paper originals',
    (id) => decideOriginals(id, managerId, { needed: false, reason: 'Asked' }),
    ORIGINALS,
  ],
  [
    'the daily run finds the wrong kind of pages',
    async (id) => {
      await notNeeded(id);
      await resetStalePacks();
    },
    ORIGINALS,
  ],
  [
    'the firm downloads again a pack with the wrong kind of pages',
    async (id) => {
      await notNeeded(id);
      await firm(id, '/package');
    },
    ORIGINALS,
  ],
  [
    'staff enter another Aktenzeichen',
    (id) =>
      ClaimsApplicationService.setHandlingRoute(id, managerId, {
        handlingRoute: 'law_firm',
        lawFirmRef: 'AZ-2',
      }),
  ],
  [
    'staff take the case back',
    (id) => LawFirmService.withdrawRelease(id, managerId, 'correction asked'),
  ],
];

/** Who may take a pack away, and how often in each file. */
const PLACES: Record<string, number> = {
  // The one place, and what it uses.
  'services/pack-discard.ts discardPack(': 1,
  'services/pack-discard.ts holdForNewPack(': 1,
  'services/pack-discard.ts ...PACK_RESET_FIELDS': 1,
  'services/pack-discard.ts submissionPackS3Key: null': 1,
  'services/pack-discard.ts .supersede(': 1,
  // Through it; each of these is in WAYS above.
  'services/claim-review.ts discardPack(': 1,
  'services/claim-review.ts resetSubmissionPack(': 1,
  'services/client-requests/staff.ts discardPack(': 2,
  'services/manual-application/index.ts discardPack(': 1,
  'services/paper-originals/index.ts resetSubmissionPack(': 2,
  // Its definition, and a pack with the wrong kind of pages.
  'services/law-firm.ts resetSubmissionPack(': 2,
  'services/law-firm.ts discardPack(': 1,
  // Taken back by staff: held first in withdrawRelease. An ended claim
  // (second call) is withdrawn only without a download.
  'services/claim-review.ts .withdrawRelease(': 1,
  'services/law-firm.ts .withdrawRelease(': 1,
  'services/law-firm.ts holdForNewPack(': 1,
  'services/law-firm.ts ...PACK_RESET_FIELDS': 1,
  // Another Aktenzeichen by staff: held first. Another route: refused while
  // the firm has a copy (stopForRouteChange, guardRouteChange).
  'services/claims-application.ts holdForNewPack(': 1,
  'services/claims-application.ts submissionPackS3Key: null': 2,
  'services/claims-application.ts .supersede(': 1,
  // The stop itself: the hold and the eligibility decision.
  'services/firm-stop.ts holdBackFromFirm(': 1,
  'services/firm-stop.ts submissionPackS3Key: null': 1,
  'services/firm-stop.ts .supersede(': 1,
  'services/correction-holds.ts holdBackFromFirm(': 2,
  'services/correction-holds.ts holdForNewPack(': 1,
  'services/eligibility-decisions.ts holdBackFromFirm(': 2,
  // No hold: the firm changes its own Aktenzeichen, so it knows.
  'services/law-firm.ts submissionPackS3Key: null': 1,
  // That change, withdrawRelease, and two that only close version rows: a
  // pack just built, and the others once one is posted.
  'services/law-firm.ts .supersede(': 4,
  'services/pack-versions.ts .supersede(': 1,
  // A copy in memory for a check, nothing is written.
  'services/manual-application/index.ts submissionPackS3Key: null': 1,
  // The direct route has no firm.
  'routes/direct-submission-admin.ts .withdrawRelease(': 1,
};

describe('the pack is replaced', () => {
  it.each(WAYS)('%s: downloaded before, so held', async (_, change, way) => {
    const id = await makeClaim(way?.claim);
    await way?.before(id);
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

  it.each(WAYS)('%s: never downloaded, so no hold', async (_, change, way) => {
    const id = await makeClaim(way?.claim);
    await way?.before(id);
    await change(id);
    expect(await holdsOf(id)).toEqual([]);
    const now = await claimOf(id);
    expect(now).toMatchObject({
      reviewStatus: 'approved',
      lawFirmStoppedAt: null,
    });
    if (now.lawFirmReleasedAt)
      expect(await seen(id)).toMatchObject({
        onHold: false,
        dataCorrected: false,
      });
  });

  // A new place that takes a pack away fails here. It goes through
  // discardPack, or it is added with the reason why it needs no hold.
  it('every place in the code that takes a pack away is known', () => {
    const src = resolve(__dirname, '..');
    const places = execFileSync(
      'grep',
      [
        '-rnoE',
        'resetSubmissionPack\\(|discardPack\\(|holdForNewPack\\(|\\.withdrawRelease\\(|holdBackFromFirm\\(|submissionPackS3Key: null|submission_pack_s3_key *=|\\.supersede\\(|\\.\\.\\.PACK_RESET_FIELDS',
        '.',
        '--include=*.ts',
        '--exclude=*.test.ts',
      ],
      { cwd: src, encoding: 'utf8' }
    )
      .trim()
      .split('\n')
      .map((l) => l.replace(/^\.\//, '').replace(/:\d+:/, ' '));
    const count: Record<string, number> = {};
    for (const p of places) count[p] = (count[p] ?? 0) + 1;
    expect(count).toEqual(PLACES);
  });

  it('a pack the firm got before the Aktenzeichen changed counts too', async () => {
    const id = await makeClaim(V0901.claim);
    await V0901.before(id);
    await download(id);
    await LawFirmService.setFirmReference(firmId, id, managerId, 'AZ-3');
    // The firm changed it itself: it knows, nothing is held.
    expect(await holdsOf(id)).toEqual([]);
    await recordManualApplication(id, managerId, {
      outcome: 'taken_back',
      reason: 'A mistake',
    });
    expect(await holdsOf(id)).toHaveLength(1);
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

  it('discarded before this rule: the notice until the next download', async () => {
    const id = await makeClaim();
    await download(id);
    await db.transaction((tx: any) =>
      PackVersionsService.supersede(tx, id, {
        reason: 'pack_reset',
        actorId: null,
      })
    );
    await patch(id, { submissionPackS3Key: null, lawFirmDownloadedAt: null });
    expect((await seen(id)).dataCorrected).toBe(true);
    await download(id);
    expect((await seen(id)).dataCorrected).toBe(false);
  });
});

describe('a pack that stays on file', () => {
  const versions = (id: string) =>
    db
      .select()
      .from(submissionPackVersions)
      .where(eq(submissionPackVersions.claimId, id));
  const discard = (id: string) =>
    ClaimReviewService.resetPack(id, managerId, 'new scan');
  const unchanged = async (id: string, change: () => Promise<unknown>) => {
    const before = await claimOf(id);
    vi.mocked(mail.sendOpsLawFirmActivityEmail).mockClear();
    await change();
    const after = await claimOf(id);
    expect(after.submissionPackS3Key).toBeTruthy();
    for (const key of [
      'submissionPackS3Key',
      'submissionPackManifest',
      'lawFirmDownloadedAt',
      'lawFirmCaseState',
      'reviewStatus',
    ] as const)
      expect(after[key], key).toEqual(before[key]);
    expect(await versions(id)).toMatchObject([{ supersededAt: null }]);
    expect(await holdsOf(id)).toEqual([]);
    expect(mail.sendOpsLawFirmActivityEmail).not.toHaveBeenCalled();
  };

  const withdraw = async (id: string, onHold = true) => {
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: clientId,
      policyVersion: 'test',
      declarationText: 'test',
    });
    if (onHold) await patch(id, { submissionHold: 'withdrawal_received' });
  };

  it('rejected after the download: kept, and the posting can be recorded', async () => {
    const id = await makeClaim();
    await download(id);
    await patch(id, { status: 'rejected' });
    await unchanged(id, async () => {
      expect(await replacePassport(id)).toMatchObject({
        packReset: false,
        held: false,
        kept: 'ended',
      });
      await expect(discard(id)).rejects.toThrow(
        /^Invalid change: the case has ended and the law firm has the pack/
      );
    });
    expect((await post(id, todayBerlin())).status).toBe(200);
    expect((await claimOf(id)).lawFirmSubmittedAt).toBeTruthy();
  });

  it.each([false, true])(
    'withdrawn after the download (on hold: %s): held, and the posting can be recorded',
    async (onHold) => {
      const id = await makeClaim();
      await download(id);
      await withdraw(id, onHold);
      const changed = await replacePassport(id);
      expect(changed).toMatchObject({ packReset: true, held: true });
      expect(changed.kept).toBeUndefined();
      expect(await holdsOf(id)).toHaveLength(1);
      expect((await firm(id, '/package')).status).toBe(400);
      expect((await post(id, todayBerlin())).status).toBe(200);
      expect((await claimOf(id)).lawFirmSubmittedAt).toBeTruthy();
      expect((await versions(id))[0].postedRecordedAt).toBeTruthy();
    }
  );

  it('a withdrawal that is not effective: the old pack is not posted', async () => {
    const id = await makeClaim();
    await download(id);
    await withdraw(id);
    await replacePassport(id);
    await ContractWithdrawalService.markNotEffective(
      id,
      { id: managerId },
      'Sent by mistake'
    );
    await ClaimHoldService.clearHold(id, {
      triggeredBy: 'admin',
      userId: managerId,
    });
    expect((await claimOf(id)).submissionHold).toBeNull();
    expect((await firm(id, '/package')).status).toBe(400);
    expect((await post(id, todayBerlin())).status).toBe(400);
    expect(await claimOf(id)).toMatchObject({
      lawFirmSubmittedAt: null,
      reviewStatus: 'pending',
    });
    expect(await holdsOf(id)).toMatchObject([{ endedAt: null }]);
  });

  it('bAV, withdrawn after the download: kept, and staff are told', async () => {
    const id = await makeClaim({
      caseType: 'bav_cashout',
      submissionPackS3Key: 'test/bav.pdf',
      lawFirmDownloadedAt: RELEASED,
    });
    await withdraw(id);
    expect(await replacePassport(id)).toMatchObject({
      packReset: false,
      held: false,
      kept: 'ended',
    });
    expect((await claimOf(id)).submissionPackS3Key).toBe('test/bav.pdf');
    expect(await holdsOf(id)).toEqual([]);
  });

  it('ended, but the firm never had it: discarded as before', async () => {
    const id = await makeClaim();
    await download(id);
    await db
      .update(submissionPackVersions)
      .set({ firstDownloadedAt: null })
      .where(eq(submissionPackVersions.claimId, id));
    await patch(id, { status: 'rejected', lawFirmDownloadedAt: null });
    expect(await discard(id)).toEqual({ reset: true, held: false });
    expect((await claimOf(id)).submissionPackS3Key).toBeNull();
  });

  const postedByStaff = (id: string) =>
    db
      .update(claimCase)
      .set({ submissionDate: '2026-12-05' })
      .where(eq(claimCase.id, id));

  it('staff recorded the posting: kept, "Discard pack" is refused', async () => {
    const id = await makeClaim();
    await download(id);
    await postedByStaff(id);
    await unchanged(id, async () => {
      await expect(discard(id)).rejects.toThrow(
        /^Invalid change: the application was already posted/
      );
      expect(await replacePassport(id)).toMatchObject({
        packReset: false,
        held: false,
        kept: 'posted',
      });
      const r = await answered(id, 'received');
      expect(
        await StaffRequests.accept(r.id, { makeCurrent: true }, actor())
      ).toEqual({ kept: 'posted' });
      expect(
        await StaffRequests.removeFile(
          r.id,
          r.files[0],
          { reason: 'Wrong person' },
          actor()
        )
      ).toEqual({ kept: 'posted' });
    });
    await download(id);
  });

  it('a decision on the originals leaves a posted pack usable', async () => {
    const id = await makeClaim(ORIGINALS.claim);
    await ORIGINALS.before(id);
    await download(id);
    await postedByStaff(id);
    await unchanged(id, () =>
      decideOriginals(id, managerId, { needed: false, reason: 'Asked' })
    );
    const key = (await claimOf(id)).submissionPackS3Key;
    await download(id);
    expect((await claimOf(id)).submissionPackS3Key).toBe(key);
    expect((await post(id, '2026-12-05')).status).toBe(200);
  });
});

describe('a file is replaced while the pack is built', () => {
  const usesNewFile = () =>
    vi
      .mocked(s3.downloadFile)
      .mock.calls.some(([key]) => String(key).includes('/replaced/'));
  /** Runs once, between the build and the moment its pack is stored. */
  const whileBuilding = (run: (id: string) => Promise<unknown>) => {
    const real = LawFirmService.buildPack.bind(LawFirmService);
    return vi
      .spyOn(LawFirmService, 'buildPack')
      .mockImplementationOnce(async (...args) => {
        const built = await real(...args);
        await run(args[0].id);
        return built;
      });
  };

  it('the pack is built again with the new file', async () => {
    const id = await makeClaim();
    const build = whileBuilding(replacePassport);
    await download(id);
    expect(build).toHaveBeenCalledTimes(2);
    expect(usesNewFile()).toBe(true);
    // The firm never got the old one: nothing to ask it.
    expect(await holdsOf(id)).toEqual([]);
    expect((await claimOf(id)).lawFirmDownloadedAt).toBeTruthy();
  });

  it('replaced again during the second build: no pack, until it is quiet', async () => {
    const id = await makeClaim();
    whileBuilding(replacePassport);
    whileBuilding(replacePassport);
    const r = await firm(id, '/package');
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/changed at the same moment/);
    expect(await claimOf(id)).toMatchObject({
      submissionPackS3Key: null,
      lawFirmDownloadedAt: null,
    });
    await download(id);
  });

  it('replaced before the pack is handed out: refused, not "downloaded"', async () => {
    const id = await makeClaim();
    vi.mocked(s3.getPresignedUrl).mockImplementationOnce(async () => {
      await replacePassport(id);
      return 'https://example.com/old';
    });
    expect((await firm(id, '/package')).status).toBe(400);
    expect(await claimOf(id)).toMatchObject({
      lawFirmDownloadedAt: null,
      lawFirmCaseState: 'new',
    });
    // The firm got nothing, so another change has nothing to hold.
    expect(await replacePassport(id)).toMatchObject({ held: false });
    await download(id);
  });

  it('both at once: the new file in the pack, or a hold', async () => {
    for (const wait of [0, 5, 15, 30, 60, 120, 250, 400]) {
      vi.mocked(s3.downloadFile).mockClear();
      const id = await makeClaim();
      const [answer] = await Promise.all([
        firm(id, '/package'),
        new Promise((done) => setTimeout(done, wait)).then(() =>
          replacePassport(id)
        ),
      ]);
      const held = (await holdsOf(id)).length === 1;
      const got = !!(await claimOf(id)).lawFirmDownloadedAt;
      const state = `after ${wait} ms: ${JSON.stringify({ held, got, status: answer.status, fresh: usesNewFile() })}`;
      // Handed out without a hold: only with the new file.
      if (!held && answer.status === 200)
        expect(usesNewFile(), state).toBe(true);
      if (!held && got) expect(answer.status, state).toBe(200);
    }
  }, 60_000);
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

  /** Held for a new passport, answered, approved and given back. */
  async function secondVersion() {
    const id = await makeClaim();
    await download(id);
    await replacePassport(id);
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
    await download(id);
    return id;
  }
  const early = async (id: string) =>
    (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter((t) => t.dedupeKey?.startsWith('posting_before_release:'));
  const day = RELEASED.toISOString().slice(0, 10);

  it('version 2: not before it was released; staff can correct it', async () => {
    const id = await secondVersion();
    const today = todayBerlin();
    for (const date of [day, addDaysIso(today, -1)])
      expect((await post(id, date)).status, date).toBe(400);
    expect((await post(id, today)).status).toBe(200);
    await LawFirmService.correctPostingDate(
      id,
      { id: managerId, email: `${tag}-manager@example.com` },
      { date: day, reason: 'Receipt of the post office' }
    );
    expect(
      (await claimOf(id)).lawFirmSubmittedAt!.toISOString().slice(0, 10)
    ).toBe(day);
  });

  it('refused: one task for the case and the date, also once it is done', async () => {
    const id = await makeClaim();
    await download(id);
    expect(await early(id)).toEqual([]);
    await Promise.all([post(id, '2026-11-30'), post(id, '2026-11-30')]);
    const [task, ...more] = await early(id);
    expect(more).toEqual([]);
    expect(task).toMatchObject({
      status: 'open',
      title:
        'Posting date 2026-11-30 is before the release: check with the firm',
    });
    expect(task.detail).toContain('“Correct posting date”');
    await db
      .update(staffTasks)
      .set({ status: 'done' })
      .where(eq(staffTasks.id, task.id));
    await post(id, '2026-11-30');
    expect(await early(id)).toMatchObject([{ status: 'done' }]);
    await post(id, '2026-11-29');
    expect(await early(id)).toHaveLength(2);
    // A date in the future is a typing error, nothing to ask.
    await post(id, addDaysIso(todayBerlin(), 3));
    expect(await early(id)).toHaveLength(2);
  });

  it('the firm corrects its Aktenzeichen after the posting: true date', async () => {
    const id = await makeClaim();
    await download(id);
    const posted = addDaysIso(todayBerlin(), -3);
    await LawFirmService.setFirmReference(firmId, id, managerId, 'AZ-3');
    await download(id);
    expect((await post(id, addDaysIso(day, -1))).status).toBe(400);
    expect((await post(id, posted)).status).toBe(200);
  });

  it('more than the Aktenzeichen changed: refused, with a task', async () => {
    const id = await makeClaim();
    await download(id);
    await LawFirmService.setFirmReference(firmId, id, managerId, 'AZ-3');
    await patch(id, { currentAddressLine1: '2 Example Road' });
    await download(id);
    const before = addDaysIso(todayBerlin(), -3);
    expect((await post(id, before)).status).toBe(400);
    expect(await early(id)).toMatchObject([{ status: 'open' }]);
    expect((await post(id, todayBerlin())).status).toBe(200);
  });

  it('a version replaced before that still counts', async () => {
    const id = await secondVersion();
    await LawFirmService.setFirmReference(firmId, id, managerId, 'AZ-3');
    await download(id);
    expect((await post(id, addDaysIso(todayBerlin(), -1))).status).toBe(400);
    expect((await post(id, todayBerlin())).status).toBe(200);
  });

  it('a typing error: its task closes with the right date', async () => {
    const [id, other] = [await makeClaim(), await makeClaim()];
    for (const c of [id, other]) {
      await download(c);
      await post(c, '2025-12-20');
    }
    expect((await post(id, '2026-12-20')).status).toBe(200);
    expect(await early(id)).toMatchObject([
      {
        status: 'done',
        closedBy: null,
        closeReason: 'The firm recorded 2026-12-20 as the posting date',
      },
    ]);
    // Another case is not touched.
    expect(await early(other)).toMatchObject([{ status: 'open' }]);
    // The day of the release may stand in for the earlier date.
    expect((await post(other, day)).status).toBe(200);
    expect(await early(other)).toMatchObject([{ status: 'open' }]);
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
