/**
 * "View as customer" against PostgreSQL (handover v1.2 ch. 02, migration
 * 0132): what the staff view can reach, and that it leaves no trace. The app
 * under test mounts every route that index.ts mounts, so a route added
 * later is covered without a change here.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { PDFDocument } from 'pdf-lib';
import { withCustomerView } from '../utils/customer-view-context';
import { currentFileAudience, fileLinkUrl } from '../utils/file-link';
import * as s3 from '../utils/s3';
import { customerViewGate, namesOtherClaim } from '../middleware/customer-view';
import {
  auditLogs,
  documents,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { accountFiles } from '../drizzle/schema/account-files';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { documentAuthorisations } from '../drizzle/schema/document-authorisations';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { paperOriginalGuides } from '../drizzle/schema/paper-originals';
import { clarifications } from '../drizzle/schema/clarifications';
import { closedCaseAccess } from '../drizzle/schema/closed-case-access';
import { customerViews } from '../drizzle/schema/customer-views';
import { payoutAccounts } from '../drizzle/schema/payout-accounts';
import { payoutLines } from '../drizzle/schema/payout-queue';
import {
  payoutConfirmations,
  payoutReleases,
  payoutSummaries,
} from '../drizzle/schema/payout';
import { payoutEmailLog } from '../drizzle/schema/payout-emails';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { maskAccounts } from '../services/closed-cases';
import { CustomerViewService } from '../services/customer-view';
import { clearOpsSettingsCache } from '../services/ops-settings';
import {
  clearPayoutAccountCache,
  PayoutAccountsService,
} from '../services/payout-accounts';
import { PayoutFlowService } from '../services/payout-flow';
import { PayoutEscrowService } from '../services/payout-flow/escrow';
import { todayBerlin } from '../services/payout-flow/deadlines';
import * as ecb from '../services/payout-flow/ecb';

const tag = `cv${Math.random().toString(36).slice(2, 8)}`;
const IBAN = 'DE89370400440532013000';
const ACCOUNT = '50100123456789';
const GONE = '00000000-0000-4000-8000-000000000000';
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const indexSource = readFileSync(here('../index.ts'), 'utf8');

/** Every `app.route(path, router)` of index.ts, imported from its file. */
async function mounted(): Promise<[path: string, router: Hono][]> {
  const from = new Map<string, [file: string, name: string]>();
  for (const [, main, named, file] of indexSource.matchAll(
    /import (\w+)?(?:, )?(?:\{([^}]*)\})? from '(\.\/routes\/[^']+)';/g
  )) {
    if (main) from.set(main, [file, 'default']);
    for (const n of (named ?? '').split(',').map((x) => x.trim()))
      if (n) from.set(n, [file, n]);
  }
  const out: [string, Hono][] = [];
  for (const [, path, name] of indexSource.matchAll(
    /^app\.route\(\s*'([^']+)',\s*(\w+)\s*\);/gm
  )) {
    const source = from.get(name);
    if (!source) throw new Error(`No import found for ${name}`);
    const module = await import(here(`../${source[0]}.ts`));
    out.push([path, module[source[1]]]);
  }
  return out;
}

const app = new Hono();
/** Runs after the gate: whatever gets here was let through. */
const reached = vi.fn();

type Who = 'manager' | 'case_manager' | 'caller' | 'firm' | 'client' | 'other';
const ids = {} as Record<Who, string>;
const sessions = {} as Record<Who, string>;
let claimId = '';
let secondClaim = '';
let strangerClaim = '';
let vblClaim = '';
let releaseId = '';
let decisionId = '';
let signatureId = '';
let otherSignature = '';
let hadCollection = true;
const rate = { value: 99 };

const request = (token: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async (res: Response) => (await res.json()) as any;

const start = (who: Who, id = claimId) =>
  request(sessions[who], 'POST', `/api/admin/customer-views/claims/${id}`);
// The limit per address is not what these tests are about.
let address = 0;
const openCode = (code: string) =>
  app.request('/api/customer-view/open', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': `10.9.0.${++address}`,
    },
    body: JSON.stringify({ code }),
  });
async function code(who: Who = 'manager', id = claimId): Promise<string> {
  const res = await start(who, id);
  expect(res.status).toBe(201);
  return (await json(res)).url.split('#code=')[1];
}
const view = async (who: Who = 'manager', id = claimId): Promise<string> =>
  (await json(await openCode(await code(who, id)))).token;

const setClaim = (
  set: Partial<typeof claimsTable.$inferInsert>,
  id = claimId
) => db.update(claimsTable).set(set).where(eq(claimsTable.id, id));

/** One hash over every row of every table, but for the views themselves. */
async function everything(): Promise<Record<string, string>> {
  const tables = (await db.execute(sql`
    select table_schema || '.' || table_name as name
    from information_schema.tables
    where table_schema not in ('pg_catalog', 'information_schema', 'drizzle')
      and table_type = 'BASE TABLE'`)) as unknown as { name: string }[];
  expect(tables.length).toBeGreaterThan(20);
  const out: Record<string, string> = {};
  for (const { name } of tables) {
    if (name === 'claims.customer_views') continue;
    const [schema, table] = name.split('.');
    const [row] = (await db.execute(
      sql.raw(
        `select coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as h
         from "${schema}"."${table}" t`
      )
    )) as unknown as { h: string }[];
    out[name] = row.h;
  }
  return out;
}

const reads = () => [
  '/api/auth/me',
  '/api/claims',
  `/api/claims/${claimId}`,
  `/api/claims/${claimId}/documents`,
  `/api/claims/${claimId}/steps`,
  `/api/claims/${claimId}/validate`,
  `/api/claims/${claimId}/intake-checks`,
  `/api/claims/${claimId}/prefill`,
  `/api/claims/${claimId}/identity/questions`,
  `/api/claims/${claimId}/forms/a1002`,
  `/api/signatures/${signatureId}`,
  '/api/account/case',
  '/api/account/updates',
  '/api/account/documents',
  '/api/account/friend-referral',
  '/api/account/payout',
  `/api/account/originals/${claimId}`,
  `/api/account/payout/decision/${decisionId}/document`,
  `/api/account/payout/release/${releaseId}/options`,
  `/api/account/payout/release/${releaseId}/ze`,
  `/api/account/payout/release/${releaseId}/documents`,
];

beforeAll(async () => {
  app.use('*', customerViewGate);
  app.use('*', async (c, next) => {
    reached(c.req.method, c.req.path);
    await next();
  });
  for (const [path, router] of await mounted()) app.route(path, router);

  vi.spyOn(ecb, 'ecbReferenceRate').mockImplementation(async () => ({
    rate: rate.value,
    date: new Date().toISOString().slice(0, 10),
  }));
  process.env.ATLAES_IBAN = 'DE02 1001 0010 0006 8201 01';
  const roles: Record<Who, string> = {
    manager: 'admin',
    case_manager: 'admin',
    caller: 'admin',
    firm: 'law_firm',
    client: 'user',
    other: 'user',
  };
  for (const who of Object.keys(roles) as Who[]) {
    const [u] = await db
      .insert(users)
      .values({
        email: `${tag}-${who}@${roles[who] === 'admin' ? 'atlaes.de' : 'example.com'}`,
        emailVerified: true,
        role: roles[who],
      })
      .returning();
    ids[who] = u.id;
    sessions[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role: roles[who],
    }).accessToken;
    if (roles[who] === 'admin')
      await db
        .insert(staffRoles)
        .values({ userId: u.id, role: who as 'manager' });
  }
  const makeSignature = async (userId: string) => {
    const [s] = await db
      .insert(signatures)
      .values({
        userId,
        signatureData: 'data:image/png;base64,AAAA',
        s3Key: `test/${tag}/${userId}/signature.png`,
      } as any)
      .returning();
    return s.id;
  };
  signatureId = await makeSignature(ids.client);
  otherSignature = await makeSignature(ids.client);
  const make = async (
    userId: string,
    over: Partial<typeof claimsTable.$inferInsert> = {}
  ) => {
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId,
        caseType: 'drv_refund',
        status: 'submitted',
        firstName: 'Mei',
        lastName: 'Tanaka',
        dateOfBirth: '1985-11-03',
        currentCountry: 'India',
        bankCountry: 'India',
        preferredCurrency: 'INR',
        iban: IBAN,
        ...over,
      } as any)
      .returning();
    return c.id;
  };
  claimId = await make(ids.client, { signatureId, lawFirmRef: '06303-26' });
  strangerClaim = await make(ids.other, { firstName: 'Stranger' });
  vblClaim = await make(ids.other, { caseType: 'vbl_refund' });

  const [doc] = await db
    .insert(documents)
    .values({
      userId: ids.client,
      fileName: 'passport.pdf',
      fileType: 'application/pdf',
      fileSize: 4,
      s3Key: `test/${tag}/passport.pdf`,
      documentType: 'passport',
    })
    .returning();
  await db
    .insert(claimDocuments)
    .values({ claimId, documentId: doc.id, documentRole: 'passport' });

  hadCollection =
    (
      await db
        .select()
        .from(payoutAccounts)
        .where(eq(payoutAccounts.key, 'summitfx_collection'))
    ).length > 0;
  if (!hadCollection)
    await PayoutAccountsService.set(
      'summitfx_collection',
      {
        holder: 'Collection (test)',
        iban: 'DE02120300000000202051',
        bic: 'INGDDEFFXXX',
        bankName: 'Test bank',
      } as any,
      ids.manager
    );
  clearPayoutAccountCache();
  const d = await PayoutFlowService.recordDecision(
    claimId,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: todayBerlin(),
      refundAmountEur: 4250,
      runExtraction: false,
      confirmRefundDecision: true,
    },
    { id: ids.manager }
  );
  decisionId = d.id;
  const r = await PayoutFlowService.onFundsRecorded(claimId, {
    amountEur: 4250,
    valueDate: todayBerlin(),
  });
  releaseId = r.id;
  await PayoutFlowService.confirmDecision(ids.client, d.id);
  await PayoutFlowService.setInvoiceNumber(releaseId, `RE-${tag}`);
  await PayoutFlowService.saveBankDetails(ids.client, releaseId, 'B', {
    accountHolder: 'Mei Tanaka',
    bank: 'Example Bank',
    account: ACCOUNT,
    routing: 'HDFC0001234',
    accountType: 'Resident',
  });
  // A second claim of the same client, touched later.
  secondClaim = await make(ids.client, {
    firstName: 'Second',
    updatedAt: new Date(Date.now() + 60_000),
  });
}, 60_000);

beforeEach(() => {
  reached.mockClear();
  // There is no bucket in tests; the link itself is the real one.
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key, expiresIn = 3600, name) => {
      const audience = currentFileAudience();
      return audience
        ? fileLinkUrl(audience, key, Math.min(expiresIn, 600), name)
        : `https://s3.test/${key}`;
    }
  );
  vi.spyOn(s3, 'openFile').mockImplementation(async () => ({
    stream: new Blob(['%PDF']).stream() as ReadableStream,
    size: 4,
    contentType: 'application/pdf',
  }));
});
afterEach(async () => {
  vi.mocked(s3.getPresignedUrl).mockRestore();
  vi.mocked(s3.openFile).mockRestore();
  await setClaim({ status: 'submitted' });
  await db
    .update(users)
    .set({ sessionsRevokedAt: null, role: 'admin' })
    .where(inArray(users.id, [ids.manager, ids.case_manager]));
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (!hadCollection)
    await db
      .delete(payoutAccounts)
      .where(eq(payoutAccounts.key, 'summitfx_collection'));
  clearPayoutAccountCache();
  const claims = [claimId, secondClaim, strangerClaim, vblClaim].filter(
    Boolean
  );
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, claims));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claims));
  const all = Object.values(ids);
  await db.delete(signatures).where(inArray(signatures.userId, all));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(users).where(inArray(users.id, all));
});

describe('migration 0132', () => {
  it('can run twice', async () => {
    const file = readFileSync(
      here('../drizzle/migrations/0132_customer_views.sql'),
      'utf8'
    );
    for (const s of file.split('--> statement-breakpoint'))
      await db.execute(sql.raw(s));
  });
});

describe('who can start it', () => {
  it('a manager and a case manager', async () => {
    expect((await start('manager')).status).toBe(201);
    expect((await start('case_manager')).status).toBe(201);
  });

  it('not a caller, the law firm, a client or nobody', async () => {
    const before = await db.select().from(customerViews);
    for (const who of ['caller', 'firm', 'client'] as const)
      expect((await start(who)).status, who).toBe(403);
    const anonymous = await request(
      '',
      'POST',
      `/api/admin/customer-views/claims/${claimId}`
    );
    expect(anonymous.status).toBe(401);
    expect(await db.select().from(customerViews)).toHaveLength(before.length);
  });

  it('only for a claim of a client on the pension refund site', async () => {
    expect((await start('manager', GONE)).status).toBe(404);
    expect((await start('manager', vblClaim)).status).toBe(409);
    const as = (role: string) =>
      db.update(users).set({ role }).where(eq(users.id, ids.other));
    await as('admin');
    expect((await start('manager', strangerClaim)).status).toBe(409);
    await as('user');
  });
});

describe('the link and the access', () => {
  it('opens once, and only the hashes are kept', async () => {
    const c = await code();
    const first = await openCode(c);
    expect(first.status).toBe(200);
    const body = await json(first);
    expect(body).toMatchObject({ claimId, startPath: '/account' });
    expect(body.returnUrl).toMatch(new RegExp(`/claims/${claimId}$`));
    expect((await openCode(c)).status).toBe(401);
    expect((await openCode('x'.repeat(43))).status).toBe(401);
    expect((await openCode('')).status).toBe(401);
    const stored = JSON.stringify(await db.select().from(customerViews));
    expect(stored).not.toContain(c);
    expect(stored).not.toContain(body.token);
  });

  it('cannot be opened a minute later', async () => {
    const c = await code();
    await db
      .update(customerViews)
      .set({ startedAt: new Date(Date.now() - 61_000) })
      .where(eq(customerViews.claimId, claimId));
    expect((await openCode(c)).status).toBe(401);
  });

  it('ends after 15 minutes and cannot be refreshed', async () => {
    const before = Date.now();
    const { token, expiresAt } = await json(await openCode(await code()));
    const lasts = Date.parse(expiresAt) - before;
    expect(lasts).toBeGreaterThan(14 * 60_000);
    expect(lasts).toBeLessThanOrEqual(15 * 60_000 + 5_000);
    expect((await request(token, 'GET', '/api/claims')).status).toBe(200);
    // As a refresh token, with and without the header.
    for (const as of ['', token]) {
      const res = await request(as, 'POST', '/api/auth/refresh', {
        refreshToken: token,
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await res.text()).not.toContain('accessToken');
    }
    await db
      .update(customerViews)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(customerViews.claimId, claimId));
    const late = await request(token, 'GET', '/api/claims');
    expect(late.status).toBe(401);
    expect(await json(late)).toMatchObject({ code: 'staff_view_ended' });
  });

  it('ends when staff leave it', async () => {
    const token = await view();
    await request('', 'POST', '/api/customer-view/end', { token });
    expect((await request(token, 'GET', '/api/claims')).status).toBe(401);
  });

  it('ends with the staff session, role or capability', async () => {
    const works = async (t: string) =>
      (await request(t, 'GET', '/api/claims')).status;
    const change = (set: Partial<typeof users.$inferInsert>) =>
      db.update(users).set(set).where(eq(users.id, ids.case_manager));
    const role = (r: 'caller' | 'case_manager') =>
      db
        .update(staffRoles)
        .set({ role: r })
        .where(eq(staffRoles.userId, ids.case_manager));
    const token = await view('case_manager');
    // Session times are whole seconds, so sign out in the next one.
    await change({ sessionsRevokedAt: new Date(Date.now() + 1000) });
    expect(await works(token)).toBe(401);
    await change({ sessionsRevokedAt: null, role: 'user' });
    expect(await works(token)).toBe(401);
    await change({ role: 'admin' });
    expect(await works(token)).toBe(200);
    await role('caller');
    expect(await works(token)).toBe(401);
    await role('case_manager');
  });

  it('ends when the claim belongs to another client', async () => {
    const token = await view('manager', strangerClaim);
    await setClaim({ userId: ids.client }, strangerClaim);
    expect((await request(token, 'GET', '/api/claims')).status).toBe(401);
    await setClaim({ userId: ids.other }, strangerClaim);
  });

  it('is no session anywhere without the gate', async () => {
    const token = await view();
    const bare = new Hono();
    for (const [path, router] of await mounted()) bare.route(path, router);
    for (const path of ['/api/claims', '/api/auth/me', '/api/admin/claims']) {
      const res = await bare.request(path, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status, path).toBe(401);
    }
  });
});

describe('writes', () => {
  it('index.ts mounts the gate before every route', () => {
    const gate = indexSource.indexOf("app.use('*', customerViewGate);");
    expect(gate).toBeGreaterThan(0);
    const first = indexSource.search(
      /^app\.(route|get|post|put|patch|delete|all|on)\(/m
    );
    expect(gate).toBeLessThan(first);
  });

  it('are refused on every route there is, before the route runs', async () => {
    const token = await view();
    reached.mockClear();
    const paths = new Set(
      app.routes
        .filter((r) => r.path.startsWith('/api/'))
        .map((r) => r.path.replace(/\/\*$/, '').replace(/:\w+/g, claimId))
    );
    expect(paths.size).toBeGreaterThan(100);
    const allowed: string[] = [];
    for (const path of paths)
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'ODD'])
        if ((await request(token, method, path)).status !== 403)
          allowed.push(`${method} ${path}`);
    expect(allowed).toEqual([]);
    expect(reached).not.toHaveBeenCalled();
  }, 120_000);

  it('are refused on a route nobody has written yet', async () => {
    const run = vi.fn((c: any) => c.json({ success: true }));
    const later = new Hono();
    later.use('*', customerViewGate);
    later.all('/api/account/something-new', run);
    const token = await view();
    for (const method of ['GET', 'POST'])
      expect(
        (
          await later.request('/api/account/something-new', {
            method,
            headers: { Authorization: `Bearer ${token}` },
          })
        ).status
      ).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });

  it('are refused however the request is dressed up', async () => {
    const token = await view();
    reached.mockClear();
    const path = `/api/claims/${claimId}/submit`;
    const status = async (h: Record<string, string>, p = path, m = 'POST') =>
      (await app.request(p, { method: m, headers: h })).status;
    const h = { Authorization: `Bearer ${token}` };
    expect(await status({ Authorization: `bearer ${token}` })).toBe(403);
    // Together with a real session it is still no session.
    expect(
      await status({ Authorization: `Bearer ${sessions.client}, ${token}` })
    ).toBe(401);
    expect(
      await status(
        { ...h, 'X-HTTP-Method-Override': 'POST' },
        `${path}?_method=POST`,
        'GET'
      )
    ).toBe(403);
    expect(await status(h, `/api/claims/${claimId}/../${claimId}/submit`)).toBe(
      403
    );
    expect(await status(h, `/api//claims/${claimId}/submit`)).toBe(403);
    expect(reached).not.toHaveBeenCalled();
  });

  it('are refused by the database itself while a view is served', async () => {
    const inView = <T>(fn: () => Promise<T>) =>
      withCustomerView({ claimId, viewerId: ids.manager }, fn);
    const refused = async (work: Promise<unknown>) => {
      const error = (await work.then(
        () => null,
        (e) => e
      )) as { code?: string; cause?: { code?: string } } | null;
      expect(error?.code ?? error?.cause?.code).toBe('25006');
    };
    await refused(inView(async () => await setClaim({ firstName: 'Changed' })));
    await refused(
      inView(() =>
        db.transaction((tx: any) =>
          tx.insert(auditLogs).values({ action: 'x', resource: 'claim' })
        )
      )
    );
    const [row] = await db
      .select({ name: claimsTable.firstName })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(row.name).toBe('Mei');
  });
});

describe('what it reads', () => {
  it('every screen of the claim, and leaves no trace', async () => {
    const token = await view();
    // A new rate, which the client's own visit would store.
    rate.value = 120;
    const before = await everything();
    for (const path of reads()) {
      const res = await request(token, 'GET', path);
      expect(res.status, `${path} ${await res.clone().text()}`).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(await everything()).toEqual(before);
  });

  it('opens no staff question for an unclear destination', async () => {
    const token = await view();
    const [saved] = await db
      .select({ d: payoutReleases.routing })
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId));
    const go = (routing: unknown) =>
      db
        .update(payoutReleases)
        .set({ routing: routing as any })
        .where(eq(payoutReleases.id, releaseId));
    await go({ destination: { country: 'PH', currency: 'PHP' } });
    const before = await everything();
    const body = await json(
      await request(
        token,
        'GET',
        `/api/account/payout/release/${releaseId}/options`
      )
    );
    expect(body.methods.some((m: any) => m.state === 'check')).toBe(true);
    expect(await everything()).toEqual(before);
    await go(saved.d);
  });

  it('while the client’s own download of the A1002 still counts', async () => {
    const path = `/api/claims/${claimId}/forms/a1002`;
    const at = async () =>
      (
        await db
          .select({ at: claimsTable.identityFormDownloadedAt })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
      )[0].at;
    expect((await request(await view(), 'GET', path)).status).toBe(200);
    expect(await at()).toBeNull();
    expect((await request(sessions.client, 'GET', path)).status).toBe(200);
    expect(await at()).not.toBeNull();
  });

  it('this claim only, also of the same client', async () => {
    const token = await view();
    const list = await json(await request(token, 'GET', '/api/claims'));
    expect(list.claims.map((c: any) => c.id)).toEqual([claimId]);
    const own = await json(await request(token, 'GET', '/api/account/case'));
    expect(JSON.stringify(own)).toContain(claimId);
    expect(JSON.stringify(own)).not.toContain(secondClaim);
    for (const id of [secondClaim, strangerClaim])
      for (const rest of [
        '',
        '/documents',
        '/steps',
        '/validate',
        '/intake-checks',
        '/prefill',
        '/forms/a1002',
      ])
        expect(
          (await request(token, 'GET', `/api/claims/${id}${rest}`)).status
        ).toBe(403);
    expect(
      (await request(token, 'GET', `/api/signatures/${otherSignature}`)).status
    ).toBe(403);
    // The payout of this claim is not found from the other one.
    const second = await view('manager', secondClaim);
    for (const path of [
      `/api/account/payout/release/${releaseId}/options`,
      `/api/account/payout/release/${releaseId}/ze`,
      `/api/account/payout/release/${releaseId}/documents`,
      `/api/account/payout/decision/${decisionId}/document`,
    ])
      expect((await request(second, 'GET', path)).status, path).toBe(404);
    const other = await json(await request(second, 'GET', '/api/account/case'));
    expect(JSON.stringify(other)).toContain(secondClaim);
    expect(JSON.stringify(other)).not.toContain(claimId);
    // The client is not limited.
    const all = await json(
      await request(sessions.client, 'GET', '/api/claims')
    );
    expect(all.claims).toHaveLength(2);
  });

  it('refuses an answer that names another claim', () => {
    expect(namesOtherClaim({ a: [{ claimId }] }, claimId)).toBe(false);
    expect(namesOtherClaim({ a: [{ claimId: GONE }] }, claimId)).toBe(true);
    expect(namesOtherClaim({ claims: [{ id: GONE }] }, claimId)).toBe(true);
    expect(namesOtherClaim({ claim: { id: GONE } }, claimId)).toBe(true);
    expect(namesOtherClaim({ documents: [{ id: GONE }] }, claimId)).toBe(false);
  });

  it('nothing outside the client site', async () => {
    const token = await view();
    reached.mockClear();
    for (const path of [
      '/api/admin/claims',
      `/api/admin/claims/${claimId}`,
      '/api/admin/customer-views',
      '/api/law-firm/claims',
      '/api/documents',
      '/api/gpr/applications',
      '/api/vbl/applications',
      '/',
    ])
      expect((await request(token, 'GET', path)).status, path).toBe(403);
    expect(reached).not.toHaveBeenCalled();
  });

  it('account numbers by their ending, and no file that shows them', async () => {
    const token = await view();
    for (const path of reads()) {
      const text = await (await request(token, 'GET', path)).text();
      expect(text, path).not.toContain(IBAN);
      expect(text.replace(/\s/g, ''), path).not.toContain(ACCOUNT);
    }
    const { claim } = await json(
      await request(token, 'GET', `/api/claims/${claimId}`)
    );
    expect(claim.id).toBe(claimId);
    expect(claim.iban).toMatch(/3000$/);
    for (const file of [
      'ze.pdf',
      'ze-draft.pdf',
      'documents.zip',
      'documents/instruction',
    ]) {
      const res = await request(
        token,
        'GET',
        `/api/account/payout/release/${releaseId}/${file}`
      );
      expect(res.status, file).toBe(403);
      expect((await json(res)).code).toBe('staff_view_bank_details');
    }
  });
});

describe('the bank’s document about the transfer', () => {
  const QUERIES = [
    '',
    '?part=1',
    '?part=2',
    '?part=0',
    '?part=x',
    '?kind=proof',
    '?kind=proof&part=2',
    '?kind=summary',
    '?kind=summary&part=2',
    '?kind=summary&kind=proof&part=2',
    '?kind=PROOF&part=2',
    '?kind=anything',
    '?kind=anything&part=2',
    '?kind=&part=2',
  ];
  const get = (token: string, query: string) =>
    request(
      token,
      'GET',
      `/api/account/payout/release/${releaseId}/transfer-receipt${query}`
    );
  const file = async (name: string) => {
    const s3Key = `test/${tag}/${name}.pdf`;
    const [d] = await db
      .insert(documents)
      .values({
        userId: ids.client,
        fileName: `${name}.pdf`,
        fileType: 'application/pdf',
        fileSize: 4,
        s3Key,
        documentType: 'other',
      })
      .returning();
    return { id: d.id, s3Key };
  };
  const confirmation = async (part: number, proof: boolean) => {
    const doc = await file(`bank-${part}`);
    await db.insert(payoutConfirmations).values({
      releaseId,
      part,
      documentId: doc.id,
      sha256: `${part}`.repeat(64),
      amount: '100.00',
      currency: 'EUR',
      reference: `REF-${part}`,
      transferDate: todayBerlin(),
      publishedAt: new Date(),
      proof,
    });
    return doc;
  };
  const summary = async () => {
    const doc = await file('summary');
    await db.insert(payoutSummaries).values({
      releaseId,
      version: 1,
      kind: 'payment',
      dispatchedOn: todayBerlin(),
      documentId: doc.id,
      fileName: 'summary.pdf',
      status: 'ready',
    });
    return doc;
  };
  const refused = async (res: Response, what: string) => {
    expect(res.status, what).toBe(403);
    const body = await json(res);
    expect(body.code, what).toBe('staff_view_bank_details');
    expect(body.error, what).toContain('Show bank details');
    expect(body, what).not.toHaveProperty('url');
  };

  afterEach(async () => {
    await db
      .update(payoutReleases)
      .set({ onwardReceiptDocumentId: null })
      .where(eq(payoutReleases.id, releaseId));
    await db
      .delete(payoutConfirmations)
      .where(eq(payoutConfirmations.releaseId, releaseId));
    await db
      .delete(payoutSummaries)
      .where(eq(payoutSummaries.releaseId, releaseId));
    await db.delete(payoutEmailLog).where(eq(payoutEmailLog.claimId, claimId));
  });

  it('is refused without a summary, whatever the query says', async () => {
    await confirmation(1, true);
    await confirmation(2, true);
    for (const who of ['case_manager', 'manager'] as const) {
      const token = await view(who);
      for (const q of QUERIES)
        await refused(await get(token, q), `${who} ${q}`);
    }
    // The client still gets it.
    expect((await get(sessions.client, '?part=2')).status).toBe(200);
  });

  it('is refused next to a summary, which stays open', async () => {
    await confirmation(1, false);
    await confirmation(2, false);
    await summary();
    const token = await view('case_manager');
    for (const q of ['', '?part=1', '?kind=summary', '?kind=anything']) {
      const res = await get(token, q);
      expect(res.status, q).toBe(200);
      expect((await json(res)).url, q).toBeTruthy();
    }
    // The reviewer's cases.
    for (const q of QUERIES.filter((x) => x.includes('part=2')))
      if (!q.startsWith('?kind=proof')) await refused(await get(token, q), q);
    // Not published as proof: nobody gets it by asking for the proof.
    for (const q of ['?kind=proof', '?kind=proof&part=2'])
      expect((await get(token, q)).status, q).toBe(404);
  });

  it('is refused for a receipt of the earlier flow', async () => {
    const doc = await file('receipt');
    await db
      .update(payoutReleases)
      .set({ onwardReceiptDocumentId: doc.id })
      .where(eq(payoutReleases.id, releaseId));
    await db.insert(payoutEmailLog).values({
      claimId,
      releaseId,
      template: 'E4B',
      eventKey: `${tag}-e4b`,
      templateVersion: 'test',
      recipient: 'client@example.com',
      status: 'sent',
    });
    const token = await view();
    for (const q of QUERIES) await refused(await get(token, q), q);
    expect((await get(sessions.client, '')).status).toBe(200);
  });

  it('is refused on a closed case too', async () => {
    await confirmation(1, false);
    await setClaim({ status: 'completed' });
    for (const who of ['case_manager', 'manager'] as const)
      await refused(await get(await view(who), ''), who);
  });

  it('is stopped by the gate if a service gives its link after all', async () => {
    const bank = await confirmation(2, false);
    const own = await summary();
    const token = await view();
    const give = vi.spyOn(PayoutEscrowService, 'clientReceiptUrl');
    give.mockImplementation(() => s3.getPresignedUrl(bank.s3Key, 900));
    await refused(await get(token, ''), 'bank document');
    give.mockImplementation(() => s3.getPresignedUrl(own.s3Key, 900));
    expect((await get(token, '')).status).toBe(200);
    give.mockRestore();
  });

  it('there is none: not found, not refused', async () => {
    expect((await get(await view(), '?part=2')).status).toBe(404);
  });
});

describe('the screens of wave 8', () => {
  const extra: string[] = [];
  const claimFor = async (set: Partial<typeof claimsTable.$inferInsert>) => {
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId: ids.other,
        caseType: 'drv_refund',
        status: 'processing',
        firstName: 'Asha',
        lastName: 'Specimen',
        ...set,
      } as typeof claimsTable.$inferInsert)
      .returning();
    extra.push(c.id);
    return c.id as string;
  };
  afterEach(async () => {
    vi.mocked(s3.downloadFile).mockRestore?.();
    if (extra.length)
      await db.delete(claimsTable).where(inArray(claimsTable.id, extra));
    extra.length = 0;
    await db.delete(opsSettings).where(eq(opsSettings.key, 'paper_originals'));
    await db
      .delete(paperOriginalGuides)
      .where(eq(paperOriginalGuides.approval, tag));
    clearOpsSettingsCache();
  });

  it('prints the paper originals without a trace, and not of another claim', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const bytes = Buffer.from(await pdf.save());
    vi.spyOn(s3, 'downloadFile').mockResolvedValue(bytes);
    await db.insert(opsSettings).values({
      key: 'paper_originals',
      value: {
        firmAddress: ['Example Law Firm', 'Example Street 1', '00000 Town'],
        startsOn: todayBerlin(),
      },
    });
    await db.insert(paperOriginalGuides).values({
      s3Key: `test/${tag}/guide.pdf`,
      fileName: 'Guide.pdf',
      approval: tag,
    });
    clearOpsSettingsCache();
    // An office that wants originals, and everything the forms need.
    const id = await claimFor({
      dateOfBirth: '1990-03-12',
      nationality: 'AU',
      passportNumber: 'X0000000',
      placeOfBirth: 'Perth',
      currentAddressLine1: '1 Example Road',
      currentCity: 'Perth',
      currentPostalCode: '6000',
      currentCountry: 'AU',
      germanStreet: 'Musterstraße 1',
      germanPostalCode: '10115',
      germanCity: 'Berlin',
      moveOutDate: '2023-01-31',
      vsnr: '28120390S512',
      sex: 'female',
      germanContributionMonths: 38,
      handlingRoute: 'law_firm',
      reviewStatus: 'approved',
      lawFirmReleasedAt: new Date(),
      submittedAt: new Date(),
    });
    const path = `/api/account/originals/${id}`;
    const token = await view('case_manager', id);
    const before = await everything();
    const shown = await json(await request(token, 'GET', path));
    expect(shown.originals).toMatchObject({
      papers: ['poa', 'payment'],
      formsReady: true,
    });
    for (const file of ['forms', 'guide']) {
      const res = await request(token, 'GET', `${path}/${file}`);
      expect(res.status, file).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect((await res.text()).startsWith('%PDF')).toBe(true);
    }
    expect(await everything()).toEqual(before);

    const elsewhere = await view();
    for (const rest of ['', '/forms', '/guide'])
      expect((await request(elsewhere, 'GET', path + rest)).status, rest).toBe(
        403
      );
    // Closed: an application document, as the A1002.
    await setClaim({ status: 'completed' }, id);
    const closed = await request(token, 'GET', `${path}/forms`);
    expect((await json(closed)).code).toBe('staff_view_closed');
  });

  it('shows what was signed again, but no form with the account number', async () => {
    const id = await claimFor({ submittedAt: new Date(), iban: IBAN });
    const [ask] = await db
      .insert(clientRequests)
      .values({
        claimId: id,
        kind: 'correction',
        text: 'Please sign again.',
        accepts: 'signature',
        button: 'Sign',
      })
      .returning();
    await db.insert(documentAuthorisations).values(
      (['a1310', 'direct_forms'] as const).map((paper) => ({
        claimId: id,
        paper,
        version: 1,
        state: 'authorised' as const,
        source: 'online' as const,
        authorisedAt: new Date(),
        confirmationText: 'I confirm.',
        signatureId: otherSignature,
        signerId: ids.other,
        details: {} as never,
        requestId: ask.id,
        shownS3Key: `test/${tag}/${paper}-shown.pdf`,
        signedS3Key: `test/${tag}/${paper}.pdf`,
      }))
    );
    const path = `/api/account/signing/${ask.id}`;
    const token = await view('manager', id);
    const before = await everything();
    const { signing } = await json(await request(token, 'GET', path));
    expect(await everything()).toEqual(before);
    expect(signing.documents).toHaveLength(2);
    const open = signing.documents.filter((d: any) => d.url);
    expect(open).toHaveLength(1);
    expect(open[0].url).toContain('/api/files/');
    // The client reads both.
    const own = await json(await request(sessions.other, 'GET', path));
    expect(own.signing.documents.every((d: any) => d.url)).toBe(true);
    // From another claim, also of the same client, it is not found.
    const second = await view('manager', strangerClaim);
    expect((await request(second, 'GET', path)).status).toBe(404);
  });

  it('opens a file staff put into the account as staff, not as the client', async () => {
    const [doc] = await db
      .insert(documents)
      .values({
        userId: ids.client,
        fileName: 'copy.pdf',
        fileType: 'application/pdf',
        fileSize: 4,
        s3Key: `test/${tag}/copy.pdf`,
      })
      .returning();
    await db
      .insert(claimDocuments)
      .values({ claimId, documentId: doc.id, documentRole: 'account_file' });
    await db.insert(accountFiles).values({
      claimId,
      documentId: doc.id,
      title: 'Copy of your letter',
      requestKey: GONE,
      sha256: '0'.repeat(64),
      publishedTo: 'client@example.com',
    } as typeof accountFiles.$inferInsert);
    const opened = () =>
      db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.action, 'account_file_opened'),
            eq(auditLogs.resourceId, claimId)
          )
        );
    const openAs = async (token: string) => {
      const list = await json(
        await request(token, 'GET', '/api/account/documents')
      );
      const file = list.documents.find((d: any) => d.role === 'account_file');
      expect(file.title).toBe('Copy of your letter');
      const { pathname, search } = new URL(file.url);
      expect((await app.request(pathname + search)).status).toBe(200);
    };
    await openAs(await view());
    expect(await opened()).toHaveLength(0);
    // The client's own list is of the other claim, touched last.
    await setClaim({ status: 'completed' }, secondClaim);
    await openAs(sessions.client);
    expect(await opened()).toHaveLength(1);
    await setClaim({ status: 'submitted' }, secondClaim);
    await db
      .delete(claimDocuments)
      .where(eq(claimDocuments.documentId, doc.id));
    await db.delete(documents).where(eq(documents.id, doc.id));
  });

  it('an account with two cases: each view shows its own, and a payout only once the client is invited', async () => {
    const application = await claimFor({ submittedAt: new Date() });
    const payout = await claimFor({ payoutOnly: true });
    const [release] = await db
      .insert(payoutReleases)
      .values({
        claimId: payout,
        status: 'open',
        amountReceivedEur: '5000.00',
        valueDate: todayBerlin(),
        feeEur: '500.00',
        lawFirmFeeEur: '100.00',
        atlaesShareEur: '400.00',
        clientAmountEur: '4500.00',
        matchedAt: new Date(),
      } as typeof payoutReleases.$inferInsert)
      .returning();
    const invited = (invitedAt: Date | null) =>
      db
        .update(payoutReleases)
        .set({ invitedAt })
        .where(eq(payoutReleases.id, release.id));
    const PAGES = [
      '/api/account/case',
      '/api/account/updates',
      '/api/account/documents',
      '/api/account/payout',
    ];
    /** What every page of the account says, and that nothing else is in it. */
    const shows = async (token: string, own: string, other: string) => {
      for (const page of PAGES)
        // Asking for the other case does not lead there either.
        for (const query of ['', `?claim=${other}`]) {
          const res = await request(token, 'GET', page + query);
          if (query && res.status === 404) continue;
          expect(res.status, page + query).toBe(200);
          const text = await res.text();
          expect(text, page + query).not.toContain(other);
          const body = JSON.parse(text);
          if ('claimId' in body) expect(body.claimId).toBe(own);
          expect(body.cases ?? [], page + query).toEqual([]);
        }
    };

    // Not invited: the client does not see that case, so nobody does here.
    const early = await start('manager', payout);
    expect(early.status).toBe(409);
    expect((await json(early)).error).toContain('not been invited');
    const first = await view('manager', application);
    await shows(first, application, payout);

    await invited(new Date());
    await shows(first, application, payout);
    const second = await view('manager', payout);
    await shows(second, payout, application);
    // The client has both to choose from.
    const own = await json(
      await request(
        sessions.other,
        'GET',
        `/api/account/case?claim=${application}`
      )
    );
    expect(JSON.stringify(own.cases)).toContain(payout);

    // The invitation was taken back: the open view ends.
    await invited(null);
    expect((await request(second, 'GET', PAGES[0])).status).toBe(401);
  });
});

describe('the screens of wave 9', () => {
  it('every read of the account is open to the view, or named here', async () => {
    const token = await view();
    const paths = new Set(
      app.routes
        .filter(
          (r) =>
            r.method === 'GET' &&
            r.path.startsWith('/api/account') &&
            !r.path.includes('*')
        )
        .map((r) =>
          r.path
            .replace(/\/$/, '')
            .replace(':kind', 'summary')
            .replace(/:\w+/g, claimId)
        )
    );
    expect(paths.size).toBeGreaterThan(15);
    const closed: Record<string, string> = {};
    for (const path of paths) {
      const res = await request(token, 'GET', path);
      if (res.status === 403)
        closed[path.replace(claimId, ':id')] = (await json(res)).code;
    }
    expect(closed).toEqual({
      '/api/account/payout/release/:id/ze.pdf': 'staff_view_bank_details',
      '/api/account/payout/release/:id/ze-draft.pdf': 'staff_view_bank_details',
      '/api/account/payout/release/:id/documents.zip':
        'staff_view_bank_details',
    });
  });

  it('the Kontenklärung of this claim only, and without a trace', async () => {
    const made: string[] = [];
    const docs: string[] = [];
    const asks: string[] = [];
    /** Decided, or with the client. */
    const clarification = async (id: string, decided: boolean) => {
      const [doc] = await db
        .insert(documents)
        .values({
          userId: ids.client,
          fileName: 'record.pdf',
          fileType: 'application/pdf',
          fileSize: 4,
          s3Key: `test/${tag}/record-${docs.length}.pdf`,
        })
        .returning();
      docs.push(doc.id);
      const [ask] = await db
        .insert(clientRequests)
        .values({
          claimId: id,
          kind: 'information',
          text: 'Please answer the questions.',
          accepts: 'questions',
          button: 'Answer',
        } as typeof clientRequests.$inferInsert)
        .returning();
      asks.push(ask.id);
      const [c] = await db
        .insert(clarifications)
        .values({
          claimId: id,
          requestId: ask.id,
          ...(decided
            ? {
                state: 'ended',
                endedAt: new Date(),
                decisionDocumentId: doc.id,
              }
            : { state: 'with_customer', excerptDocumentId: doc.id }),
        } as typeof clarifications.$inferInsert)
        .returning();
      made.push(c.id);
      return {
        id: c.id as string,
        path: `/api/account/clarification/${ask.id}`,
      };
    };
    const RESULTS = '/api/account/clarification/results';
    try {
      const own = await clarification(claimId, true);
      const second = await clarification(secondClaim, true);
      const token = await view();
      const before = await everything();
      const results = await json(await request(token, 'GET', RESULTS));
      expect(results.results.map((r: any) => r.id)).toEqual([own.id]);
      // The client reads both.
      const all = await json(await request(sessions.client, 'GET', RESULTS));
      expect(all.results.map((r: any) => r.id).sort()).toEqual(
        [own.id, second.id].sort()
      );

      expect((await request(token, 'GET', second.path)).status).toBe(404);
      const shown = await request(token, 'GET', own.path);
      expect(shown.status).toBe(200);
      expect((await json(shown)).clarification.requestId).toBe(asks[0]);
      expect(await everything()).toEqual(before);
    } finally {
      await db.delete(clarifications).where(inArray(clarifications.id, made));
      await db.delete(clientRequests).where(inArray(clientRequests.id, asks));
      await db.delete(documents).where(inArray(documents.id, docs));
    }
  });
});

describe('files and closed cases', () => {
  /** The passport copy in the client's document list. */
  const documentUrl = async (token: string): Promise<string | null> => {
    const res = await request(token, 'GET', '/api/account/documents');
    expect(res.status).toBe(200);
    const text = await res.text();
    // Never a link to the storage itself.
    expect(text).not.toContain('s3.test');
    return JSON.parse(text).documents.find((d: any) => d.role === 'passport')
      .url;
  };
  const openUrl = (url: string) => {
    const { pathname, search } = new URL(url);
    return app.request(pathname + search);
  };

  it('a link is the staff member’s own and dies when the case closes', async () => {
    const url = (await documentUrl(await view('case_manager')))!;
    expect(url).toBeTruthy();
    expect((await openUrl(url)).status).toBe(200);
    await setClaim({ status: 'completed' });
    expect((await openUrl(url)).status).toBeGreaterThanOrEqual(400);
    await setClaim({ status: 'submitted' });
    // And with the staff session.
    await db
      .update(users)
      .set({ sessionsRevokedAt: new Date(Date.now() + 1000) })
      .where(eq(users.id, ids.case_manager));
    expect((await openUrl(url)).status).toBeGreaterThanOrEqual(400);
  });

  it('limits a closed case for a case manager, not for a manager', async () => {
    await setClaim({ status: 'completed' });
    const token = await view('case_manager');
    expect(await documentUrl(token)).toBeNull();
    const refused = await request(
      token,
      'GET',
      `/api/claims/${claimId}/forms/a1002`
    );
    expect(refused.status).toBe(403);
    expect((await json(refused)).code).toBe('staff_view_closed');
    expect((await request(token, 'GET', '/api/account/case')).status).toBe(200);
    expect(await documentUrl(await view('manager'))).toBeTruthy();
  });

  it('gives a case manager the files back when a manager restores access', async () => {
    await setClaim({ status: 'completed' });
    const restored = await request(
      sessions.manager,
      'POST',
      `/api/admin/claims/${claimId}/closed-access`,
      { reason: 'Question of the client about the passport' }
    );
    expect(restored.status, await restored.clone().text()).toBeLessThan(300);
    expect(await documentUrl(await view('case_manager'))).toBeTruthy();
    await db
      .delete(closedCaseAccess)
      .where(eq(closedCaseAccess.claimId, claimId));
    expect(await documentUrl(await view('case_manager'))).toBeNull();
  });

  it('drops a link to the signed payment instruction from any answer', async () => {
    const key = `test/${tag}/ze.pdf`;
    const link = (k: string) =>
      fileLinkUrl(
        { kind: 'staff', userId: ids.manager, staffRole: 'manager', claimId },
        k,
        600
      );
    const save = (zeS3Key: string | null) =>
      db
        .update(payoutReleases)
        .set({ zeS3Key })
        .where(eq(payoutReleases.id, releaseId));
    await save(key);
    const other = link(`test/${tag}/letter.pdf`);
    expect(await maskAccounts({ url: link(key), other }, claimId)).toEqual({
      url: null,
      other,
    });
    await save(null);
  });

  it('applies the limits to a view that is already open', async () => {
    const token = await view('case_manager');
    expect(await documentUrl(token)).toBeTruthy();
    await setClaim({ status: 'completed' });
    expect(await documentUrl(token)).toBeNull();
  });
});

describe('the log', () => {
  it('records viewer, claim and time of every start, under staff', async () => {
    const from = Date.now();
    await view('case_manager');
    await start('case_manager'); // never opened, still logged
    const { views } = await json(
      await request(
        sessions.manager,
        'GET',
        `/api/admin/customer-views?claimId=${claimId}`
      )
    );
    const mine = views.filter(
      (v: any) =>
        v.viewer === `${tag}-case_manager@atlaes.de` &&
        Date.parse(v.startedAt) >= from
    );
    expect(mine).toHaveLength(2);
    expect(mine[0]).toMatchObject({ claimId, openedAt: null });
    expect(mine[1].openedAt).not.toBeNull();
    expect(JSON.stringify(views)).not.toMatch(/hash/i);
    const started = (userId: string) =>
      db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.action, 'customer_view_started'),
            eq(auditLogs.userId, userId)
          )
        );
    expect((await started(ids.case_manager)).length).toBeGreaterThanOrEqual(2);
    expect(await started(ids.client)).toHaveLength(0);
  });

  it('is for managers', async () => {
    const get = (who: Who) =>
      request(sessions[who], 'GET', '/api/admin/customer-views');
    expect((await get('manager')).status).toBe(200);
    for (const who of ['case_manager', 'caller', 'firm', 'client'] as const)
      expect((await get(who)).status, who).toBe(403);
  });

  it('starts nothing when it cannot be logged', async () => {
    const before = await db.select().from(customerViews);
    await expect(
      CustomerViewService.start(claimId, {
        id: ids.manager,
        ipAddress: 'x'.repeat(2000),
      })
    ).rejects.toThrow();
    expect(await db.select().from(customerViews)).toHaveLength(before.length);
  });
});
