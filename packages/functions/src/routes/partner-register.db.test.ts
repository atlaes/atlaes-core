import fs from 'fs';
import path from 'path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { claimsTable } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import {
  partnerHolds,
  partnerLinks,
  partnerTerms,
  partners,
} from '../drizzle/schema/partners';
import { auditLogs, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimsApplicationService } from '../services/claims-application';
import { openPartnerHold } from '../services/partner-holds';
import {
  INITIAL_LINKS,
  INITIAL_PARTNERS,
  partnerRegister,
} from '../services/partner-register';
import { refreshPartnerRegister } from '../services/partner-register-store';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { AuthService } from '../utils/auth';
import { db } from '../utils/db';
import { adminEligibilityLeads } from './eligibility-leads';
import managementFiguresAdmin from './management-figures-admin';
import partnerRegisterAdmin from './partner-register-admin';
import partnersAdmin from './partners-admin';

// Partner register, terms, report and conflicts (launch task 138).
const stamp = Date.now();
const NEW = `testpartner${stamp}`;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const app = new Hono();
app.route('/api/admin/partners', partnerRegisterAdmin);
app.route('/api/admin/partners', partnersAdmin);
app.route('/api/admin/management-figures', managementFiguresAdmin);
app.route('/api/admin/eligibility-leads', adminEligibilityLeads);

const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};

async function person(who: string, role: string, staffRole?: string) {
  const [u] = await db
    .insert(users)
    .values({
      email: `test-register-${who}-${stamp}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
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
  if (staffRole)
    await db
      .insert(staffRoles)
      .values({ userId: u.id, role: staffRole as 'manager' });
}

const call = async (
  who: string,
  method: string,
  url: string,
  body?: unknown
): Promise<{ status: number; json: Json }> => {
  const res = await app.request(`/api/admin/partners${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const own = (json: Json) => json.partners.find((p: Json) => p.id === NEW);

beforeAll(async () => {
  await person('manager', 'admin', 'manager');
  await person('case', 'admin', 'case_manager');
  await person('client', 'user');
});

afterAll(async () => {
  const all = Object.values(ids);
  await db
    .delete(staffTasks)
    .where(
      inArray(
        staffTasks.claimId,
        db
          .select({ id: claimsTable.id })
          .from(claimsTable)
          .where(inArray(claimsTable.userId, all))
      )
    );
  await db.delete(claimsTable).where(inArray(claimsTable.userId, all));
  await db.delete(partnerLinks).where(eq(partnerLinks.partner, NEW));
  await db.delete(partnerTerms).where(eq(partnerTerms.partner, NEW));
  await db.delete(partners).where(eq(partners.id, NEW));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(users).where(inArray(users.id, all));
});

describe('partner register', () => {
  it('loads exactly the partners and links the code had', async () => {
    await refreshPartnerRegister(true);
    const sort = (l: object[]) => l.map((x) => JSON.stringify(x)).sort();
    const register = partnerRegister();
    expect(
      sort(
        register.partners.map(({ id, label, terms }) => ({ id, label, terms }))
      )
    ).toEqual(sort(INITIAL_PARTNERS));
    expect(sort(register.links)).toEqual(sort(INITIAL_LINKS));
  });

  it.each([
    '/management-figures/leads?day=2009-03-15',
    '/management-figures/leads/list?day=2009-03-15',
    '/eligibility-leads?type=review&limit=100',
    '/eligibility-leads/sources?type=review',
  ])('a name added in another process shows in %s', async (url) => {
    const id = `fresh${stamp}`;
    const email = `test-register-fresh-${stamp}@example.com`;
    await refreshPartnerRegister(true);
    await db
      .insert(partners)
      .values({ id, label: 'Fresh name', kind: 'track' });
    await db.insert(leads).values({
      email,
      type: 'gpr-elig-review',
      source: 'test',
      partner: id,
      createdAt: new Date('2009-03-10T12:00:00Z'),
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    try {
      const res = await app.request(`/api/admin${url}`, {
        headers: { Authorization: `Bearer ${tokens.manager}` },
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('Fresh name');
    } finally {
      clock.mockRestore();
      await db.delete(leads).where(eq(leads.email, email));
      await db.delete(partners).where(eq(partners.id, id));
      await refreshPartnerRegister(true);
    }
  });

  it('lets managers only read and change it', async () => {
    const tries: [string, string, unknown?][] = [
      ['GET', '/manage'],
      ['POST', '/manage', { id: NEW, label: 'Test partner', kind: 'paid' }],
      ['PATCH', '/manage/creet', { active: false }],
      [
        'POST',
        '/manage/creet/links',
        { kind: 'utm_source', value: 'x1', placement: 'x1' },
      ],
      ['POST', '/manage/creet/terms', { rateEur: '20' }],
      ['GET', '/report'],
      ['POST', '/source-check', { csv: 'Partner,Source\nCreet,creet' }],
    ];
    for (const [method, url, body] of tries) {
      expect((await call('case', method, url, body)).status, url).toBe(403);
      expect((await call('client', method, url, body)).status, url).toBe(403);
    }
    // The names stay visible, without the kind of agreement.
    const names = await call('case', 'GET', '/register');
    expect(Object.keys(names.json.partners[0]).sort()).toEqual(['id', 'label']);
  });

  it('adds a partner with a link and credits its visits', async () => {
    expect(
      (
        await call('manager', 'POST', '/manage', {
          id: NEW,
          label: 'Test partner',
          kind: 'paid',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await call('manager', 'POST', '/manage', {
          id: NEW,
          label: 'Again',
          kind: 'paid',
        })
      ).status
    ).toBe(409);
    const taken = await call('manager', 'POST', `/manage/${NEW}/links`, {
      kind: 'utm_source',
      value: 'Creet',
      placement: 'mine',
    });
    expect(taken.status).toBe(409);
    const added = await call('manager', 'POST', `/manage/${NEW}/links`, {
      kind: 'utm_source',
      value: ` Test_Source${stamp}?x=1`,
      placement: 'Test-Blog',
    });
    expect(own(added.json).links).toMatchObject([
      { value: `testsource${stamp}`, placement: 'test-blog' },
    ]);
    const claim = await ClaimsApplicationService.createClaim(
      ids.client,
      undefined,
      'drv_refund',
      { utmSource: `TestSource${stamp}` }
    );
    ids.claim = claim.id;
    const [row] = await db
      .select({
        partner: claimsTable.partner,
        placement: claimsTable.placement,
      })
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id));
    expect(row).toEqual({ partner: NEW, placement: 'test-blog' });
  });

  it('keeps the credit when the partner becomes inactive or loses its link', async () => {
    const off = await call('manager', 'PATCH', `/manage/${NEW}`, {
      active: false,
    });
    const since = own(off.json).inactiveSince;
    expect(since).toBeTruthy();
    const again = await call('manager', 'PATCH', `/manage/${NEW}`, {
      active: false,
      label: 'Renamed',
    });
    expect(own(again.json)).toMatchObject({
      inactiveSince: since,
      label: 'Renamed',
    });
    const linkId = own(again.json).links[0].id;
    const removed = await call(
      'manager',
      'DELETE',
      `/manage/${NEW}/links/${linkId}`
    );
    expect(own(removed.json).links).toEqual([]);
    const [row] = await db
      .select({ partner: claimsTable.partner })
      .from(claimsTable)
      .where(eq(claimsTable.id, ids.claim));
    expect(row.partner).toBe(NEW);
  });

  it('starts without terms, keeps every version and refuses a guess', async () => {
    const before = await call('manager', 'GET', '/manage');
    expect(before.json.partners.every((p: Json) => !p.terms.length)).toBe(true);
    const report = await call('manager', 'GET', '/report?quarter=2026-Q4');
    const row = report.json.rows.find((r: Json) => r.partner === NEW);
    expect(row.terms).toMatchObject({ status: 'missing', ratePercent: null });

    for (const bad of [
      {},
      { ratePercent: '20', rateEur: '20' },
      { ratePercent: '101' },
      { rateEur: '1.234' },
      { startsOn: '2026-02-30' },
      // In the past, without a reason.
      { rateEur: '20', startsOn: '2026-01-01' },
      { rateEur: '20', startsOn: '2026-01-01', reason: ' ' },
    ])
      expect(
        (await call('manager', 'POST', `/manage/${NEW}/terms`, bad)).status,
        JSON.stringify(bad)
      ).toBe(400);
    await call('manager', 'POST', `/manage/${NEW}/terms`, {
      ratePercent: '20',
      countedEvent: 'refund_completed',
      startsOn: '2026-01-01',
      reason: 'Agreed before the register',
    });
    const two = await call('manager', 'POST', `/manage/${NEW}/terms`, {
      ratePercent: '25',
      countedEvent: 'refund_completed',
      startsOn: '2026-11-01',
      reason: 'New contract',
    });
    expect(own(two.json).terms.map((t: Json) => t.ratePercent)).toEqual([
      '25.00',
      '20.00',
    ]);
    const gone = await call(
      'manager',
      'POST',
      `/manage/${NEW}/terms/${own(two.json).terms[0].id}/withdraw`,
      { reason: 'Typed wrongly' }
    );
    expect(own(gone.json).terms).toHaveLength(2);
    const after = await call('manager', 'GET', '/report?quarter=2026-Q4');
    const shown = after.json.rows.find((r: Json) => r.partner === NEW);
    expect(shown.terms).toMatchObject({
      status: 'complete',
      ratePercent: '20.00',
    });
    expect(shown.termsPeriods).toHaveLength(1);
    // All entered after the quarter's days had begun: each is named.
    expect(
      shown.termsChanges.map((c: Json) => [
        c.action,
        c.terms.ratePercent,
        c.reason,
      ])
    ).toEqual([
      ['added', '20.00', 'Agreed before the register'],
      ['added', '25.00', 'New contract'],
      ['withdrawn', '25.00', 'Typed wrongly'],
    ]);
    expect(shown.termsChanges.every((c: Json) => c.by && c.at)).toBe(true);
    // A start from today on needs no reason.
    const ahead = await call('manager', 'POST', `/manage/${NEW}/terms`, {
      rateEur: '10',
      startsOn: '2099-01-01',
    });
    expect(ahead.status).toBe(200);
    await call(
      'manager',
      'POST',
      `/manage/${NEW}/terms/${own(ahead.json).terms[0].id}/withdraw`,
      { reason: 'Test' }
    );
  });

  it('keeps the kind of partner a past quarter had', async () => {
    const kind = async (quarter: string) =>
      (
        await call('manager', 'GET', `/report?quarter=${quarter}`)
      ).json.rows.find((r: Json) => r.partner === NEW).kind;
    const before = await kind('2025-Q1');
    const other = before === 'paid' ? 'track' : 'paid';
    const [log] = await db
      .insert(auditLogs)
      .values({
        action: 'partner_changed',
        resource: 'partner',
        details: { partner: NEW, from: { kind: other }, to: { kind: before } },
        createdAt: new Date('2025-05-01T10:00:00Z'),
      })
      .returning();
    expect(await kind('2025-Q1')).toBe(other);
    expect(await kind('2025-Q2')).toBe(before);
    await db.delete(auditLogs).where(eq(auditLogs.id, log.id));
  });

  it('checks a source list and names missing columns', async () => {
    const check = (csv: string) =>
      call('manager', 'POST', '/source-check', { csv });
    const ok = await check('Partner,Source\nCreet,creet\n');
    expect(ok.json).toMatchObject({ success: true, counts: { match: 1 } });
    const bad = await check('A,B\n1,2\n');
    expect(bad.status).toBe(400);
    expect(bad.json.error).toContain('Found: A, B.');
  });

  it('runs its migration twice without undoing an edit', async () => {
    await db
      .update(partners)
      .set({ label: 'Creet edited' })
      .where(eq(partners.id, 'creet'));
    await db
      .update(partnerLinks)
      .set({ removedAt: new Date() })
      .where(
        and(
          eq(partnerLinks.kind, 'utm_source'),
          eq(partnerLinks.value, 'creed')
        )
      );
    const text = fs.readFileSync(
      path.join(__dirname, '../drizzle/migrations/0153_partners.sql'),
      'utf8'
    );
    for (const part of text.split('--> statement-breakpoint'))
      await db.execute(sql.raw(part));
    const [row] = await db
      .select()
      .from(partners)
      .where(eq(partners.id, 'creet'));
    const [creed] = await db
      .select()
      .from(partnerLinks)
      .where(
        and(
          eq(partnerLinks.kind, 'utm_source'),
          eq(partnerLinks.value, 'creed')
        )
      );
    expect(row.label).toBe('Creet edited');
    expect(creed.removedAt).toBeTruthy();
    await db
      .update(partners)
      .set({ label: 'Creet' })
      .where(eq(partners.id, 'creet'));
    await db
      .update(partnerLinks)
      .set({ removedAt: null })
      .where(eq(partnerLinks.id, creed.id));
    await refreshPartnerRegister(true);
  });
});

describe('a disputed introduction', () => {
  const task = async () => {
    const [t] = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.dedupeKey, `partner_conflict:${ids.claim}`));
    return t;
  };
  const claimRow = async () => {
    const [c] = await db
      .select({ status: claimsTable.status, state: claimsTable.workflowState })
      .from(claimsTable)
      .where(eq(claimsTable.id, ids.claim));
    return c;
  };

  it('is reported by case staff, decided by a manager, and stops nothing', async () => {
    const before = await claimRow();
    const url = `/claims/${ids.claim}/conflict`;
    expect((await call('client', 'POST', url, { reason: 'Mine' })).status).toBe(
      403
    );
    expect((await call('case', 'POST', url, { reason: '' })).status).toBe(400);
    expect(
      (await call('case', 'POST', url, { reason: 'A friend sent them' })).status
    ).toBe(200);
    // The same twice is one.
    await call('case', 'POST', url, { reason: 'A friend sent them' });
    await call('case', 'POST', url, { reason: 'An older e-mail exists' });
    const seen = await call('case', 'GET', `/claims/${ids.claim}/attribution`);
    expect(seen.json.attribution.conflicts).toMatchObject([
      {
        reasons: ['A friend sent them', 'An older e-mail exists'],
        resolvedAt: null,
      },
    ]);
    expect(await task()).toMatchObject({
      status: 'open',
      type: 'partner_conflict',
    });
    // The daily check leaves it open.
    await StaffTaskSources.refresh(db, await task());
    expect((await task()).status).toBe('open');
    expect(await claimRow()).toEqual(before);

    const report = await call('manager', 'GET', '/report');
    expect(report.json.rows.find((r: Json) => r.partner === NEW).onHold).toBe(
      1
    );

    const decide = { resolution: 'First e-mail counts' };
    expect((await call('case', 'POST', `${url}/decide`, decide)).status).toBe(
      403
    );
    expect(
      (await call('manager', 'POST', `${url}/decide`, decide)).status
    ).toBe(200);
    expect(
      (await call('manager', 'POST', `${url}/decide`, decide)).status
    ).toBe(409);
    expect((await task()).status).toBe('done');
    const shown = await call('case', 'GET', `/claims/${ids.claim}/attribution`);
    expect(shown.json.attribution.conflicts[0].resolution).toBeNull();
  });

  it('is not opened again by the platform for a cause already decided', async () => {
    const cause = {
      claimId: ids.claim,
      reason: 'Imported row names another partner',
      source: 'system' as const,
      actorId: null,
    };
    expect(await openPartnerHold(db, cause)).toBe('opened');
    await call('manager', 'POST', `/claims/${ids.claim}/conflict/decide`, {
      resolution: 'Checked',
    });
    expect(await openPartnerHold(db, cause)).toBe('known');
    const open = await db
      .select()
      .from(partnerHolds)
      .where(
        and(
          eq(partnerHolds.claimId, ids.claim),
          sql`${partnerHolds.resolvedAt} is null`
        )
      );
    expect(open).toHaveLength(0);
  });
});
