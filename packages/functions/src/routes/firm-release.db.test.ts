/**
 * The ATLAES check of a GPR claim and its release to the law firm against
 * PostgreSQL (launch handover v1.2 ch. 03, 06 and 13): the server keeps the
 * checklist, nothing but a person releases a case, and an old A1002 stops
 * the release. No mail leaves the test.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Hono } from 'hono';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import * as mail from '../services/email';
import { AuthService } from '../utils/auth';
import { recheckA1002 } from '../services/a1002-watch';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { applications } from '../drizzle/schema/gpr';
import { claimWorkflowStates } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { identityWindows } from '../drizzle/schema/identity-windows';
import { reviewChecks } from '../drizzle/schema/review-checks';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { A1002_DECISIONS } from '../services/claim-check-rules';
import { ClaimHoldService } from '../services/claim-holds';
import { ClaimReviewService } from '../services/claim-review';
import { ClientUpdatesService } from '../services/client-updates';
import {
  CORRECTION_WITH_CLIENT,
  IDENTITY_CHANGE_UNCHECKED,
  reviewChecklistFor,
} from '../services/claim-review-rules';
import { ClaimsApplicationService } from '../services/claims-application';
import {
  addCalendarMonths,
  todayIso,
} from '../services/client-updates/schedule';
import { releaseByPerson } from '../services/firm-release';
import { earlierVersions } from '../services/claim-document-versions';
import { DEFAULT_LAW_FIRM_ID, LawFirmService } from '../services/law-firm';
import { addDaysIso } from '../services/payout-flow/deadlines';
import {
  addClaimFile,
  allTicks,
  checkApproveRelease,
  checksFor,
  dateA1002,
  passChecks,
} from '../test/review-checks';
import admin from './admin';
import review from './claim-review-admin';

const tag = `fr${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/admin/review', review);
app.route('/api/admin', admin);

type StaffName = 'manager' | 'case_manager' | 'caller';
const tokens = {} as Record<StaffName, string>;
const ids = {} as Record<StaffName | 'client', string>;
const claimIds: string[] = [];
let correctionMail: ReturnType<typeof vi.spyOn>;

const today = todayIso();
const at = (iso: string) => new Date(`${iso}T10:00:00Z`);

async function makeClaim(
  extra: Partial<typeof claimsTable.$inferInsert> = {},
  a1002At = new Date(),
  /** The certification date staff recorded; null = nobody did. */
  certifiedOn: string | null = today
): Promise<string> {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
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
      vsnr: '65120390S512',
      sex: 'female',
      germanContributionMonths: 38,
      handlingRoute: 'law_firm',
      lawFirmId: DEFAULT_LAW_FIRM_ID,
      reviewStatus: 'pending',
      reviewStatusAt: new Date(),
      submittedAt: new Date(),
      ...extra,
    })
    .returning();
  claimIds.push(claim.id);
  await addClaimFile(claim.id, 'passport', a1002At);
  await addClaimFile(claim.id, 'certified_id_form', a1002At);
  if (certifiedOn) await dateA1002(claim.id, at(certifiedOn));
  return claim.id;
}

const row = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const audits = (id: string, action: string) =>
  db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, action)));
const steps = async (id: string, action: string) =>
  (
    await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, id))
  ).filter(
    (s) => (s.metadata as { action?: string } | null)?.action === action
  );
const releaseTasks = (id: string) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(eq(staffTasks.claimId, id), eq(staffTasks.type, 'firm_release'))
    );
const corrections = (id: string) =>
  db.select().from(clientRequests).where(eq(clientRequests.claimId, id));

async function call(
  who: StaffName,
  method: string,
  path: string,
  body?: object
) {
  const res = await app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const check = (id: string, item: string, answer: string | null, more = {}) =>
  checksFor(id).then((c) =>
    call('case_manager', 'PUT', `/review/claims/${id}/checks`, {
      item,
      answer,
      seen: c.states.find((s) => s.key === item)?.version ?? '',
      ...more,
    })
  );
const approve = (id: string, body: object = {}) =>
  call('case_manager', 'POST', `/review/claims/${id}/approve`, body);
const release = (
  id: string,
  who: StaffName = 'case_manager',
  body?: { askClient: boolean }
) => call(who, 'POST', `/claims/${id}/law-firm/release`, body);
const askClient = (id: string, who: StaffName = 'case_manager') =>
  release(id, who, { askClient: true });
const setDate = async (id: string, certifiedOn: string | null) =>
  call('case_manager', 'PUT', `/review/claims/${id}/a1002-date`, {
    certifiedOn,
    seen: (await checksFor(id)).a1002.version,
  });

beforeAll(async () => {
  for (const name of ['client', 'manager', 'case_manager', 'caller'] as const) {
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
    if (name === 'client') continue;
    await db.insert(staffRoles).values({ userId: u.id, role: name });
    tokens[name] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken;
  }
});

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  correctionMail = vi
    .spyOn(mail, 'sendClaimCorrectionRequestEmail')
    .mockResolvedValue(true) as never;
});

afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(opsSettings).where(eq(opsSettings.key, 'a1002_validity'));
  await db.delete(staffTasks).where(inArray(staffTasks.claimId, claimIds));
  await db
    .delete(claimDocuments)
    .where(inArray(claimDocuments.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(applications).where(eq(applications.userId, ids.client));
  await db.delete(documents).where(eq(documents.userId, ids.client));
  await db
    .delete(auditLogs)
    .where(inArray(auditLogs.userId, Object.values(ids)));
  await db.delete(users).where(inArray(users.id, Object.values(ids)));
});

// ------------------------------------------- a change the client reported

describe('an unchecked change the client reported', () => {
  const report = (claimId: string, exec: any = db) =>
    exec.insert(identityWindows).values({
      claimId,
      waited: true,
      answeredAt: new Date(),
      changes: { residence: true, citizenship: false, work: false, note: null },
    });
  const settle = (claimId: string) =>
    db
      .update(identityWindows)
      .set({ checkedAt: new Date() })
      .where(eq(identityWindows.claimId, claimId));

  it('stops the approval until staff checked it', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    await report(id);
    expect((await ClaimReviewService.getState(id)).release.block).toBe(
      'identity_change_unchecked'
    );
    const refused = await approve(id);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe(
      `Invalid review: ${IDENTITY_CHANGE_UNCHECKED}`
    );
    expect((await row(id)).reviewStatus).toBe('pending');
    await settle(id);
    expect((await approve(id)).status).toBe(200);
  });

  it('stops an approval that waited while the change was saved', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    let waiting!: ReturnType<typeof approve>;
    await db.transaction(async (tx: any) => {
      await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, id))
        .for('update');
      waiting = approve(id);
      await new Promise((r) => setTimeout(r, 300));
      await report(id, tx);
    });
    expect((await waiting).body.error).toMatch(/reported a change/);
    expect((await row(id)).reviewStatus).toBe('pending');
  });

  it('stops the release to the law firm until staff checked it', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    await approve(id);
    await report(id);
    const refused = await release(id);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      released: false,
      block: 'identity_change_unchecked',
      error: `Invalid release: ${IDENTITY_CHANGE_UNCHECKED}`,
    });
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
    await settle(id);
    expect((await release(id)).body.released).toBe(true);
  });
});

// ------------------------------------------- a correction with the client

describe('a correction is still with the client', () => {
  const ask = (id: string, documentRole: string) =>
    call('case_manager', 'POST', `/review/claims/${id}/request-correction`, {
      message: 'Please send it again.',
      documentRole,
    });

  it('refuses the approval; closing the request on purpose allows it', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    expect((await ask(id, 'passport')).status).toBe(200);
    const refused = await approve(id);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe(
      `Invalid review: ${CORRECTION_WITH_CLIENT}`
    );
    expect((await row(id)).reviewStatus).toBe('changes_requested');
    expect((await corrections(id)).map((c) => c.state)).toEqual(['open']);

    await call('case_manager', 'POST', `/review/claims/${id}/close-correction`);
    expect((await approve(id)).status).toBe(200);
    expect((await corrections(id)).map((c) => c.state)).toEqual(['closed']);
  });

  it('an answer that came back is accepted with the approval, one of two is not enough', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    await ask(id, 'passport');
    await ask(id, 'certified_id_form');
    const answer = (documentRole: string) =>
      db
        .update(clientRequests)
        .set({ state: 'received', receivedAt: new Date() })
        .where(
          and(
            eq(clientRequests.claimId, id),
            eq(clientRequests.documentRole, documentRole)
          )
        );
    await answer('passport');
    expect((await approve(id)).body.error).toMatch(/still with the client/);
    await answer('certified_id_form');
    expect((await approve(id)).status).toBe(200);
    expect((await corrections(id)).map((c) => c.state)).toEqual([
      'accepted',
      'accepted',
    ]);
  });

  it('a claim of another service is approved as before', async () => {
    const id = await makeClaim({ caseType: 'bav_cashout' });
    await ask(id, 'passport');
    const checklist = allTicks(
      reviewChecklistFor('bav_cashout').map((i) => i.key)
    );
    expect((await approve(id, { checklist })).status).toBe(200);
    expect((await corrections(id)).map((c) => c.state)).toEqual(['closed']);
  });
});

// ------------------------------------------------------------ the checklist

describe('approval (task 50)', () => {
  it('is refused while a point is open, whatever the call says', async () => {
    const id = await makeClaim();
    const { states } = await checksFor(id);
    const all = {
      checklist: allTicks([...states.map((s) => s.key), 'a1002', 'passport']),
    };
    const refused = await approve(id, all);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(
      /not checked yet.*Official stamp or seal/
    );
    expect((await row(id)).reviewStatus).toBe('pending');

    // Everything but one of the five decisions.
    await passChecks(id, ids.case_manager);
    await check(id, 'a1002_official_signature', null);
    expect((await approve(id, all)).body.error).toBe(
      'Invalid review: not checked yet: A1002: Official signature'
    );
    await check(id, 'a1002_official_signature', 'ok');
    expect((await approve(id)).status).toBe(200);
    expect((await row(id)).reviewStatus).toBe('approved');
  });

  it.each(A1002_DECISIONS.map((d) => d.key))(
    'records %s on its own; not in order stops the approval and nothing else',
    async (key) => {
      const id = await makeClaim();
      await passChecks(id, ids.case_manager);
      const saved = await check(id, key, 'not_ok', { note: 'Seal cut off' });
      expect(saved.status).toBe(200);
      const list = saved.body.review.checks;
      expect(list.find((c: any) => c.key === key)).toMatchObject({
        answer: 'not_ok',
        note: 'Seal cut off',
        answeredBy: `${tag}-case_manager@example.com`,
      });
      expect(list.filter((c: any) => c.answer !== 'ok')).toHaveLength(1);
      expect((await approve(id)).body.error).toMatch(/not in order: A1002/);
      expect((await row(id)).reviewStatus).toBe('pending');
      expect(await corrections(id)).toEqual([]);
      expect(correctionMail).not.toHaveBeenCalled();
    }
  );

  it('asks which page is affected when a signature does not match', async () => {
    const id = await makeClaim();
    expect((await check(id, 'signatures', 'not_ok')).status).toBe(400);
    expect(
      (await check(id, 'signatures', 'not_ok', { note: 'Page 2' })).status
    ).toBe(200);
  });

  it('repeats the A1002 decisions for a corrected version', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    const old = (await checksFor(id)).a1002.version;
    await ClaimReviewService.replaceDocument(
      id,
      ids.case_manager,
      new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' }),
      'certified_id_form'
    );
    const { states } = await checksFor(id);
    const open = states.filter((s) => s.answer === null).map((s) => s.key);
    expect(open).toEqual([
      'signatures',
      'a1002_identity',
      ...A1002_DECISIONS.map((d) => d.key),
    ]);
    // An answer meant for the file seen before.
    const late = await call('manager', 'PUT', `/review/claims/${id}/checks`, {
      item: 'a1002_date',
      answer: 'ok',
      seen: old,
    });
    expect(late.status).toBe(400);
    expect(late.body.error).toMatch(/replaced in the meantime/);
    expect((await approve(id)).status).toBe(400);
  });

  it('an approved claim goes back to the check when a file changes', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    await approve(id);
    await ClaimReviewService.replaceDocument(
      id,
      ids.case_manager,
      new File(['%PDF-1.4'], 'p.pdf', { type: 'application/pdf' }),
      'passport'
    );
    expect(await row(id)).toMatchObject({
      reviewStatus: 'pending',
      reviewApprovedBy: null,
    });
    expect((await release(id)).body).toMatchObject({
      released: false,
      block: 'review_pending',
    });
  });

  it('a file changed behind the check is caught at the release', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    await approve(id);
    await addClaimFile(id, 'abmeldung');
    expect((await release(id)).body).toMatchObject({
      released: false,
      block: 'files_changed',
    });
    expect(await row(id)).toMatchObject({
      reviewStatus: 'pending',
      lawFirmReleasedAt: null,
    });
  });

  it('an approval from before the deploy: a file newer than its tick stops the release', async () => {
    const old = new Date(Date.now() - 5 * 86_400_000);
    const id = await makeClaim(
      {
        reviewStatus: 'approved',
        reviewChecklist: allTicks(['passport', 'signatures', 'bank', 'a1002']),
      },
      old
    );
    await db.insert(claimWorkflowStates).values({
      claimId: id,
      state: 'submitted',
      triggeredBy: 'admin',
      metadata: { action: 'review_approved' },
      createdAt: new Date(old.getTime() + 86_400_000),
    });
    expect((await checksFor(id)).changedSinceApproval).toBe(false);
    await addClaimFile(id, 'passport');
    const r = await release(id);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ released: false, block: 'files_changed' });
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
  });

  it('answers from before this feature stay valid', async () => {
    // Approved with the old ticks, then taken back by a correction.
    const id = await makeClaim(
      {
        reviewChecklist: {
          passport: true,
          signatures: true,
          bank: true,
          a1002: true,
          abmeldung: true,
        },
      },
      new Date(Date.now() - 86_400_000)
    );
    await db.insert(claimWorkflowStates).values({
      claimId: id,
      state: 'submitted',
      triggeredBy: 'admin',
      metadata: { action: 'review_approved' },
    });
    expect((await approve(id)).status).toBe(200);

    // Approved and waiting at the deploy: nothing is asked again.
    const waiting = await makeClaim({ reviewStatus: 'approved' });
    expect((await release(waiting)).body.released).toBe(true);
  });

  it('a claim of another service needs its ticks as well', async () => {
    const id = await makeClaim({
      caseType: 'bav_cashout',
      reviewStatus: 'pending',
    });
    expect((await approve(id, { checklist: { passport: true } })).status).toBe(
      400
    );
    expect((await row(id)).reviewStatus).toBe('pending');
    // The points of the GPR check are not for it.
    expect((await check(id, 'passport', 'ok')).status).toBe(400);
  });
});

// -------------------------------------------------------------- the release

describe('release to the law firm (task 51)', () => {
  const ready = (extra: Partial<typeof claimsTable.$inferInsert> = {}) =>
    makeClaim({ reviewStatus: 'approved', ...extra });

  it('not with a posting date that staff recorded, and it says why', async () => {
    const id = await ready();
    await ClaimReviewService.runDaily();
    expect(await releaseTasks(id)).toMatchObject([{ status: 'open' }]);
    await ClientUpdatesService.recordSubmission(
      id,
      { date: today },
      { id: ids.manager, email: 'manager@example.com' }
    );
    // Not "a signature is missing": nobody can give one for it.
    await db
      .update(claimsTable)
      .set({ currentAddressLine1: '2 Example Road' })
      .where(eq(claimsTable.id, id));
    const refused = await release(id);
    expect(JSON.stringify(refused.body)).toMatch(
      /a posting date is recorded for this application.*If the date is wrong, tell a manager\./
    );
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
    expect((await ClaimReviewService.getState(id)).release).toMatchObject({
      block: 'posting_recorded',
      released: false,
    });
    // No reminder to release it either.
    await ClaimReviewService.runDaily();
    expect(await releaseTasks(id)).toMatchObject([{ status: 'done' }]);
  });

  /** Everything in the platform that may run on a claim ready to go. */
  const AUTOMATIC: [string, (id: string) => Promise<unknown>, object?][] = [
    [
      'the approval',
      async (id) => {
        await passChecks(id, ids.manager);
        return ClaimReviewService.approve(id, ids.manager);
      },
      { reviewStatus: 'pending' },
    ],
    [
      'saving the filing date',
      (id) => ClaimReviewService.setFileFrom(id, ids.manager, today),
      { fileFrom: '2099-01-01' },
    ],
    ['the daily job', () => ClaimReviewService.runDaily()],
    [
      'the daily job on the filing date',
      () => ClaimReviewService.runDaily(at('2099-01-02')),
      { fileFrom: '2099-01-01' },
    ],
    [
      'staff clearing a hold',
      (id) =>
        ClaimsApplicationService.resolveSubmissionHold(id, ids.manager, 'Done'),
      { submissionHold: 'manual_submission_required' },
    ],
    [
      'the system clearing a hold',
      (id) =>
        ClaimHoldService.clearHold(id, {
          triggeredBy: 'system',
        }),
      { submissionHold: 'manual_submission_required' },
    ],
    [
      'the assignment to the firm',
      (id) => LawFirmService.assignClaimToDefaultFirm(id, null),
      { lawFirmId: null },
    ],
    [
      'the assignment by staff',
      (id) => LawFirmService.assignClaimToDefaultFirm(id, ids.manager),
      { lawFirmId: null },
    ],
    [
      'the switch from the direct route',
      (id) =>
        ClaimsApplicationService.setHandlingRoute(id, ids.manager, {
          handlingRoute: 'law_firm',
        } as never),
      { handlingRoute: 'direct', lawFirmId: null },
    ],
    ['releaseIfReady', (id) => LawFirmService.releaseIfReady(id, ids.manager)],
    [
      'the end of a hold as such',
      (id) => LawFirmService.releaseAfterHoldCleared(id, null),
    ],
  ];

  it.each(AUTOMATIC)('%s releases nothing', async (_name, run, extra = {}) => {
    const id = await ready(extra);
    await run(id);
    expect(await row(id)).toMatchObject({
      lawFirmReleasedAt: null,
      lawFirmReleasedBy: null,
    });
    expect(await audits(id, 'law_firm_case_released')).toEqual([]);
  });

  it.each(AUTOMATIC.filter(([, , e]) => !e || !('lawFirmId' in e)))(
    '%s does not end the stop of a case the firm downloaded',
    async (_name, run, extra = {}) => {
      const id = await ready({
        lawFirmReleasedAt: at('2026-12-01'),
        lawFirmDownloadedAt: at('2026-12-02'),
        lawFirmStoppedAt: at('2026-12-03'),
        ...extra,
      });
      await run(id);
      expect((await row(id)).lawFirmStoppedAt).not.toBeNull();
      expect(await audits(id, 'law_firm_case_resumed')).toEqual([]);
    }
  );

  it('without a person the release itself is refused', async () => {
    const id = await ready();
    await expect(LawFirmService.releaseToFirm(id, null)).rejects.toThrow(
      /a person has to release/
    );
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
  });

  it('a bAV claim is still released by the approval', async () => {
    const id = await makeClaim({ caseType: 'bav_cashout' });
    const state = await ClaimReviewService.getState(id);
    expect(state).toMatchObject({ releasedByPerson: false, checks: null });
    const r = await ClaimReviewService.approve(id, ids.manager, {
      checklist: allTicks(state.checklist.map((i) => i.key)),
    });
    expect(r).toEqual({ released: true, block: null });
  });

  it('records who released it, when and what for; once', async () => {
    const id = await makeClaim();
    await passChecks(id, ids.case_manager);
    await approve(id);
    const first = await release(id);
    expect(first.body).toMatchObject({
      released: true,
      alreadyReleased: false,
    });
    const after = await row(id);
    expect(after.lawFirmReleasedBy).toBe(ids.case_manager);
    const [log] = await audits(id, 'law_firm_case_released');
    expect(log).toMatchObject({
      userId: ids.case_manager,
      details: {
        approvedBy: ids.case_manager,
        office: expect.any(String),
        documents: (await checksFor(id)).documentVersion,
        a1002: { basis: 'form', date: today },
      },
    });
    expect(await steps(id, 'released_to_firm')).toHaveLength(1);

    const again = await release(id, 'manager');
    expect(again.body).toMatchObject({ released: true, alreadyReleased: true });
    expect(await row(id)).toMatchObject({
      lawFirmReleasedAt: after.lawFirmReleasedAt,
      lawFirmReleasedBy: ids.case_manager,
    });
    expect(await audits(id, 'law_firm_case_released')).toHaveLength(1);
  });

  it('two people at the same moment make one handoff', async () => {
    const id = await ready();
    const both = await Promise.all([
      releaseByPerson(id, ids.manager),
      releaseByPerson(id, ids.case_manager),
    ]);
    expect(both.filter((r) => r.alreadyReleased)).toHaveLength(1);
    expect(await audits(id, 'law_firm_case_released')).toHaveLength(1);
  });

  it('needs the right to release', async () => {
    const id = await ready();
    expect((await release(id, 'caller')).status).toBe(403);
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
  });

  it.each([
    ['hold', { submissionHold: 'manual_submission_required' }],
    ['file_from', { fileFrom: '2099-01-01' }],
    ['review_pending', { reviewStatus: 'pending' }],
    ['pack_data_missing', { placeOfBirth: null }],
    ['survivor_pack', { claimType: 'surviving_spouse' }],
  ])('checks again on the server: %s', async (block, extra) => {
    const id = await ready(extra as never);
    const r = await release(id);
    expect(r.body).toMatchObject({ released: false, block });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/^Invalid release: /);
    expect(r.body.error).toBe(r.body.message);
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
  });

  it('a claim that ended is not released, by a manager neither', async () => {
    const id = await ready({ status: 'rejected' });
    expect((await release(id, 'manager')).body).toMatchObject({
      released: false,
      block: 'ended',
    });
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
  });

  it('does not end a stop: only "Resume submission" does', async () => {
    const releasedAt = at('2026-12-01');
    const stoppedAt = at('2026-12-03');
    const id = await ready({
      lawFirmReleasedAt: releasedAt,
      lawFirmDownloadedAt: at('2026-12-02'),
      lawFirmStoppedAt: stoppedAt,
    });
    expect((await release(id)).body).toMatchObject({
      released: false,
      block: 'correction_hold',
    });
    expect(await row(id)).toMatchObject({
      lawFirmStoppedAt: stoppedAt,
      lawFirmReleasedAt: releasedAt,
    });
    expect(await audits(id, 'law_firm_case_resumed')).toEqual([]);
    expect(await audits(id, 'law_firm_case_released')).toEqual([]);
  });

  it('the daily job opens one task, which the release closes', async () => {
    const id = await ready({ fileFrom: '2099-01-01' });
    await ClaimReviewService.runDaily(at('2098-12-31'));
    expect(await releaseTasks(id)).toEqual([]);
    await ClaimReviewService.runDaily(at('2099-01-01'));
    await ClaimReviewService.runDaily(at('2099-01-02'));
    expect(await releaseTasks(id)).toMatchObject([
      { status: 'open', title: 'Release to the law firm' },
    ]);
    await db
      .update(claimsTable)
      .set({ fileFrom: null })
      .where(eq(claimsTable.id, id));
    await release(id);
    expect(await releaseTasks(id)).toMatchObject([
      { status: 'done', closedBy: ids.case_manager },
    ]);
  });

  it('the task closes when the claim is not ready any more', async () => {
    const id = await ready();
    await ClaimReviewService.runDaily();
    expect(await releaseTasks(id)).toMatchObject([{ status: 'open' }]);
    await ClaimReviewService.setFileFrom(id, ids.manager, '2099-01-01');
    expect(await releaseTasks(id)).toMatchObject([{ status: 'done' }]);
  });
});

// --------------------------------------------------------- age of the A1002

describe('the certified A1002 is three months old (task 97)', () => {
  const oldest = addCalendarMonths(today, -3);
  const approved = (
    certifiedOn: string | null,
    extra: Partial<typeof claimsTable.$inferInsert> = {}
  ) =>
    makeClaim({ reviewStatus: 'approved', ...extra }, new Date(), certifiedOn);
  const tasksOf = async (id: string) =>
    (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter((t) => t.createdByRule === 'a1002_date');
  const setValidity = (value: object) =>
    db
      .insert(opsSettings)
      .values({ key: 'a1002_validity', value })
      .onConflictDoUpdate({ target: opsSettings.key, set: { value } });

  it('older than three months: blocked; the client is asked when a person says so, once', async () => {
    const id = await approved(addDaysIso(oldest, -5));
    // A page loaded before the date was recorded: nobody is written to.
    const r = await release(id);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({
      released: false,
      block: 'a1002_too_old',
      asked: null,
      error: expect.stringMatching(/^Invalid release: /),
    });
    expect((await row(id)).reviewStatus).toBe('approved');
    expect(await corrections(id)).toEqual([]);
    expect(correctionMail).not.toHaveBeenCalled();

    const asked = await askClient(id);
    expect(asked.status).toBe(200);
    expect(asked.body.asked).toEqual({ emailed: true, before: null });
    expect(await row(id)).toMatchObject({
      status: 'submitted',
      reviewStatus: 'changes_requested',
      lawFirmReleasedAt: null,
    });
    expect(await corrections(id)).toMatchObject([
      { kind: 'correction', documentRole: 'certified_id_form', state: 'open' },
    ]);
    // Pressed again: the correction is open, no second request.
    expect((await release(id)).body.block).toBe('review_changes_requested');
    expect((await askClient(id, 'manager')).body.asked).toEqual({
      emailed: false,
      before: {
        at: expect.any(String),
        by: `${tag}-case_manager@example.com`,
      },
    });
    expect(await corrections(id)).toHaveLength(1);
    expect(correctionMail).toHaveBeenCalledTimes(1);
  });

  it('two people asking at the same moment: one request', async () => {
    const id = await approved(addDaysIso(oldest, -5));
    const both = await Promise.all([askClient(id), askClient(id, 'manager')]);
    expect(both.map((b) => b.body.asked.emailed).sort()).toEqual([false, true]);
    expect(
      both.find((b) => !b.body.asked.emailed)!.body.asked.before
    ).toMatchObject({ at: expect.any(String) });
    expect(await corrections(id)).toHaveLength(1);
  });

  it('asks nobody while the A1002 is young enough', async () => {
    const id = await approved(today);
    const r = await askClient(id);
    expect(r.status).toBe(409);
    expect(r.body.asked).toBeNull();
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
    expect(correctionMail).not.toHaveBeenCalled();
  });

  it('exactly three months is released, one day older is not', async () => {
    const day = '2027-02-15';
    const exact = await approved('2026-11-15');
    expect(await releaseByPerson(exact, ids.manager, at(day))).toMatchObject({
      released: true,
    });
    const older = await approved('2026-11-14');
    expect(await releaseByPerson(older, ids.manager, at(day))).toMatchObject({
      released: false,
      block: 'a1002_too_old',
    });
  });

  it('an unknown date goes to staff; the upload date does not count', async () => {
    const id = await approved(null);
    expect((await release(id)).body).toMatchObject({
      released: false,
      block: 'a1002_date_unknown',
      asked: null,
    });
    await ClaimReviewService.runDaily();
    await ClaimReviewService.runDaily();
    // One task: the release task says what is missing.
    expect(await tasksOf(id)).toEqual([]);
    expect(await releaseTasks(id)).toMatchObject([
      {
        status: 'open',
        detail: expect.stringMatching(
          /^Certification date of the A1002 is missing/
        ),
      },
    ]);
    // The deploy and the daily job release nothing and write to nobody.
    expect(await row(id)).toMatchObject({
      reviewStatus: 'approved',
      lawFirmReleasedAt: null,
    });
    expect(await corrections(id)).toEqual([]);
    expect(correctionMail).not.toHaveBeenCalled();

    expect((await setDate(id, today)).status).toBe(200);
    expect(await releaseTasks(id)).toMatchObject([
      { status: 'open', detail: null },
    ]);
    expect((await release(id)).body.released).toBe(true);
  });

  it('with the firm: a task for the owner of the release; none once ended or posted', async () => {
    const before = await db
      .select()
      .from(opsSettings)
      .where(inArray(opsSettings.key, ['staff_task_owners']));
    const value = { firm_release: ids.manager };
    await db
      .insert(opsSettings)
      .values({ key: 'staff_task_owners', value })
      .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
    try {
      const withFirm = { lawFirmReleasedAt: at('2026-12-20') };
      const id = await approved(null, withFirm);
      const posted = await approved(null, {
        ...withFirm,
        lawFirmSubmittedAt: at(today),
      } as never);
      const ended = await approved(null, { ...withFirm, status: 'rejected' });
      await ClaimReviewService.runDaily();
      expect(await tasksOf(id)).toMatchObject([
        {
          status: 'open',
          ownerId: ids.manager,
          title: 'Certification date of the A1002 is missing',
        },
      ]);
      expect(await releaseTasks(id)).toEqual([]);
      expect(await tasksOf(posted)).toEqual([]);
      expect(await tasksOf(ended)).toEqual([]);

      // Stopped: the release task takes over. With the firm again: back.
      const set = (v: object) =>
        db.update(claimsTable).set(v).where(eq(claimsTable.id, id));
      await set({ lawFirmStoppedAt: new Date() });
      await ClaimReviewService.runDaily();
      expect(await tasksOf(id)).toMatchObject([{ status: 'done' }]);
      expect(await releaseTasks(id)).toMatchObject([{ status: 'open' }]);
      await set({ lawFirmStoppedAt: null });
      await ClaimReviewService.runDaily();
      expect(await tasksOf(id)).toMatchObject([{ status: 'open' }]);

      await set({ status: 'rejected' });
      await ClaimReviewService.runDaily();
      expect(await tasksOf(id)).toMatchObject([{ status: 'done' }]);
    } finally {
      await db
        .delete(opsSettings)
        .where(eq(opsSettings.key, 'staff_task_owners'));
      if (before.length) await db.insert(opsSettings).values(before);
    }
  });

  it('a claim without a case type is watched like a GPR claim', async () => {
    const [application] = await db
      .insert(applications)
      .values({ userId: ids.client } as any)
      .returning();
    const id = await approved(null, {
      caseType: null,
      applicationId: application.id,
      lawFirmReleasedAt: at('2026-12-20'),
    } as never);
    await recheckA1002(id);
    expect(await tasksOf(id)).toHaveLength(1);
    await db.delete(staffTasks).where(eq(staffTasks.claimId, id));
    await ClaimReviewService.runDaily();
    expect(await tasksOf(id)).toHaveLength(1);
  });

  it('refuses a day after the form reached us', async () => {
    const id = await makeClaim(
      { reviewStatus: 'approved' },
      at(addDaysIso(today, -10)),
      null
    );
    const late = await setDate(id, addDaysIso(today, -9));
    expect(late.status).toBe(400);
    expect(late.body.error).toMatch(
      /uploaded on .* cannot have been certified/
    );
    expect((await setDate(id, addDaysIso(today, -10))).status).toBe(200);
  });

  describe('the firm asks for the pack', () => {
    const withFirm = {
      lawFirmReleasedAt: at('2026-12-20'),
      lawFirmRef: 'AZ-1',
    };
    const pack = (id: string) =>
      LawFirmService.getDownloadForFirm(
        DEFAULT_LAW_FIRM_ID,
        id,
        ids.manager,
        'package'
      );

    it('refuses once the certification is too old, also a pack already built; one task', async () => {
      const id = await approved(addDaysIso(oldest, -1), {
        ...withFirm,
        submissionPackS3Key: `test/${tag}/pack.pdf`,
      });
      const link = vi.spyOn(s3, 'getPresignedUrl');
      const firmMail = vi.spyOn(mail, 'sendOpsLawFirmActivityEmail');
      await expect(pack(id)).rejects.toThrow(
        /certification of the A1002 is too old; ATLAES has been informed/
      );
      await expect(pack(id)).rejects.toThrow(/too old/);
      expect(link).not.toHaveBeenCalled();
      expect(firmMail).not.toHaveBeenCalled();
      expect(await tasksOf(id)).toHaveLength(1);
      expect(
        await LawFirmService.fileStillOpen(
          DEFAULT_LAW_FIRM_ID,
          id,
          `test/${tag}/pack.pdf`
        )
      ).toBe(false);
    });

    it('a case without a recorded date is not stopped', async () => {
      const id = await approved(null, withFirm);
      await expect(pack(id)).resolves.not.toBeNull();
    });
  });

  it('crosses the limit after the filing date is postponed', async () => {
    const id = await approved('2026-12-01', { fileFrom: '2027-02-20' });
    await ClaimReviewService.runDaily(at('2027-01-10'));
    expect(await tasksOf(id)).toEqual([]);
    await db
      .update(claimsTable)
      .set({ fileFrom: '2027-03-02' })
      .where(eq(claimsTable.id, id));
    // The card says so at once, the task comes with the daily job.
    expect((await ClaimReviewService.getState(id)).a1002).toMatchObject({
      validUntil: '2027-03-01',
      tooOldWhenFiled: true,
    });
    await ClaimReviewService.runDaily(at('2027-01-10'));
    expect(await tasksOf(id)).toMatchObject([
      {
        status: 'open',
        title: 'Certified A1002 will be too old on the filing date',
      },
    ]);
    expect(correctionMail).not.toHaveBeenCalled();
    expect(
      await releaseByPerson(id, ids.manager, at('2027-03-02'))
    ).toMatchObject({ released: false, block: 'a1002_too_old' });
  });

  it('no task while a new form would be too old as well', async () => {
    const id = await approved('2026-12-01', { fileFrom: '2027-11-01' });
    await ClaimReviewService.runDaily(at('2027-01-10'));
    expect(await tasksOf(id)).toEqual([]);
  });

  it('is checked again while the case waits with the firm', async () => {
    const id = await approved('2026-12-01', {
      lawFirmReleasedAt: at('2027-01-10'),
    });
    await ClaimReviewService.runDaily(at('2027-03-01'));
    expect(await tasksOf(id)).toEqual([]);
    await ClaimReviewService.runDaily(at('2027-03-02'));
    await ClaimReviewService.runDaily(at('2027-03-03'));
    expect(await tasksOf(id)).toMatchObject([
      {
        status: 'open',
        title: 'Certified A1002 too old before the firm posted the case',
      },
    ]);
    expect((await row(id)).lawFirmReleasedAt).not.toBeNull();
    expect(correctionMail).not.toHaveBeenCalled();
  });

  it('is checked again when the firm posts it', async () => {
    const posted = '2027-03-02';
    const withFirm = { lawFirmReleasedAt: at('2027-01-10') };
    const old = await approved('2026-12-01', withFirm);
    await recheckA1002(old, posted);
    expect(await tasksOf(old)).toMatchObject([
      { title: 'Posted with a certified A1002 that was too old' },
    ]);
    const unknown = await approved(null, withFirm);
    await recheckA1002(unknown, posted);
    expect(await tasksOf(unknown)).toMatchObject([
      { title: 'Posted without a recorded A1002 certification date' },
    ]);
    const fine = await approved('2026-12-02', withFirm);
    await recheckA1002(fine, posted);
    expect(await tasksOf(fine)).toEqual([]);
  });

  it('a new form needs a new date; the old one is kept', async () => {
    const id = await approved(addDaysIso(today, -10));
    const old = (await checksFor(id)).a1002.version;
    await ClaimReviewService.replaceDocument(
      id,
      ids.case_manager,
      new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' }),
      'certified_id_form'
    );
    const now = (await checksFor(id)).a1002;
    expect(now.version).not.toBe(old);
    expect(now).toMatchObject({ certifiedOn: null, basis: null });
    expect(await earlierVersions(id)).toMatchObject([
      { documentId: old, documentRole: 'certified_id_form' },
    ]);
    const dates = await db
      .select()
      .from(reviewChecks)
      .where(eq(reviewChecks.claimId, id));
    expect(dates).toContainEqual(
      expect.objectContaining({
        documentVersion: old,
        certifiedOn: addDaysIso(today, -10),
      })
    );
    const late = await call(
      'manager',
      'PUT',
      `/review/claims/${id}/a1002-date`,
      { certifiedOn: today, seen: old }
    );
    expect(late.status).toBe(400);
    expect((await setDate(id, addDaysIso(today, 1))).status).toBe(400);
  });

  it('counts from the upload only when a manager chose that', async () => {
    const id = await approved(null);
    await setValidity({ months: 3 });
    expect((await release(id)).body.block).toBe('a1002_date_unknown');
    await setValidity({ months: 3, withoutDate: 'upload' });
    expect((await release(id)).body.released).toBe(true);
    const older = await approved(addDaysIso(oldest, -5));
    await setValidity({ months: 6 });
    expect((await release(older)).body.released).toBe(true);
    await db.delete(opsSettings).where(eq(opsSettings.key, 'a1002_validity'));
  });

  it('the whole way works with a young certificate', async () => {
    const id = await makeClaim();
    expect((await checkApproveRelease(id, ids.manager)).released).toBe(true);
    const rows = await db
      .select()
      .from(reviewChecks)
      .where(eq(reviewChecks.claimId, id));
    expect(rows.filter((r) => r.item === 'approval')).toHaveLength(1);
  });
});
