import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import { users } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import eligibilityLeads from '../routes/eligibility-leads';
import partnersAdmin from '../routes/partners-admin';
import { ClaimsApplicationService } from './claims-application';
import {
  adoptUserPartner,
  currentQuarter,
  normalizePartner,
  parseQuarter,
  partnerFromLeads,
} from './partners';
import { AuthService } from '../utils/auth';

// Referral-partner tag (migration 0040, GPR_Creet_Page brief § 3).
//   pnpm vitest run src/services/partners.test.ts
const TEST_DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';

const stamp = Date.now();
const leadEmail = `test-partner-lead-${stamp}@example.com`;
const plainEmail = `test-partner-plain-${stamp}@example.com`;

let testClient: ReturnType<typeof postgres>;
let testDb: ReturnType<typeof drizzle>;
let app: Hono;
const userIds: string[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const answers = {
  citizenship: 'US',
  secondCitizenship: null,
  residence: 'IN',
  lastContributionMonth: '2025-03',
  localPension: null,
  localPensionEndMonth: null,
  effectiveLastMonth: '2025-03',
  germanMonths: 'lt60',
};

const reviewBody = (email: string, partner: unknown) => ({
  kind: 'review',
  email,
  firstName: 'Test',
  lastName: 'Partner',
  ruleSet: 'GPR-ELIG-2026-11-10',
  result: 'NOT_NOW',
  blockReason: 'residence-india',
  answers,
  partner,
  utmSource: 'creet',
  utmMedium: 'tool',
  utmCampaign: 'affiliates',
  landingPage: '/creet',
});

const postLead = (body: unknown) =>
  app.request('/api/eligibility-leads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

async function makeUser(label: string, role = 'user') {
  const [user] = await testDb
    .insert(users)
    .values({
      email: `test-partner-${label}-${stamp}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(user.id);
  return user;
}

describe('partner helpers', () => {
  it('accepts only known partners', () => {
    expect(normalizePartner(' Creet ')).toBe('creet');
    expect(normalizePartner('refundsib')).toBe('refundsib');
    expect(normalizePartner('phoebe')).toBe('phoebe');
    expect(normalizePartner('evil')).toBeNull();
    expect(normalizePartner(42)).toBeNull();
    expect(normalizePartner(undefined)).toBeNull();
  });

  it('parses quarters', () => {
    const q = parseQuarter('2026-q4');
    expect(q?.quarter).toBe('2026-Q4');
    expect(q?.from.toISOString()).toBe('2026-10-01T00:00:00.000Z');
    expect(q?.to.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(parseQuarter('2026-Q5')).toBeNull();
    expect(currentQuarter(new Date('2026-12-07T10:00:00Z'))).toBe('2026-Q4');
  });
});

describe('partner tag on leads, accounts and claims', () => {
  beforeAll(() => {
    testClient = postgres(TEST_DATABASE_URL);
    testDb = drizzle(testClient);
    app = new Hono();
    app.route('/api/eligibility-leads', eligibilityLeads);
    app.route('/api/admin/partners', partnersAdmin);
  });

  afterAll(async () => {
    try {
      await testClient`DELETE FROM gpr.leads WHERE email IN ${testClient([leadEmail, plainEmail])}`;
      if (userIds.length) {
        await testClient`DELETE FROM claims.claims WHERE user_id IN ${testClient(userIds)}`;
        await testClient`DELETE FROM shared.audit_logs WHERE user_id IN ${testClient(userIds)}`;
        await testClient`DELETE FROM shared.users WHERE id IN ${testClient(userIds)}`;
      }
    } finally {
      await testClient.end();
    }
  });

  it('stores the partner on an eligibility lead and drops unknown ones', async () => {
    const res = await postLead(reviewBody(leadEmail, 'creet'));
    expect(res.status).toBe(201);
    const plain = await postLead(reviewBody(plainEmail, 'not-a-partner'));
    expect(plain.status).toBe(201);

    const rows = await testClient<
      { email: string; partner: string | null; utm_source: string | null }[]
    >`SELECT email, partner, utm_source FROM gpr.leads WHERE email IN ${testClient([leadEmail, plainEmail])}`;
    const byEmail = Object.fromEntries(rows.map((r) => [r.email, r]));
    expect(byEmail[leadEmail].partner).toBe('creet');
    expect(byEmail[leadEmail].utm_source).toBe('creet');
    expect(byEmail[plainEmail].partner).toBeNull();
  });

  it('gives an account the partner of its lead, once', async () => {
    expect(await partnerFromLeads(leadEmail.toUpperCase())).toBe('creet');
    expect(await partnerFromLeads(plainEmail)).toBeNull();

    const user = await makeUser('account');
    await adoptUserPartner(user.id, 'creet');
    await adoptUserPartner(user.id, 'phoebe'); // never overwritten
    const [row] = await testDb
      .select({ partner: users.partner })
      .from(users)
      .where(eq(users.id, user.id));
    expect(row.partner).toBe('creet');
  });

  it('tags a claim from its attribution, else from the account', async () => {
    const fresh = await makeUser('fresh');
    const claim = await ClaimsApplicationService.createClaim(
      fresh.id,
      undefined,
      'drv_refund',
      { utmSource: 'test', partner: 'creet' }
    );
    const [c1] = await testDb
      .select({ partner: claimsTable.partner })
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id));
    expect(c1.partner).toBe('creet');
    // The account adopts the claim's partner.
    const [u1] = await testDb
      .select({ partner: users.partner })
      .from(users)
      .where(eq(users.id, fresh.id));
    expect(u1.partner).toBe('creet');

    // A later claim without a partner in its attribution keeps the account's.
    const second = await ClaimsApplicationService.createClaim(
      fresh.id,
      undefined,
      'drv_refund',
      { utmSource: 'google' }
    );
    const [c2] = await testDb
      .select({ partner: claimsTable.partner })
      .from(claimsTable)
      .where(eq(claimsTable.id, second.id));
    expect(c2.partner).toBe('creet');
  });

  it('reports referrals, agreements, pending cases, refunds and fees per quarter', async () => {
    const owner = await makeUser('report');
    const claim = await ClaimsApplicationService.createClaim(
      owner.id,
      undefined,
      'drv_refund',
      { partner: 'refundsib' }
    );
    const now = new Date();
    await testDb
      .update(claimsTable)
      .set({ status: 'submitted', submittedAt: now })
      .where(eq(claimsTable.id, claim.id));
    const done = await ClaimsApplicationService.createClaim(
      owner.id,
      undefined,
      'drv_refund',
      { partner: 'refundsib' }
    );
    await testDb
      .update(claimsTable)
      .set({ status: 'completed', submittedAt: now })
      .where(eq(claimsTable.id, done.id));
    const release = {
      claimId: done.id,
      amountReceivedEur: '10000.00',
      valueDate: now.toISOString().slice(0, 10),
      fundsRecordedAt: now,
      feeEur: '975.00',
      lawFirmFeeEur: '200.00',
      atlaesShareEur: '775.00',
      clientAmountEur: '9025.00',
    };
    await testDb.insert(payoutReleases).values(release);
    // A cancelled release does not count.
    await testDb
      .insert(payoutReleases)
      .values({ ...release, status: 'cancelled', feeEur: '500.00' });

    const admin = await makeUser('admin', 'admin');
    const token = AuthService.generateTokens({
      userId: admin.id,
      email: admin.email,
      emailVerified: true,
      role: 'admin',
    }).accessToken;
    const res = await app.request(
      `/api/admin/partners/report?quarter=${currentQuarter(now)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    expect(res.status).toBe(200);
    const body: Json = await res.json();
    const sib = body.rows.find((r: Json) => r.partner === 'refundsib');
    expect(sib.signedAgreements).toBeGreaterThanOrEqual(2);
    expect(sib.pendingCases).toBeGreaterThanOrEqual(1);
    expect(sib.completedRefunds).toBeGreaterThanOrEqual(1);
    expect(sib.serviceFeeEur).toBeGreaterThanOrEqual(975);
    const creet = body.rows.find((r: Json) => r.partner === 'creet');
    expect(creet.referredPersons).toBeGreaterThanOrEqual(2);

    const bad = await app.request('/api/admin/partners/report?quarter=Q4', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(bad.status).toBe(400);

    const userToken = AuthService.generateTokens({
      userId: owner.id,
      email: owner.email,
      emailVerified: true,
      role: 'user',
    }).accessToken;
    const denied = await app.request('/api/admin/partners/report', {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    expect(denied.status).toBe(403);
  });
});
