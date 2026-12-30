/**
 * Employer directory for staff (migration 0091) against PostgreSQL: who may
 * use it, that a repeat import keeps corrections, and what is on record.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  employers,
  profiles,
  users,
} from '../drizzle/schema/shared';
import { employerSchemeEvidence } from '../drizzle/schema/employer-evidence';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { clearEmployerCache } from '../services/employer-directory';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import employersRoute from './employers';
import employersAdmin from './employers-admin';

const tag = `Zz${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono()
  .route('/api/employers', employersRoute)
  .route('/api/admin/employers', employersAdmin);
const WHO = ['manager', 'case_manager', 'caller', 'client'] as const;
type Who = (typeof WHO)[number];
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await app.request(
    `/api/admin/employers${path.replace(/^\/(?=\?|$)/, '')}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${tokens[who]}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }
  );
  return { status: res.status, body: (await res.json()) as any };
}
const suggested = async (query: string) => {
  const res = await app.request('/api/employers/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  return ((await res.json()) as any).employers.map((e: any) => e.name);
};
const add = async (name: string, over: object = {}) =>
  (await call('case_manager', 'POST', '/', { name, ...over })).body.employer;
const change = (who: Who, e: any, over: object) => {
  const { name, city, aliases, kind, isActive, updatedAt } = e;
  const all = { name, city, aliases, kind, isActive, updatedAt, ...over };
  return call(who, 'PUT', `/${e.id}`, all);
};
const csv = (...rows: string[]) =>
  ['seed_id,employer_name,city_hint,search_aliases', ...rows].join('\n');
const run = async (text: string, dryRun = false) =>
  (await call('case_manager', 'POST', '/import', { csv: text, dryRun })).body
    .result;
const mine = () =>
  db
    .select()
    .from(employers)
    .where(like(employers.name, `${tag}%`));

beforeAll(async () => {
  for (const who of WHO) {
    const role = who === 'client' ? 'user' : 'admin';
    const [u] = await db
      .insert(users)
      .values({
        email: `${who}-${tag}@example.com`.toLowerCase(),
        role,
        emailVerified: true,
        authProvider: 'magic_link',
      })
      .returning();
    ids[who] = u.id;
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
    }).accessToken;
    if (who !== 'client')
      await db.insert(staffRoles).values({ userId: u.id, role: who });
  }
});
beforeEach(clearEmployerCache);
afterAll(async () => {
  const everyone = Object.values(ids);
  await db.delete(employers).where(like(employers.name, `${tag}%`));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, everyone));
  await db.delete(profiles).where(inArray(profiles.userId, everyone));
  await db.delete(users).where(inArray(users.id, everyone));
  clearEmployerCache();
});

describe('who may use it', () => {
  it('managers and case managers, nobody else', async () => {
    expect((await call('manager', 'GET', '/')).status).toBe(200);
    expect((await call('case_manager', 'GET', '/')).status).toBe(200);
    for (const who of ['caller', 'client'] as const) {
      const name = `${tag} X`;
      const file = { csv: csv(`1,${name},,`), dryRun: false };
      expect((await call(who, 'GET', '/')).status).toBe(403);
      expect((await call(who, 'POST', '/', { name })).status).toBe(403);
      expect((await call(who, 'POST', '/import', file)).status).toBe(403);
    }
    expect(await mine()).toEqual([]);
  });
});

describe('entries', () => {
  it('a case manager adds one and clients get it as a suggestion', async () => {
    expect(await suggested(`${tag} Klinik`)).toEqual([]);
    const e = await add(` ${tag}  Klinik `, {
      city: 'Köln',
      aliases: ['KK', 'kk', ''],
      kind: 'healthcare',
    });
    expect(e).toMatchObject({
      name: `${tag} Klinik`,
      city: 'Köln',
      aliases: ['KK'],
      kind: 'healthcare',
      staffEdited: true,
    });
    expect(await suggested(`${tag} Klinik`)).toEqual([`${tag} Klinik`]);
  });

  it('refuses a name that is taken, and an empty one', async () => {
    await add(`${tag} Twice`);
    const name = `${tag.toUpperCase()} TWICE`;
    expect((await call('manager', 'POST', '/', { name })).status).toBe(409);
    expect((await call('manager', 'POST', '/', { name: ' ' })).status).toBe(
      400
    );
  });

  it('keeps a change of someone else and records who changed what', async () => {
    const e = await add(`${tag} Alt`);
    const first = await change('case_manager', e, {
      name: `${tag} Neu`,
      isActive: false,
    });
    expect(first.status).toBe(200);
    expect((await change('manager', e, { city: 'Bonn' })).status).toBe(409);
    expect(await suggested(`${tag} Neu`)).toEqual([]);

    const { employer } = (await call('manager', 'GET', `/${e.id}`)).body;
    expect(employer).toMatchObject({ name: `${tag} Neu`, city: null });
    expect(employer.history.map((h: any) => h.action)).toEqual([
      'employer_changed',
      'employer_added',
    ]);
    expect(employer.history[0].details).toMatchObject({
      before: { name: `${tag} Alt`, isActive: true },
      after: { name: `${tag} Neu`, isActive: false },
    });
  });

  it('filters by text, type, visibility and evidence', async () => {
    const a = await add(`${tag} Filter Uni`, { kind: 'university_research' });
    const b = await add(`${tag} Filter Bank`);
    await change('manager', b, { isActive: false });
    await call('manager', 'POST', `/${a.id}/evidence`, {
      scheme: 'vbl',
      status: 'observed',
      source: 'Payslip',
      verifiedOn: todayBerlin(),
    });
    const names = async (query: string) =>
      (
        await call('manager', 'GET', `/?q=${tag}%20Filter&${query}`)
      ).body.employers.map((e: any) => e.name);
    expect(await names('')).toEqual([a.name]);
    expect(await names('shown=hidden')).toEqual([b.name]);
    expect(await names('shown=all')).toEqual([b.name, a.name]);
    expect(await names('shown=all&kind=none')).toEqual([b.name]);
    expect(await names('shown=all&evidence=yes')).toEqual([a.name]);
    expect(await names('shown=all&evidence=no')).toEqual([b.name]);
    expect((await call('manager', 'GET', '/?kind=bank')).status).toBe(400);
  });

  it('pages through the whole directory', async () => {
    const one = (await call('manager', 'GET', '/?shown=all')).body;
    const last = Math.ceil(one.total / 50);
    expect(one.total).toBeGreaterThanOrEqual(881);
    expect(one.employers).toHaveLength(50);
    const end = (await call('manager', 'GET', `/?shown=all&page=${last}`)).body;
    expect(end.employers).toHaveLength(one.total - (last - 1) * 50);
  });
});

describe('scheme evidence', () => {
  const good = {
    scheme: 'zvk',
    schemeName: 'ZVK Köln',
    status: 'confirmed',
    source: 'Letter from the fund',
    verifiedOn: todayBerlin(),
  };

  it('needs a source and a date that is not in the future', async () => {
    const e = await add(`${tag} Evidence`);
    const post = async (over: object, id = e.id) =>
      (
        await call('case_manager', 'POST', `/${id}/evidence`, {
          ...good,
          ...over,
        })
      ).status;
    expect(await post({ source: ' ' })).toBe(400);
    expect(await post({ verifiedOn: undefined })).toBe(400);
    expect(await post({ verifiedOn: addDaysIso(todayBerlin(), 1) })).toBe(400);
    expect(await post({ status: 'likely' })).toBe(400);
    expect(await post({})).toBe(201);
    expect(await post({}, randomUUID())).toBe(404);
  });

  it('is withdrawn with a reason, once, and stays on record', async () => {
    const e = await add(`${tag} Withdrawn`);
    const { evidence } = (
      await call('manager', 'POST', `/${e.id}/evidence`, good)
    ).body;
    const withdraw = async (reason: string) =>
      (
        await call('manager', 'POST', `/evidence/${evidence.id}/withdraw`, {
          reason,
        })
      ).status;
    expect(await withdraw('')).toBe(400);
    expect(await withdraw('Other company')).toBe(200);
    expect(await withdraw('Again')).toBe(409);
    const [row] = await db
      .select()
      .from(employerSchemeEvidence)
      .where(eq(employerSchemeEvidence.id, evidence.id));
    expect(row).toMatchObject({
      source: good.source,
      recordedBy: ids.manager,
      withdrawnBy: ids.manager,
      withdrawnReason: 'Other company',
    });
    const q = encodeURIComponent(e.name);
    const list = (await call('manager', 'GET', `/?q=${q}`)).body.employers;
    expect(list[0].evidence).toEqual([]);
  });

  it('names who checked it and who withdrew it', async () => {
    const e = await add(`${tag} Checked`);
    await db
      .insert(profiles)
      .values({ userId: ids.case_manager, firstName: 'Ada', lastName: tag });
    const { evidence } = (
      await call('case_manager', 'POST', `/${e.id}/evidence`, good)
    ).body;
    const shown = async () =>
      (await call('manager', 'GET', `/${e.id}`)).body.employer.evidence[0];
    expect(await shown()).toMatchObject({
      recordedBy: `Ada ${tag}`,
      verifiedOn: good.verifiedOn,
      withdrawnBy: null,
    });
    await call('manager', 'POST', `/evidence/${evidence.id}/withdraw`, {
      reason: 'Test',
    });
    expect(await shown()).toMatchObject({
      recordedBy: `Ada ${tag}`,
      withdrawnBy: `manager-${tag}@example.com`.toLowerCase(),
    });
  });
});

describe('import', () => {
  const FILE = csv(
    `${tag}-1,${tag} Eins,Köln,E1|Eins`,
    `${tag}-2,${tag} Zwei,,`
  );

  it('a dry run writes nothing', async () => {
    const before = await mine();
    expect((await run(FILE, true)).counts).toMatchObject({ new: 2 });
    expect(await mine()).toHaveLength(before.length);
  });

  it('a repeat adds nothing and keeps what staff corrected', async () => {
    expect((await run(FILE)).counts).toMatchObject({ new: 2, updated: 0 });
    const size = (await mine()).length;
    expect((await run(FILE)).counts).toMatchObject({ new: 0, unchanged: 2 });

    const one = (await call('manager', 'GET', `/?q=${tag}%20Eins`)).body
      .employers[0];
    await change('case_manager', one, {
      name: `${tag} Eins GmbH`,
      aliases: ['Corrected'],
    });
    const newer = csv(
      `${tag}-1,${tag} Eins,Bonn,Theirs`,
      `${tag}-2,${tag} Zwei AG,Bonn,Z`
    );
    expect((await run(newer)).counts).toMatchObject({ kept: 1, updated: 1 });
    const rows = await mine();
    expect(rows).toHaveLength(size);
    const by = (seedId: string) => rows.find((r: any) => r.seedId === seedId);
    expect(by(`${tag}-1`)).toMatchObject({
      name: `${tag} Eins GmbH`,
      cityHint: 'Köln',
      aliases: ['Corrected'],
    });
    expect(by(`${tag}-2`)).toMatchObject({
      name: `${tag} Zwei AG`,
      cityHint: 'Bonn',
      aliases: ['Z'],
    });
  });

  it('the original file attaches its ids, so a corrected name adds nothing', async () => {
    // Stored like the rows of migration 0062: under their name, without id.
    const names = [`${tag} Alt`, `${tag} Altt`];
    await db
      .insert(employers)
      .values(names.map((name) => ({ name, seedName: name })));
    const file = csv(`${tag}-20,${names[0]},,`, `${tag}-21,${names[1]},,`);
    const none = {
      new: 0,
      updated: 0,
      attached: 0,
      unchanged: 0,
      kept: 0,
      skipped: 0,
    };
    const dry = await run(file, true);
    expect(dry.counts).toEqual({ ...none, attached: 2 });
    const stored = async () =>
      (await mine())
        .filter((r: any) => names.includes(r.seedName))
        .map((r: any) => r.seedId)
        .sort();
    expect(await stored()).toEqual([null, null]);

    expect((await run(file)).counts).toMatchObject({ attached: 2 });
    expect(await stored()).toEqual([`${tag}-20`, `${tag}-21`]);
    expect((await run(file, true)).counts).toEqual({ ...none, unchanged: 2 });

    const size = (await mine()).length;
    const corrected = csv(`${tag}-20,${tag} Alt GmbH,,`);
    expect((await run(corrected)).counts).toEqual({ ...none, updated: 1 });
    expect(await mine()).toHaveLength(size);
  });

  it('knows the entries of the first import, even renamed ones', async () => {
    // Imported by migration 0062, before seed ids were kept.
    const named = () =>
      db.select().from(employers).where(eq(employers.name, 'Aiven'));
    const [aiven] = await named();
    expect(aiven).toMatchObject({ seedName: 'Aiven', staffEditedAt: null });
    try {
      const seen = {
        ...aiven,
        city: aiven.cityHint,
        updatedAt: aiven.updatedAt.toISOString(),
      };
      const renamed = await change('case_manager', seen, {
        name: `${tag} Aiven Oy`,
      });
      expect(renamed.status).toBe(200);
      const file = csv(`${tag}-9,Aiven,,`);
      expect((await run(file)).counts).toMatchObject({ kept: 1, new: 0 });
      expect((await run(file)).counts).toMatchObject({ kept: 1, new: 0 });
      expect(await named()).toEqual([]);
    } finally {
      await db
        .update(employers)
        .set({ ...aiven })
        .where(eq(employers.id, aiven.id));
    }
  });

  it('two imports at the same time add each employer once', async () => {
    const file = csv(`${tag}-7,${tag} Parallel,,`);
    const results = await Promise.all([run(file), run(file)]);
    expect(results.map((r) => r.counts.new).sort()).toEqual([0, 1]);
  });

  it('records the import', async () => {
    const logged = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, ids.case_manager),
          eq(auditLogs.action, 'employers_imported')
        )
      );
    expect(logged.length).toBeGreaterThan(0);
  });

  it('refuses a file of another kind', async () => {
    const res = await call('manager', 'POST', '/import', { csv: 'a,b\n1,2' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/seed_id/);
  });
});
