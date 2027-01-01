import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { readFile } from 'fs/promises';
import { Hono } from 'hono';
import postgres from 'postgres';
import { and, eq } from 'drizzle-orm';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { addClaimFile, dateA1002 } from '../test/review-checks';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '../drizzle/schema';
import {
  users,
  profiles,
  lawFirms,
  lawFirmMembers,
} from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import lawFirm from './law-firm';
import admin from './admin';
import clientUpdatesAdmin from './client-updates-admin';
import { AuthService } from '../utils/auth';
import { ClaimsApplicationService } from '../services/claims-application';
import { ClientUpdatesService } from '../services/client-updates';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { LawFirmService } from '../services/law-firm';
import * as mail from '../services/email';
import { env } from '../utils/env';
import * as clientMail from '../services/client-updates/emails/send';
import { OpsSettingsService } from '../services/ops-settings';
import { asShown } from '../test/send-draft';

// Firm-scoped portal routes against a real database. Mirrors
// claims-stop.test.ts so it runs in isolation:
//   pnpm vitest run src/routes/law-firm.test.ts
// Requires migration 0010 (law firm tables) on the local database.
const TEST_DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';

let testClient: ReturnType<typeof postgres>;
let testDb: ReturnType<typeof drizzle>;
let app: Hono;

const stamp = Date.now();
const created = {
  userIds: [] as string[],
  firmIds: [] as string[],
  claimIds: [] as string[],
};

async function makeUser(role: string, tag: string) {
  const [user] = await testDb
    .insert(users)
    .values({
      email: `test-lawfirm-${tag}-${stamp}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  await testDb
    .insert(profiles)
    .values({ userId: user.id, firstName: 'Test', lastName: tag });
  created.userIds.push(user.id);
  const token = AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role,
    // Portal routes need a fresh second factor (requirePortalSecurity).
    mfa: Math.floor(Date.now() / 1000),
  }).accessToken;
  return { user, token };
}

async function makeFirm(name: string) {
  const [firm] = await testDb
    .insert(lawFirms)
    .values({ name, active: true })
    .returning();
  created.firmIds.push(firm.id);
  return firm;
}

async function makeClaim(
  ownerId: string,
  overrides: Partial<typeof claimsTable.$inferInsert> = {}
) {
  const [claim] = await testDb
    .insert(claimsTable)
    .values({
      userId: ownerId,
      status: 'submitted',
      workflowState: 'submitted',
      firstName: 'Emily',
      lastName: 'Carter',
      pensionType: 'private',
      iban: 'DE89370400440532013000',
      submittedAt: new Date(),
      ...overrides,
    })
    .returning();
  created.claimIds.push(claim.id);
  return claim;
}

function request(
  method: string,
  path: string,
  token: string,
  body?: object | FormData
) {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, {
    method,
    headers,
    body: payload,
  });
}

const insertWithdrawal = (
  client: Pick<typeof testClient, 'unsafe'>,
  claimId: string
) =>
  client.unsafe(
    `INSERT INTO claims.contract_withdrawals
       (claim_id, user_id, policy_version, declaration_text)
     SELECT id, user_id, 'test', 'test' FROM claims.claims WHERE id = $1`,
    [claimId]
  );

describe('Law firm portal routes', () => {
  let firmA: typeof lawFirms.$inferSelect;
  let firmB: typeof lawFirms.$inferSelect;
  let memberA: Awaited<ReturnType<typeof makeUser>>;
  let memberB: Awaited<ReturnType<typeof makeUser>>;
  let orphan: Awaited<ReturnType<typeof makeUser>>;
  let adminUser: Awaited<ReturnType<typeof makeUser>>;
  let claimant: Awaited<ReturnType<typeof makeUser>>;
  let claimA: typeof claimsTable.$inferSelect;
  let claimSubmit: Awaited<ReturnType<typeof makeClaim>>;
  let claimUnreleased: Awaited<ReturnType<typeof makeClaim>>;
  let claimB: typeof claimsTable.$inferSelect;
  let claimDirect: typeof claimsTable.$inferSelect;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET =
      'test-jwt-secret-key-for-testing-purposes-only-32-chars';
    testClient = postgres(TEST_DATABASE_URL, { max: 5 });
    testDb = drizzle(testClient, { schema });

    app = new Hono();
    app.route('/api/law-firm', lawFirm);
    app.route('/api/admin/client-updates', clientUpdatesAdmin);
    app.route('/api/admin', admin);

    firmA = await makeFirm(`Firm A ${stamp}`);
    firmB = await makeFirm(`Firm B ${stamp}`);
    memberA = await makeUser('law_firm', 'a');
    memberB = await makeUser('law_firm', 'b');
    orphan = await makeUser('law_firm', 'orphan');
    adminUser = await makeUser('admin', 'admin');
    claimant = await makeUser('user', 'claimant');
    await testDb.insert(lawFirmMembers).values([
      {
        lawFirmId: firmA.id,
        userId: memberA.user.id,
        role: 'member',
        rightPayouts: true,
      },
      { lawFirmId: firmB.id, userId: memberB.user.id, role: 'member' },
    ]);

    // Released cases (ops release = visible to the firm until submitted).
    claimA = await makeClaim(claimant.user.id, {
      handlingRoute: 'law_firm',
      lawFirmId: firmA.id,
      lawFirmCaseState: 'new',
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date(),
    });
    claimSubmit = await makeClaim(claimant.user.id, {
      handlingRoute: 'law_firm',
      lawFirmId: firmA.id,
      lawFirmCaseState: 'new',
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date(),
      firstName: 'Sven',
      lastName: 'Sender',
    });
    claimUnreleased = await makeClaim(claimant.user.id, {
      handlingRoute: 'law_firm',
      lawFirmId: firmA.id,
      lawFirmCaseState: 'new',
      lawFirmAssignedAt: new Date(),
      firstName: 'Ulla',
      lastName: 'Unreleased',
    });
    claimB = await makeClaim(claimant.user.id, {
      handlingRoute: 'law_firm',
      lawFirmId: firmB.id,
      lawFirmCaseState: 'new',
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date(),
      firstName: 'Bruno',
      lastName: 'Bauer',
    });
    claimDirect = await makeClaim(claimant.user.id, {
      handlingRoute: 'direct',
      firstName: 'Dora',
      lastName: 'Direkt',
    });
  });

  afterAll(async () => {
    try {
      for (const claimId of created.claimIds) {
        await testClient`DELETE FROM claims.claim_workflow_states WHERE claim_id = ${claimId}::uuid`;
        await testClient`DELETE FROM claims.claim_correspondence WHERE claim_id = ${claimId}::uuid`;
        await testClient`DELETE FROM claims.claims WHERE id = ${claimId}::uuid`;
      }
      // Memberships reference both the member and the inviting admin, so
      // clear them all before any user row goes.
      for (const userId of created.userIds) {
        await testClient`DELETE FROM shared.law_firm_members WHERE user_id = ${userId}::uuid OR invited_by = ${userId}::uuid`;
      }
      for (const userId of created.userIds) {
        await testClient`DELETE FROM shared.audit_logs WHERE user_id = ${userId}::uuid`;
        await testClient`DELETE FROM shared.documents WHERE user_id = ${userId}::uuid`;
        await testClient`DELETE FROM shared.profiles WHERE user_id = ${userId}::uuid`;
        await testClient`DELETE FROM shared.users WHERE id = ${userId}::uuid`;
      }
      for (const firmId of created.firmIds) {
        await testClient`DELETE FROM shared.audit_logs WHERE resource_id = ${firmId}::uuid`;
        await testClient`DELETE FROM shared.law_firms WHERE id = ${firmId}::uuid`;
      }
    } finally {
      await testClient.end();
    }
  });

  describe('access', () => {
    it('rejects a plain user and an admin without membership', async () => {
      expect(
        (await request('GET', '/api/law-firm/me', claimant.token)).status
      ).toBe(403);
      expect(
        (await request('GET', '/api/law-firm/me', adminUser.token)).status
      ).toBe(403);
    });

    it('rejects a law_firm user without membership', async () => {
      const res = await request('GET', '/api/law-firm/me', orphan.token);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toMatch(/membership/);
    });

    it('returns firm and membership for a member', async () => {
      const res = await request('GET', '/api/law-firm/me', memberA.token);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.firm.id).toBe(firmA.id);
      expect(body.membership.userId).toBe(memberA.user.id);
    });

    it('refuses a member session without a fresh second factor', async () => {
      const plain = AuthService.generateTokens({
        userId: memberA.user.id,
        email: memberA.user.email,
        emailVerified: true,
        role: 'law_firm',
      }).accessToken;
      const res = await request('GET', '/api/law-firm/me', plain);
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe('two_factor_required');

      const stale = AuthService.generateTokens({
        userId: memberA.user.id,
        email: memberA.user.email,
        emailVerified: true,
        role: 'law_firm',
        mfa: Math.floor(Date.now() / 1000) - 13 * 3600,
      }).accessToken;
      expect((await request('GET', '/api/law-firm/me', stale)).status).toBe(
        403
      );
    });
  });

  describe('queue scoping', () => {
    it('lists only the firm’s own law-firm claims', async () => {
      const res = await request('GET', '/api/law-firm/claims', memberA.token);
      expect(res.status).toBe(200);
      const body = await res.json();
      const ids = body.claims.map((c: { id: string }) => c.id);
      expect(ids).toContain(claimA.id);
      expect(ids).not.toContain(claimB.id);
      expect(ids).not.toContain(claimDirect.id);
      // Assigned but not released → not visible to the firm.
      expect(ids).not.toContain(claimUnreleased.id);
    });

    it('searches by name', async () => {
      const res = await request(
        'GET',
        '/api/law-firm/claims?search=carter',
        memberA.token
      );
      const body = await res.json();
      expect(body.total).toBe(1);
      expect(body.claims[0].claimantName).toBe('Emily Carter');
    });

    it('hides an unreleased case on detail', async () => {
      const res = await request(
        'GET',
        `/api/law-firm/claims/${claimUnreleased.id}`,
        memberA.token
      );
      expect(res.status).toBe(404);
    });

    it('hides another firm’s case and direct claims on detail', async () => {
      expect(
        (
          await request(
            'GET',
            `/api/law-firm/claims/${claimB.id}`,
            memberA.token
          )
        ).status
      ).toBe(404);
      expect(
        (
          await request(
            'GET',
            `/api/law-firm/claims/${claimDirect.id}`,
            memberA.token
          )
        ).status
      ).toBe(404);
    });

    it('masks the IBAN on the case screen', async () => {
      const res = await request(
        'GET',
        `/api/law-firm/claims/${claimA.id}`,
        memberA.token
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.claim.claimant.ibanMasked).toBe('DE89 **** **** 3000');
      expect(JSON.stringify(body)).not.toContain('DE89370400440532013000');
    });
  });

  describe('case events', () => {
    it('refuses a response before submission', async () => {
      const res = await request(
        'POST',
        `/api/law-firm/claims/${claimA.id}/events`,
        memberA.token,
        { event: 'response_received' }
      );
      expect(res.status).toBe(400);
    });

    it('needs a submission date, then records it and keeps the case for a 24 h re-download', async () => {
      const missing = await request(
        'POST',
        `/api/law-firm/claims/${claimSubmit.id}/events`,
        memberA.token,
        { event: 'submitted', channel: 'post' }
      );
      expect(missing.status).toBe(400);

      // Not before the pack was downloaded (built and frozen).
      const early = await request(
        'POST',
        `/api/law-firm/claims/${claimSubmit.id}/events`,
        memberA.token,
        { event: 'submitted', date: '2026-09-10' }
      );
      expect(early.status).toBe(400);
      expect((await early.json()).error).toMatch(
        /download the submission package/
      );
      await testDb
        .update(claimsTable)
        .set({ submissionPackS3Key: 'claims/test/submission-pack.pdf' })
        .where(eq(claimsTable.id, claimSubmit.id));

      const ok = await request(
        'POST',
        `/api/law-firm/claims/${claimSubmit.id}/events`,
        memberA.token,
        { event: 'submitted', date: '2026-09-10' }
      );
      expect(ok.status).toBe(200);
      expect((await ok.json()).caseState).toBe('submitted');

      // The entered date lies in the past; the re-download window counts
      // from saving, so the case stays visible for 24 hours.
      const grace = await request(
        'GET',
        `/api/law-firm/claims/${claimSubmit.id}`,
        memberA.token
      );
      expect(grace.status).toBe(200);
      const graceBody = await grace.json();
      expect(graceBody.claim.visibility).toBe('redownload');
      const until = new Date(graceBody.claim.redownloadUntil).getTime();
      expect(until - Date.now()).toBeGreaterThan(23.9 * 3600_000);
      expect(until - Date.now()).toBeLessThanOrEqual(24 * 3600_000);

      const [row] = await testDb
        .select({
          caseState: claimsTable.lawFirmCaseState,
          submittedAt: claimsTable.lawFirmSubmittedAt,
          savedAt: claimsTable.lawFirmSubmissionSavedAt,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimSubmit.id));
      expect(row.caseState).toBe('submitted');
      expect(row.submittedAt?.toISOString().slice(0, 10)).toBe('2026-09-10');
      expect(row.savedAt).not.toBeNull();

      // 24 hours later the case leaves the firm's view.
      await testDb
        .update(claimsTable)
        .set({
          lawFirmSubmissionSavedAt: new Date(
            Date.now() - 24 * 3600_000 - 60_000
          ),
        })
        .where(eq(claimsTable.id, claimSubmit.id));
      const hidden = await request(
        'GET',
        `/api/law-firm/claims/${claimSubmit.id}`,
        memberA.token
      );
      expect(hidden.status).toBe(404);
    });

    it('ops can re-release a submitted case for 24 hours', async () => {
      const res = await request(
        'POST',
        `/api/admin/claims/${claimSubmit.id}/law-firm/rerelease`,
        adminUser.token
      );
      expect(res.status).toBe(200);
      const detail = await request(
        'GET',
        `/api/law-firm/claims/${claimSubmit.id}`,
        memberA.token
      );
      expect(detail.status).toBe(200);
      const body = await detail.json();
      expect(body.claim.visibility).toBe('rereleased');
      const until = new Date(body.claim.rereleasedUntil).getTime();
      expect(until - Date.now()).toBeGreaterThan(23.9 * 3600_000);
      expect(until - Date.now()).toBeLessThanOrEqual(24 * 3600_000);
    });

    it('records the posting once: a repeat neither extends access nor changes the date', async () => {
      const claim = await makeClaim(claimant.user.id, {
        handlingRoute: 'law_firm',
        lawFirmId: firmA.id,
        lawFirmCaseState: 'downloaded',
        lawFirmAssignedAt: new Date(),
        lawFirmReleasedAt: new Date(),
        submissionPackS3Key: 'claims/test/submission-pack.pdf',
      });
      const post = (date: string) =>
        request(
          'POST',
          `/api/law-firm/claims/${claim.id}/events`,
          memberA.token,
          { event: 'submitted', date }
        );
      const row = async () =>
        (
          await testDb
            .select()
            .from(claimsTable)
            .where(eq(claimsTable.id, claim.id))
        )[0];
      const events = async () =>
        Number(
          (
            await testClient`
              SELECT count(*) AS n FROM shared.audit_logs
              WHERE resource_id = ${claim.id}::uuid
                AND action = 'law_firm_case_submitted'`
          )[0].n
        );

      // Not a calendar day, and not in the future (Berlin calendar).
      const bad = await post('2026-02-31');
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toMatch(/not a valid date/);
      const tomorrow = await post(
        new Date(Date.now() + 26 * 3600_000).toISOString().slice(0, 10)
      );
      expect(tomorrow.status).toBe(400);
      expect((await tomorrow.json()).error).toMatch(/in the future/);
      expect((await row()).lawFirmSubmittedAt).toBeNull();

      // Two saves at the same moment are one posting.
      const both = await Promise.all([post('2026-09-10'), post('2026-09-10')]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect(await events()).toBe(1);

      const savedAt = new Date(Date.now() - 23 * 3600_000);
      await testDb
        .update(claimsTable)
        .set({ lawFirmSubmissionSavedAt: savedAt })
        .where(eq(claimsTable.id, claim.id));
      expect((await post('2026-09-10')).status).toBe(200);
      const other = await post('2026-09-11');
      expect(other.status).toBe(400);
      expect((await other.json()).error).toMatch(/2026-09-10 is already/);
      const after = await row();
      expect(after.lawFirmSubmissionSavedAt?.getTime()).toBe(savedAt.getTime());
      expect(after.lawFirmSubmittedAt?.toISOString().slice(0, 10)).toBe(
        '2026-09-10'
      );
      expect(await events()).toBe(1);

      // After the 24 hours a repeat does not bring the case back; the
      // re-release by ATLAES does, without a second posting.
      const old = new Date(Date.now() - 25 * 3600_000);
      await testDb
        .update(claimsTable)
        .set({ lawFirmSubmissionSavedAt: old })
        .where(eq(claimsTable.id, claim.id));
      await post('2026-09-10');
      const open = () =>
        request('GET', `/api/law-firm/claims/${claim.id}`, memberA.token);
      expect((await open()).status).toBe(404);
      const again = await request(
        'POST',
        `/api/admin/claims/${claim.id}/law-firm/rerelease`,
        adminUser.token
      );
      expect(again.status).toBe(200);
      expect((await open()).status).toBe(200);
      expect((await row()).lawFirmSubmissionSavedAt?.getTime()).toBe(
        old.getTime()
      );
      expect(await events()).toBe(1);
    });

    describe('a claim that ended before the firm filed it', () => {
      const released = (overrides = {}) =>
        makeClaim(claimant.user.id, {
          status: 'processing',
          caseType: 'drv_refund',
          handlingRoute: 'law_firm',
          lawFirmId: firmA.id,
          lawFirmCaseState: 'downloaded',
          lawFirmRef: '12345-26',
          lawFirmAssignedAt: new Date(),
          lawFirmReleasedAt: new Date('2026-08-20T10:00:00Z'),
          submissionPackS3Key: 'claims/test/submission-pack.pdf',
          ...overrides,
        });
      const load = async (id: string) =>
        (
          await testDb.select().from(claimsTable).where(eq(claimsTable.id, id))
        )[0];
      /** What the firm gets: in the list, opened, and saved as filed. */
      const firmSees = async (id: string) => {
        const list = await request(
          'GET',
          '/api/law-firm/claims?limit=100',
          memberA.token
        );
        const open = await request(
          'GET',
          `/api/law-firm/claims/${id}`,
          memberA.token
        );
        const pack = await request(
          'GET',
          `/api/law-firm/claims/${id}/package`,
          memberA.token
        );
        const filed = await request(
          'POST',
          `/api/law-firm/claims/${id}/events`,
          memberA.token,
          { event: 'submitted', date: '2026-09-10' }
        );
        return {
          listed: JSON.stringify(await list.json()).includes(id),
          open: open.status,
          pack: pack.status,
          filed: filed.status,
        };
      };
      const nothing = { listed: false, open: 404, pack: 404, filed: 400 };

      it('rejected by staff: taken back from the firm, not released again', async () => {
        const claim = await released();
        await ClaimsApplicationService.updateClaimStatus(
          claim.id,
          'rejected',
          adminUser.user.id
        );
        const row = await load(claim.id);
        expect(row.lawFirmReleasedAt).toBeNull();
        expect(row.submissionPackS3Key).toBeNull();
        expect(await firmSees(claim.id)).toEqual(nothing);
        await testDb
          .update(claimsTable)
          .set({ reviewStatus: 'approved' })
          .where(eq(claimsTable.id, claim.id));
        expect(await LawFirmService.releaseIfReady(claim.id, null)).toEqual({
          released: false,
          block: 'ended',
        });
      });

      it.each(['rejected', 'completed'])(
        '%s with the release still set: not offered either',
        async (status) => {
          const claim = await released({ status });
          expect(await firmSees(claim.id)).toEqual(nothing);
          expect((await load(claim.id)).lawFirmSubmittedAt).toBeNull();
        }
      );

      it('withdrawn by the client: taken back, not released again', async () => {
        const claim = await released();
        await ContractWithdrawalService.confirm({
          claimId: claim.id,
          actorUserId: claimant.user.id,
        });
        expect((await load(claim.id)).lawFirmReleasedAt).toBeNull();
        expect(await firmSees(claim.id)).toEqual(nothing);
        await testDb
          .update(claimsTable)
          .set({ reviewStatus: 'approved', submissionHold: null })
          .where(eq(claimsTable.id, claim.id));
        expect(await LawFirmService.releaseIfReady(claim.id, null)).toEqual({
          released: false,
          block: 'ended',
        });
      });

      describe('once the firm has downloaded the pack', () => {
        const TEXT =
          'Versand gesperrt · Bitte versenden Sie diesen Antrag nicht.';
        const downloadedAt = new Date('2026-09-08T09:00:00Z');
        const downloaded = (overrides = {}) =>
          released({
            lawFirmDownloadedAt: downloadedAt,
            submissionPackManifest: { totalPages: 12 },
            copyPdfS3Key: 'claims/test/copy.pdf',
            ...overrides,
          });
        let notices: { subject: string; summary: string }[] = [];
        let mails: string[] = [];
        beforeEach(() => {
          notices = [];
          mails = [];
          vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockImplementation(
            async (m) => {
              notices.push(m);
              return true;
            }
          );
          vi.spyOn(mail, 'sendLawFirmInviteEmail').mockImplementation(
            async () => {
              mails.push('firm');
              return true;
            }
          );
        });
        afterEach(() => vi.restoreAllMocks());

        const get = (path: string) => request('GET', path, memberA.token);
        const post = (id: string, date = '2026-09-10') =>
          request('POST', `/api/law-firm/claims/${id}/events`, memberA.token, {
            event: 'submitted',
            date,
          });
        const inList = async (id: string) =>
          (
            (await (await get('/api/law-firm/claims?limit=100')).json()) as any
          ).claims.find((x: any) => x.id === id);
        const detail = async (id: string) =>
          ((await (await get(`/api/law-firm/claims/${id}`)).json()) as any)
            .claim;
        const setStatus = (id: string, status: 'rejected' | 'completed') =>
          ClaimsApplicationService.updateClaimStatus(
            id,
            status,
            adminUser.user.id
          );
        const withdraw = (id: string) =>
          ContractWithdrawalService.confirm({
            claimId: id,
            actorUserId: claimant.user.id,
          });

        it.each([
          [
            'rejected',
            'Antrag abgelehnt',
            (id: string) => setStatus(id, 'rejected'),
          ],
          [
            'completed',
            'Mandat abgeschlossen',
            (id: string) => setStatus(id, 'completed'),
          ],
          ['withdrawn', 'Widerruf des Auftrags', withdraw],
        ] as const)(
          '%s: stays with the firm, blocked; a posting can still be recorded',
          async (ended, reason, end) => {
            const claim = await downloaded();
            await end(claim.id);
            // Nothing the firm relies on is touched.
            expect(await load(claim.id)).toMatchObject({
              lawFirmReleasedAt: claim.lawFirmReleasedAt,
              lawFirmDownloadedAt: downloadedAt,
              submissionPackS3Key: 'claims/test/submission-pack.pdf',
              submissionPackManifest: { totalPages: 12 },
              lawFirmCaseState: 'downloaded',
            });
            const blocked = { text: TEXT, reason };
            expect((await inList(claim.id)).blocked).toEqual(blocked);
            expect(await detail(claim.id)).toMatchObject({
              blocked,
              packStopped: true,
              download: { allowed: false, reason: `${TEXT} ${reason}.` },
            });
            for (const kind of ['package', 'copy'])
              expect(
                (await get(`/api/law-firm/claims/${claim.id}/${kind}`)).status,
                kind
              ).toBe(400);
            const about = notices.filter((n) => /has the pack/.test(n.subject));
            expect(about).toHaveLength(1);
            expect(about[0].summary).toMatch(
              /already downloaded the pack on 2026-09-08 and may have posted it/
            );

            expect((await post(claim.id)).status).toBe(200);
            const row = await load(claim.id);
            expect(row.lawFirmSubmittedAt?.toISOString().slice(0, 10)).toBe(
              '2026-09-10'
            );
            const [dates] = await testClient`
              SELECT submission_date::text AS posted,
                (SELECT count(*)::int FROM claims.client_update_tasks t
                  WHERE t.claim_id = c.id) AS drafts
              FROM claims.claims c WHERE id = ${claim.id}::uuid`;
            // The date is kept; no "we sent your application" to the client.
            expect(dates).toMatchObject({ posted: '2026-09-10', drafts: 0 });
            const last = notices.at(-1)!;
            expect(last.subject).toMatch(/^Posted although ended/);
            expect(last.summary).toMatch(new RegExp(`the claim is ${ended}`));
            // Recorded: no block any more, but no pack either.
            expect(await detail(claim.id)).toMatchObject({
              blocked: null,
              packStopped: true,
            });
            expect(
              (await get(`/api/law-firm/claims/${claim.id}/package`)).status
            ).toBe(400);
            expect((await post(claim.id)).status).toBe(200);
            expect(mails).toEqual([]);
          }
        );

        it.each(['rejected', 'completed'] as const)(
          '%s before the download: taken back, and staff are told',
          async (status) => {
            const claim = await released();
            await setStatus(claim.id, status);
            expect(await load(claim.id)).toMatchObject({
              lawFirmReleasedAt: null,
              submissionPackS3Key: null,
            });
            expect(await inList(claim.id)).toBeUndefined();
            expect(notices).toHaveLength(1);
            expect(notices[0].summary).toMatch(/was taken out of the portal/);
          }
        );

        it('a hold alone still refuses the posting', async () => {
          const claim = await downloaded({
            submissionHold: 'manual_submission_required',
          });
          expect((await post(claim.id)).status).toBe(400);
          expect((await inList(claim.id)).blocked).toBeNull();
        });

        it('a withdrawal recorded as not effective: the case goes on', async () => {
          const claim = await downloaded({ reviewStatus: 'approved' });
          await withdraw(claim.id);
          await ContractWithdrawalService.markNotEffective(
            claim.id,
            { id: adminUser.user.id },
            'Received after the 14 days'
          );
          // Not free to post while the withdrawal hold is still on.
          expect((await inList(claim.id)).blocked).toMatchObject({
            text: TEXT,
          });
          await ClaimsApplicationService.resolveSubmissionHold(
            claim.id,
            adminUser.user.id,
            'Outside the 14 days'
          );
          expect(await detail(claim.id)).toMatchObject({
            blocked: null,
            packStopped: false,
            download: { allowed: true },
          });
          expect(await inList(claim.id)).toMatchObject({ blocked: null });
        });
      });

      it('not downloaded, withdrawn in vain: a person can release it again', async () => {
        const claim = await released({ reviewStatus: 'approved' });
        await ContractWithdrawalService.confirm({
          claimId: claim.id,
          actorUserId: claimant.user.id,
        });
        const lift = () =>
          ClaimsApplicationService.resolveSubmissionHold(
            claim.id,
            adminUser.user.id,
            'Outside the 14 days'
          );
        await lift();
        // Lifting the hold alone does not undo the withdrawal.
        expect((await load(claim.id)).lawFirmReleasedAt).toBeNull();
        const mark = (reason: string) =>
          ContractWithdrawalService.markNotEffective(
            claim.id,
            { id: adminUser.user.id },
            reason
          );
        await expect(mark('  ')).rejects.toThrow(/give the reason/);
        await mark('Received after the 14 days');
        // Nothing stands in the way any more, and still nobody released it.
        expect((await load(claim.id)).lawFirmReleasedAt).toBeNull();
        await expect(mark('again')).rejects.toThrow(/recorded already/);
        const [trail] = await testClient`
          SELECT
            (SELECT metadata->>'note' FROM claims.claim_workflow_states
              WHERE claim_id = ${claim.id}::uuid
                AND metadata->>'action' = 'withdrawal_not_effective') AS note,
            (SELECT details->>'reason' FROM shared.audit_logs
              WHERE resource_id = ${claim.id}
                AND action = 'contract_withdrawal_not_effective') AS audit`;
        expect(trail).toMatchObject({
          note: 'Received after the 14 days',
          audit: 'Received after the 14 days',
        });
      });

      it('migration 0067 can run again and keeps what is recorded', async () => {
        const claim = await released();
        await insertWithdrawal(testClient, claim.id);
        await testClient`UPDATE claims.contract_withdrawals
          SET not_effective_at = now(), not_effective_reason = 'late'
          WHERE claim_id = ${claim.id}::uuid`;
        const file = await readFile(
          'src/drizzle/migrations/0067_withdrawal_not_effective.sql',
          'utf8'
        );
        for (const stmt of file.split('--> statement-breakpoint'))
          await testClient.unsafe(stmt);
        const [row] = await testClient`
          SELECT not_effective_reason AS reason FROM claims.contract_withdrawals
          WHERE claim_id = ${claim.id}::uuid`;
        expect(row.reason).toBe('late');
      });

      it('a withdrawal next to another block is refused without repeating', async () => {
        // Not approved: the first block the release gate names is another one.
        const claim = await released({ reviewStatus: null });
        await insertWithdrawal(testClient, claim.id);
        const real = LawFirmService.recordCaseEvent.bind(LawFirmService);
        const calls = vi
          .spyOn(LawFirmService, 'recordCaseEvent')
          .mockImplementation(async (...args) => {
            if (calls.mock.calls.length > 5) throw new Error('repeats');
            return real(...args);
          });
        try {
          const res = await request(
            'POST',
            `/api/law-firm/claims/${claim.id}/events`,
            memberA.token,
            { event: 'submitted', date: '2026-09-10' }
          );
          expect(res.status).toBe(400);
          expect(calls.mock.calls.length).toBeLessThanOrEqual(2);
        } finally {
          calls.mockRestore();
        }
      });

      it('a withdrawal being saved at the same moment stops the filing', async () => {
        const claim = await released();
        let filing: Promise<Response>;
        await testClient.begin(async (tx) => {
          await insertWithdrawal(tx, claim.id);
          filing = request(
            'POST',
            `/api/law-firm/claims/${claim.id}/events`,
            memberA.token,
            { event: 'submitted', date: '2026-09-10' }
          );
          await new Promise((r) => setTimeout(r, 400));
        });
        expect((await filing!).status).toBe(400);
        expect((await load(claim.id)).lawFirmSubmittedAt).toBeNull();
      });

      it('a filing saved while the case is taken back keeps its pack', async () => {
        const claim = await released();
        const now = new Date();
        await testDb
          .update(claimsTable)
          .set({ lawFirmSubmittedAt: now, lawFirmSubmissionSavedAt: now })
          .where(eq(claimsTable.id, claim.id));
        // Read just before the filing was saved.
        const read = vi
          .spyOn(LawFirmService as any, 'getClaimRow')
          .mockResolvedValueOnce(claim);
        try {
          await expect(
            LawFirmService.withdrawRelease(claim.id, null, 'test')
          ).rejects.toThrow(/already sent/);
        } finally {
          read.mockRestore();
        }
        expect(await load(claim.id)).toMatchObject({
          lawFirmReleasedAt: claim.lawFirmReleasedAt,
          submissionPackS3Key: 'claims/test/submission-pack.pdf',
        });
      });

      it('filed first: the case stays as it is', async () => {
        const now = new Date();
        const claim = await released({
          lawFirmCaseState: 'submitted',
          lawFirmSubmittedAt: now,
          lawFirmSubmissionSavedAt: now,
        });
        await ClaimsApplicationService.updateClaimStatus(
          claim.id,
          'rejected',
          adminUser.user.id
        );
        expect((await load(claim.id)).lawFirmReleasedAt).not.toBeNull();
        expect(await firmSees(claim.id)).toMatchObject({
          listed: true,
          open: 200,
        });
      });
    });

    describe('around the posting', () => {
      const day = (offset: number) =>
        new Date(Date.now() + offset * 24 * 3600_000)
          .toISOString()
          .slice(0, 10);
      const postable = () =>
        makeClaim(claimant.user.id, {
          caseType: 'drv_refund',
          handlingRoute: 'law_firm',
          lawFirmId: firmA.id,
          lawFirmCaseState: 'downloaded',
          lawFirmAssignedAt: new Date(),
          lawFirmReleasedAt: new Date('2026-08-20T10:00:00Z'),
          submissionPackS3Key: 'claims/test/submission-pack.pdf',
        });
      const event = (id: string, body: object) =>
        request(
          'POST',
          `/api/law-firm/claims/${id}/events`,
          memberA.token,
          body
        );
      const post = (id: string, date: string) =>
        event(id, { event: 'submitted', date });
      const load = async (id: string) =>
        (
          await testClient`
            SELECT *, submission_date::text AS posted,
              next_client_update_due::text AS due
            FROM claims.claims WHERE id = ${id}::uuid`
        )[0];
      const drafts = (id: string) =>
        testClient`
          SELECT * FROM claims.client_update_tasks
          WHERE claim_id = ${id}::uuid AND template_key = 'M0'
          ORDER BY created_at`;
      const correct = (id: string, body: object, token = adminUser.token) =>
        request(
          'POST',
          `/api/admin/claims/${id}/law-firm/posting-date`,
          token,
          body
        );

      it('the age of the A1002 is checked again with the posting date', async () => {
        const claim = await postable();
        await addClaimFile(claim.id, 'certified_id_form');
        await dateA1002(claim.id, new Date('2026-06-09T10:00:00Z'));
        const open = () =>
          testDb
            .select({ title: staffTasks.title })
            .from(staffTasks)
            .where(
              and(
                eq(staffTasks.claimId, claim.id),
                eq(staffTasks.createdByRule, 'a1002_date'),
                eq(staffTasks.status, 'open')
              )
            );
        // Three months and a day: recorded all the same, staff get a task.
        expect((await post(claim.id, '2026-09-10')).status).toBe(200);
        expect(await open()).toEqual([
          { title: 'Posted with a certified A1002 that was too old' },
        ]);
        // ATLAES corrects the date: exactly three months.
        const fixed = await correct(claim.id, {
          date: '2026-09-09',
          reason: 'Read from the receipt',
        });
        expect(fixed.status).toBe(200);
        expect(await open()).toEqual([]);
      });

      it('a same-date repeat starts the client updates when the first save could not', async () => {
        const claim = await postable();
        const start = vi
          .spyOn(ClientUpdatesService, 'onSubmitted')
          .mockRejectedValueOnce(new Error('database away'));
        try {
          expect((await post(claim.id, '2026-09-10')).status).toBe(200);
          const failed = await load(claim.id);
          expect(failed.posted).toBeNull();

          const repeats = await Promise.all([
            post(claim.id, '2026-09-10'),
            post(claim.id, '2026-09-10'),
          ]);
          expect(repeats.map((r) => r.status)).toEqual([200, 200]);
          const healed = await load(claim.id);
          expect(healed.posted).toBe('2026-09-10');
          expect(healed.due).toBe('2026-10-08');
          expect(await drafts(claim.id)).toHaveLength(1);
          // No new access.
          expect(healed.law_firm_submission_saved_at).toEqual(
            failed.law_firm_submission_saved_at
          );
          await post(claim.id, '2026-09-10');
          expect(await drafts(claim.id)).toHaveLength(1);
        } finally {
          start.mockRestore();
        }
      });

      // The database pool has 10 connections: more parallel saves than that
      // must not leave the API waiting for itself.
      const answers = async (all: Promise<Response>[]) => {
        const late = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('the API hangs')), 8000)
        );
        const res = await Promise.race([Promise.all(all), late]);
        expect(res.map((r) => r.status)).toEqual(all.map(() => 200));
        const other = await Promise.race([
          request('GET', '/api/law-firm/claims', memberA.token),
          late,
        ]);
        expect(other.status).toBe(200);
      };

      it('survives 15 parallel saves on one case', async () => {
        const claim = await postable();
        const save = () =>
          Array.from({ length: 15 }, () => post(claim.id, '2026-09-10'));
        await answers(save());
        await answers(save());
        // Also when the schedule is still to be started.
        await testClient`DELETE FROM claims.client_update_tasks WHERE claim_id = ${claim.id}::uuid`;
        await testClient`UPDATE claims.claims SET submission_date = NULL WHERE id = ${claim.id}::uuid`;
        await answers(save());
        expect((await load(claim.id)).posted).toBe('2026-09-10');
        expect(await drafts(claim.id)).toHaveLength(1);
      }, 30_000);

      it('survives 15 parallel first postings on different cases', async () => {
        const claims = await Promise.all(
          Array.from({ length: 15 }, () => postable())
        );
        await answers(claims.map((c) => post(c.id, '2026-09-10')));
        for (const c of claims) {
          expect((await load(c.id)).posted).toBe('2026-09-10');
          expect(await drafts(c.id)).toHaveLength(1);
        }
      }, 30_000);

      it('a repeat repairs a first e-mail that could not be drafted', async () => {
        const claim = await postable();
        const name = `no_draft_${stamp}`;
        await testClient.unsafe(`
          CREATE FUNCTION claims.${name}() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN RAISE EXCEPTION 'no draft'; END $$;
          CREATE TRIGGER ${name} BEFORE INSERT ON claims.client_update_tasks
            FOR EACH ROW WHEN (NEW.claim_id = '${claim.id}')
            EXECUTE FUNCTION claims.${name}()`);
        try {
          expect((await post(claim.id, '2026-09-10')).status).toBe(200);
        } finally {
          await testClient.unsafe(`DROP FUNCTION claims.${name}() CASCADE`);
        }
        // Date and draft are saved together or not at all.
        expect((await load(claim.id)).posted).toBeNull();
        await post(claim.id, '2026-09-10');
        expect((await load(claim.id)).posted).toBe('2026-09-10');
        expect(await drafts(claim.id)).toHaveLength(1);

        // A case left without the draft by the earlier version.
        await testClient`DELETE FROM claims.client_update_tasks WHERE claim_id = ${claim.id}::uuid`;
        await post(claim.id, '2026-09-10');
        expect(await drafts(claim.id)).toHaveLength(1);
        // Sent or cancelled counts as drafted.
        await testClient`UPDATE claims.client_update_tasks SET status = 'cancelled' WHERE claim_id = ${claim.id}::uuid`;
        await post(claim.id, '2026-09-10');
        expect(await drafts(claim.id)).toHaveLength(1);
      });

      it('refuses the posting on a case that is not released', async () => {
        const claim = await postable();
        const release = (at: Date | null) =>
          testDb
            .update(claimsTable)
            .set({ lawFirmReleasedAt: at })
            .where(eq(claimsTable.id, claim.id));
        await release(null);
        const refused = await post(claim.id, '2026-09-10');
        expect(refused.status).toBe(400);
        expect((await refused.json()).error).toMatch(/not released/);
        expect((await load(claim.id)).law_firm_submitted_at).toBeNull();
        await release(new Date('2026-08-20T10:00:00Z'));
        expect((await post(claim.id, '2026-09-10')).status).toBe(200);
      });

      it('refuses the posting while ATLAES holds the case', async () => {
        const claim = await postable();
        const hold = (value: string | null) =>
          testClient`UPDATE claims.claims SET submission_hold = ${value} WHERE id = ${claim.id}::uuid`;
        await hold('manual_submission_required');
        const refused = await post(claim.id, '2026-09-10');
        expect(refused.status).toBe(400);
        expect((await refused.json()).error).toMatch(/on hold/);
        expect((await load(claim.id)).law_firm_submitted_at).toBeNull();

        await hold(null);
        expect((await post(claim.id, '2026-09-10')).status).toBe(200);
        // Already posted: the date stands, a repeat is still answered.
        await hold('manual_submission_required');
        expect((await post(claim.id, '2026-09-10')).status).toBe(200);
      });

      it('refuses a response dated in the future', async () => {
        const claim = await postable();
        await post(claim.id, '2026-09-10');
        const future = await event(claim.id, {
          event: 'response_received',
          date: day(3),
        });
        expect(future.status).toBe(400);
        expect((await future.json()).error).toMatch(/in the future/);
        expect((await load(claim.id)).law_firm_response_at).toBeNull();
        const ok = await event(claim.id, {
          event: 'response_received',
          date: '2026-10-01',
        });
        expect(ok.status).toBe(200);
      });

      it('ATLAES corrects the posting date with a reason, without opening the case', async () => {
        const claim = await postable();
        expect(
          (await correct(claim.id, { date: '2026-09-01', reason: 'Beleg' }))
            .status
        ).toBe(400); // nothing recorded yet
        await post(claim.id, '2026-09-10');
        await testDb
          .update(claimsTable)
          .set({
            lawFirmSubmissionSavedAt: new Date(Date.now() - 25 * 3600_000),
          })
          .where(eq(claimsTable.id, claim.id));
        // Fixed here: which milestone is next depends on today.
        const action = {
          id: 'a1',
          type: 'senior_review',
          label: 'Senior review',
          dueDate: '2027-03-10',
          owner: 'Trixie',
          status: 'open',
        };
        await testClient`
          UPDATE claims.claims SET next_office_action = ${testClient.json(action)}
          WHERE id = ${claim.id}::uuid`;
        const before = await load(claim.id);

        const reason = 'Posting receipt shows 1 September';
        for (const bad of [
          { date: '2026-09-01' },
          { date: '2026-09-01', reason: '   ' },
          { date: '2026-02-31', reason },
          { date: day(3), reason },
          { date: '2026-09-10', reason },
        ]) {
          expect((await correct(claim.id, bad)).status).toBe(400);
        }
        expect(
          (
            await correct(
              claim.id,
              { date: '2026-09-01', reason },
              memberA.token
            )
          ).status
        ).toBe(403);

        const res = await correct(claim.id, { date: '2026-09-01', reason });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          previousDate: '2026-09-10',
          correctedDate: '2026-09-01',
          nextClientUpdateDue: '2026-09-29',
          promiseKept: false,
        });
        const after = await load(claim.id);
        expect(String(after.law_firm_submitted_at).slice(0, 10)).toBe(
          '2026-09-01'
        );
        expect(after.posted).toBe('2026-09-01');
        expect(after.due).toBe('2026-09-29');
        expect(after.next_office_action.dueDate).toBe('2027-03-01');

        // The unsent first mail carries the corrected dates.
        const mails = await drafts(claim.id);
        expect(mails).toHaveLength(1);
        expect(mails[0].draft_body).toContain('1 September 2026');
        expect(mails[0].draft_body).toContain('29 September 2026');
        expect(mails[0].draft_body).not.toContain('10 September 2026');

        // Access is as before: over.
        expect(after.law_firm_submission_saved_at).toEqual(
          before.law_firm_submission_saved_at
        );
        expect(after.law_firm_rereleased_until).toBeNull();
        expect(
          (
            await request(
              'GET',
              `/api/law-firm/claims/${claim.id}`,
              memberA.token
            )
          ).status
        ).toBe(404);

        const [log] = await testClient`
          SELECT * FROM shared.audit_logs
          WHERE resource_id = ${claim.id}::uuid
            AND action = 'law_firm_posting_date_corrected'`;
        expect(log.user_id).toBe(adminUser.user.id);
        expect(log.details).toMatchObject({
          previousDate: '2026-09-10',
          correctedDate: '2026-09-01',
          reason,
        });
        const states = await testClient`
          SELECT metadata FROM claims.claim_workflow_states
          WHERE claim_id = ${claim.id}::uuid`;
        expect(
          states.find((s) => s.metadata.type === 'posting_date_corrected')
            ?.metadata
        ).toMatchObject({
          previousDate: '2026-09-10',
          correctedDate: '2026-09-01',
          reason,
          adminEmail: adminUser.user.email,
        });
      });

      it('a correction leaves an edited draft alone and blocks it until checked', async () => {
        const claim = await postable();
        await post(claim.id, '2026-09-10');
        const [draft] = await drafts(claim.id);
        const updates = (method: string, path: string, body?: object) =>
          request(
            method,
            `/api/admin/client-updates${path}`,
            adminUser.token,
            body
          );
        const preview = async () =>
          (
            await request(
              'GET',
              `/api/admin/claims/${claim.id}/law-firm/posting-date`,
              adminUser.token
            )
          ).json();
        expect(await preview()).toMatchObject({ editedDrafts: 0 });
        const text = `${draft.draft_body}\n\nPS: written by hand.`;
        await updates('PATCH', `/tasks/${draft.id}`, { draftBody: text });
        expect(await preview()).toMatchObject({ editedDrafts: 1 });

        const res = await correct(claim.id, {
          date: '2026-09-01',
          reason: 'Posting receipt',
        });
        expect(await res.json()).toMatchObject({
          draftsRebuilt: 0,
          draftsToCheck: 1,
        });
        expect((await drafts(claim.id))[0].draft_body).toBe(text);
        const [log] = await testClient`
          SELECT details FROM shared.audit_logs
          WHERE resource_id = ${claim.id}::uuid
            AND action = 'client_updates_draft_posting_date_changed'`;
        expect(log.details).toMatchObject({
          taskId: draft.id,
          edited: true,
          previousBody: text,
        });

        const send = () => updates('POST', `/tasks/${draft.id}/send`, {});
        const blocked = await send();
        expect(blocked.status).toBe(409);
        expect((await blocked.json()).problems.join()).toMatch(
          /Posting date changed from 10 September 2026 to 1 September 2026/
        );
        // Saving text is not the confirmation.
        await updates('PATCH', `/tasks/${draft.id}`, {
          draftBody: text.replaceAll('10 September', '1 September'),
        });
        expect((await send()).status).toBe(409);
        expect(
          (await updates('POST', `/tasks/${draft.id}/confirm-dates`)).status
        ).toBe(200);
        expect((await (await send()).json()).problems ?? []).not.toContainEqual(
          expect.stringMatching(/Posting date changed/)
        );
      });

      it('a correction keeps a client date that was already promised', async () => {
        const claim = await postable();
        await post(claim.id, '2026-09-10');
        await testClient`
          UPDATE claims.client_update_tasks
          SET status = 'sent', promised_update_date = '2026-10-08'
          WHERE claim_id = ${claim.id}::uuid AND template_key = 'M0'`;
        const res = await correct(claim.id, {
          date: '2026-09-14',
          reason: 'Typing mistake',
        });
        expect(await res.json()).toMatchObject({ promiseKept: true });
        const row = await load(claim.id);
        expect(row.posted).toBe('2026-09-14');
        expect(row.due).toBe('2026-10-08');
      });

      const updates = (method: string, path: string, body?: object) =>
        request(
          method,
          `/api/admin/client-updates${path}`,
          adminUser.token,
          body
        );
      const submitted = (id: string, body: object) =>
        updates('POST', `/claims/${id}/submitted`, body);
      const audits = (id: string, action: string) =>
        testClient`
          SELECT * FROM shared.audit_logs
          WHERE resource_id = ${id}::uuid AND action = ${action}
          ORDER BY created_at`;

      it('ops cannot give a firm case a second posting date', async () => {
        const claim = await postable();
        await post(claim.id, '2026-09-10');
        for (const body of [
          { submissionDate: '2026-09-01' },
          { submissionDate: '2026-09-01', reason: 'Posting receipt' },
        ]) {
          const refused = await submitted(claim.id, body);
          expect(refused.status).toBe(400);
          expect((await refused.json()).error).toMatch(/Correct posting date/);
        }
        const row = await load(claim.id);
        expect(row.posted).toBe('2026-09-10');
        expect(row.due).toBe('2026-10-08');
        expect(await drafts(claim.id)).toHaveLength(1);
        expect(
          (await submitted(claim.id, { submissionDate: '2026-09-10' })).status
        ).toBe(200);
        expect(await drafts(claim.id)).toHaveLength(1);
      });

      it('ops move a date they recorded themselves, with a reason', async () => {
        const claim = await postable();
        expect(
          (await submitted(claim.id, { submissionDate: '2026-09-10' })).status
        ).toBe(200);
        const [first] = await audits(claim.id, 'client_updates_submitted');
        expect(first.user_id).toBe(adminUser.user.id);

        const reason = 'Posting receipt';
        for (const bad of [
          { submissionDate: '2026-09-01' },
          { submissionDate: '2026-09-01', reason: '  ' },
          { submissionDate: '2026-02-31', reason },
          { submissionDate: day(3), reason },
        ]) {
          expect((await submitted(claim.id, bad)).status).toBe(400);
        }
        const moved = await submitted(claim.id, {
          submissionDate: '2026-09-01',
          reason,
        });
        expect(moved.status).toBe(200);
        expect(await moved.json()).toMatchObject({
          submissionDate: '2026-09-01',
          nextClientUpdateDue: '2026-09-29',
        });
        const mails = await drafts(claim.id);
        expect(mails).toHaveLength(1);
        expect(mails[0].draft_body).toContain('29 September 2026');
        const [log] = await audits(claim.id, 'client_updates_submission_moved');
        expect(log.user_id).toBe(adminUser.user.id);
        expect(log.details).toMatchObject({
          previousSubmissionDate: '2026-09-10',
          submissionDate: '2026-09-01',
          reason,
        });

        // The firm's own posting then moves the same draft, too.
        expect((await post(claim.id, '2026-09-03')).status).toBe(200);
        expect((await load(claim.id)).posted).toBe('2026-09-03');
        const after = await drafts(claim.id);
        expect(after).toHaveLength(1);
        expect(after[0].draft_body).toContain('1 October 2026');
      });

      it('a request cannot clear the block on an edited draft', async () => {
        const claim = await postable();
        await post(claim.id, '2026-09-10');
        const [draft] = await drafts(claim.id);
        await updates('PATCH', `/tasks/${draft.id}`, {
          draftBody: `${draft.draft_body}\n\nPS: written by hand.`,
        });
        await correct(claim.id, { date: '2026-09-01', reason: 'Receipt' });
        await updates('PATCH', `/tasks/${draft.id}`, {
          variables: { __postingDateChanged: null, __other: 'x' },
        });
        const [after] = await drafts(claim.id);
        expect(after.variables.__postingDateChanged).toBe(
          '10 September 2026 to 1 September 2026'
        );
        expect(after.variables).not.toHaveProperty('__other');
        expect(
          (await updates('POST', `/tasks/${draft.id}/send`, {})).status
        ).toBe(409);
      });

      it('a first e-mail moved to another template is not drafted again', async () => {
        const claim = await postable();
        await post(claim.id, '2026-09-10');
        const [draft] = await drafts(claim.id);
        expect(
          (await updates('PATCH', `/tasks/${draft.id}`, { templateKey: 'M1' }))
            .status
        ).toBe(200);
        await post(claim.id, '2026-09-10');
        expect(await drafts(claim.id)).toHaveLength(0);
      });

      describe('a correction while the e-mail is being sent', () => {
        // Recent, so that the promised date (+ 28 days) is still ahead.
        const daysAgo = (n: number) =>
          new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
        const prepared = async (edited: boolean) => {
          const claim = await postable();
          await testClient`
            UPDATE claims.claims SET pension_office = 'DRV Bund'
            WHERE id = ${claim.id}::uuid`;
          await post(claim.id, daysAgo(10));
          const [draft] = await drafts(claim.id);
          expect(draft.unresolved_placeholders).toEqual([]);
          if (edited)
            await updates('PATCH', `/tasks/${draft.id}`, {
              draftBody: `${draft.draft_body}\n\nPS: written by hand.`,
            });
          return { claim, draft };
        };
        const fix = async (id: string) => {
          const res = await correct(id, {
            date: daysAgo(15),
            reason: 'Receipt',
          });
          expect(res.status).toBe(200);
        };

        it.each([true, false])(
          'saved just before it leaves: the old text stays here (edited: %s)',
          async (edited) => {
            const { claim, draft } = await prepared(edited);
            const mail = vi.spyOn(clientMail, 'sendClientUpdateEmail');
            const signer = OpsSettingsService.payoutSigner;
            const late = vi
              .spyOn(OpsSettingsService, 'payoutSigner')
              .mockImplementationOnce(async () => {
                await fix(claim.id);
                return signer.call(OpsSettingsService);
              });
            try {
              const res = await updates(
                'POST',
                `/tasks/${draft.id}/send`,
                asShown(draft.draft_body)
              );
              expect(res.status).toBe(409);
              expect((await res.json()).problems.join()).toMatch(
                edited ? /Posting date changed/ : /draft changed/
              );
              expect(mail).not.toHaveBeenCalled();
              expect((await drafts(claim.id))[0].status).toBe('open');
            } finally {
              late.mockRestore();
              mail.mockRestore();
            }
          }
        );

        it('saved while it leaves: a failed delivery comes back flagged', async () => {
          const { claim, draft } = await prepared(true);
          const mail = vi
            .spyOn(clientMail, 'sendClientUpdateEmail')
            .mockImplementationOnce(async () => {
              // A second click meanwhile does not send it twice.
              expect(
                (
                  await updates(
                    'POST',
                    `/tasks/${draft.id}/send`,
                    asShown(draft.draft_body)
                  )
                ).status
              ).toBe(400);
              await fix(claim.id);
              return false;
            });
          try {
            const send = () =>
              updates(
                'POST',
                `/tasks/${draft.id}/send`,
                asShown(draft.draft_body)
              );
            const failed = await send();
            expect(failed.status).toBe(409);
            expect((await failed.json()).problems.join()).toMatch(
              /delivery failed/
            );
            expect((await drafts(claim.id))[0].status).toBe('open');
            expect((await (await send()).json()).problems.join()).toMatch(
              /Posting date changed/
            );
            expect(mail).toHaveBeenCalledTimes(1);

            // An error on the way also gives the draft back.
            await updates('POST', `/tasks/${draft.id}/confirm-dates`);
            mail.mockRejectedValueOnce(new Error('mail server away'));
            expect((await send()).status).toBe(500);
            expect((await drafts(claim.id))[0].status).toBe('open');
          } finally {
            mail.mockRestore();
          }
        });

        it('the daily run gives back a draft a crash left in sending', async () => {
          const { claim, draft } = await prepared(false);
          const leave = (minutes: number) =>
            testClient`
              UPDATE claims.client_update_tasks
              SET status = 'sending',
                updated_at = now() - ${minutes} * interval '1 minute'
              WHERE id = ${draft.id}::uuid`;
          await leave(5);
          await ClientUpdatesService.runDaily();
          expect((await drafts(claim.id))[0].status).toBe('sending');
          await leave(90);
          await ClientUpdatesService.runDaily();
          expect((await drafts(claim.id))[0].status).toBe('open');
          expect(
            await audits(claim.id, 'client_updates_send_interrupted')
          ).toHaveLength(1);
          // The admin app shows a note on it.
          expect((await drafts(claim.id))[0].variables).toMatchObject({
            __sendInterrupted: 'true',
          });
        });

        it('the note about a cut-off sending goes once staff act', async () => {
          const { claim, draft } = await prepared(false);
          const cutOff = async () => {
            await testClient`
              UPDATE claims.client_update_tasks
              SET status = 'sending', updated_at = now() - interval '90 minutes'
              WHERE id = ${draft.id}::uuid`;
            await ClientUpdatesService.runDaily();
          };
          const note = async () =>
            (await drafts(claim.id))[0].variables?.__sendInterrupted;
          const before = (await drafts(claim.id))[0];
          await cutOff();
          expect(await note()).toBe('true');
          const saved = await updates('PATCH', `/tasks/${draft.id}`, {
            draftSubject: 'Checked by staff',
          });
          expect(saved.status).toBe(200);
          expect(await note()).toBeUndefined();
          // Everything else on the draft stays.
          expect((await drafts(claim.id))[0].variables).toEqual(
            before.variables
          );

          await cutOff();
          expect(await note()).toBe('true');
          const mail = vi
            .spyOn(clientMail, 'sendClientUpdateEmail')
            .mockResolvedValue(true);
          try {
            const sent = await updates(
              'POST',
              `/tasks/${draft.id}/send`,
              asShown(draft.draft_body)
            );
            expect(sent.status).toBe(200);
          } finally {
            mail.mockRestore();
          }
          const row = (await drafts(claim.id))[0];
          expect(row.status).toBe('sent');
          expect(row.variables).toEqual(before.variables);
        });

        it.each([
          ['closed', `status = 'rejected'`],
          ['stopped', 'client_update_stopped_at = now()'],
        ])(
          'a routine draft of a case %s meanwhile is not offered again',
          async (_name, set) => {
            const { claim, draft } = await prepared(false);
            const end = () =>
              testClient.unsafe(
                `UPDATE claims.claims SET ${set} WHERE id = '${claim.id}'`
              );
            const mail = vi
              .spyOn(clientMail, 'sendClientUpdateEmail')
              .mockImplementationOnce(async () => {
                await end();
                return false;
              });
            try {
              await updates(
                'POST',
                `/tasks/${draft.id}/send`,
                asShown(draft.draft_body)
              );
              expect((await drafts(claim.id))[0].status).toBe('cancelled');
              // The same after a crash; an answer to a contact stays.
              await testClient`
                UPDATE claims.client_update_tasks
                SET status = 'sending', updated_at = now() - interval '2 hours'
                WHERE id = ${draft.id}::uuid`;
              await ClientUpdatesService.runDaily();
              expect((await drafts(claim.id))[0].status).toBe('cancelled');
              await testClient`
                UPDATE claims.client_update_tasks
                SET status = 'sending', trigger = 'contact',
                  updated_at = now() - interval '2 hours'
                WHERE id = ${draft.id}::uuid`;
              await ClientUpdatesService.runDaily();
              expect((await drafts(claim.id))[0].status).toBe('open');
              expect(mail).toHaveBeenCalledTimes(1);
            } finally {
              mail.mockRestore();
            }
          }
        );
      });
    });

    it('cannot record events on another firm’s case', async () => {
      const res = await request(
        'POST',
        `/api/law-firm/claims/${claimB.id}/events`,
        memberA.token,
        { event: 'closed' }
      );
      expect(res.status).toBe(404);
    });
  });

  describe('file number', () => {
    it('refuses the pack download until the Aktenzeichen is saved', async () => {
      const res = await request(
        'GET',
        `/api/law-firm/claims/${claimA.id}/package`,
        memberA.token
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('Aktenzeichen');
    });

    const makeFirmCase = (extra: Record<string, unknown> = {}) =>
      makeClaim(claimant.user.id, {
        handlingRoute: 'law_firm',
        lawFirmId: firmA.id,
        lawFirmCaseState: 'new',
        lawFirmAssignedAt: new Date(),
        lawFirmReleasedAt: new Date(),
        ...extra,
      });
    const withPack = {
      lawFirmRef: '06152-26',
      lawFirmCaseState: 'downloaded',
      lawFirmDownloadedAt: new Date('2026-09-08T09:00:00Z'),
      submissionPackS3Key: 'claims/test/pack-old.pdf',
      submissionPackGeneratedAt: new Date('2026-09-08T09:00:00Z'),
      submissionPackManifest: { totalPages: 12 },
    };
    const saveRef = (id: string, lawFirmRef: string) =>
      request('PUT', `/api/law-firm/claims/${id}/reference`, memberA.token, {
        lawFirmRef,
      });
    const rowOf = async (id: string) =>
      (
        await testDb.select().from(claimsTable).where(eq(claimsTable.id, id))
      )[0];
    const listed = async (id: string) =>
      (
        await (
          await request('GET', '/api/law-firm/claims?limit=100', memberA.token)
        ).json()
      ).claims.find((c: { id: string }) => c.id === id);

    describe('ATLAES hears that no pack can be built', () => {
      let send: MockInstance<typeof mail.sendOpsLawFirmActivityEmail>;
      const address = env.OPS_NOTIFICATION_EMAIL;
      beforeEach(() => {
        env.OPS_NOTIFICATION_EMAIL = 'ops@example.com';
        send = vi
          .spyOn(mail, 'sendOpsLawFirmActivityEmail')
          .mockResolvedValue(true);
      });
      afterEach(() => {
        env.OPS_NOTIFICATION_EMAIL = address;
        send.mockRestore();
      });

      const incomplete = () =>
        makeFirmCase({ caseType: 'drv_refund', lawFirmRef: '06152-26' });
      const reported = async (id: string) =>
        (
          await (
            await request('GET', `/api/law-firm/claims/${id}`, memberA.token)
          ).json()
        ).claim.pack.missingDataReported;
      const download = async (id: string) => {
        const res = await request(
          'GET',
          `/api/law-firm/claims/${id}/package`,
          memberA.token
        );
        expect(res.status).toBe(400);
        return (await res.json()).error as string;
      };
      const markers = (id: string) => testClient`
        SELECT id, details->>'state' AS state FROM shared.audit_logs
        WHERE resource_id = ${id} AND action = 'law_firm_notice_data_missing'`;
      const anHourPasses = (id: string) => testClient`
        UPDATE shared.audit_logs
        SET details = jsonb_set(details::jsonb, '{triedAt}',
          to_jsonb((now() - interval '61 minutes')::text))
        WHERE resource_id = ${id} AND action = 'law_firm_notice_data_missing'`;

      it('once per set of missing data', async () => {
        const { id } = await incomplete();
        const error = await download(id);
        expect(error).toMatch(/case data incomplete.*passport number/);
        expect(error).toContain('ATLAES has been informed');
        await download(id);
        expect(await reported(id)).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        const lines = (n: number) =>
          send.mock.calls[n][0].detailLines.join(' ');
        expect(lines(0)).toContain('passport number');

        // Another set of missing data is another notice.
        await testDb
          .update(claimsTable)
          .set({ passportNumber: 'X1234567' })
          .where(eq(claimsTable.id, id));
        await Promise.all([download(id), download(id)]);
        expect(send).toHaveBeenCalledTimes(2);
        expect(lines(1)).not.toContain('passport');
      });

      it('a failed notice is retried after an hour, in the same row', async () => {
        send.mockResolvedValue(false);
        const { id } = await incomplete();
        expect(await reported(id)).toBe(false);
        expect(await reported(id)).toBe(false);
        expect(await download(id)).not.toContain('has been informed');
        expect(send).toHaveBeenCalledTimes(1);

        await anHourPasses(id);
        send.mockResolvedValue(true);
        expect(await reported(id)).toBe(true);
        expect(await reported(id)).toBe(true);
        expect(send).toHaveBeenCalledTimes(2);
        const rows = await markers(id);
        expect(rows.map((r) => r.state)).toEqual(['sent']);
      });

      it('without an address: one marker, sent once there is one', async () => {
        env.OPS_NOTIFICATION_EMAIL = '';
        const { id } = await incomplete();
        expect(await reported(id)).toBe(false);
        await anHourPasses(id);
        expect(await reported(id)).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect((await markers(id)).map((r) => r.state)).toEqual(['no_address']);

        env.OPS_NOTIFICATION_EMAIL = 'ops@example.com';
        expect(await reported(id)).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect((await markers(id)).map((r) => r.state)).toEqual(['sent']);
      });

      it('a slow mail service does not hold up the page', async () => {
        let deliver: (sent: boolean) => void = () => undefined;
        send.mockImplementation(
          () => new Promise<boolean>((resolve) => (deliver = resolve))
        );
        const { id } = await incomplete();
        const start = Date.now();
        expect(await reported(id)).toBe(false);
        expect(Date.now() - start).toBeLessThan(4000);
        // Still under way: not sent a second time, and not claimed as sent.
        expect(await reported(id)).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
        deliver(true);
        await vi.waitFor(async () => expect(await reported(id)).toBe(true));
        expect(send).toHaveBeenCalledTimes(1);
      });
    });

    it('takes the same number twice, with a warning while both cases are open', async () => {
      const first = await makeFirmCase({ lawFirmRef: 'DUP/77-26' });
      const second = await makeFirmCase();
      const flag = async (id: string) =>
        (
          await (
            await request('GET', `/api/law-firm/claims/${id}`, memberA.token)
          ).json()
        ).claim.aktenzeichenDuplicate;
      expect(await flag(first.id)).toBe(false);
      const res = await saveRef(second.id, 'dup 77-26');
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ duplicate: true });
      expect(await flag(first.id)).toBe(true);
      expect(await flag(second.id)).toBe(true);
      await testDb
        .update(claimsTable)
        .set({ status: 'rejected' })
        .where(eq(claimsTable.id, first.id));
      expect(await flag(second.id)).toBe(false);
    });

    it('refuses invisible and unprintable characters, tidies spaces', async () => {
      const claim = await makeFirmCase();
      for (const v of ['\u200b', '06152\u200b-26', '\u202e06152-26', '案-12']) {
        const res = await saveRef(claim.id, v);
        expect(res.status, JSON.stringify(v)).toBe(400);
        expect((await res.json()).error).toMatch(/cannot be printed/);
      }
      const res = await saveRef(claim.id, ' KC   12 / 26 ');
      expect((await res.json()).lawFirmRef).toBe('KC 12 / 26');
    });

    it.each([
      ['ended', { status: 'rejected' }, /has ended/],
      ['on hold', { submissionHold: 'manual_submission_required' }, /on hold/],
    ])(
      'a case %s keeps its number and its pack',
      async (_name, stop, message) => {
        const claim = await makeFirmCase({ ...withPack, ...stop });
        const res = await saveRef(claim.id, '06999-26');
        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(message);
        expect(await rowOf(claim.id)).toMatchObject({
          lawFirmRef: '06152-26',
          submissionPackS3Key: 'claims/test/pack-old.pdf',
        });
      }
    );

    it('rejects a blank or multi-line reference', async () => {
      const claim = await makeFirmCase();
      for (const v of ['', '   ', '1\n2', 'x'.repeat(101)])
        expect((await saveRef(claim.id, v)).status, v).toBe(400);
      expect((await rowOf(claim.id)).lawFirmRef).toBeNull();
    });

    it.each(['2026/0815-KC', '00001-26', 'AZ 7.12 (b)'])(
      'accepts the firm’s own format %s unchanged',
      async (az) => {
        const claim = await makeFirmCase();
        const res = await saveRef(claim.id, ` ${az} `);
        expect(res.status).toBe(200);
        expect((await res.json()).lawFirmRef).toBe(az);
        expect((await rowOf(claim.id)).lawFirmRef).toBe(az);
        expect(await listed(claim.id)).toMatchObject({
          lawFirmRef: az,
          packFrozen: false,
          downloadedAt: null,
          firmSubmittedAt: null,
          availableUntil: null,
          onHold: false,
        });
      }
    );

    it('a change after the download supersedes the pack and keeps its history', async () => {
      const claim = await makeFirmCase(withPack);
      expect((await saveRef(claim.id, '06999-26')).status).toBe(200);
      expect(await rowOf(claim.id)).toMatchObject({
        lawFirmRef: '06999-26',
        submissionPackS3Key: null,
        submissionPackManifest: null,
        // Still a case whose pack the firm has.
        lawFirmDownloadedAt: withPack.lawFirmDownloadedAt,
        lawFirmCaseState: 'downloaded',
      });
      const history = {
        previousRef: '06152-26',
        lawFirmRef: '06999-26',
        supersededPack: {
          s3Key: 'claims/test/pack-old.pdf',
          generatedAt: '2026-09-08T09:00:00.000Z',
        },
      };
      const [log] = await testClient`
        SELECT details FROM shared.audit_logs
        WHERE resource_id = ${claim.id}
          AND action = 'law_firm_reference_set'`;
      expect(
        typeof log.details === 'string' ? JSON.parse(log.details) : log.details
      ).toMatchObject(history);
      const [state] = await testClient`
        SELECT metadata FROM claims.claim_workflow_states
        WHERE claim_id = ${claim.id}::uuid
        ORDER BY created_at DESC LIMIT 1`;
      expect(
        typeof state.metadata === 'string'
          ? JSON.parse(state.metadata)
          : state.metadata
      ).toMatchObject({ event: 'reference_set', ...history });

      // The old file is not what gets posted: a current download first.
      const post = await request(
        'POST',
        `/api/law-firm/claims/${claim.id}/events`,
        memberA.token,
        { event: 'submitted', date: '2026-09-10' }
      );
      expect(post.status).toBe(400);
      expect((await post.json()).error).toMatch(/download the submission/);
    });

    it('saving the same number again leaves the pack alone', async () => {
      const claim = await makeFirmCase(withPack);
      expect((await saveRef(claim.id, ' 06152-26 ')).status).toBe(200);
      expect((await rowOf(claim.id)).submissionPackS3Key).toBe(
        'claims/test/pack-old.pdf'
      );
    });

    it('a posted pack is never rewritten', async () => {
      const claim = await makeFirmCase({
        ...withPack,
        lawFirmCaseState: 'submitted',
        lawFirmSubmittedAt: new Date('2026-09-10T12:00:00Z'),
        lawFirmSubmissionSavedAt: new Date(),
      });
      const res = await saveRef(claim.id, '06999-26');
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/already posted/);
      expect(await rowOf(claim.id)).toMatchObject({
        lawFirmRef: '06152-26',
        submissionPackS3Key: 'claims/test/pack-old.pdf',
      });
      const until = new Date((await listed(claim.id)).availableUntil).getTime();
      expect(until - Date.now()).toBeGreaterThan(23.9 * 3600_000);
    });

    it('an ended claim: the posting is still recorded after a changed number', async () => {
      const claim = await makeFirmCase(withPack);
      expect((await saveRef(claim.id, '06999-26')).status).toBe(200);
      await testDb
        .update(claimsTable)
        .set({ status: 'rejected' })
        .where(eq(claimsTable.id, claim.id));
      const post = await request(
        'POST',
        `/api/law-firm/claims/${claim.id}/events`,
        memberA.token,
        { event: 'submitted', date: '2026-09-10' }
      );
      expect(post.status).toBe(200);
      expect((await rowOf(claim.id)).lawFirmSubmittedAt).not.toBeNull();
    });

    it('sets the reference and keeps it on the claim', async () => {
      const res = await request(
        'PUT',
        `/api/law-firm/claims/${claimA.id}/reference`,
        memberA.token,
        { lawFirmRef: ' 06152-26 ' }
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.lawFirmRef).toBe('06152-26');
      // Package regeneration needs a signature + passport; the test claim
      // has neither, so the reference is stored but nothing is rendered.
      expect(body.regenerated).toBe(false);

      const detail = await (
        await request('GET', `/api/law-firm/claims/${claimA.id}`, memberA.token)
      ).json();
      expect(detail.claim.lawFirmRef).toBe('06152-26');
      expect(detail.claim.aktenzeichenValid).toBe(true);
      expect(detail.claim.download.allowed).toBe(true);
    });

    it('reports a generation problem as a 400, not a crash', async () => {
      // Gate passes now, but the bAV package cannot be rendered without a
      // signature and passport → "Invalid download: …".
      const res = await request(
        'GET',
        `/api/law-firm/claims/${claimA.id}/package`,
        memberA.token
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/^Invalid download/);
    });
  });

  describe('correspondence', () => {
    it('rejects oversized and wrong-type files, accepts a PDF', async () => {
      const bad = new FormData();
      bad.append('file', new File(['x'], 'note.txt', { type: 'text/plain' }));
      const badRes = await request(
        'POST',
        `/api/law-firm/claims/${claimA.id}/correspondence`,
        memberA.token,
        bad
      );
      expect(badRes.status).toBe(400);

      const good = new FormData();
      good.append(
        'file',
        new File(['%PDF-1.4 test'], 'antwort.pdf', { type: 'application/pdf' })
      );
      good.append('note', 'Provider asks for the employer consent');
      good.append('receivedDate', '2026-09-12');
      const res = await request(
        'POST',
        `/api/law-firm/claims/${claimA.id}/correspondence`,
        memberA.token,
        good
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.correspondence.direction).toBe('provider_in');
      expect(body.correspondence.document.fileName).toBe('antwort.pdf');

      // Ops can read it through the admin API.
      const adminRes = await request(
        'GET',
        `/api/admin/claims/${claimA.id}/correspondence`,
        adminUser.token
      );
      expect(adminRes.status).toBe(200);
      const adminBody = await adminRes.json();
      expect(adminBody.correspondence).toHaveLength(1);
      expect(adminBody.correspondence[0].note).toMatch(/employer consent/);
    });
  });

  describe('admin invitations', () => {
    it('creates a law_firm user with membership; an admin keeps admin', async () => {
      const email = `test-lawfirm-invitee-${stamp}@example.com`;
      const res = await request(
        'POST',
        `/api/admin/law-firms/${firmA.id}/members`,
        adminUser.token,
        { email, firstName: 'Katja', lastName: 'Chudoba' }
      );
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.member.lawFirmId).toBe(firmA.id);
      created.userIds.push(body.member.userId);

      const invitee = await testClient`
        SELECT role FROM shared.users WHERE email = ${email}
      `;
      expect(invitee[0].role).toBe('law_firm');

      // Developer privilege: an admin can be added and keeps admin, and
      // the portal then lets them in through the membership.
      const asAdmin = await request(
        'POST',
        `/api/admin/law-firms/${firmA.id}/members`,
        adminUser.token,
        { email: adminUser.user.email, firstName: 'A', lastName: 'B' }
      );
      expect(asAdmin.status).toBe(201);
      // The invite link continues to the portal, not the admin home.
      const { member: adminMember } = await asAdmin.json();
      expect(adminMember.magicLinkUrl).toMatch(
        /\/auth\/magic-link\?token=[^&]+&redirect=%2Fportal$/
      );
      const adminRow = await testClient`
        SELECT role FROM shared.users WHERE id = ${adminUser.user.id}::uuid
      `;
      expect(adminRow[0].role).toBe('admin');
      const portal = await request('GET', '/api/law-firm/me', adminUser.token);
      expect(portal.status).toBe(200);
      expect((await portal.json()).firm.id).toBe(firmA.id);
    });

    it('is not reachable by law-firm users', async () => {
      const res = await request(
        'GET',
        `/api/admin/law-firms/${firmA.id}/members`,
        memberA.token
      );
      expect(res.status).toBe(403);
    });
  });
});
