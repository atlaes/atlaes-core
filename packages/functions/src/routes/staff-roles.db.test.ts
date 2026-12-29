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
  fundsReceipts,
  invoices,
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

const recordDecision = (claim: string, refundAmountEur: number) =>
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
    },
    { id: ids.manager }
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
  await db.delete(claimsTable).where(inArray(claimsTable.id, extraClaims));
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
    expect((await call('manager', 'POST', a.match, {})).status).toBe(200);
    expect((await a.row()).matchedAt).not.toBeNull();

    // A manager's own correction opens it at once, as before.
    const b = await wait();
    const own = await json(await call('manager', 'PATCH', b.decision, patch));
    expect(own.note).toBeNull();
    expect((await b.row()).matchedBy).toBe('auto');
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
    const res = await app.request(`/api/admin/payout/claims/${c}/decision`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.case_manager}` },
      body: form,
    });
    expect(res.status).toBe(201);
    expect((await json(res)).note).toMatch(/manager has to match/);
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

    const first = await reconcile('case_manager', 'assign', { claimId: a });
    expect(first.status).toBe(200);
    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, a));
    const cancel = `/admin/payout/releases/${release.id}/cancel`;
    const reason = { reason: 'Wrong case' };
    expect((await call('manager', 'POST', cancel, reason)).status).toBe(200);

    const refused = [
      await reconcile('case_manager', 'assign', { claimId: b }),
      await reconcile('case_manager', 'dismiss', { note: 'x' }),
      await funds('case_manager', b, credit),
      // Either one is enough: the reference, or amount and value date.
      await funds('case_manager', b, { ...credit, reference: null }),
      await funds('case_manager', b, {
        ...credit,
        amountEur: 1,
        reference: ` drv  ${tag} 77`,
      }),
      await funds('case_manager', b, { ...credit, confirmReassignment: true }),
    ];
    for (const res of refused) {
      expect(res.status).toBe(403);
      expect((await json(res)).capability).toBe('money.reassign');
    }

    const moved = await reconcile('manager', 'assign', { claimId: b });
    expect(moved.status).toBe(200);

    // The same credit on a third case.
    const third = await funds('case_manager', d, credit);
    expect(third.status).toBe(403);
    expect((await json(third)).error).toMatch(/already recorded on another/);
    const asked = await funds('manager', d, credit);
    expect(asked.status).toBe(409);
    expect((await json(asked)).code).toBe('confirm_reassignment');
    const confirmed = { ...credit, confirmReassignment: true };
    expect((await funds('manager', d, confirmed)).status).toBe(201);

    // An unrelated credit stays open to the case manager.
    const other = { amountEur: 99, valueDate: '2026-12-06', reference: null };
    const fresh = await makeClaim('Fresh');
    expect((await funds('case_manager', fresh, other)).status).toBe(201);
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
          sql`select next_office_action, open_customer_task from claims.claims where id = ${c}`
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
  it('the named staff are managers until a manager changes it', async () => {
    for (const email of [
      'trixie@germanypensionrefund.com',
      'anna@atlaes.de',
      'johannes@atlaes.de',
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
