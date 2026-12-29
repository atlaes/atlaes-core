/**
 * Staff roles on the admin API against PostgreSQL (migration 0066). The
 * routers are mounted as in src/index.ts, so the blanket /api/admin gate
 * and each router's own guard both run.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { randomUUID } from 'crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  documents,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  statementImports,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { PayoutFlowService } from '../services/payout-flow';
import { StaffRolesService } from '../services/staff-roles';
import type { StaffRole } from '../utils/staff-roles';
import admin from './admin';
import auth from './auth';
import authTwoFactor from './auth-2fa';
import clientUpdatesAdmin from './client-updates-admin';
import { adminEligibilityExclusions } from './eligibility-exclusions';
import integrationsAdmin from './integrations-admin';
import lawFirm from './law-firm';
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
  const claim = (lastName: string) =>
    db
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
  [{ id: claimId }] = await claim('Tanaka');
  [{ id: otherClaimId }] = await claim('Unlisted');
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
  if (importId) {
    await db
      .delete(statementLines)
      .where(eq(statementLines.importId, importId));
    await db.delete(statementImports).where(eq(statementImports.id, importId));
  }
  await db
    .delete(claimsTable)
    .where(inArray(claimsTable.id, [claimId, otherClaimId]));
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
    await PayoutFlowService.recordDecision(
      claimId,
      {
        file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'b.pdf', {
          type: 'application/pdf',
        }),
        receivedAt: '2026-12-02',
        refundAmountEur: 5000.01,
        runExtraction: false,
        publish: true,
        source: 'admin',
      } as Parameters<typeof PayoutFlowService.recordDecision>[1],
      { id: ids.manager }
    );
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

  it('assigns a new credit, but not one that was booked before', async () => {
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
    const line = async (lineNo: number) => {
      const [l] = await db
        .insert(statementLines)
        .values({
          importId,
          lawFirmId: firmId,
          lineNo,
          dedupeHash: `${tag}-${lineNo}`,
          amount: '100.00',
          valueDate: '2026-12-01',
          reference: 'DRV',
          status: 'unmatched',
        })
        .returning();
      return l.id;
    };
    const fresh = await line(1);
    const returned = await line(2);
    await db.insert(auditLogs).values({
      userId: ids.manager,
      action: 'payout_release_cancelled',
      resource: 'claim',
      resourceId: claimId,
      details: { statementLinesReopened: [returned] },
    });
    // An unknown claim: past the guard the service answers 404.
    const assign = (who: Who, id: string) =>
      call(who, 'POST', `/admin/payouts/reconciliation/${id}/assign`, {
        claimId: NIL,
      });
    expect((await assign('case_manager', fresh)).status).toBe(404);
    const denied = await assign('case_manager', returned);
    expect(denied.status).toBe(403);
    expect((await json(denied)).capability).toBe('money.reassign');
    expect((await assign('manager', returned)).status).toBe(404);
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
    const asked = await call('caller', 'POST', path, {
      ...contact,
      customerAction: 'Upload your passport',
    });
    expect(asked.status).toBe(403);
    expect((await json(asked)).capability).toBe('customer.contact');
    expect((await call('caller', 'POST', path, contact)).status).toBe(201);
    const next = await call(
      'caller',
      'PUT',
      `${base()}/office-action`,
      officeAction('Try again')
    );
    expect(next.status).toBe(200);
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

describe('/auth/me', () => {
  it('tells the admin app the role and what it allows', async () => {
    const me = async (who: Who | 'client') =>
      (await json(await call(who, 'GET', '/auth/me'))).user;
    expect(await me('case_manager')).toMatchObject({
      role: 'admin',
      staffRole: 'case_manager',
      capabilities: ['cases.work', 'calls.work', 'customer.contact'],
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
