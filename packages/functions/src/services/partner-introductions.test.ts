import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import { partnerIntroductions, users } from '../drizzle/schema/shared';
import { leads } from '../drizzle/schema/leads';
import partnersAdmin from '../routes/partners-admin';
import { AuthService } from '../utils/auth';
import { inheritPartnerFromLeads } from './partners';
import {
  importLegacySheet,
  legacyTimestamp,
  parseLegacySheet,
  recordIntroduction,
} from './partner-introductions';

// Partner introductions before an account, and the Wix-era sheet import
// (Johannes, 16 Dec 2026, § 3 and § 5.3; migration 0045).
//   pnpm vitest run src/services/partner-introductions.test.ts

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';
const stamp = Date.now();
const mail = (label: string) => `test-intro-${label}-${stamp}@example.com`;

// The Leads tab header of gpr-lead-endpoint-v7.3.gs.
const HEADER =
  'Received,First name,Last name,Email,Verdict,Verdict title,Citizenship,Residence,Can apply from,Estimate EUR,Income entered,Widget,Page referrer,Submitted at (client),Landing page,utm_source,utm_medium,utm_campaign,utm_term,utm_content,gclid,fbclid,Last work,Replied,Reminder sent,Status';
const row = (o: {
  received: string;
  email: string;
  widget?: string;
  referrer?: string;
  submitted?: string;
  landing?: string;
  source?: string;
  medium?: string;
}) =>
  [
    o.received,
    'A',
    'B',
    o.email,
    'eligible',
    '',
    'US',
    'IN',
    '',
    '',
    '',
    o.widget ?? '',
    o.referrer ?? '',
    o.submitted ?? '',
    o.landing ?? '',
    o.source ?? '',
    o.medium ?? '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ].join(',');

describe('Wix-era sheet rows', () => {
  it('reads the sheet dates as Berlin time', () => {
    expect(
      legacyTimestamp('', '05.12.2026 14:03:11', null)?.toISOString()
    ).toBe('2026-12-05T13:03:11.000Z');
    expect(legacyTimestamp('', '2026-07-01 10:00', null)?.toISOString()).toBe(
      '2026-07-01T08:00:00.000Z'
    );
    expect(
      legacyTimestamp('2026-03-02T09:00:00.000Z', 'junk', null)?.toISOString()
    ).toBe('2026-03-02T09:00:00.000Z');
    expect(legacyTimestamp('', '3/4/2026 10:00', null)).toBeNull();
    expect(legacyTimestamp('', '3/4/2026 10:00', 'mdy')?.toISOString()).toBe(
      '2026-03-04T09:00:00.000Z'
    );
  });

  it('keeps rows with partner evidence and says why others are left out', () => {
    const csv = [
      HEADER,
      row({
        received: '2026-03-01 10:00',
        email: 'One@Example.com',
        landing:
          'https://www.germanypensionrefund.com/?utm_source=SimpleGermany&utm_medium=cpc',
      }),
      row({
        received: '2026-03-02 10:00',
        email: 'two@example.com',
        widget: 'COMBINED @ refundsib',
      }),
      row({
        received: '2026-03-03 10:00',
        email: 'three@example.com',
        source: 'google',
        medium: 'cpc',
      }),
      row({
        received: '2026-03-04 10:00',
        email: 'four@example.com',
        source: 'test',
      }),
      row({ received: '2026-03-05 10:00', email: 'not-an-email' }),
      row({
        received: '2026-03-06 10:00',
        email: 'six@example.com',
        referrer: 'https://www.allaboutberlin.com/guides/x',
      }),
      row({
        received: '2026-03-01 10:00',
        email: 'one@example.com',
        landing:
          'https://www.germanypensionrefund.com/?utm_source=SimpleGermany&utm_medium=cpc',
      }),
    ].join('\n');
    const parsed = parseLegacySheet(csv, 'leads');
    expect(parsed.total).toBe(7);
    expect(
      parsed.rows.map((r) => [r.row, r.email, r.partner, r.placement])
    ).toEqual([
      [2, 'one@example.com', 'simplegermany', 'simplegermany-cpc'],
      [3, 'two@example.com', 'settleinberlin', 'refundsib'],
      [7, 'six@example.com', 'allaboutberlin', 'aab-untagged'],
    ]);
    expect(parsed.rows[2].review).toEqual([
      'Untagged link from allaboutberlin.com',
    ]);
    expect(parsed.skipped).toEqual([
      { row: 4, reason: 'no partner evidence' },
      { row: 5, reason: 'test traffic' },
      { row: 6, reason: 'no valid e-mail' },
      { row: 8, reason: 'repeated row' },
    ]);
  });

  it('asks for the day/month order when the file cannot tell', () => {
    const csv = [
      HEADER,
      row({
        received: '3/4/2026 10:00',
        email: 'x@example.com',
        source: 'aab',
      }),
    ].join('\n');
    expect(parseLegacySheet(csv, 'leads').skipped[0].reason).toMatch(
      /date order/
    );
    expect(parseLegacySheet(csv, 'leads', 'dmy').rows[0].introducedAt).toBe(
      '2026-04-03T08:00:00.000Z'
    );
  });

  it('refuses a file that is not a sheet export', () => {
    expect(() => parseLegacySheet('a,b\n1,2', 'leads')).toThrow(/Not a sheet/);
  });
});

describe('partner introductions', () => {
  let client: ReturnType<typeof postgres>;
  let testDb: ReturnType<typeof drizzle>;
  let app: Hono;
  let adminId: string;
  let token: string;
  const userIds: string[] = [];

  async function makeUser(label: string, partner: string | null = null) {
    const [u] = await testDb
      .insert(users)
      .values({
        email: mail(label),
        emailVerified: true,
        authProvider: 'magic_link',
        partner,
      })
      .returning();
    userIds.push(u.id);
    return u;
  }

  beforeAll(async () => {
    client = postgres(TEST_DATABASE_URL);
    testDb = drizzle(client);
    app = new Hono();
    app.route('/api/admin/partners', partnersAdmin);
    const [admin] = await testDb
      .insert(users)
      .values({
        email: mail('admin'),
        emailVerified: true,
        authProvider: 'magic_link',
        role: 'admin',
      })
      .returning();
    adminId = admin.id;
    userIds.push(admin.id);
    token = AuthService.generateTokens({
      userId: admin.id,
      email: admin.email,
      emailVerified: true,
      role: 'admin',
    }).accessToken;
  });

  afterAll(async () => {
    try {
      await client`DELETE FROM shared.partner_introductions WHERE email LIKE ${`test-intro-%-${stamp}@example.com`}`;
      await client`DELETE FROM gpr.leads WHERE email LIKE ${`test-intro-%-${stamp}@example.com`}`;
      await client`DELETE FROM shared.audit_logs WHERE user_id IN ${client(userIds)}`;
      await client`DELETE FROM shared.users WHERE id IN ${client(userIds)}`;
    } finally {
      await client.end();
    }
  });

  it('records an AAB e-mail introduction before the account, which then takes it', async () => {
    const saved = await recordIntroduction(
      {
        email: mail('aab'),
        partner: 'allaboutberlin',
        placement: 'aab-email',
        channel: 'email',
        introducedOn: '2026-11-02',
        reference: null,
        evidence: 'AAB e-mail of 2 Nov 2026',
      },
      adminId
    );
    expect(saved.outcome).toBe('no_account');
    expect(saved.reference).toMatch(/^AAB-E-\d{3}$/);

    // A later tagged visit names another partner: the first introduction wins.
    await testDb.insert(leads).values({
      email: mail('aab'),
      type: 'contact',
      partner: 'simplegermany',
      placement: 'simplegermany-cpc',
    } as typeof leads.$inferInsert);
    const user = await makeUser('aab');
    await inheritPartnerFromLeads(user.id, user.email);
    const [u] = await testDb.select().from(users).where(eq(users.id, user.id));
    expect(u).toMatchObject({
      partner: 'allaboutberlin',
      placement: 'aab-email',
    });
    expect(
      (u.attribution as { introduction: { reference: string } }).introduction
        .reference
    ).toBe(saved.reference);
    const [intro] = await testDb
      .select()
      .from(partnerIntroductions)
      .where(eq(partnerIntroductions.id, saved.id));
    expect(intro.userId).toBe(user.id);
  });

  it('credits an existing account without a partner, never one with another', async () => {
    const free = await makeUser('free');
    const taken = await makeUser('taken', 'creet');
    const a = await recordIntroduction(
      {
        email: free.email,
        partner: 'afarly',
        placement: null,
        channel: 'partner_case',
        introducedOn: '2026-12-01',
        reference: 'AF-1042',
        evidence: null,
      },
      adminId
    );
    const b = await recordIntroduction(
      {
        email: taken.email,
        partner: 'afarly',
        placement: null,
        channel: 'partner_case',
        introducedOn: '2026-12-01',
        reference: 'AF-1043',
        evidence: null,
      },
      adminId
    );
    expect(a.outcome).toBe('applied');
    expect(b).toMatchObject({ outcome: 'conflict', currentPartner: 'creet' });
    const rows = await testDb
      .select()
      .from(users)
      .where(eq(users.id, taken.id));
    expect(rows[0].partner).toBe('creet');
  });

  it('validates staff input and refuses a reused reference', async () => {
    const post = (body: unknown) =>
      app.request('/api/admin/partners/introductions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
    const base = {
      email: mail('route'),
      partner: 'afarly',
      channel: 'partner_case',
      introducedOn: '2026-12-01',
      reference: `AF-R-${stamp}`,
    };
    expect((await post({ ...base, partner: 'evil' })).status).toBe(400);
    expect((await post({ ...base, introducedOn: '1.12.2026' })).status).toBe(
      400
    );
    expect((await post(base)).status).toBe(200);
    expect((await post(base)).status).toBe(409);
    const list = await app.request(
      `/api/admin/partners/introductions?email=${encodeURIComponent(mail('route'))}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    const json = (await list.json()) as {
      introductions: Array<{ partner: string }>;
    };
    expect(json.introductions.map((i) => i.partner)).toEqual(['afarly']);
  });

  it('imports a sheet once: dry run, import, re-import; flags e-mail matches', async () => {
    const existing = await makeUser('legacy');
    const csv = [
      HEADER,
      row({
        received: '2026-02-01 10:00',
        email: existing.email,
        source: 'SimpleGermany',
        medium: 'blog',
      }),
      row({
        received: '2026-02-02 10:00',
        email: mail('legacy-new'),
        widget: 'COMBINED @ refundsib',
      }),
      row({
        received: '2026-02-03 10:00',
        email: mail('legacy-none'),
        source: 'google',
      }),
    ].join('\n');
    const dry = await importLegacySheet(csv, 'leads', {
      dryRun: true,
      actorId: adminId,
    });
    expect(dry).toMatchObject({
      total: 3,
      credited: 2,
      imported: 0,
      byPartner: { simplegermany: 1, settleinberlin: 1 },
      accounts: { applied: 1, no_account: 1 },
    });
    expect(
      dry.rows.map((r) => [r.row, r.partner, r.placement, r.alreadyImported])
    ).toEqual([
      [2, 'simplegermany', 'simplegermany-blog', false],
      [3, 'settleinberlin', 'refundsib', false],
    ]);
    expect(
      (await testDb.select().from(users).where(eq(users.id, existing.id)))[0]
        .partner
    ).toBeNull();

    const real = await importLegacySheet(csv, 'leads', {
      dryRun: false,
      actorId: adminId,
    });
    expect(real).toMatchObject({
      imported: 2,
      alreadyImported: 0,
      accounts: { applied: 1, no_account: 1 },
    });
    const [u] = await testDb
      .select()
      .from(users)
      .where(eq(users.id, existing.id));
    expect(u).toMatchObject({
      partner: 'simplegermany',
      placement: 'simplegermany-blog',
    });
    expect(
      (u.attribution as { resolution: { review: string[] } }).resolution.review
    ).toEqual([
      'Wix-era Leads sheet lead (2026-02-01) matched by e-mail: confirm identity before settlement',
    ]);

    const again = await importLegacySheet(csv, 'leads', {
      dryRun: false,
      actorId: adminId,
    });
    expect(again).toMatchObject({ imported: 0, alreadyImported: 2 });
    expect(again.rows.every((r) => r.alreadyImported)).toBe(true);

    // The new address signs up later and takes the imported introduction.
    const later = await makeUser('legacy-new');
    await inheritPartnerFromLeads(later.id, later.email);
    expect(
      (await testDb.select().from(users).where(eq(users.id, later.id)))[0]
        .partner
    ).toBe('settleinberlin');
  });
});
