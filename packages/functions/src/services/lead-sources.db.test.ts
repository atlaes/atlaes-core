import fs from 'fs';
import path from 'path';
import { eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, describe, expect, it } from 'vitest';
import { claimsTable } from '../drizzle/schema/claims';
import { leadSources } from '../drizzle/schema/lead-sources';
import { leads } from '../drizzle/schema/leads';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { invoices } from '../drizzle/schema/payout-queue';
import {
  auditLogs,
  partnerIntroductions,
  profiles,
  users,
} from '../drizzle/schema/shared';
import auth from '../routes/auth';
import claims from '../routes/claims';
import eligibilityLeads from '../routes/eligibility-leads';
import leadRoutes from '../routes/leads';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { linkLeadSources, recordClaimSource } from './lead-sources';

// The source of a lead, from the form to the collected fee.
const stamp = Date.now();
const mail = (who: string) => `test-leadsource-${who}-${stamp}@example.com`;
const mine = `test-leadsource-%-${stamp}@example.com`;

const app = new Hono()
  .route('/api/leads', leadRoutes)
  .route('/api/eligibility-leads', eligibilityLeads)
  .route('/api/auth', auth)
  .route('/api/claims', claims);

const post = async (url: string, body: unknown, token?: string) => {
  const res = await app.request(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json: any = await res.json();
  expect(res.status, JSON.stringify(json)).toBeLessThan(300);
  return json;
};

const answers = {
  citizenship: 'IN',
  residence: 'IN',
  lastContributionMonth: '2023-06',
  effectiveLastMonth: '2023-06',
  localPension: 'no',
  germanMonths: 'lt60',
};
const check = (o: Record<string, unknown> = {}) => ({
  ruleSet: 'GPR-ELIG-2026-11-10',
  result: 'PROCEED',
  blockReason: null,
  answers,
  ...o,
});
/** What apps/gpr sends with consent. */
const visits = (
  at: string,
  first: Record<string, unknown>,
  later: Record<string, unknown>[] = []
) => ({ ...first, capturedAt: at, touches: [{ at, ...first }, ...later] });
const hero = {
  at: '2026-12-02T10:00:00.000Z',
  kind: 'button',
  placement: 'india-hero',
  lastContentPage: '/india',
};
const review = (who: string, o: Record<string, unknown>) =>
  post('/api/eligibility-leads', {
    kind: 'review',
    email: mail(who),
    firstName: 'Test',
    lastName: 'Person',
    ...check({ result: 'NOT_NOW', blockReason: 'sixty-months' }),
    ...o,
  });
const signUp = (who: string, o: Record<string, unknown>) =>
  post('/api/auth/magic-link/request', {
    email: mail(who),
    eligibilityCheck: check({ attestedAt: new Date().toISOString(), ...o }),
  });
/** Opens the link of the mail. */
async function signIn(who: string) {
  const r = await post('/api/auth/magic-link/verify', {
    token: AuthService.generateMagicLinkToken(mail(who)),
  });
  const [u] = await db
    .select()
    .from(users)
    .where(eq(users.email, mail(who)));
  const { accessToken } = AuthService.generateTokens({
    userId: u.id,
    email: u.email,
    emailVerified: true,
    role: 'user',
  });
  expect(r).toBeTruthy();
  return { id: u.id as string, token: accessToken };
}
const startClaim = async (token: string, attribution: unknown = null) =>
  (await post('/api/claims', { caseType: 'drv_refund', attribution }, token))
    .claim.id as string;

const ofLead = async (id: string) =>
  (await db.select().from(leadSources).where(eq(leadSources.leadId, id)))[0];
const ofClaim = async (id: string) =>
  (await db.select().from(leadSources).where(eq(leadSources.claimId, id)))[0];
const leadOf = async (who: string) =>
  (
    await db
      .select()
      .from(leads)
      .where(eq(leads.email, mail(who)))
  )[0];

afterAll(async () => {
  const people = db
    .select({ id: users.id })
    .from(users)
    .where(sql`${users.email} like ${mine}`);
  const cases = db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(inArray(claimsTable.userId, people));
  await db.delete(invoices).where(inArray(invoices.claimId, cases));
  await db.delete(claimsTable).where(inArray(claimsTable.userId, people));
  await db.delete(leads).where(sql`${leads.email} like ${mine}`);
  await db
    .delete(partnerIntroductions)
    .where(sql`${partnerIntroductions.email} like ${mine}`);
  await db.delete(auditLogs).where(inArray(auditLogs.userId, people));
  await db.delete(profiles).where(inArray(profiles.userId, people));
  await db.delete(users).where(sql`${users.email} like ${mine}`);
});

describe('a lead', () => {
  it('keeps its first visit, the start and the result', async () => {
    const { id } = await review('review', {
      ...visits(
        '2026-12-01T10:00:00.000Z',
        { landingPage: '/india', referrer: 'google.com' },
        [{ at: '2026-12-02T09:00:00.000Z', utmSource: 'ads', gclid: 'G1' }]
      ),
      claimStart: hero,
    });
    expect(await ofLead(id)).toMatchObject({
      claimId: null,
      userId: null,
      firstSeenAt: new Date('2026-12-01T10:00:00.000Z'),
      landingPage: '/india',
      referrer: 'google.com',
      utmSource: null,
      paidClick: null,
      lastContentPage: '/india',
      startKind: 'button',
      startPlacement: 'india-hero',
      startedAt: new Date(hero.at),
      outcome: 'review',
    });
  });

  it('without consent: stored as before, with no source', async () => {
    const { id } = await post('/api/leads', {
      type: 'claim-lead',
      placement: 'contact',
      widget: 'CONTACT-FORM',
      email: mail('noconsent'),
      message: 'Hello',
      utmSource: 'google',
      pageReferrer: 'https://www.example.org/private?x=1',
    });
    expect((await leadOf('noconsent')).utmSource).toBe('google');
    const s = await ofLead(id);
    const { id: _id, leadId, createdAt: _c, ...rest } = s;
    expect(leadId).toBe(id);
    expect(Object.values(rest).every((v) => v === null)).toBe(true);
  });

  it('a start that makes no sense never costs the lead', async () => {
    const { id } = await review('bad', { claimStart: { kind: 1, at: [] } });
    expect((await ofLead(id)).startKind).toBeNull();
  });
});

describe('from the lead to the fee', () => {
  it('can be followed by ids, and the first source stays', async () => {
    // December: asks for a reminder. Later an ad on another device.
    const { id: reminder } = await post('/api/eligibility-leads', {
      kind: 'reminder',
      email: mail('way'),
      reminderOptIn: true,
      fileFrom: `${new Date().getUTCFullYear() + 1}-04-01`,
      ...check({ result: 'PROCEED_FROM_DATE' }),
      ...visits('2026-12-01T10:00:00.000Z', {
        landingPage: '/post/brexit',
        referrer: 'bing.com',
      }),
      claimStart: hero,
    });
    await signUp('way', {
      ...visits('2026-12-20T10:00:00.000Z', {
        landingPage: '/pricing',
        utmSource: 'google',
        gclid: 'G2',
      }),
      claimStart: {
        at: '2026-12-20T10:05:00.000Z',
        kind: 'calculator',
        placement: 'refund-calculator',
        lastContentPage: '/refund-calculator',
      },
    });
    const person = await signIn('way');
    const linked = await db
      .select()
      .from(leadSources)
      .where(eq(leadSources.userId, person.id));
    expect(linked).toHaveLength(2);

    // The mail was opened in a browser that knows nothing.
    const claimId = await startClaim(person.token);
    expect(await ofClaim(claimId)).toMatchObject({
      userId: person.id,
      leadId: null,
      firstLeadId: reminder,
      landingPage: '/post/brexit',
      referrer: 'bing.com',
      utmSource: null,
      paidClick: null,
      startKind: 'calculator',
      startPlacement: 'refund-calculator',
      lastContentPage: '/refund-calculator',
      outcome: 'eligible',
    });

    const [decision] = await db
      .insert(payoutDecisions)
      .values({
        claimId,
        refundAmountEur: '5000.00',
        receivedAt: '2026-12-30',
        clientReviewBy: '2027-01-30',
      } as never)
      .returning();
    await db.insert(payoutReleases).values({
      claimId,
      decisionId: decision.id,
      amountReceivedEur: '5000.00',
      valueDate: '2027-01-02',
      feeEur: '487.50',
      lawFirmFeeEur: '100.00',
      atlaesShareEur: '387.50',
      clientAmountEur: '4512.50',
    } as never);
    await db.insert(invoices).values({
      claimId,
      provider: 'none',
      status: 'paid',
      paidOn: '2027-01-02',
      grossAmount: '487.50',
      taxRatePercent: '19.00',
      voucherDate: '2027-01-02',
    } as never);
    const found = await db.execute(sql`
      select c.landing_page, d.refund_amount_eur::text as refund,
             i.gross_amount::text as fee
      from gpr.lead_sources l
      join gpr.lead_sources c on c.user_id = l.user_id and c.claim_id is not null
      join claims.payout_decisions d on d.claim_id = c.claim_id
      join claims.payout_releases r on r.decision_id = d.id
      join claims.invoices i on i.claim_id = c.claim_id and i.status = 'paid'
      where l.lead_id = ${reminder}`);
    expect([...found]).toEqual([
      { landing_page: '/post/brexit', refund: '5000.00', fee: '487.50' },
    ]);

    // A later visit, a later claim call and a later sign-in change nothing.
    const before = await ofClaim(claimId);
    await recordClaimSource(
      { id: claimId, userId: person.id },
      visits('2026-01-01T00:00:00.000Z', { landingPage: '/other' }),
      { ...hero, kind: 'widget' } as never
    );
    await signIn('way');
    expect(await ofClaim(claimId)).toEqual(before);

    // The claim keeps its source when the old enquiry is deleted.
    await db.delete(leads).where(eq(leads.id, reminder));
    expect(await ofClaim(claimId)).toEqual({ ...before, firstLeadId: null });
  });

  it('a claim without a lead takes what its browser knows', async () => {
    const person = await signIn('direct');
    const claimId = await startClaim(person.token, {
      ...visits('2026-12-05T10:00:00.000Z', { landingPage: '/faqs' }),
      claimStart: { ...hero, placement: 'faq-opening' },
    });
    expect(await ofClaim(claimId)).toMatchObject({
      firstLeadId: null,
      landingPage: '/faqs',
      startPlacement: 'faq-opening',
      outcome: null,
    });
    // The claim's own visits are stored as on the base: no extra field.
    const [c] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(c.attribution).not.toHaveProperty('claimStart');
    expect(c.attribution).toMatchObject({ landingPage: '/faqs' });
  });

  describe('a lead someone else sent with this address', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const ago = (days: number) =>
      new Date(Date.now() - days * DAY).toISOString();
    const forged = (who: string, at: string) =>
      post('/api/leads', {
        type: 'claim-lead',
        placement: 'contact',
        widget: 'CONTACT-FORM',
        email: mail(who),
        message: 'Hello',
        touches: [{ at, landingPage: '/terms', utmSource: 'forged' }],
        claimStart: { ...hero, at, placement: 'forged' },
      });
    const own = {
      ...visits(ago(5), { landingPage: '/india', referrer: 'google.com' }),
      claimStart: { ...hero, at: ago(1) },
    };

    it.each(['1970-01-01T00:00:00.000Z', '-200000-01-01T00:00:00.000Z'])(
      'a false date (%s) decides nothing on the claim',
      async (at) => {
        const who = `forged${at.length}${at[0] === '-' ? 'b' : 'a'}`;
        const { id } = await forged(who, at);
        // The row is there, with a date in the 90 days before its receipt.
        const row = await ofLead(id);
        expect(row.landingPage).toBe('/terms');
        expect(row.firstSeenAt!.getTime()).toBeGreaterThan(
          Date.now() - 91 * DAY
        );
        const person = await signIn(who);
        expect(
          await ofClaim(await startClaim(person.token, own))
        ).toMatchObject({
          landingPage: '/india',
          utmSource: null,
          startPlacement: 'india-hero',
        });
      }
    );

    it('nor does it pass an earlier lead of the person', async () => {
      await review('earlier', {
        ...visits(ago(2), { landingPage: '/faqs' }),
        claimStart: hero,
      });
      await forged('earlier', '1970-01-01T00:00:00.000Z');
      const person = await signIn('earlier');
      expect(await ofClaim(await startClaim(person.token))).toMatchObject({
        landingPage: '/faqs',
        utmSource: null,
      });
    });

    it('an impossible date in the own browser still gives a row', async () => {
      const person = await signIn('owndate');
      const at = '-200000-01-01T00:00:00.000Z';
      const row = await ofClaim(
        await startClaim(person.token, {
          ...visits(at, { landingPage: '/india' }),
          claimStart: { ...hero, at },
        })
      );
      expect(row).toMatchObject({
        landingPage: '/india',
        startPlacement: 'india-hero',
      });
    });

    it('a claim opened from the sign-in link has no landing page', async () => {
      const person = await signIn('link');
      const row = await ofClaim(
        await startClaim(
          person.token,
          visits(ago(1), { landingPage: '/auth/magic-link' })
        )
      );
      expect(row.landingPage).toBeNull();
      expect(row.firstSeenAt).not.toBeNull();
    });
  });

  it('a claim of a person without consent has the ids only', async () => {
    await review('ids', {});
    const person = await signIn('ids');
    const row = await ofClaim(await startClaim(person.token));
    expect(row.firstLeadId).toBe((await leadOf('ids')).id);
    expect(row).toMatchObject({
      landingPage: null,
      firstSeenAt: null,
      startKind: null,
      outcome: 'review',
    });
  });

  it('a lead from before this table counts, and stays as it is', async () => {
    const [old] = await db
      .insert(leads)
      .values({
        type: 'claim-lead',
        email: mail('old'),
        createdAt: new Date('2026-10-01T00:00:00Z'),
        attribution: {
          touches: [
            { at: '2026-09-30T00:00:00.000Z', landingPage: '/australia' },
          ],
        },
      })
      .returning();
    const person = await signIn('old');
    expect(await ofLead(old.id)).toBeUndefined();
    const row = await ofClaim(await startClaim(person.token));
    expect(row).toMatchObject({
      firstLeadId: old.id,
      landingPage: '/australia',
    });
    expect((await leadOf('old')).updatedAt).toEqual(old.updatedAt);
  });

  it('a lead with an account keeps it', async () => {
    const { id } = await review('mine', {});
    const a = await signIn('mine');
    const b = await signIn('other');
    await linkLeadSources(b.id, [mail('mine')]);
    expect((await ofLead(id)).userId).toBe(a.id);
  });
});

it('the migration can run twice and fills nothing in', async () => {
  const count = async () =>
    (await db.select({ n: sql<number>`count(*)::int` }).from(leadSources))[0].n;
  const before = await count();
  const file = fs.readFileSync(
    path.join(__dirname, '../drizzle/migrations/0169_lead_sources.sql'),
    'utf8'
  );
  for (const s of file.split('--> statement-breakpoint'))
    await db.execute(sql.raw(s));
  expect(await count()).toBe(before);
});
