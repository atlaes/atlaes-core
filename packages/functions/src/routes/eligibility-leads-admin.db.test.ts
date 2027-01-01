/**
 * Eligibility leads in the staff admin against PostgreSQL: search, filters,
 * tabs, paging, the four sign-up statuses with their claim, and who may
 * open the list (handover v1.2 ch. 03).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { Hono } from 'hono';
import { eq, inArray, like, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  documents,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import { leads, type NewLead } from '../drizzle/schema/leads';
import { staffRoles } from '../drizzle/schema/staff-roles';
import type { StaffRole } from '../utils/staff-roles';
import { ClaimReviewService } from '../services/claim-review';
import { ClaimsApplicationService } from '../services/claims-application';
import { ClientDetailsService } from '../services/client-details-admin';
import { clientRequests } from '../drizzle/schema/client-requests';
import { ClientUpdatesService } from '../services/client-updates';
import { inheritPartnerFromLeads } from '../services/partners';
import { adminEligibilityLeads } from './eligibility-leads';

const tag = `el${Math.random().toString(36).slice(2, 9)}`;
const mail = (name: string) => `${name}-${tag}@example.com`;
const DAY = 24 * 3600 * 1000;
const app = new Hono();
app.route('/api/admin/eligibility-leads', adminEligibilityLeads);

const tokens: Record<string, string> = {};
const userIds: string[] = [];

async function makeUser(name: string, role = 'user', staff?: StaffRole) {
  const [u] = await db
    .insert(users)
    .values({ email: mail(name), emailVerified: true, role })
    .returning();
  userIds.push(u.id);
  if (staff) await db.insert(staffRoles).values({ userId: u.id, role: staff });
  tokens[name] = AuthService.generateTokens({
    userId: u.id,
    email: u.email,
    emailVerified: true,
    role,
  }).accessToken;
  return u.id;
}

async function addLead(name: string, values: Partial<NewLead> = {}) {
  const [row] = await db
    .insert(leads)
    .values({ type: 'gpr-elig-review', email: mail(name), ...values })
    .returning();
  return row;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const get = (path: string, who = 'manager') =>
  app.request(`/api/admin/eligibility-leads${path}`, {
    headers: tokens[who] ? { Authorization: `Bearer ${tokens[who]}` } : {},
  });

/** The list, always narrowed to this run's records. */
async function list(params: Record<string, string> = {}): Promise<Json> {
  const { search, ...rest } = params;
  const q = new URLSearchParams({
    ...rest,
    search: [tag, search].filter(Boolean).join(' '),
  });
  const res = await get(`?${q}`);
  expect(res.status).toBe(200);
  return res.json();
}
const names = (data: Json): string[] =>
  data.leads.map((l: Json) => l.email.replace(`-${tag}@example.com`, ''));

beforeAll(async () => {
  await makeUser('manager', 'admin', 'manager');
  await makeUser('trixie', 'admin', 'case_manager');
  await makeUser('christian', 'admin', 'caller');
  await makeUser('client');
});

afterAll(async () => {
  await db.delete(leads).where(like(leads.email, `%${tag}%`));
  const claims = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(inArray(claimsTable.userId, userIds));
  if (claims.length)
    await db.delete(claimWorkflowStates).where(
      inArray(
        claimWorkflowStates.claimId,
        claims.map((c: { id: string }) => c.id)
      )
    );
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('who may open the leads', () => {
  it('managers and case managers, not the caller, clients or strangers', async () => {
    for (const path of ['', '/sources?type=signup']) {
      expect((await get(path, 'manager')).status).toBe(200);
      expect((await get(path, 'trixie')).status).toBe(200);
      expect((await get(path, 'christian')).status).toBe(403);
      expect((await get(path, 'client')).status).toBe(403);
      expect((await get(path, 'nobody')).status).toBe(401);
    }
  });

  it('the caller cannot change a status either', async () => {
    const lead = await addLead('perm', { status: 'open' });
    const post = (who: string) =>
      app.request(`/api/admin/eligibility-leads/${lead.id}/status`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokens[who]}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'closed' }),
      });
    expect((await post('christian')).status).toBe(403);
    expect((await post('trixie')).status).toBe(200);
    await db.delete(leads).where(eq(leads.id, lead.id));
  });
});

describe('search, filters and tabs', () => {
  beforeAll(async () => {
    await addLead('priya', {
      firstName: 'Priya',
      lastName: 'Sharma',
      status: 'open',
      partner: 'creet',
      utmSource: 'creet',
      // 23:30 UTC on 9 June is 10 June in Berlin.
      createdAt: new Date('2026-06-09T23:30:00Z'),
    });
    await addLead('ken', {
      firstName: 'Ken',
      lastName: 'Mori_1',
      status: 'replied',
      utmSource: 'Google',
      createdAt: new Date('2026-06-12T10:00:00Z'),
    });
    await addLead('ana', {
      firstName: 'Ana',
      lastName: 'MoriX1',
      status: null,
      referrer: 'https://www.Example.org/a/page?x=1',
      createdAt: new Date('2026-06-14T21:59:00Z'),
    });
    await addLead('own', {
      firstName: 'Own',
      lastName: 'Site',
      status: 'closed',
      referrer: 'https://germanypensionrefund.com/check/3-step',
      createdAt: new Date('2026-06-14T22:00:00Z'),
    });
    await addLead('rem-sent', {
      type: 'gpr-elig-reminder',
      reminderSentAt: new Date(),
      createdAt: new Date('2026-06-11T10:00:00Z'),
    });
    await addLead('rem-wait', {
      type: 'gpr-elig-reminder',
      gclid: 'abc',
      createdAt: new Date('2026-06-13T10:00:00Z'),
    });
    // Not leads of the check: never listed.
    await addLead('guide', { type: 'v0900-guide' });
  });

  it('keeps the tabs apart, newest first, with a count for each', async () => {
    const reviews = await list();
    expect(names(reviews)).toEqual(['own', 'ana', 'ken', 'priya']);
    expect(reviews).toMatchObject({
      total: 4,
      page: 1,
      limit: 25,
      tabCounts: { review: 4, reminder: 2, signup: 0 },
      statusCounts: { open: 2, replied: 1, closed: 1 },
    });
    expect(names(await list({ type: 'reminder' }))).toEqual([
      'rem-wait',
      'rem-sent',
    ]);
  });

  it('searches name and e-mail, every word in any order', async () => {
    expect(names(await list({ search: 'sharma PRIYA' }))).toEqual(['priya']);
    expect(names(await list({ search: 'ken-' }))).toEqual(['ken']);
    expect(names(await list({ search: 'sharma ken' }))).toEqual([]);
    // Wildcards are plain characters: MoriX1 does not match "mori_1".
    expect(names(await list({ search: 'mori_1' }))).toEqual(['ken']);
    expect(names(await list({ search: '%' }))).toEqual([]);
    // Matches in the other tabs are counted there.
    const other = await list({ search: 'rem-wait' });
    expect(other).toMatchObject({
      total: 0,
      tabCounts: { review: 0, reminder: 1 },
    });
  });

  it('filters by Berlin calendar days, both ends included', async () => {
    expect(names(await list({ from: '2026-06-10', to: '2026-06-10' }))).toEqual(
      ['priya']
    );
    expect(names(await list({ to: '2026-06-09' }))).toEqual([]);
    expect(names(await list({ from: '2026-06-12', to: '2026-06-14' }))).toEqual(
      ['ana', 'ken']
    );
    expect(names(await list({ from: '2026-06-15' }))).toEqual(['own']);
  });

  it('filters by source: partner first, own pages are no source', async () => {
    const of = async (source: string, type = 'review') =>
      names(await list({ source, type }));
    expect(await of('partner:creet')).toEqual(['priya']);
    expect(await of('utm:creet')).toEqual([]);
    expect(await of('utm:google')).toEqual(['ken']);
    expect(await of('site:example.org')).toEqual(['ana']);
    expect(await of('none')).toEqual(['own']);
    expect(await of('click:google', 'reminder')).toEqual(['rem-wait']);

    const { sources } = (await (await get('/sources')).json()) as Json;
    expect(sources).toContainEqual({
      key: 'partner:creet',
      label: 'Partner: Creet',
      count: expect.any(Number),
    });
    const counts = sources.map((s: Json) => s.count);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
  });

  it('knows every mark of a paid click, as the figures do', async () => {
    const marks = ['gbraid', 'wbraid', 'msclkid'] as const;
    const added = [
      // As one visit, and as a list of visits.
      ...(await Promise.all(
        marks.map((m) =>
          addLead(`ad-${m}`, {
            type: 'gpr-elig-reminder',
            attribution: { [m]: 'abc' },
          })
        )
      )),
      await addLead('ad-first', {
        type: 'gpr-elig-reminder',
        attribution: { touches: [{ gbraid: 'abc' }, { msclkid: 'later' }] },
      }),
      await addLead('ad-later', {
        type: 'gpr-elig-reminder',
        attribution: { touches: [{}, { msclkid: 'later' }] },
      }),
    ];
    const of = async (source: string) =>
      names(await list({ source, type: 'reminder' }));
    expect((await of('click:google')).sort()).toEqual(
      ['ad-first', 'ad-gbraid', 'ad-wbraid', 'rem-wait'].sort()
    );
    expect(await of('click:microsoft')).toEqual(['ad-msclkid']);
    expect(await of('none')).toContain('ad-later');
    const { leads: found } = await list({
      source: 'click:microsoft',
      type: 'reminder',
    });
    expect(found[0].source.label).toBe('Microsoft ad click');
    for (const l of added) await db.delete(leads).where(eq(leads.id, l.id));
  });

  it('filters by status; the counts still cover every status', async () => {
    const open = await list({ status: 'open' });
    // A record without a status is open.
    expect(names(open)).toEqual(['ana', 'priya']);
    expect(open).toMatchObject({
      total: 2,
      tabCounts: { review: 4 },
      statusCounts: { open: 2, replied: 1, closed: 1 },
    });
    expect(names(await list({ type: 'reminder', status: 'sent' }))).toEqual([
      'rem-sent',
    ]);
    expect(names(await list({ type: 'reminder', status: 'waiting' }))).toEqual([
      'rem-wait',
    ]);
  });

  it('refuses unknown or impossible filters', async () => {
    for (const q of [
      '?type=other',
      '?status=dormant',
      '?type=signup&status=open',
      '?from=2026-02-30',
      // The year 0 is a date for JavaScript, but not for Postgres.
      '?from=0000-01-01',
      '?to=0000-12-31',
      '?from=2026-06-02&to=2026-06-01',
      '?page=0',
      '?page=x',
      '?limit=101',
    ])
      expect((await get(q)).status, q).toBe(400);
    // The first and last days Postgres and the format both know.
    expect((await get('?from=0001-01-01&to=9999-12-31')).status).toBe(200);
    // Empty values count as "no filter".
    expect((await get('?type=&search=&from=&status=&page=')).status).toBe(200);
  });
});

describe('paging', () => {
  it('reaches every record once, past the old limit of 200', async () => {
    const sameTime = new Date('2026-05-01T10:00:00Z');
    await db.insert(leads).values(
      Array.from({ length: 205 }, (_, i) => ({
        type: 'gpr-elig-review',
        email: mail(`bulk${i}`),
        createdAt: sameTime,
      }))
    );
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const data = await list({
        search: 'bulk',
        page: String(page),
        limit: '100',
      });
      expect(data).toMatchObject({ total: 205, page, limit: 100 });
      expect(data.leads).toHaveLength(page < 3 ? 100 : 5);
      seen.push(...names(data));
    }
    expect(new Set(seen).size).toBe(205);

    // Exactly full pages: no empty page after the last one.
    const last = await list({ search: 'bulk', page: '5', limit: '41' });
    expect(last).toMatchObject({ total: 205, page: 5 });
    expect(last.leads).toHaveLength(41);
    const past = await list({ search: 'bulk', page: '99', limit: '41' });
    expect(past.page).toBe(5);
    expect(names(past)).toEqual(names(last));
  });

  it('shows page 1 of an empty result', async () => {
    expect(await list({ search: 'nobody-here', page: '4' })).toMatchObject({
      leads: [],
      total: 0,
      page: 1,
    });
  });
});

describe('sign-ups', () => {
  const signup = (name: string, createdAt = new Date()) =>
    addLead(name, {
      type: 'gpr-elig-signup',
      attestedAt: createdAt,
      createdAt,
    });
  const row = async (name: string): Promise<Json> =>
    (await list({ type: 'signup', search: `${name}-` })).leads[0];
  const setClaim = (
    id: string,
    values: Partial<typeof claimsTable.$inferInsert>
  ) => db.update(claimsTable).set(values).where(eq(claimsTable.id, id));

  it('goes from registered to in progress, dormant, back, and order placed', async () => {
    await signup('mei');
    // The sign-in link was asked for, no account yet: none of the four.
    expect((await row('mei')).signup).toMatchObject({
      state: 'no_account',
      claimId: null,
      lastActivityAt: null,
    });

    const userId = await makeUser('mei');
    expect((await row('mei')).signup).toMatchObject({
      state: 'registered',
      claimId: null,
      lastActivityAt: expect.any(String),
    });

    // A draft without any answer: still registered, already linked.
    const claim = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund'
    );
    expect((await row('mei')).signup).toMatchObject({
      state: 'registered',
      claimId: claim.id,
      lastStep: null,
    });

    await ClaimsApplicationService.updateClaim(claim.id, userId, {
      claimType: 'own_refund',
    });
    await ClaimsApplicationService.markStepComplete(
      claim.id,
      userId,
      'claimType'
    );
    expect((await row('mei')).signup).toMatchObject({
      state: 'in_progress',
      claimId: claim.id,
      lastStep: { key: 'claimType', label: 'Claim type' },
    });

    // Boundary: 30 days without activity.
    await setClaim(claim.id, {
      lastCustomerActivityAt: new Date(Date.now() - 30 * DAY + 60_000),
    });
    expect((await row('mei')).signup.state).toBe('in_progress');
    const old = new Date(Date.now() - 30 * DAY - 1000);
    // A staff edit moves updated_at only.
    await setClaim(claim.id, {
      lastCustomerActivityAt: old,
      updatedAt: new Date(),
    });
    expect((await row('mei')).signup).toMatchObject({
      state: 'dormant',
      lastActivityAt: old.toISOString(),
      claimId: claim.id,
    });

    await ClaimsApplicationService.updateClaim(claim.id, userId, {
      firstName: 'Mei',
      lastName: 'Tanaka',
    });
    expect((await row('mei')).signup).toMatchObject({
      state: 'in_progress',
      claimName: 'Mei Tanaka',
    });

    await setClaim(claim.id, {
      status: 'submitted',
      submittedAt: new Date(),
      lawFirmRef: '12345-26',
      lastCustomerActivityAt: old,
    });
    expect((await row('mei')).signup).toMatchObject({
      state: 'order_placed',
      claimId: claim.id,
      claimRef: '12345-26',
    });
    // An order stays an order, also when the case is rejected later.
    await setClaim(claim.id, { status: 'rejected' });
    expect((await row('mei')).signup.state).toBe('order_placed');
  });

  it('is found by the client name, file number and claim ID', async () => {
    const found = await row('mei');
    for (const search of [
      'tanaka mei',
      '12345-26',
      found.signup.claimId,
      found.signup.claimId.slice(0, 8),
    ])
      expect(names(await list({ type: 'signup', search }))).toEqual(['mei']);
  });

  it('shows an application stopped before an order as ended', async () => {
    await signup('stop');
    const userId = await makeUser('stop');
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId,
        caseType: 'drv_refund',
        status: 'rejected',
        lastCustomerActivityAt: new Date(),
      })
      .returning();
    expect((await row('stop')).signup).toMatchObject({
      state: 'ended',
      claimId: c.id,
    });
    // A new application counts from then on.
    const next = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund'
    );
    expect((await row('stop')).signup).toMatchObject({
      state: 'registered',
      claimId: next.id,
    });
  });

  it('links each sign-up to its own claim, and never to another service', async () => {
    const userId = await makeUser('two');
    const first = new Date(Date.now() - 100 * DAY);
    await signup('two', first);
    const [ordered] = await db
      .insert(claimsTable)
      .values({
        userId,
        caseType: 'drv_refund',
        status: 'completed',
        submittedAt: new Date(Date.now() - 90 * DAY),
        createdAt: new Date(Date.now() - 95 * DAY),
        lastCustomerActivityAt: new Date(Date.now() - 90 * DAY),
      })
      .returning();
    await db.insert(claimsTable).values({
      userId,
      caseType: 'vbl_refund',
      status: 'submitted',
      submittedAt: new Date(),
      lastCustomerActivityAt: new Date(),
    });
    await signup('two', new Date(Date.now() - 2 * DAY));
    const [draft] = await db
      .insert(claimsTable)
      .values({
        userId,
        caseType: 'drv_refund',
        status: 'draft',
        lastCustomerActivityAt: new Date(),
      })
      .returning();
    const data = await list({ type: 'signup', search: 'two-' });
    expect(
      data.leads.map((l: Json) => [l.signup.state, l.signup.claimId])
    ).toEqual([
      ['in_progress', draft.id],
      ['order_placed', ordered.id],
    ]);
  });

  describe('after staff change the e-mail of the client', () => {
    /** A sign-up whose account has a submitted claim. */
    const ordered = async (name: string) => {
      const lead = await signup(name);
      const userId = await makeUser(name);
      const [claim] = await db
        .insert(claimsTable)
        .values({
          userId,
          caseType: 'drv_refund',
          status: 'submitted',
          submittedAt: new Date(),
          lastCustomerActivityAt: new Date(),
        })
        .returning();
      return { lead, userId, claim };
    };
    const changeEmail = (claimId: string, name: string) =>
      ClientDetailsService.update(claimId, userIds[0], { email: mail(name) });
    const linkedTo = async (leadId: string) => {
      const [l] = await db
        .select({ userId: leads.userId })
        .from(leads)
        .where(eq(leads.id, leadId));
      return l.userId;
    };

    it('keeps the claim of a sign-up linked at sign-in', async () => {
      const { lead, userId, claim } = await ordered('move');
      await inheritPartnerFromLeads(userId, mail('move'));
      expect(await linkedTo(lead.id)).toBe(userId);

      await changeEmail(claim.id, 'fresh');
      // By the old address, the new one, and the status filter.
      for (const search of ['move-', 'fresh-']) {
        const data = await list({
          type: 'signup',
          search,
          status: 'order_placed',
        });
        expect(names(data)).toEqual(['move']);
        expect(data.leads[0].signup).toMatchObject({
          state: 'order_placed',
          claimId: claim.id,
          accountEmail: mail('fresh'),
        });
      }

      // Somebody else who later uses the old address does not get the
      // sign-up, and a new sign-up there is their own.
      const other = await makeUser('move');
      await inheritPartnerFromLeads(other, mail('move'));
      expect(await linkedTo(lead.id)).toBe(userId);
      expect((await row('fresh')).signup.claimId).toBe(claim.id);
    });

    it('also when the sign-up was not linked before the change', async () => {
      const { lead, userId, claim } = await ordered('late');
      expect(await linkedTo(lead.id)).toBeNull();
      await changeEmail(claim.id, 'later');
      expect(await linkedTo(lead.id)).toBe(userId);
      expect((await row('later')).signup).toMatchObject({
        state: 'order_placed',
        claimId: claim.id,
      });
    });

    const dayIn = (days: number) =>
      new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
    const fileFrom = dayIn(90);
    const later = { result: 'PROCEED_FROM_DATE', fileFrom };
    /** Starts the review and returns the filing date it took over. */
    const fileFromOf = async (claimId: string) => {
      await ClaimReviewService.startReview(claimId, {
        triggeredBy: 'system',
        userId: null,
      });
      const [c] = await db
        .select({
          fileFrom: claimsTable.fileFrom,
          reviewStatus: claimsTable.reviewStatus,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId));
      expect(c.reviewStatus).toBe('pending');
      return c.fileFrom;
    };

    it('still takes the filing date of the sign-up for the review', async () => {
      const moved = await ordered('date');
      await db.update(leads).set(later).where(eq(leads.id, moved.lead.id));
      await inheritPartnerFromLeads(moved.userId, mail('date'));
      await changeEmail(moved.claim.id, 'date-new');
      expect(await fileFromOf(moved.claim.id)).toBe(fileFrom);

      // Not linked: by e-mail, as before.
      const unlinked = await ordered('date-mail');
      await db.update(leads).set(later).where(eq(leads.id, unlinked.lead.id));
      expect(await fileFromOf(unlinked.claim.id)).toBe(fileFrom);

      // The client signs in with the old address again and gets a second
      // account. The sign-up stays with the first one in the list, but its
      // date holds this claim too: rather too late than too early.
      const next = await makeUser('date');
      await inheritPartnerFromLeads(next, mail('date'));
      const [claim] = await db
        .insert(claimsTable)
        .values({ userId: next, caseType: 'drv_refund', status: 'submitted' })
        .returning();
      expect(await fileFromOf(claim.id)).toBe(fileFrom);
      expect(await linkedTo(moved.lead.id)).toBe(moved.userId);
    });

    it('takes the date of an older sign-up at the new address', async () => {
      const old = await signup('older', new Date(Date.now() - 20 * DAY));
      await db.update(leads).set(later).where(eq(leads.id, old.id));
      const { userId, claim } = await ordered('undated');
      await inheritPartnerFromLeads(userId, mail('undated'));
      await changeEmail(claim.id, 'older');
      expect(await fileFromOf(claim.id)).toBe(fileFrom);
    });

    it('takes the latest date to come, and none that has passed', async () => {
      const { lead, userId, claim } = await ordered('many');
      await db
        .update(leads)
        .set({ ...later, fileFrom: dayIn(-5) })
        .where(eq(leads.id, lead.id));
      const other = await ordered('past');
      await db
        .update(leads)
        .set({ ...later, fileFrom: dayIn(-5) })
        .where(eq(leads.id, other.lead.id));
      for (const days of [90, 30]) {
        const l = await signup('many');
        await db
          .update(leads)
          .set({ ...later, fileFrom: dayIn(days) })
          .where(eq(leads.id, l.id));
      }
      await inheritPartnerFromLeads(userId, mail('many'));
      expect(await fileFromOf(claim.id)).toBe(fileFrom);
      expect(await fileFromOf(other.claim.id)).toBeNull();
    });

    it('goes back to "no account" when the account is deleted', async () => {
      const lead = await signup('gone');
      const userId = await makeUser('gone');
      await inheritPartnerFromLeads(userId, mail('gone'));
      await db.delete(users).where(eq(users.id, userId));
      expect(await linkedTo(lead.id)).toBeNull();
      expect((await row('gone')).signup.state).toBe('no_account');
    });
  });

  it('counts one order per claim, but pages through every record', async () => {
    const userId = await makeUser('twice');
    await signup('twice', new Date(Date.now() - 5 * DAY));
    await signup('twice', new Date(Date.now() - 4 * DAY));
    await db.insert(claimsTable).values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      submittedAt: new Date(),
    });
    const data = await list({
      type: 'signup',
      search: 'twice-',
      status: 'order_placed',
      limit: '1',
      page: '2',
    });
    expect(data.leads).toHaveLength(1);
    expect(data).toMatchObject({
      total: 2,
      page: 2,
      tabCounts: { signup: 2 },
      statusCounts: { order_placed: 1 },
    });
  });

  it('filters by each of the four statuses', async () => {
    const started = async (name: string, at: Date) => {
      await signup(name);
      const userId = await makeUser(name);
      await db.insert(claimsTable).values({
        userId,
        caseType: 'drv_refund',
        status: 'draft',
        lastCustomerActivityAt: at,
      });
    };
    await signup('f-link');
    await signup('f-reg');
    await makeUser('f-reg');
    await started('f-act', new Date());
    await started('f-dorm', new Date(Date.now() - 45 * DAY));
    await started('f-ord', new Date());
    await db
      .update(claimsTable)
      .set({ status: 'submitted', submittedAt: new Date() })
      .where(
        sql`${claimsTable.userId} = (select id from shared.users where email = ${mail('f-ord')})`
      );

    const of = (status: string) =>
      list({ type: 'signup', search: 'f-', status });
    expect(names(await of('registered'))).toEqual(['f-reg']);
    expect(names(await of('in_progress'))).toEqual(['f-act']);
    expect(names(await of('dormant'))).toEqual(['f-dorm']);
    const placed = await of('order_placed');
    expect(names(placed)).toEqual(['f-ord']);
    expect(placed).toMatchObject({
      total: 1,
      tabCounts: { signup: 5 },
      statusCounts: {
        no_account: 1,
        registered: 1,
        in_progress: 1,
        dormant: 1,
        order_placed: 1,
      },
    });
  });
});

describe('what counts as client activity on a claim', () => {
  const activity = async (id: string): Promise<Date | null> => {
    const [r] = await db
      .select({ at: claimsTable.lastCustomerActivityAt })
      .from(claimsTable)
      .where(eq(claimsTable.id, id));
    return r.at;
  };

  it('new answers, steps, uploads and the signature do; repeats do not', async () => {
    const userId = await makeUser('act');
    const { id } = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund'
    );
    expect(await activity(id)).toBeNull();

    const old = new Date('2026-01-01T00:00:00Z');
    const moves = async (run: () => Promise<unknown>) => {
      await db
        .update(claimsTable)
        .set({ lastCustomerActivityAt: old })
        .where(eq(claimsTable.id, id));
      await run();
      return (await activity(id))!.getTime() > old.getTime();
    };
    const save =
      (data: Parameters<typeof ClaimsApplicationService.updateClaim>[2]) =>
      () =>
        ClaimsApplicationService.updateClaim(id, userId, data);
    const step = () =>
      ClaimsApplicationService.markStepComplete(id, userId, 'claimType');

    expect(await moves(save({ claimType: 'own_refund' }))).toBe(true);
    expect(await moves(save({ claimType: 'own_refund' }))).toBe(false);
    // The certificate download saves an empty change.
    expect(await moves(save({}))).toBe(false);
    expect(await moves(save({ dateOfBirth: '1990-02-03' }))).toBe(true);
    expect(await moves(save({ dateOfBirth: '1990-02-03' }))).toBe(false);
    expect(await moves(save({ bankDetailsDeferred: false }))).toBe(false);
    expect(await moves(save({ bankDetailsDeferred: true }))).toBe(true);
    expect(await moves(step)).toBe(true);
    expect(await moves(step)).toBe(false);

    const [doc] = await db
      .insert(documents)
      .values({
        userId,
        fileName: 'p.pdf',
        fileType: 'application/pdf',
        fileSize: 1,
        s3Key: `test/${tag}`,
      })
      .returning();
    expect(
      await moves(() =>
        ClaimsApplicationService.addDocument(id, userId, doc.id, 'passport')
      )
    ).toBe(true);
    const [sig] = await db
      .insert(signatures)
      .values({ userId, signatureData: 'x' })
      .returning();
    expect(
      await moves(() =>
        ClaimsApplicationService.attachSignature(id, userId, sig.id)
      )
    ).toBe(true);
  });

  it('the late spouse saved again unchanged does not', async () => {
    const userId = await makeUser('spouse');
    const { id } = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund'
    );
    const old = new Date('2026-01-01T00:00:00Z');
    const save = async (lastName: string) => {
      await db
        .update(claimsTable)
        .set({ lastCustomerActivityAt: old })
        .where(eq(claimsTable.id, id));
      // Postgres returns jsonb keys in its own order, not in this one.
      await ClaimsApplicationService.updateClaim(id, userId, {
        lateSpouse: {
          lastName,
          firstName: 'Kenji',
          nationality: 'JP',
          dateOfBirth: '1950-02-03',
          dateOfDeath: '2025-02-03',
        },
      });
      return (await activity(id))!.getTime() > old.getTime();
    };
    expect(await save('Tanaka')).toBe(true);
    expect(await save('Tanaka')).toBe(false);
    expect(await save('Mori')).toBe(true);
  });

  it('files sent for a request after the order do; staff work does not', async () => {
    const userId = await makeUser('upload');
    const old = new Date('2026-01-01T00:00:00Z');
    for (const source of ['review', 'office'] as const) {
      const task = {
        id: randomUUID(),
        text: 'A clearer scan',
        kind: source === 'review' ? 'correction' : 'drv_request',
        button: 'Upload',
        createdAt: old,
      } as const;
      const [claim] = await db
        .insert(claimsTable)
        .values({
          userId,
          caseType: 'drv_refund',
          status: 'submitted',
          submittedAt: old,
          handlingRoute: 'law_firm',
          reviewStatus: 'changes_requested',
          lastCustomerActivityAt: old,
        })
        .returning();
      await db.insert(clientRequests).values({ ...task, claimId: claim.id });
      await ClientUpdatesService.uploadTaskDocument(
        userId,
        task.id,
        new File(['%PDF-1.4'], 'scan.pdf', { type: 'application/pdf' })
      );
      expect((await activity(claim.id))!.getTime(), source).toBeGreaterThan(
        old.getTime()
      );

      if (source !== 'review') continue;
      const reset = () =>
        db
          .update(claimsTable)
          .set({ lastCustomerActivityAt: old })
          .where(eq(claimsTable.id, claim.id));
      await reset();
      await ClaimReviewService.closeCorrection(claim.id, userIds[0]);
      expect((await activity(claim.id))!.getTime()).toBe(old.getTime());

      // A letter the client received from the pension office.
      await reset();
      await ClientUpdatesService.uploadLetter(
        userId,
        new File(['%PDF-1.4'], 'letter.pdf', { type: 'application/pdf' }),
        {}
      );
      expect((await activity(claim.id))!.getTime(), 'letter').toBeGreaterThan(
        old.getTime()
      );
    }
  });

  it('migration 0071 dates started claims once and leaves empty drafts', async () => {
    const userId = await makeUser('mig');
    const at = new Date('2026-03-01T08:00:00Z');
    const sent = new Date('2026-02-01T08:00:00Z');
    const base = {
      userId,
      caseType: 'drv_refund',
      createdAt: new Date('2026-01-01T08:00:00Z'),
      updatedAt: at,
    };
    const rows = await db
      .insert(claimsTable)
      .values([
        base,
        { ...base, completedSteps: { claimType: true } },
        { ...base, status: 'submitted', submittedAt: sent },
        { ...base, claimType: 'own_refund', lastCustomerActivityAt: sent },
      ])
      .returning();
    const linked = await addLead('mig', { type: 'gpr-elig-signup' });
    const stranger = await addLead('mig-none', { type: 'gpr-elig-signup' });
    const owned = await addLead('mig', {
      type: 'gpr-elig-signup',
      userId: userIds[0],
    });
    // Staff changed this client's e-mail before the migration: only the
    // audit log knows the old address, in whatever case it was stored.
    const early = await addLead('mig-old', { type: 'gpr-elig-signup' });
    await db
      .update(users)
      .set({ email: `MIG-old-${tag}@Example.com` })
      .where(eq(users.id, userId));
    await ClientDetailsService.update(rows[2].id, userIds[0], {
      email: mail('mig'),
    });
    await db
      .update(leads)
      .set({ userId: null })
      .where(inArray(leads.id, [early.id, linked.id]));
    // Signed up there after the change: somebody else, with an account.
    const after = await addLead('mig-old', {
      type: 'gpr-elig-signup',
      createdAt: new Date(Date.now() + 60_000),
    });
    const nextUser = await makeUser('mig-old');
    const file = await readFile(
      fileURLToPath(
        new URL(
          '../drizzle/migrations/0071_claim_customer_activity.sql',
          import.meta.url
        )
      ),
      'utf8'
    );
    for (let run = 0; run < 2; run++)
      for (const statement of file.split('--> statement-breakpoint'))
        await db.execute(sql.raw(statement));
    // Sign-ups get the account that had their address then, else the one
    // that has it now; a link is never replaced.
    const links = await db
      .select({ id: leads.id, userId: leads.userId })
      .from(leads)
      .where(
        inArray(leads.id, [
          linked.id,
          stranger.id,
          owned.id,
          early.id,
          after.id,
        ])
      );
    expect(
      Object.fromEntries(
        links.map((l: { id: string; userId: string | null }) => [
          l.id,
          l.userId,
        ])
      )
    ).toEqual({
      [linked.id]: userId,
      [stranger.id]: null,
      [owned.id]: userIds[0],
      [early.id]: userId,
      [after.id]: nextUser,
    });
    const dates = await Promise.all(
      rows.map((r: { id: string }) => activity(r.id))
    );
    expect(dates.map((d) => d?.toISOString() ?? null)).toEqual([
      null,
      at.toISOString(),
      sent.toISOString(),
      sent.toISOString(),
    ]);
  });
});
