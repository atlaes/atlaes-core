/**
 * Staff roles on the admin API against PostgreSQL (migration 0066). The
 * routers are mounted as in src/index.ts, so the blanket /api/admin gate
 * and each router's own guard both run.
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
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { Hono } from 'hono';
import { randomUUID } from 'crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  lawFirmMembers,
  documents,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import {
  fundsReceipts,
  invoices,
  payoutLines,
  statementImports,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { PayoutFlowService } from '../services/payout-flow';
import { todayBerlin } from '../services/payout-flow/deadlines';
import * as extraction from '../services/drv-refund-decision-extraction';
import { deps as letterDeps } from '../services/law-firm-letters';
import { StaffRolesService } from '../services/staff-roles';
import { StatementImportService } from '../services/statement-import';
import type { StaffRole } from '../utils/staff-roles';
import admin from './admin';
import auth from './auth';
import authTwoFactor from './auth-2fa';
import clientUpdatesAdmin from './client-updates-admin';
import { adminEligibilityExclusions } from './eligibility-exclusions';
import integrationsAdmin from './integrations-admin';
import lawFirm from './law-firm';
import { adminLetters } from './law-firm-letters';
import { adminPayouts } from './law-firm-payouts';
import partnersAdmin from './partners-admin';
import payoutAdmin from './payout-admin';
import staffAdmin from './staff-admin';

const tag = Math.random().toString(36).slice(2, 8);
const NIL = randomUUID();
const app = new Hono();
app.route('/api/auth/2fa', authTwoFactor);
app.route('/api/auth', auth);
app.route('/api/admin', admin);
app.route('/api/law-firm', lawFirm);
app.route('/api/admin/letters', adminLetters);
app.route('/api/admin/payouts', adminPayouts);
app.route('/api/admin/client-updates', clientUpdatesAdmin);
app.route('/api/admin/payout', payoutAdmin);
app.route('/api/admin/integrations', integrationsAdmin);
app.route('/api/admin/eligibility-exclusions', adminEligibilityExclusions);
app.route('/api/admin/partners', partnersAdmin);
app.route('/api/admin/staff', staffAdmin);

type Who = StaffRole | 'unassigned';
const ids = {} as Record<Who | 'client', string>;
const tokens = {} as Record<Who | 'client', string>;
let claimId = '';
let otherClaimId = '';
let firmId = '';
let importId = '';

async function makeUser(who: Who | 'client') {
  const role = who === 'client' ? 'user' : 'admin';
  const [u] = await db
    .insert(users)
    .values({
      email: `staff-${who}-${tag}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  ids[who] = u.id;
  tokens[who] = AuthService.generateTokens({
    userId: u.id,
    email: u.email,
    emailVerified: true,
    role,
  }).accessToken;
}

const call = (
  who: Who | 'client',
  method: string,
  path: string,
  body?: unknown
) =>
  app.request(`/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const json = async (res: Response) => (await res.json()) as any;

const extraClaims: string[] = [];
async function makeClaim(lastName: string): Promise<string> {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      status: 'processing',
      firstName: 'Mei',
      lastName,
      currentCountry: 'Japan',
      lawFirmId: firmId,
    })
    .returning();
  extraClaims.push(row.id);
  return row.id;
}

const recordDecision = (claim: string, refundAmountEur: number | null) =>
  PayoutFlowService.recordDecision(
    claim,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'b.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: '2026-12-02',
      refundAmountEur,
      runExtraction: false,
      publish: true,
      source: 'admin',
      confirmRefundDecision: true,
    },
    { id: ids.manager }
  );

const reassignments = (claimIds: string[]) =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, 'payout_funds_reassigned'),
        inArray(auditLogs.resourceId, claimIds)
      )
    );

const officeAction = (label: string) => ({
  type: 'status_enquiry' as const,
  label,
  dueDate: '2027-01-15',
  owner: 'Caller',
});

beforeAll(async () => {
  for (const who of [
    'manager',
    'case_manager',
    'caller',
    'unassigned',
    'client',
  ] as const)
    await makeUser(who);
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Staff Test ${tag}` } as typeof lawFirms.$inferInsert)
    .returning();
  firmId = firm.id;
  claimId = await makeClaim('Tanaka');
  otherClaimId = await makeClaim('Unlisted');
});

beforeEach(async () => {
  for (const role of ['manager', 'case_manager', 'caller'] as const)
    await db
      .insert(staffRoles)
      .values({ userId: ids[role], role })
      .onConflictDoUpdate({ target: staffRoles.userId, set: { role } });
  await db.delete(staffRoles).where(eq(staffRoles.userId, ids.unassigned));
});

afterAll(async () => {
  const all = Object.values(ids);
  await db.delete(invoices).where(inArray(invoices.claimId, extraClaims));
  await db
    .delete(fundsReceipts)
    .where(inArray(fundsReceipts.claimId, extraClaims));
  if (importId) {
    await db
      .delete(statementLines)
      .where(eq(statementLines.importId, importId));
    await db.delete(statementImports).where(eq(statementImports.id, importId));
  }
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, extraClaims));
  await db.delete(lawFirmLetters).where(eq(lawFirmLetters.lawFirmId, firmId));
  await db.delete(claimsTable).where(inArray(claimsTable.id, extraClaims));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db.delete(users).where(inArray(users.id, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

// Requests with an unknown id or an invalid body: past the guard they
// answer 200/400/404, never 403, and change nothing.
const MANAGER_ONLY: [method: string, path: string, body?: unknown][] = [
  ['GET', '/admin/staff'],
  ['PUT', `/admin/staff/${NIL}/role`, {}],
  ['GET', '/admin/integrations/ops-settings'],
  ['PUT', '/admin/integrations/ops-settings/nope', {}],
  ['GET', '/admin/integrations/payout-accounts'],
  ['PUT', '/admin/integrations/payout-accounts/nope', {}],
  ['POST', '/admin/integrations/payout-accounts/nope/confirm-holder', {}],
  ['GET', '/admin/integrations/lexoffice'],
  ['PUT', '/admin/integrations/lexoffice', {}],
  ['GET', '/admin/eligibility-exclusions/stats'],
  ['GET', '/admin/partners/report?quarter=2026-Q4'],
  ['GET', '/admin/partners/introductions'],
  ['POST', '/admin/partners/introductions', {}],
  ['POST', '/admin/partners/introductions/import', {}],
  ['PUT', `/admin/partners/claims/${NIL}/attribution`, {}],
  ['GET', `/admin/law-firms/${NIL}/members`],
  ['POST', `/admin/law-firms/${NIL}/members`, {}],
  ['DELETE', `/admin/law-firms/${NIL}/members/${NIL}`],
  // No route of its own yet; the guard covers everything below members.
  ['PATCH', `/admin/law-firms/${NIL}/members/${NIL}/rights`, {}],
  ['DELETE', '/auth/2fa/admin/users/nope'],
  ['PUT', '/auth/2fa/admin/firms/nope/ip-allowlist', {}],
  ['GET', '/admin/payouts/small-refunds.csv'],
  ['POST', `/admin/payout/releases/${NIL}/cancel`, { reason: 'x' }],
  ['POST', `/admin/payout/releases/${NIL}/invite-anyway`, { reason: 'x' }],
  ['PUT', '/admin/payout/claims/CLAIM/hold', { reason: null }],
  ['PUT', '/admin/payout/claims/CLAIM/hold', { reason: '  ' }],
];

describe('manager-only actions', () => {
  it.each(MANAGER_ONLY)('%s %s', async (method, template, body) => {
    const path = template.replace('CLAIM', claimId);
    for (const who of ['case_manager', 'caller'] as const) {
      const res = await call(who, method, path, body);
      expect(res.status, who).toBe(403);
      const answer = await json(res);
      expect(answer.code).toBe('role_forbidden');
      expect(answer.error).toMatch(/ask a manager/);
    }
    for (const who of ['manager', 'unassigned'] as const) {
      const res = await call(who, method, path, body);
      expect([200, 400, 404], `${who}: ${res.status}`).toContain(res.status);
    }
  });

  it('a client gets none of it', async () => {
    expect((await call('client', 'GET', '/admin/staff')).status).toBe(403);
  });
});

describe('case manager', () => {
  it('gets the law firm members capability named in the 403', async () => {
    const res = await call(
      'case_manager',
      'GET',
      `/admin/law-firms/${firmId}/members`
    );
    expect((await json(res)).capability).toBe('law_firm_members.manage');
  });

  it('cannot record a withdrawal as not effective', async () => {
    const id = await makeClaim('Withdrawal');
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'test',
      contractDate: new Date('2026-11-01T10:00:00Z'),
      receivedAt: new Date('2026-12-01T10:00:00Z'),
    });
    const path = `/admin/claims/${id}/withdrawal/not-effective`;
    const shown = async () =>
      (await json(await call('case_manager', 'GET', `/admin/claims/${id}`)))
        .withdrawal;
    const denied = await call('case_manager', 'POST', path, { reason: 'x' });
    expect(denied.status).toBe(403);
    expect(await json(denied)).toMatchObject({
      code: 'role_forbidden',
      error: expect.stringMatching(/Only a manager can/),
    });
    expect(await shown()).toMatchObject({
      days: 30,
      withinWindow: false,
      notEffective: null,
    });

    const without = await call('manager', 'POST', path, { reason: ' ' });
    expect(without.status).toBe(400);
    const reason = 'Received after the 14 days';
    expect((await call('manager', 'POST', path, { reason })).status).toBe(200);
    expect((await shown()).notEffective).toMatchObject({
      by: expect.stringMatching(/^staff-manager-/),
      reason,
    });
    expect((await call('manager', 'POST', path, { reason })).status).toBe(400);
  });

  it('sets a payout hold but cannot lift it', async () => {
    const hold = async () =>
      (
        await db
          .select({ reason: claimsTable.payoutHoldReason })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
      )[0].reason;
    const path = `/admin/payout/claims/${claimId}/hold`;
    const set = await call('case_manager', 'PUT', path, { reason: 'Check' });
    expect(set.status).toBe(200);
    const lift = await call('case_manager', 'PUT', path, { reason: null });
    expect(lift.status).toBe(403);
    expect(await hold()).toBe('Check');
    const byManager = await call('manager', 'PUT', path, { reason: null });
    expect(byManager.status).toBe(200);
    expect(await hold()).toBeNull();
  });

  it('keeps the daily work', async () => {
    for (const path of [
      '/admin/overview',
      '/admin/claims',
      `/admin/claims/${claimId}`,
      '/admin/follow-ups?list=client',
      '/admin/payouts/reconciliation',
      '/admin/payout/overview',
      '/admin/payout/overview/counts',
      `/admin/partners/claims/${claimId}/attribution`,
    ])
      expect((await call('case_manager', 'GET', path)).status, path).toBe(200);
  });

  it('sees partner names without their terms', async () => {
    const own = await json(
      await call('case_manager', 'GET', '/admin/partners/register')
    );
    expect(own.partners.length).toBeGreaterThan(0);
    expect(own.partners.some((p: object) => 'terms' in p)).toBe(false);
    const full = await json(
      await call('manager', 'GET', '/admin/partners/register')
    );
    expect(full.partners[0].terms).toBeTruthy();
  });

  it('cannot approve a difference between decision and funds', async () => {
    const release = await PayoutFlowService.onFundsRecorded(claimId, {
      amountEur: 5000,
      valueDate: '2026-12-01',
    });
    await recordDecision(claimId, 5000.01);
    const path = `/admin/payout/releases/${release.id}/match`;
    const body = { note: 'One cent of rounding' };
    const matchedAt = async () =>
      (
        await db
          .select({ at: payoutReleases.matchedAt })
          .from(payoutReleases)
          .where(eq(payoutReleases.id, release.id))
      )[0].at;
    const denied = await call('case_manager', 'POST', path, body);
    expect(denied.status).toBe(403);
    expect((await json(denied)).error).toMatch(/Only a manager can approve/);
    expect(await matchedAt()).toBeNull();
    expect((await call('manager', 'POST', path, body)).status).toBe(200);
    expect(await matchedAt()).not.toBeNull();
  });

  it('cannot confirm a further payment past the duplicate warning', async () => {
    const path = `/admin/payout/claims/${claimId}/funds`;
    const res = await call('case_manager', 'POST', path, {
      amountEur: 5000,
      valueDate: '2026-12-01',
      confirmAdditionalPayment: true,
    });
    expect(res.status).toBe(403);
  });

  it('cannot settle a difference by correcting the decision', async () => {
    const wait = async () => {
      const c = await makeClaim('Corrected');
      const release = await PayoutFlowService.onFundsRecorded(c, {
        amountEur: 5000,
        valueDate: '2026-12-03',
      });
      const decision = await recordDecision(c, 7000);
      const row = async () =>
        (
          await db
            .select()
            .from(payoutReleases)
            .where(eq(payoutReleases.id, release.id))
        )[0];
      return {
        row,
        overview: `/admin/payout/claims/${c}/escrow`,
        match: `/admin/payout/releases/${release.id}/match`,
        decision: `/admin/payout/claims/${c}/decision/${decision.id}`,
      };
    };
    const a = await wait();
    const patch = { refundAmountEur: 5000 };
    const corrected = await call('case_manager', 'PATCH', a.decision, patch);
    expect(corrected.status).toBe(200);
    const body = await json(corrected);
    expect(body.decision.refundAmountEur).toBe(5000);
    expect(body.note).toMatch(/manager has to match/);
    expect((await a.row()).matchedAt).toBeNull();
    const card = await json(await call('case_manager', 'GET', a.overview));
    expect(JSON.stringify(card)).toContain('A manager has to match it');
    // Now the amounts agree, matching by hand still needs a manager.
    const byHand = await call('case_manager', 'POST', a.match, { note: 'x' });
    expect(byHand.status).toBe(403);
    const reason = { note: 'Misread, the letter says 5000' };
    expect((await call('manager', 'POST', a.match, reason)).status).toBe(200);
    expect((await a.row()).matchedAt).not.toBeNull();
  });

  it('cannot settle a difference with another decision either', async () => {
    const c = await makeClaim('Replaced');
    const release = await PayoutFlowService.onFundsRecorded(c, {
      amountEur: 5000,
      valueDate: '2026-12-04',
    });
    await recordDecision(c, 7000);
    const form = new FormData();
    form.set(
      'file',
      new File([Buffer.from('%PDF-1.4\n%%EOF')], 'c.pdf', {
        type: 'application/pdf',
      })
    );
    form.set('refundAmountEur', '5000');
    form.set('runExtraction', 'false');
    form.set('confirmRefundDecision', 'true');
    const res = await app.request(`/api/admin/payout/claims/${c}/decision`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.case_manager}` },
      body: form,
    });
    expect(res.status).toBe(201);
    // Internal until checked; publishing it settles nothing either.
    const { decision } = await json(res);
    const published = await call(
      'case_manager',
      'POST',
      `/admin/payout/claims/${c}/decision/${decision.id}/publish`,
      { confirmRefundDecision: true, decisionDate: todayBerlin() }
    );
    expect(published.status).toBe(200);
    expect((await json(published)).note).toMatch(/manager has to match/);
    const [row] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, release.id));
    expect(row.matchedAt).toBeNull();
  });

  it('assigns a new credit, but cannot move one that was booked', async () => {
    const [a, b, d] = [
      await makeClaim('Wrong'),
      await makeClaim('Right'),
      await makeClaim('Third'),
    ];
    const [imp] = await db
      .insert(statementImports)
      .values({
        lawFirmId: firmId,
        uploadedBy: ids.manager,
        fileName: 'test.csv',
        fileKind: 'csv',
        columnMap: {},
      })
      .returning();
    importId = imp.id;
    const credit = {
      amountEur: 4321,
      valueDate: '2026-12-05',
      reference: `DRV ${tag} 77`,
    };
    const [line] = await db
      .insert(statementLines)
      .values({
        importId,
        lawFirmId: firmId,
        lineNo: 1,
        dedupeHash: `${tag}-1`,
        amount: '4321.00',
        valueDate: credit.valueDate,
        reference: credit.reference,
        status: 'unmatched',
      })
      .returning();
    const reconcile = (who: Who, action: string, body: object) =>
      call(
        who,
        'POST',
        `/admin/payouts/reconciliation/${line.id}/${action}`,
        body
      );
    const funds = (who: Who, claim: string, body: object) =>
      call(who, 'POST', `/admin/payout/claims/${claim}/funds`, body);

    const bookedBefore = async () =>
      (await StatementImportService.listReconciliation(null)).find(
        (l) => l.id === line.id
      )?.bookedBefore;
    expect(await bookedBefore()).toBe(false);
    const first = await reconcile('case_manager', 'assign', {
      claimId: a,
      note: 'Name in the bank letter',
    });
    expect(first.status).toBe(200);
    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, a));
    const cancel = `/admin/payout/releases/${release.id}/cancel`;
    const reason = { reason: 'Wrong case' };
    expect((await call('manager', 'POST', cancel, reason)).status).toBe(200);
    // The list tells the screen that only a manager may go on.
    expect(await bookedBefore()).toBe(true);

    const refused = [
      await reconcile('case_manager', 'assign', { claimId: b }),
      await reconcile('case_manager', 'dismiss', { note: 'x' }),
      await funds('case_manager', b, credit),
      // Either one is enough: the reference, or amount and value date.
      await funds('case_manager', b, { ...credit, reference: null }),
      await funds('case_manager', b, {
        ...credit,
        valueDate: '2026-12-09',
        reference: ` drv  ${tag} 77`,
      }),
      await funds('case_manager', b, { ...credit, confirmReassignment: true }),
    ];
    for (const res of refused) {
      expect(res.status).toBe(403);
      expect((await json(res)).capability).toBe('money.reassign');
    }

    const bare = await reconcile('manager', 'assign', { claimId: b });
    expect(bare.status).toBe(409);
    expect((await json(bare)).code).toBe('recorded_on_other_case');
    const moved = await reconcile('manager', 'assign', {
      claimId: b,
      confirmOtherCase: true,
      reassignmentReason: 'The reference names this client',
    });
    expect(moved.status).toBe(200);
    // This credit came back from case a and is kept on both histories.
    expect(await reassignments([a, b])).toHaveLength(2);

    // The same credit on a third case.
    const third = await funds('case_manager', d, credit);
    expect(third.status).toBe(403);
    expect((await json(third)).error).toMatch(/already recorded on another/);
    const asked = await funds('manager', d, credit);
    expect(asked.status).toBe(409);
    expect((await json(asked)).code).toBe('confirm_reassignment');
    const confirmed = { ...credit, confirmReassignment: true };
    const unexplained = await funds('manager', d, confirmed);
    expect(unexplained.status).toBe(400);
    expect((await json(unexplained)).code).toBe('reason_required');
    const explained = await funds('manager', d, {
      ...confirmed,
      reassignmentReason: 'The office confirmed the reference',
    });
    expect(explained.status).toBe(201);
    const { releaseId } = await json(explained);
    const [from] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, b));
    const entries = (await reassignments([b, d])).filter(
      (e) => (e.details as { toClaimId: string }).toClaimId === d
    );
    expect(entries).toHaveLength(2);
    for (const [on, other] of [
      [b, d],
      [d, b],
    ]) {
      const entry = entries.find((e) => e.resourceId === on)!;
      expect(entry.userId).toBe(ids.manager);
      expect(entry.createdAt).toBeTruthy();
      expect(entry.details).toMatchObject({
        otherClaimId: other,
        fromReleaseId: from.id,
        toReleaseId: releaseId,
        reason: 'The office confirmed the reference',
      });
    }

    // An unrelated credit stays open to the case manager.
    const other = { amountEur: 99, valueDate: '2026-12-06', reference: null };
    const fresh = await makeClaim('Fresh');
    expect((await funds('case_manager', fresh, other)).status).toBe(201);
  });

  it('typed by hand on one case, then its statement line on another', async () => {
    const [a, e] = [await makeClaim('Typed'), await makeClaim('Lined')];
    const credit = { amountEur: 2718.28, valueDate: '2026-12-07' };
    const typed = await call(
      'case_manager',
      'POST',
      `/admin/payout/claims/${a}/funds`,
      credit
    );
    expect(typed.status).toBe(201);
    const [line] = await db
      .insert(statementLines)
      .values({
        importId,
        lawFirmId: firmId,
        lineNo: 2,
        dedupeHash: `${tag}-2`,
        amount: '2718.28',
        valueDate: credit.valueDate,
        reference: `DRV ${tag} 78`,
        status: 'unmatched',
      })
      .returning();
    const assign = (who: Who, body: object = {}) =>
      call(who, 'POST', `/admin/payouts/reconciliation/${line.id}/assign`, {
        claimId: e,
        ...body,
      });
    const confirmed = {
      confirmOtherCase: true,
      reassignmentReason: 'Typed on the wrong case',
    };
    for (const body of [
      {},
      confirmed,
      { separateReason: 'two credits on the statement' },
    ]) {
      const res = await assign('case_manager', body);
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe('role_forbidden');
    }
    const open = async () =>
      (
        await db
          .select()
          .from(payoutReleases)
          .where(eq(payoutReleases.claimId, e))
      ).length;
    expect(await open()).toBe(0);
    expect((await json(await assign('manager'))).code).toBe(
      'recorded_on_other_case'
    );
    const unexplained = await assign('manager', { confirmOtherCase: true });
    expect((await json(unexplained)).code).toBe('reason_required');
    expect(await open()).toBe(0);
    expect((await assign('manager', confirmed)).status).toBe(200);
    expect(await open()).toBe(1);
    const entries = await reassignments([a, e]);
    expect(entries.map((x) => x.resourceId).sort()).toEqual([a, e].sort());
    for (const x of entries)
      expect(x).toMatchObject({
        userId: ids.manager,
        details: {
          fromClaimId: a,
          toClaimId: e,
          reason: 'Typed on the wrong case',
        },
      });
  });

  it('may not say that an invoice is not in Lexware', async () => {
    for (const path of [
      `/admin/payout/releases/${NIL}/invoice`,
      `/admin/payouts/invoices/${NIL}/retry`,
      `/admin/payouts/invoices/${NIL}/cancel`,
    ]) {
      const body = { confirmedAbsent: true, reason: 'typo', reissue: false };
      const refused = await call('case_manager', 'POST', path, body);
      expect(refused.status, path).toBe(403);
      expect((await json(refused)).capability).toBe('invoices.confirm_absent');
      expect((await call('manager', 'POST', path, body)).status).not.toBe(403);
      const plain = { reason: 'typo', reissue: false };
      expect((await call('case_manager', 'POST', path, plain)).status).not.toBe(
        403
      );
    }
  });

  it('cannot overrule the type of a letter', async () => {
    const send = (who: Who, claim: string) => {
      const form = new FormData();
      form.set(
        'file',
        new File([Buffer.from('%PDF-1.4\n%%EOF')], 'r.pdf', {
          type: 'application/pdf',
        })
      );
      form.set('refundAmountEur', '100');
      form.set('decisionTypeOverride', 'It grants the refund on page 2');
      return app.request(`/api/admin/payout/claims/${claim}/decision`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokens[who]}` },
        body: form,
      });
    };
    const spy = vi
      .spyOn(extraction, 'extractDrvRefundDecisionDetails')
      .mockResolvedValue({
        details: { isRefundDecision: false },
        rawText: '',
        confidence: 1,
        missingFields: [],
        model: 'test',
      } as never);
    try {
      const claim = await makeClaim('Override');
      const refused = await send('case_manager', claim);
      expect(refused.status).toBe(403);
      expect((await json(refused)).code).toBe('override_not_allowed');
      expect((await send('manager', claim)).status).toBe(201);
    } finally {
      spy.mockRestore();
    }
  });

  it('sets no law firm rights; a manager does', async () => {
    const [member] = await db
      .insert(lawFirmMembers)
      .values({ lawFirmId: firmId, userId: ids.client })
      .returning();
    const path = `/admin/law-firms/${firmId}/members/${member.id}/rights`;
    const body = { payouts: true };
    const right = async () =>
      (
        await db
          .select()
          .from(lawFirmMembers)
          .where(eq(lawFirmMembers.id, member.id))
      )[0].rightPayouts;
    expect((await call('case_manager', 'PATCH', path, body)).status).toBe(403);
    expect(await right()).toBe(false);
    expect((await call('manager', 'PATCH', path, body)).status).toBe(200);
    expect(await right()).toBe(true);
  });

  it('a booked statement line cannot be typed on another case', async () => {
    const [a, b] = [await makeClaim('LineA'), await makeClaim('LineB')];
    const [line] = await db
      .insert(statementLines)
      .values({
        importId,
        lawFirmId: firmId,
        lineNo: 3,
        dedupeHash: `${tag}-3`,
        amount: '1618.03',
        valueDate: '2026-12-07',
        reference: `DRV ${tag} 79`,
        status: 'unmatched',
      })
      .returning();
    expect(
      (
        await call(
          'case_manager',
          'POST',
          `/admin/payouts/reconciliation/${line.id}/assign`,
          { claimId: a, note: 'Name in the bank letter' }
        )
      ).status
    ).toBe(200);
    const type = (who: Who, body: object) =>
      call(who, 'POST', `/admin/payout/claims/${b}/funds`, {
        amountEur: 1618.03,
        ...body,
      });
    const nextDay = { valueDate: '2026-12-08', reference: null };
    for (const body of [
      nextDay,
      { valueDate: '2026-12-07', reference: 'something else' },
    ]) {
      const res = await type('case_manager', body);
      expect(res.status).toBe(403);
      expect((await json(res)).capability).toBe('money.reassign');
    }
    const ask = await type('manager', nextDay);
    expect(ask.status).toBe(409);
    expect((await json(ask)).otherClaimId).toBe(a);

    // Booking and its record are one: without the record, no booking.
    const move = { ...nextDay, confirmReassignment: true };
    const broken = await type('manager', {
      ...move,
      reassignmentReason: 'not\u0000storable',
    });
    expect(broken.status).toBeGreaterThanOrEqual(400);
    const booked = () =>
      db.select().from(payoutReleases).where(eq(payoutReleases.claimId, b));
    expect(await booked()).toHaveLength(0);
    expect(
      (await type('manager', { ...move, reassignmentReason: 'Wrong client' }))
        .status
    ).toBe(201);
    expect(await booked()).toHaveLength(1);
    expect(await reassignments([a, b])).toHaveLength(2);
  });

  it('typed on two cases at the same moment: one is booked', async () => {
    for (let i = 0; i < 10; i++) {
      const pair = [await makeClaim(`RaceA${i}`), await makeClaim(`RaceB${i}`)];
      const res = await Promise.all(
        pair.map((claim, n) =>
          call('case_manager', 'POST', `/admin/payout/claims/${claim}/funds`, {
            amountEur: 7001 + i,
            valueDate: '2026-12-10',
            reference: `RACE ${tag} ${i} ${n}`,
          })
        )
      );
      expect(res.map((r) => r.status).sort()).toEqual([201, 403]);
    }
  });

  it('fifteen bookings at once, more than there are connections', async () => {
    const cases: string[] = [];
    for (let i = 0; i < 30; i++) cases.push(await makeClaim(`Pool${i}`));
    const book = (claim: string, amountEur: number, n: number) =>
      call('case_manager', 'POST', `/admin/payout/claims/${claim}/funds`, {
        amountEur,
        valueDate: '2026-12-10',
        reference: `POOL ${tag} ${n}`,
      });
    const own = await Promise.all(
      cases.slice(0, 15).map((c, n) => book(c, 8100 + n, n))
    );
    expect(own.map((r) => r.status)).toEqual(Array(15).fill(201));
    const same = await Promise.all(
      cases.slice(15).map((c, n) => book(c, 8200, 100 + n))
    );
    expect(same.map((r) => r.status).sort()).toEqual([
      201,
      ...Array(14).fill(403),
    ]);
  });

  it('books equal credits of different clients', async () => {
    const [a, b, c, d] = [
      await makeClaim('EqualA'),
      await makeClaim('EqualB'),
      await makeClaim('EqualC'),
      await makeClaim('EqualD'),
    ];
    const book = (claim: string, body: object) =>
      call('case_manager', 'POST', `/admin/payout/claims/${claim}/funds`, {
        amountEur: 3210.55,
        valueDate: '2026-12-10',
        reference: `REF A ${tag}`,
        ...body,
      });
    expect((await book(a, {})).status).toBe(201);
    // Typed by hand, neither another reference nor another day tells two
    // credits apart: a manager decides.
    for (const other of [
      { reference: `REF B ${tag}` },
      { reference: null, valueDate: '2026-12-11' },
      { reference: `REF B ${tag}`, valueDate: '2027-02-08' },
    ]) {
      const res = await book(b, other);
      expect(res.status).toBe(403);
      expect((await json(res)).capability).toBe('money.reassign');
    }
    // More than 60 days apart.
    expect(
      (await book(b, { reference: `REF B ${tag}`, valueDate: '2027-02-09' }))
        .status
    ).toBe(201);
    // A generic reference with another amount.
    expect((await book(c, { amountEur: 10.5 })).status).toBe(201);
    // Without a reference the amount and the day are all there is.
    expect((await book(d, { reference: null })).status).toBe(403);
    // Once a booking is cancelled, another reference hides nothing.
    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, a));
    const retyped = { reference: `REF C ${tag}` };
    await call(
      'manager',
      'POST',
      `/admin/payout/releases/${release.id}/cancel`,
      {
        reason: 'Wrong case',
      }
    );
    expect((await book(d, retyped)).status).toBe(403);
    expect(
      (await book(d, { ...retyped, valueDate: '2026-12-11' })).status
    ).toBe(403);
  });
});

// The published decision said 7000 and 5000 arrived. Whatever makes the
// amounts agree afterwards, only a manager opens the payout.
describe('a known difference stays with a manager', () => {
  const pdf = (name: string) =>
    new File([Buffer.from('%PDF-1.4\n%%EOF')], name, {
      type: 'application/pdf',
    });

  async function waiting(lastName: string, decided: number | null = 7000) {
    const claim = await makeClaim(lastName);
    const release = await PayoutFlowService.onFundsRecorded(claim, {
      amountEur: 5000,
      valueDate: '2026-12-03',
    });
    const decision = await recordDecision(claim, decided);
    const row = async () =>
      (
        await db
          .select()
          .from(payoutReleases)
          .where(eq(payoutReleases.id, release.id))
      )[0];
    return { claim, release, decision, row };
  }
  type Waiting = Awaited<ReturnType<typeof waiting>>;

  const upload = (who: Who, claim: string, publish: boolean) => {
    const form = new FormData();
    form.set('file', pdf('c.pdf'));
    form.set('refundAmountEur', '5000');
    form.set('runExtraction', 'false');
    form.set('confirmRefundDecision', 'true');
    form.set('publish', String(publish));
    return app.request(`/api/admin/payout/claims/${claim}/decision`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens[who]}` },
      body: form,
    });
  };

  const publishDraft = async (who: Who, w: Waiting) => {
    // As the client-upload route stores it.
    const draft = await PayoutFlowService.recordDecision(
      w.claim,
      {
        file: pdf('d.pdf'),
        refundAmountEur: 5000,
        runExtraction: false,
        publish: false,
        source: 'client_upload',
      },
      { id: ids.client }
    );
    return call(
      who,
      'POST',
      `/admin/payout/claims/${w.claim}/decision/${draft.id}/publish`,
      { confirmRefundDecision: true, decisionDate: todayBerlin() }
    );
  };

  const recordLetter = async (who: Who, w: Waiting) => {
    const [letter] = await db
      .insert(lawFirmLetters)
      .values({
        lawFirmId: firmId,
        fileName: 'b.pdf',
        fileType: 'application/pdf',
        fileSize: 14,
        fileSha256: randomUUID().replace(/-/g, ''),
        s3Key: 'test/b.pdf',
        status: 'resolved',
        ocrStatus: 'done',
        letterType: 'refund_decision',
        matchReason: 'none',
        claimId: w.claim,
        nextStepStatus: 'pending',
      } as unknown as typeof lawFirmLetters.$inferInsert)
      .returning();
    const download = letterDeps.download;
    letterDeps.download = async () => Buffer.from('%PDF-1.4\n%%EOF');
    // Stands in for the OCR of the letter; everything else is the route's.
    const real = PayoutFlowService.recordDecision.bind(PayoutFlowService);
    const spy = vi
      .spyOn(PayoutFlowService, 'recordDecision')
      .mockImplementation((id, input, actor) =>
        real(
          id,
          { ...input, refundAmountEur: 5000, runExtraction: false },
          actor
        )
      );
    try {
      return await call(who, 'POST', `/admin/letters/${letter.id}/complete`, {
        action: 'record_decision',
        confirmRefundDecision: true,
      });
    } finally {
      spy.mockRestore();
      letterDeps.download = download;
    }
  };

  /** GPR decisions are internal until somebody publishes them. */
  const published = async (who: Who, w: Waiting, res: Response) => {
    if (res.status >= 300) return res;
    const [waits] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, w.claim),
          isNull(payoutDecisions.publishedAt)
        )
      );
    return call(
      who,
      'POST',
      `/admin/payout/claims/${w.claim}/decision/${waits.id}/publish`,
      { confirmRefundDecision: true, decisionDate: todayBerlin() }
    );
  };

  async function runMigration() {
    const file = await readFile(
      fileURLToPath(
        new URL('../drizzle/migrations/0066_staff_roles.sql', import.meta.url)
      ),
      'utf8'
    );
    for (const statement of file.split('--> statement-breakpoint'))
      await db.execute(sql.raw(statement));
  }

  const ROUTES: [string, (who: Who, w: Waiting) => Promise<Response>][] = [
    [
      'correcting the decision',
      async (who, w) =>
        call(
          who,
          'PATCH',
          `/admin/payout/claims/${w.claim}/decision/${w.decision.id}`,
          { refundAmountEur: 5000 }
        ),
    ],
    [
      'uploading another decision',
      async (who, w) => published(who, w, await upload(who, w.claim, true)),
    ],
    ['publishing a draft', publishDraft],
    [
      'recording a decision from a DRV letter',
      async (who, w) => published(who, w, await recordLetter(who, w)),
    ],
  ];

  it.each(ROUTES)('%s', async (_name, run) => {
    const w = await waiting('Held');
    expect((await run('case_manager', w)).status).toBeLessThan(300);
    const held = await w.row();
    expect(held.matchedAt).toBeNull();
    expect(held.matchHeldReason).toBe(
      'The decision said €7000.00, but €5000.00 arrived.'
    );
    expect(await PayoutFlowService.managerMatchNote(w.claim)).toMatch(
      /manager has to match/
    );
    // Neither the automatic run nor a lost audit entry opens it.
    await db
      .delete(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'payout_match_held'),
          eq(auditLogs.resourceId, w.claim)
        )
      );
    await PayoutFlowService.matchReleases(w.claim);
    await PayoutFlowService.matchReleases(w.claim, { id: ids.client });
    expect((await w.row()).matchedAt).toBeNull();

    // The same step by a manager still needs the approval with a reason.
    const m = await waiting('HeldManager');
    expect((await run('manager', m)).status).toBeLessThan(300);
    expect((await m.row()).matchedAt).toBeNull();
  });

  it('a manager approves with a reason, and evidence if there is any', async () => {
    const w = await waiting('Approved');
    await ROUTES[0][1]('manager', w);
    const other = await waiting('OtherCase');
    const approve = (body: object) =>
      call(
        'manager',
        'POST',
        `/admin/payout/releases/${w.release.id}/match`,
        body
      );
    for (const note of [undefined, null, '  ']) {
      const res = await approve({ note });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('reason_required');
    }
    const note = 'Misread, the letter says 5000';
    const document = async (id: string) =>
      (
        await db
          .select({ id: payoutDecisions.documentId })
          .from(payoutDecisions)
          .where(eq(payoutDecisions.id, id))
      )[0].id;
    for (const evidenceDocumentId of [
      'nope',
      await document(other.decision.id),
    ])
      expect((await approve({ note, evidenceDocumentId })).status).toBe(400);
    expect((await w.row()).matchedAt).toBeNull();
    const evidenceDocumentId = await document(w.decision.id);
    expect((await approve({ note, evidenceDocumentId })).status).toBe(200);
    expect(await w.row()).toMatchObject({
      matchedBy: ids.manager,
      matchNote: note,
      matchEvidenceDocumentId: evidenceDocumentId,
      matchHeldReason: 'The decision said €7000.00, but €5000.00 arrived.',
    });
    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'payout_release_matched'),
          eq(auditLogs.resourceId, w.claim)
        )
      );
    expect(entry).toMatchObject({
      userId: ids.manager,
      details: {
        note,
        evidenceDocumentId,
        amountEur: '5000.00',
        decisionAmountEur: '5000.00',
        heldFor: 'The decision said €7000.00, but €5000.00 arrived.',
      },
    });
  });

  it.each(ROUTES)('%s, after the automatic check failed', async (_n, run) => {
    const spy = vi
      .spyOn(PayoutFlowService, 'matchReleases')
      .mockRejectedValue(new Error('connection lost'));
    let w: Waiting;
    try {
      w = await waiting('Swallowed');
    } finally {
      spy.mockRestore();
    }
    expect((await w.row()).matchHeldAt).toBeNull();
    expect((await run('case_manager', w)).status).toBeLessThan(300);
    const row = await w.row();
    expect(row.matchHeldAt).not.toBeNull();
    expect(row.matchedAt).toBeNull();
  });

  describe('further award', () => {
    // 4000 was awarded and paid; the next decision says 7000.
    async function further(credit: number | null, basis: object = {}) {
      const claim = await makeClaim('Further');
      const first = await recordDecision(claim, 4000);
      const paid = await PayoutFlowService.onFundsRecorded(claim, {
        amountEur: 4000,
        valueDate: '2026-11-03',
      });
      await db
        .update(payoutReleases)
        .set({ status: 'signed', signedAt: new Date(), decisionId: first.id })
        .where(eq(payoutReleases.id, paid.id));
      const arrive = (amountEur: number) =>
        PayoutFlowService.onFundsRecorded(claim, {
          amountEur,
          valueDate: '2026-12-03',
        });
      if (credit !== null) await arrive(credit);
      const decision = await recordDecision(claim, 7000);
      if (Object.keys(basis).length)
        await db
          .update(payoutDecisions)
          .set(basis)
          .where(eq(payoutDecisions.id, decision.id));
      const row = async () =>
        (
          await db
            .select()
            .from(payoutReleases)
            .where(
              and(
                eq(payoutReleases.claimId, claim),
                eq(payoutReleases.status, 'open')
              )
            )
        )[0];
      const explain = async (who: Who, priorAwardEur: number) => {
        const res = await call(
          who,
          'PATCH',
          `/admin/payout/claims/${claim}/decision/${decision.id}`,
          { awardBasis: 'cumulative', priorAwardEur }
        );
        expect(res.status).toBe(200);
      };
      const amend = (who: Who, refundAmountEur: number) =>
        call(
          who,
          'PATCH',
          `/admin/payout/claims/${claim}/decision/${decision.id}`,
          { refundAmountEur }
        );
      return { claim, row, explain, arrive, amend };
    }

    it('an approved prior award covers the approved amount only', async () => {
      const cm = await further(null);
      await cm.explain('manager', 5500);
      expect((await cm.amend('case_manager', 7500)).status).toBe(200);
      await cm.arrive(2000);
      expect((await cm.row()).matchedAt).toBeNull();
      expect((await cm.row()).matchHeldAt).not.toBeNull();
      // The same amount again changes nothing; a manager approves anew.
      for (const [who, amount, credit] of [
        ['case_manager', 7000, 1500],
        ['manager', 7500, 2000],
      ] as const) {
        const f = await further(null);
        await f.explain('manager', 5500);
        expect((await f.amend(who, amount)).status).toBe(200);
        await f.arrive(credit);
        expect((await f.row()).matchedBy).toBe('auto');
      }
    });

    it('the prior award cannot be chosen to fit', async () => {
      const atOnce = await further(1500);
      await atOnce.explain('case_manager', 5500);
      expect(await atOnce.row()).toMatchObject({ matchedAt: null });
      expect((await atOnce.row()).matchHeldAt).not.toBeNull();

      const later = await further(1500);
      await later.explain('case_manager', 4000);
      await later.explain('case_manager', 5500);
      expect((await later.row()).matchedAt).toBeNull();
      expect((await later.row()).matchHeldReason).not.toBeNull();

      // Entered before the money: no release to hold yet.
      const before = await further(null);
      await before.explain('case_manager', 5500);
      await before.arrive(1500);
      expect((await before.row()).matchedAt).toBeNull();
      expect((await before.row()).matchHeldReason).toBe(
        'The earlier award was entered as €5500.00, but €4000.00 is on file.'
      );
    });

    it('explaining it while the funds wait is for a manager', async () => {
      const cm = await further(3000);
      await cm.explain('case_manager', 4000);
      expect((await cm.row()).matchedAt).toBeNull();
      expect((await cm.row()).matchHeldAt).not.toBeNull();
      const manager = await further(3000);
      await manager.explain('manager', 4000);
      expect((await manager.row()).matchedBy).toBe('auto');
      // Also a prior award of their own.
      const own = await further(1500);
      await own.explain('manager', 5500);
      expect((await own.row()).matchedBy).toBe('auto');
      // Explained before the funds, with the award on file: nothing to hide.
      const early = await further(null);
      await early.explain('case_manager', 4000);
      await early.arrive(3000);
      expect((await early.row()).matchedBy).toBe('auto');
    });

    it('migration 0066 holds a real difference only', async () => {
      const cases = {
        differs: await further(1500, {
          awardBasis: 'cumulative',
          priorAwardEur: '4000',
        }),
        additional: await further(1500, {
          awardBasis: 'additional',
          priorAwardEur: '4000',
        }),
        noPrior: await further(1500, { awardBasis: 'additional' }),
        nothingNew: await further(1500, {
          awardBasis: 'cumulative',
          priorAwardEur: '7000',
        }),
        unexplained: await further(1500),
        equal: await further(3000, {
          awardBasis: 'cumulative',
          priorAwardEur: '4000',
        }),
      };
      const bav = await waiting('Bav');
      await db
        .update(claimsTable)
        .set({ caseType: 'bav_cashout' })
        .where(eq(claimsTable.id, bav.claim));
      await db
        .update(payoutReleases)
        .set({ matchHeldAt: null, matchHeldReason: null })
        .where(eq(payoutReleases.claimId, bav.claim));
      await runMigration();
      await runMigration();
      const reasons = Object.fromEntries(
        await Promise.all(
          Object.entries(cases).map(async ([k, c]) => [
            k,
            (await c.row()).matchHeldReason,
          ])
        )
      );
      expect(reasons).toEqual({
        differs: 'The decision said €3000.00, but €1500.00 arrived.',
        additional: 'The decision said €7000.00, but €1500.00 arrived.',
        noPrior: null,
        nothingNew: null,
        unexplained: null,
        equal: null,
      });
      expect((await bav.row()).matchHeldAt).toBeNull();
    });
  });

  it('cancelling one of two credits checks the other again', async () => {
    const run = async (decided: number, cancelled: 0 | 1) => {
      const claim = await makeClaim('Two');
      const first = await PayoutFlowService.onFundsRecorded(claim, {
        amountEur: 5000,
        valueDate: '2026-12-03',
      });
      // The flow refuses a second open credit; older cases can have one.
      const { id: _id, ...copy } = first;
      const [second] = await db
        .insert(payoutReleases)
        .values({ ...copy, amountReceivedEur: '3000.00' })
        .returning();
      const credits = [first, second];
      await recordDecision(claim, decided);
      const res = await call(
        'manager',
        'POST',
        `/admin/payout/releases/${credits[cancelled].id}/cancel`,
        { reason: 'Wrong case' }
      );
      expect(res.status).toBe(200);
      const [row] = await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, credits[1 - cancelled].id));
      return { matchedBy: row.matchedBy, held: !!row.matchHeldAt };
    };
    const held = { matchedBy: null, held: true };
    expect(await run(3000, 1)).toEqual(held);
    expect(await run(9000, 1)).toEqual(held);
    expect(await run(5000, 1)).toEqual({ matchedBy: 'auto', held: false });
  });

  it('a draft from before the funds arrived', async () => {
    const claim = await makeClaim('Early');
    await recordDecision(claim, 7000);
    const draft = (await json(await upload('case_manager', claim, false)))
      .decision;
    const release = await PayoutFlowService.onFundsRecorded(claim, {
      amountEur: 5000,
      valueDate: '2026-12-03',
    });
    const res = await call(
      'case_manager',
      'POST',
      `/admin/payout/claims/${claim}/decision/${draft.id}/publish`,
      { confirmRefundDecision: true, decisionDate: todayBerlin() }
    );
    expect(res.status).toBe(200);
    expect((await json(res)).note).toMatch(/manager has to match/);
    const [row] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, release.id));
    expect(row.matchedAt).toBeNull();
  });

  it('without a difference nothing waits for a manager', async () => {
    // Funds arrive for an untouched decision, no staff involved.
    const a = await makeClaim('Exact');
    await recordDecision(a, 5000);
    const auto = await PayoutFlowService.onFundsRecorded(a, {
      amountEur: 5000,
      valueDate: '2026-12-03',
    });
    const [row] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, auto.id));
    expect(row.matchedBy).toBe('auto');

    // The decision had no amount: entering it states no difference.
    const b = await waiting('NoAmount', null);
    const filled = await call(
      'case_manager',
      'PATCH',
      `/admin/payout/claims/${b.claim}/decision/${b.decision.id}`,
      { refundAmountEur: 5000 }
    );
    expect((await json(filled)).note).toBeNull();
    expect((await b.row()).matchedBy).toBe('auto');
  });

  it('keeps the former values and tells staff who has to act', async () => {
    const w = await waiting('Former');
    const task = async () =>
      (
        await db
          .select()
          .from(payoutTasks)
          .where(eq(payoutTasks.dedupeKey, `award_mismatch:${w.release.id}`))
      )[0].detail;
    expect(await task()).toMatch(/Check both and confirm the match/);
    await ROUTES[0][1]('case_manager', w);
    expect(await task()).toMatch(
      /The decision said €7000.00, but €5000.00 arrived. A manager has to approve the match/
    );
    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'payout_decision_corrected'),
          eq(auditLogs.resourceId, w.claim)
        )
      );
    expect(entry.details).toMatchObject({
      source: 'admin',
      former: { refundAmountEur: '7000.00' },
      patch: { refundAmountEur: 5000 },
    });
    await call(
      'manager',
      'PATCH',
      `/admin/payout/claims/${w.claim}/decision/${w.decision.id}`,
      { awardBasis: null, priorAwardEur: null }
    );
    const later = await db
      .select({ details: auditLogs.details })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'payout_decision_corrected'),
          eq(auditLogs.resourceId, w.claim)
        )
      );
    expect(
      later.some((e) => 'awardBasis' in ((e.details as any).former ?? {}))
    ).toBe(true);
  });

  it('migration 0066 marks what waits already, and can run again', async () => {
    const differs = await waiting('Backfill');
    const missing = await waiting('BackfillNone', null);
    const clear = () =>
      db
        .update(payoutReleases)
        .set({ matchHeldAt: null, matchHeldBy: null, matchHeldReason: null })
        .where(eq(payoutReleases.id, differs.release.id));
    await clear();
    await runMigration();
    await runMigration();
    expect((await differs.row()).matchHeldReason).toBe(
      'The decision said €7000.00, but €5000.00 arrived.'
    );
    expect((await missing.row()).matchHeldAt).toBeNull();
    expect(
      await db
        .select()
        .from(payoutDecisions)
        .where(eq(payoutDecisions.claimId, differs.claim))
    ).toHaveLength(1);
  });
});

describe('caller', () => {
  const base = () => `/admin/client-updates/claims/${claimId}`;

  beforeAll(async () => {
    const res = await call(
      'unassigned',
      'PUT',
      `${base()}/office-action`,
      officeAction('Call the office')
    );
    expect(res.status).toBe(200);
  });

  it('is refused everywhere outside the calls', async () => {
    const paths: [string, string, unknown?][] = [
      ['GET', '/admin/overview'],
      ['GET', '/admin/stats'],
      ['GET', '/admin/claims'],
      ['GET', `/admin/claims/${claimId}`],
      ['GET', `/admin/claims/${claimId}/documents`],
      ['PUT', `/admin/claims/${claimId}/client-details`, {}],
      ['GET', '/admin/follow-ups?list=client'],
      ['GET', '/admin/payouts/reconciliation'],
      ['GET', '/admin/payout/overview'],
      ['GET', '/admin/payout/overview/counts'],
      ['PUT', `/admin/payout/claims/${claimId}/hold`, { reason: 'x' }],
      ['GET', '/admin/client-updates/tasks'],
      ['POST', `/admin/client-updates/tasks/${NIL}/send`, {}],
      ['PATCH', base(), { pensionOffice: 'x' }],
      ['POST', `${base()}/messages`, { subject: 'Hi', body: 'Hello' }],
      ['GET', `${base()}/message-context`],
      ['DELETE', `/admin/client-updates/contacts/${NIL}`],
      ['GET', '/law-firm/summary'],
      ['GET', '/admin/no-such-route'],
    ];
    for (const [method, path, body] of paths) {
      const res = await call('caller', method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await json(res)).error).toMatch(/pension office calls/);
    }
  });

  it('sees the office list and only its count', async () => {
    const list = await call('caller', 'GET', '/admin/follow-ups?range=all');
    expect(list.status).toBe(200);
    const items = (await json(list)).items as { claimId: string }[];
    expect(items.some((i) => i.claimId === claimId)).toBe(true);
    const counts = await call('caller', 'GET', '/admin/follow-ups/counts');
    expect((await json(counts)).due.client).toBe(0);
  });

  it('opens the call side of a listed claim, without the client mails', async () => {
    const res = await call('caller', 'GET', base());
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.case.claimant).toBe('Mei Tanaka');
    expect(body.case.nextOfficeAction.label).toBe('Call the office');
    expect(body.case).not.toHaveProperty('fundsReceivedAt');
    expect(body.tasks).toEqual([]);
    expect(body.letters).toEqual([]);
  });

  it('cannot open a claim that is not on the list', async () => {
    const other = `/admin/client-updates/claims/${otherClaimId}`;
    for (const path of [other, `${other}/contacts`, other.slice(0, -1)])
      expect((await call('caller', 'GET', path)).status, path).toBe(403);
  });

  it('records the call and the next action, but no task for the client', async () => {
    const contact = {
      contactDate: '2026-12-20',
      channel: 'phone',
      type: 'unsuccessful_attempt',
      outcome: 'Nobody answered',
    };
    const path = `${base()}/contacts`;
    for (const extra of [
      { customerAction: 'Upload your passport' },
      { type: 'status_enquiry', updateWarranted: true },
    ]) {
      const asked = await call('caller', 'POST', path, {
        ...contact,
        ...extra,
      });
      expect(asked.status).toBe(403);
      expect((await json(asked)).error).toMatch(/client task/);
    }
    expect((await call('caller', 'POST', path, contact)).status).toBe(201);
    const next = await call(
      'caller',
      'PUT',
      `${base()}/office-action`,
      officeAction('Try again')
    );
    expect(next.status).toBe(200);
  });

  it('logs a successful call and then sets the next one', async () => {
    const c = await makeClaim('Reached');
    const claim = `/admin/client-updates/claims/${c}`;
    const plan = `${claim}/office-action`;
    await call('manager', 'PUT', plan, officeAction('Call'));
    const logged = await call('caller', 'POST', `${claim}/contacts`, {
      contactDate: '2026-12-20',
      channel: 'phone',
      type: 'status_enquiry',
      outcome: 'Final processing',
      loggedByName: 'Somebody else',
    });
    expect(logged.status).toBe(201);
    // The entry is done and off the list; the caller can still finish.
    const open = await call('caller', 'GET', claim);
    expect(open.status).toBe(200);
    const view = await json(open);
    expect(view.case.nextOfficeAction.status).toBe('done');
    expect(view.contacts[0].loggedByName).not.toBe('Somebody else');
    const next = { ...officeAction('Call again'), type: 'follow_up' };
    expect((await call('caller', 'PUT', plan, next)).status).toBe(200);
    expect((await call('caller', 'GET', claim)).status).toBe(200);
  });

  it('keeps that access to their own, recent call', async () => {
    const c = await makeClaim('Expired');
    const claim = `/admin/client-updates/claims/${c}`;
    const log = async (who: Who) => {
      await call(
        'manager',
        'PUT',
        `${claim}/office-action`,
        officeAction('Go')
      );
      const res = await call(who, 'POST', `${claim}/contacts`, {
        contactDate: '2026-12-20',
        channel: 'phone',
        type: 'status_enquiry',
        outcome: 'Done',
      });
      expect(res.status).toBe(201);
    };
    await log('manager');
    expect((await call('caller', 'GET', claim)).status).toBe(403);
    await log('caller');
    expect((await call('caller', 'GET', claim)).status).toBe(200);
    await db.execute(
      sql`update claims.claims set next_office_action = jsonb_set(next_office_action, '{completedAt}', '"2026-12-01T10:00:00.000Z"') where id = ${c}`
    );
    expect((await call('caller', 'GET', claim)).status).toBe(403);
  });

  it('leaves client tasks and reviews alone', async () => {
    const c = await makeClaim('Review');
    const claim = `/admin/client-updates/claims/${c}`;
    const review = {
      ...officeAction('Review the complaint'),
      type: 'senior_review',
      owner: 'Anna',
    };
    await call('manager', 'PUT', `${claim}/office-action`, review);
    const contact = {
      contactDate: '2026-12-20',
      channel: 'written',
      outcome: 'x',
    };
    await call('manager', 'POST', `${claim}/contacts`, {
      ...contact,
      type: 'office_reply',
      customerAction: 'Upload your passport',
    });
    const state = async () =>
      Array.from(
        (await db.execute(
          sql`select c.next_office_action, r.text, r.state from claims.claims c left join claims.client_requests r on r.claim_id = c.id where c.id = ${c} order by r.created_at`
        )) as any
      );
    const before = await state();
    expect(JSON.stringify(before)).toContain('Upload your passport');
    for (const type of [
      'office_reply',
      'written_reminder',
      'complaint',
      'info_request',
      'documents_forwarded',
      'transfer',
    ]) {
      const body = { ...contact, type, newOffice: 'DRV Nord' };
      const res = await call('caller', 'POST', `${claim}/contacts`, body);
      expect(res.status, type).toBe(403);
    }
    for (const body of [
      { ...review, status: 'done' },
      // Another type would replace the open review.
      officeAction('Call'),
    ])
      expect(
        (await call('caller', 'PUT', `${claim}/office-action`, body)).status
      ).toBe(403);
    expect(await state()).toEqual(before);
  });

  const logCall = {
    contactDate: '2026-12-20',
    channel: 'phone',
    type: 'status_enquiry',
    outcome: 'Reached the office',
  };

  it('loses access when the claim is closed', async () => {
    for (const status of ['withdrawn', 'rejected', 'completed']) {
      const c = await makeClaim('Closed');
      const claim = `/admin/client-updates/claims/${c}`;
      const plan = officeAction('Go');
      await call('manager', 'PUT', `${claim}/office-action`, plan);
      await call('caller', 'POST', `${claim}/contacts`, logCall);
      expect((await call('caller', 'GET', claim)).status).toBe(200);
      await db.update(claimsTable).set({ status }).where(eq(claimsTable.id, c));
      expect((await call('caller', 'GET', claim)).status, status).toBe(403);
    }
  });

  it('a rejected claim: the written action stays for case managers only', async () => {
    const c = await makeClaim('Turned');
    const plan = { ...officeAction('Return the file'), dueDate: '2026-01-15' };
    const url = `/admin/client-updates/claims/${c}/office-action`;
    expect((await call('manager', 'PUT', url, plan)).status).toBe(200);
    const list = async (who: Who) =>
      (
        await json(
          await call(who, 'GET', '/admin/follow-ups?list=office&range=all')
        )
      ).items.filter((i: { claimId: string }) => i.claimId === c);
    const due = async (who: Who) =>
      (await json(await call(who, 'GET', '/admin/follow-ups/counts'))).due
        .office;
    expect(await list('caller')).toHaveLength(1);
    const before = [await due('caller'), await due('case_manager')];
    await db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, c));
    expect(await list('case_manager')).toMatchObject([
      { kind: 'office_action', label: 'Return the file' },
    ]);
    expect(await list('caller')).toEqual([]);
    expect([await due('caller'), await due('case_manager')]).toEqual([
      before[0] - 1,
      before[1],
    ]);
    expect(
      (await call('caller', 'GET', `/admin/client-updates/claims/${c}`)).status
    ).toBe(403);
  });

  it('reports a new office to the case manager', async () => {
    const c = await makeClaim('Moved');
    const claim = `/admin/client-updates/claims/${c}`;
    const report = async () => {
      await call(
        'manager',
        'PUT',
        `${claim}/office-action`,
        officeAction('Go')
      );
      const res = await call('caller', 'POST', `${claim}/contacts`, {
        ...logCall,
        newOffice: 'DRV Nord',
      });
      expect(res.status).toBe(201);
    };
    const items = async (who: Who) =>
      (
        (await json(await call(who, 'GET', '/admin/follow-ups?range=all')))
          .items as { claimId: string; kind: string; label: string }[]
      ).filter((i) => i.claimId === c && i.kind === 'office_change');
    const warnings = async () =>
      (
        (await json(await call('case_manager', 'GET', claim))).warnings as {
          kind: string;
          detail: string;
        }[]
      ).filter((w) => w.kind === 'office_change_reported');

    await call('manager', 'PATCH', claim, { pensionOffice: 'DRV Bund' });
    await report();
    const view = await json(await call('case_manager', 'GET', claim));
    expect(view.contacts[0].newOffice).toBe('DRV Nord');
    expect(view.case.pensionOffice).toBe('DRV Bund');
    expect((await warnings())[0].detail).toMatch(/moved to DRV Nord/);
    expect((await items('case_manager'))[0].label).toMatch(
      /The pension office says the case moved to DRV Nord/
    );
    expect(await items('caller')).toEqual([]);

    // Checked and wrong: the office is saved again.
    await call('case_manager', 'PATCH', claim, { pensionOffice: 'DRV Bund' });
    expect(await warnings()).toEqual([]);
    // Reported again and right: the transfer is recorded.
    await report();
    expect(await warnings()).toHaveLength(1);
    await call('case_manager', 'POST', `${claim}/contacts`, {
      ...logCall,
      type: 'transfer',
      newOffice: 'Deutsche Rentenversicherung Nord',
    });
    expect(await warnings()).toEqual([]);
    expect(await items('case_manager')).toEqual([]);
  });

  it('plans a call beside a written reminder, which stays', async () => {
    const c = await makeClaim('Reminder');
    const claim = `/admin/client-updates/claims/${c}`;
    const plan = `${claim}/office-action`;
    const reminder = {
      ...officeAction('Check the written reminder'),
      type: 'written_reminder_review',
      owner: 'Trixie',
    };
    await call('manager', 'PUT', plan, reminder);
    const action = async () =>
      (await json(await call('manager', 'GET', claim))).case.nextOfficeAction;

    const next = { ...officeAction('Call again'), type: 'follow_up' };
    expect((await call('caller', 'PUT', plan, next)).status).toBe(200);
    expect(await action()).toMatchObject({
      ...reminder,
      status: 'open',
      // A caller's own words are for the team, not for the client.
      plannedCall: {
        label: 'Follow up with the pension office',
        status: 'open',
      },
    });
    const { items } = await json(
      await call('caller', 'GET', '/admin/follow-ups?range=all')
    );
    expect(
      items
        .filter((i: { claimId: string }) => i.claimId === c)
        .map((i: { label: string }) => i.label)
        .sort()
    ).toEqual([
      'Check the written reminder',
      'Follow up with the pension office',
    ]);

    // Not the reminder itself.
    for (const body of [
      { ...reminder, status: 'done' },
      { ...reminder, status: 'rescheduled', reason: 'x' },
      { ...next, type: 'senior_review' },
    ])
      expect((await call('caller', 'PUT', plan, body)).status).toBe(403);

    // Logging the call completes the call only.
    await call('caller', 'POST', `${claim}/contacts`, logCall);
    expect(await action()).toMatchObject({
      type: 'written_reminder_review',
      status: 'open',
      plannedCall: { status: 'done' },
    });

    // A planned call outlives the reminder.
    await call('caller', 'PUT', plan, next);
    await call('manager', 'PUT', plan, { ...reminder, status: 'done' });
    expect(await action()).toMatchObject({
      status: 'done',
      plannedCall: {
        label: 'Follow up with the pension office',
        status: 'open',
      },
    });
    expect((await call('caller', 'GET', claim)).status).toBe(200);
  });

  it('keeps the planned call when a review replaces the reminder', async () => {
    const c = await makeClaim('Reviewed');
    const claim = `/admin/client-updates/claims/${c}`;
    const plan = `${claim}/office-action`;
    const view = async () => json(await call('case_manager', 'GET', claim));
    const reminder = {
      ...officeAction('Check the written reminder'),
      type: 'written_reminder_review',
    };
    await call('manager', 'PUT', plan, reminder);
    const next = {
      ...officeAction('Call again'),
      type: 'follow_up',
      dueDate: '2026-12-01',
    };
    await call('caller', 'PUT', plan, next);
    const review = { ...officeAction('Review'), type: 'senior_review' };
    await call('manager', 'PUT', plan, review);
    // Overdue, and the case manager is told so.
    expect((await view()).warnings).toContainEqual({
      kind: 'office_action_overdue',
      since: '2026-12-02',
      detail: 'Follow up with the pension office was due on 2026-12-01.',
    });

    const put = async (body: object) =>
      (await call('caller', 'PUT', plan, body)).status;
    const moved = {
      ...next,
      dueDate: '2027-01-20',
      status: 'rescheduled',
      reason: 'Office closed',
    };
    expect(await put(moved)).toBe(200);
    expect((await view()).case.nextOfficeAction).toMatchObject({
      ...review,
      status: 'open',
      plannedCall: { dueDate: '2027-01-20', status: 'rescheduled' },
    });
    expect((await view()).warnings).toEqual([]);
    expect(await put({ ...review, status: 'done', reason: 'x' })).toBe(403);
    expect(await put({ ...reminder, status: 'done', reason: 'x' })).toBe(403);
    expect(await put({ ...next, status: 'done' })).toBe(403);
    expect(
      await put({ ...next, status: 'done', reason: 'Decision arrived' })
    ).toBe(200);
    expect((await view()).case.nextOfficeAction).toMatchObject({
      ...review,
      status: 'open',
      plannedCall: { status: 'done' },
    });
    // Nothing planned any more: the review stays with the others.
    expect(await put(next)).toBe(403);
  });

  it('plans calls only', async () => {
    const plan = `${base()}/office-action`;
    for (const type of [
      'written_reminder_review',
      'senior_review',
      'confirm_receipt_new_office',
      'send_response',
      'custom',
    ]) {
      const body = { ...officeAction('x'), type };
      expect((await call('caller', 'PUT', plan, body)).status, type).toBe(403);
    }
    // A call to confirm a transfer can be moved, not created.
    const transfer = {
      ...officeAction('Confirm receipt'),
      type: 'confirm_receipt_new_office',
    };
    expect((await call('manager', 'PUT', plan, transfer)).status).toBe(200);
    const later = { ...transfer, status: 'rescheduled', reason: 'Holiday' };
    expect((await call('caller', 'PUT', plan, later)).status).toBe(200);
  });
});

describe('staff list and role changes', () => {
  it('a manager changes a role; it applies to the running session', async () => {
    expect((await call('unassigned', 'GET', '/admin/staff')).status).toBe(200);
    const res = await call(
      'manager',
      'PUT',
      `/admin/staff/${ids.unassigned}/role`,
      { role: 'case_manager' }
    );
    expect(res.status).toBe(200);
    expect((await json(res)).member).toMatchObject({
      role: 'case_manager',
      assigned: true,
      updatedByEmail: `staff-manager-${tag}@example.com`,
    });
    expect((await call('unassigned', 'GET', '/admin/staff')).status).toBe(403);
    const [row] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'staff_role_changed'),
          eq(auditLogs.resourceId, ids.unassigned)
        )
      );
    expect(row.userId).toBe(ids.manager);
    expect(row.details).toMatchObject({
      from: 'manager',
      to: 'case_manager',
      wasAssigned: false,
    });
  });

  it('refuses unknown roles and people who are not staff', async () => {
    const put = (id: string, role: string) =>
      call('manager', 'PUT', `/admin/staff/${id}/role`, { role });
    expect((await put(ids.caller, 'owner')).status).toBe(400);
    expect((await put(ids.client, 'manager')).status).toBe(404);
  });

  it('keeps the last manager, also when two demote each other', async () => {
    // Other test files may leave admins behind: hide them for this test.
    const mine = [ids.manager, ids.unassigned, ids.case_manager, ids.caller];
    const others: { id: string }[] = await db
      .update(users)
      .set({ role: 'user' })
      .where(
        and(
          eq(users.role, 'admin'),
          sql`${users.id} not in (${sql.join(
            mine.map((id) => sql`${id}::uuid`),
            sql`, `
          )})`
        )
      )
      .returning({ id: users.id });
    try {
      const results = await Promise.allSettled([
        StaffRolesService.setRole(ids.unassigned, 'caller', {
          id: ids.manager,
        }),
        StaffRolesService.setRole(ids.manager, 'caller', {
          id: ids.unassigned,
        }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const managers = (await StaffRolesService.list()).filter(
        (s) => s.role === 'manager'
      );
      expect(managers).toHaveLength(1);
      const last = managers[0].id === ids.manager ? 'manager' : 'unassigned';
      const res = await call(last, 'PUT', `/admin/staff/${ids[last]}/role`, {
        role: 'case_manager',
      });
      expect(res.status).toBe(409);
      expect((await json(res)).error).toMatch(/last manager/);
    } finally {
      const otherIds = others.map((o) => o.id);
      if (otherIds.length)
        await db
          .update(users)
          .set({ role: 'admin' })
          .where(inArray(users.id, otherIds));
    }
  });
});

describe('nobody is assigned a role by the code', () => {
  it('listed staff are managers until a manager changes it', async () => {
    for (const email of [
      'case.manager@example.com',
      'director@example.com',
      'lead@example.com',
    ])
      expect(
        await StaffRolesService.roleOf({ id: randomUUID(), email } as {
          id: string;
        })
      ).toBe('manager');
  });
});

describe('/auth/me', () => {
  it('tells the admin app the role and what it allows', async () => {
    const me = async (who: Who | 'client') =>
      (await json(await call(who, 'GET', '/auth/me'))).user;
    expect(await me('case_manager')).toMatchObject({
      role: 'admin',
      staffRole: 'case_manager',
      capabilities: [
        'cases.work',
        'calls.work',
        'customer.contact',
        'customer.view_as',
        'claims.release',
        'client_identity.correct',
        'correction_holds.manage',
        'employers.edit',
        'payout.bank_details',
      ],
    });
    const unassigned = await me('unassigned');
    expect(unassigned.staffRole).toBe('manager');
    expect(unassigned.capabilities).toContain('settings.edit');
    expect(await me('client')).not.toHaveProperty('staffRole');
  });
});

describe('before the migration ran', () => {
  it('everyone keeps the default role', async () => {
    const path = '/admin/integrations/ops-settings';
    await db.execute(
      sql`ALTER TABLE shared.staff_roles RENAME TO staff_roles_hidden`
    );
    try {
      expect((await call('manager', 'GET', path)).status).toBe(200);
    } finally {
      await db.execute(
        sql`ALTER TABLE shared.staff_roles_hidden RENAME TO staff_roles`
      );
    }
  });
});
