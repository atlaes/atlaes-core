/** Removing test claims and accounts (task 179) against PostgreSQL. */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { randomUUID } from 'crypto';
import { Hono } from 'hono';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { eraseStoredFile } from '../../utils/s3-erase';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import { applications, pendingSessions } from '../../drizzle/schema/gpr';
import { leads } from '../../drizzle/schema/leads';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  invoices,
  statementImports,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { privacyRequests, retentionHolds } from '../../drizzle/schema/privacy';
import {
  retentionDeletions,
  retentionFiles,
  retentionSettings,
} from '../../drizzle/schema/retention-deletion';
import {
  auditLogs,
  documents,
  lawFirms,
  profiles,
  users,
} from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import privacyAdmin from '../../routes/privacy-admin';
import { TEST_DATA_BLOCKERS } from '../../utils/test-data-rules';
import type { TaskViewer } from '../../utils/staff-tasks';
import { DeletionSettingsService } from './deletion-settings';

vi.mock('../../utils/s3-erase', () => ({ eraseStoredFile: vi.fn() }));
const eraseFile = vi.mocked(eraseStoredFile);
const outside = vi.spyOn(globalThis, 'fetch');

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/privacy', privacyAdmin);
const userIds: string[] = [];
const claimIds: string[] = [];
let manager: TaskViewer;
let managerToken: string;
let caseToken: string;
let firmId: string | null = null;

async function call(
  method: string,
  path: string,
  body?: object,
  token = managerToken
) {
  const res = await app.request(`/api/admin/privacy/test-data${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

let n = 0;
async function makeUser(role = 'user') {
  const [u] = await db
    .insert(users)
    .values({
      email: `Trial-${++n}-${tag}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  userIds.push(u.id);
  await db
    .insert(profiles)
    .values({ userId: u.id, firstName: 'Mei', lastName: `Probe${tag}` });
  return { id: u.id as string, email: u.email as string };
}
async function makeClaim(userId: string) {
  const [application] = await db
    .insert(applications)
    .values({ userId } as never)
    .returning();
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId,
      applicationId: application.id,
      status: 'submitted',
      firstName: 'Mei',
      lastName: `Probe${tag}`,
    })
    .returning();
  claimIds.push(claim.id);
  const s3Key = `test/${tag}/${randomUUID()}.pdf`;
  const [doc] = await db
    .insert(documents)
    .values({
      userId,
      fileName: 'passport.pdf',
      fileType: 'application/pdf',
      fileSize: 4,
      s3Key,
    })
    .returning();
  await db.insert(claimDocuments).values({
    claimId: claim.id,
    documentId: doc.id,
    documentRole: 'passport',
  });
  return {
    id: claim.id as string,
    applicationId: application.id as string,
    docId: doc.id as string,
    s3Key,
  };
}
const makeInvoice = (claimId: string, set: object = {}) =>
  db.insert(invoices).values({
    claimId,
    provider: 'lexoffice',
    providerId: randomUUID(),
    invoiceNumber: `RE-${tag}`,
    status: 'issued',
    voucherDate: '2026-12-01',
    grossAmount: '10.00',
    taxRatePercent: '19.00',
    ...set,
  } as never);

const preview = async (claims: string[], accounts: string[] = []) =>
  (await call('POST', '/preview', { claimIds: claims, userIds: accounts })).body
    .preview;
const remove = (
  claims: string[],
  accounts: string[],
  fingerprint: string,
  set: object = {},
  token?: string
) =>
  call(
    'POST',
    '/remove',
    {
      claimIds: claims,
      userIds: accounts,
      fingerprint,
      confirm: 'DELETE TEST DATA',
      reason: 'Agreed',
      ...set,
    },
    token
  );
const exists = async (table: any, id: string) =>
  (await db.select().from(table).where(eq(table.id, id))).length === 1;
const setLive = (on: boolean) =>
  DeletionSettingsService.setLive(
    { on, reason: 'Test', confirm: 'TURN ON DELETION' },
    manager
  );

beforeAll(async () => {
  const make = async (role: 'manager' | 'case_manager') => {
    const { id } = await makeUser('admin');
    await db.insert(staffRoles).values({ userId: id, role });
    return {
      id,
      token: AuthService.generateTokens({
        userId: id,
        email: 'x@example.com',
        emailVerified: true,
        role: 'admin',
      }).accessToken,
    };
  };
  const m = await make('manager');
  manager = { id: m.id, role: 'manager' };
  managerToken = m.token;
  caseToken = (await make('case_manager')).token;
});

beforeEach(async () => {
  eraseFile.mockReset().mockResolvedValue(undefined);
  await setLive(true);
});

afterAll(async () => {
  await db.delete(retentionFiles);
  await db.delete(retentionDeletions);
  await db.delete(retentionSettings);
  await db
    .delete(statementLines)
    .where(inArray(statementLines.claimId, claimIds));
  await db
    .delete(statementImports)
    .where(eq(statementImports.uploadedBy, manager.id));
  if (firmId) await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  for (const t of [invoices, payoutReleases])
    await db.delete(t).where(inArray(t.claimId, claimIds));
  await db
    .delete(retentionHolds)
    .where(inArray(retentionHolds.placedBy, userIds));
  await db
    .delete(privacyRequests)
    .where(inArray(privacyRequests.createdBy, userIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  for (const t of [applications, documents, profiles, auditLogs])
    await db.delete(t).where(inArray(t.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
  // Lexware, the letter service and the like are reached this way.
  expect(outside).not.toHaveBeenCalled();
});

describe('removing test data', () => {
  it('is for managers', async () => {
    const u = await makeUser();
    const id = (await makeClaim(u.id)).id;
    const p = await preview([id]);
    for (const res of [
      await call('GET', '?q=trial', undefined, caseToken),
      await call('GET', '/log', undefined, caseToken),
      await call('POST', '/preview', { claimIds: [id] }, caseToken),
      await remove([id], [], p.fingerprint, {}, caseToken),
    ])
      expect(res.status).toBe(403);
    expect(await exists(claimsTable, id)).toBe(true);
  });

  it('finds clients, never staff, and selects nothing', async () => {
    const u = await makeUser();
    const claim = await makeClaim(u.id);
    const find = async (q: string) =>
      (await call('GET', `?q=${encodeURIComponent(q)}`)).body.found.map(
        (f: any) => f.userId
      );
    expect(await find(u.email.toUpperCase())).toEqual([u.id]);
    expect(await find(claim.id.slice(0, 8))).toEqual([u.id]);
    const byName = await find(`Mei Probe${tag}`);
    expect(byName).toContain(u.id);
    expect(byName).not.toContain(manager.id);
    expect(await find('%%%')).toEqual([]);
    expect((await call('GET', '?q=ab')).status).toBe(400);
    expect((await call('POST', '/preview', {})).status).toBe(400);
  });

  it('shows what would go, deletes nothing before the typed words', async () => {
    const u = await makeUser();
    const c = await makeClaim(u.id);
    await makeInvoice(c.id);
    await setLive(false);
    const p = await preview([c.id]);
    expect(p).toMatchObject({
      claims: [{ id: c.id }],
      accounts: [],
      files: 1,
      invoices: [{ number: `RE-${tag}`, inLexware: true }],
      blockers: [],
      warnings: ['invoices'],
    });
    expect(p.counts).toMatchObject({
      'claims.claims': 1,
      'claims.invoices': 1,
      'shared.documents': 1,
      'gpr.applications': 1,
    });
    // The dry run works while deletion is off; the deletion does not.
    const off = await remove([c.id], [], p.fingerprint);
    expect([off.status, off.body.code]).toEqual([409, 'live_deletion_off']);
    await setLive(true);
    for (const set of [{ confirm: 'DELETE' }, { reason: ' ' }])
      expect((await remove([c.id], [], p.fingerprint, set)).status).toBe(400);
    const stale = await remove([c.id], [], 'x');
    expect([stale.status, stale.body.code]).toEqual([409, 'changed']);
    expect(await exists(claimsTable, c.id)).toBe(true);
    expect(eraseFile).not.toHaveBeenCalled();
  });

  it('a claim goes with its files; the account and the rest stay', async () => {
    const u = await makeUser();
    const c = await makeClaim(u.id);
    const other = await makeClaim(u.id);
    await makeInvoice(c.id);
    const p = await preview([c.id]);
    const { status, body } = await remove([c.id], [], p.fingerprint);
    expect(status).toBe(200);
    expect(body).toMatchObject({ counts: p.counts, filesWaiting: 0 });
    expect(eraseFile.mock.calls).toEqual([[c.s3Key]]);
    for (const [table, id] of [
      [claimsTable, c.id],
      [documents, c.docId],
      [applications, c.applicationId],
    ] as const)
      expect(await exists(table, id)).toBe(false);
    expect(await exists(users, u.id)).toBe(true);
    expect(await exists(claimsTable, other.id)).toBe(true);
    expect(await exists(documents, other.docId)).toBe(true);
    // A second click finds nothing and deletes nothing.
    expect((await remove([c.id], [], p.fingerprint)).status).toBe(404);
    const { log } = (await call('GET', '/log')).body;
    expect(log[0]).toMatchObject({ files: 1, filesWaiting: 0 });
    expect(JSON.stringify([log[0].counts, log[0].files])).not.toMatch(
      new RegExp(`${c.id}|${u.id}|Probe|test/`)
    );
  });

  it('an account goes with claims, enquiries and calculations', async () => {
    const u = await makeUser();
    const claims = [await makeClaim(u.id), await makeClaim(u.id)];
    const email = u.email.toLowerCase();
    const [lead] = await db
      .insert(leads)
      .values({ type: 'gpr-elig-review', email })
      .returning();
    const [session] = await db
      .insert(pendingSessions)
      .values({
        email,
        numberOfJobs: 1,
        jobs: [],
        calculationResult: {},
      } as never)
      .returning();
    const p = await preview([], [u.id]);
    expect(p.claims).toHaveLength(2);
    expect(p.blockers).toEqual([]);
    expect((await remove([], [u.id], p.fingerprint)).status).toBe(200);
    expect(eraseFile).toHaveBeenCalledTimes(2);
    expect(await exists(users, u.id)).toBe(false);
    expect(await exists(leads, lead.id)).toBe(false);
    expect(await exists(pendingSessions, session.id)).toBe(false);
    for (const c of claims) expect(await exists(claimsTable, c.id)).toBe(false);
  });

  it('takes nothing when something was added after the list', async () => {
    const u = await makeUser();
    const c = await makeClaim(u.id);
    const p = await preview([], [u.id]);
    const added = await makeClaim(u.id);
    const res = await remove([], [u.id], p.fingerprint);
    expect([res.status, res.body.code]).toEqual([409, 'changed']);
    for (const id of [c.id, added.id])
      expect(await exists(claimsTable, id)).toBe(true);
  });

  const claimSet = (id: string, set: object) =>
    db.update(claimsTable).set(set).where(eq(claimsTable.id, id));
  const REFUSED: [string, (c: { id: string; userId: string }) => unknown][] = [
    [
      'payout',
      (c) =>
        db.insert(payoutReleases).values({
          claimId: c.id,
          status: 'open',
          amountReceivedEur: '100.00',
          valueDate: '2026-01-05',
          feeEur: '10.00',
          lawFirmFeeEur: '1.00',
          atlaesShareEur: '9.00',
          clientAmountEur: '90.00',
        } as never),
    ],
    ['customer_payment', (c) => claimSet(c.id, { paidAt: new Date() })],
    ['invoice_paid', (c) => makeInvoice(c.id, { status: 'paid' })],
    ['other_product', (c) => claimSet(c.id, { caseType: 'vbl_refund' })],
    [
      'hold',
      (c) =>
        db.insert(retentionHolds).values({
          userId: c.userId,
          kind: 'legal',
          reason: 'Test',
          placedBy: manager.id,
        }),
    ],
    [
      'privacy_request',
      (c) =>
        db.insert(privacyRequests).values({
          kind: 'access',
          userId: c.userId,
          receivedOn: '2026-01-01',
          receivedVia: 'phone',
          responseDueOn: '2026-02-01',
          createdBy: manager.id,
        } as never),
    ],
  ];
  it.each(REFUSED)(
    'refuses the claim and the account: %s',
    async (code, change) => {
      const u = await makeUser();
      const c = await makeClaim(u.id);
      expect((await preview([], [u.id])).blockers).toEqual([]);
      await change({ id: c.id, userId: u.id });
      for (const [claims, accounts] of [
        [[], [u.id]],
        [[c.id], []],
      ]) {
        const p = await preview(claims, accounts);
        expect(p.blockers).toContain(code);
        expect(TEST_DATA_BLOCKERS[code]).toBeTruthy();
        const res = await remove(claims, accounts, p.fingerprint);
        expect([res.status, res.body.code]).toEqual([409, 'blocked']);
      }
      expect(await exists(claimsTable, c.id)).toBe(true);
      expect(await exists(users, u.id)).toBe(true);
      expect(eraseFile).not.toHaveBeenCalled();
    }
  );

  it('a claim marked as paid out is refused, without a payout record', async () => {
    const u = await makeUser();
    const c = await makeClaim(u.id);
    await db.execute(
      sql`update claims.claims set paid_out_at = now() where id = ${c.id}`
    );
    expect((await preview([c.id])).blockers).toEqual(['payout']);
  });

  it('refuses the account of a staff member', async () => {
    const p = await preview([], [manager.id]);
    expect(p.blockers).toContain('staff');
    expect((await remove([], [manager.id], p.fingerprint)).status).toBe(409);
    expect(await exists(users, manager.id)).toBe(true);
  });

  it('a bank line that points at the claim stops it', async () => {
    const u = await makeUser();
    const c = await makeClaim(u.id);
    // The other columns get whatever the table asks for.
    const row = async (t: string, own: Record<string, unknown>) => {
      const cols = (await db.execute(
        sql`select column_name as c, data_type as d from information_schema.columns
            where table_schema = 'claims' and table_name = ${t}
              and is_nullable = 'NO' and column_default is null`
      )) as unknown as { c: string; d: string }[];
      const value = (d: string) => {
        if (d === 'uuid') return randomUUID();
        if (/char|text/.test(d)) return 'x';
        if (/date|time/.test(d)) return '2026-01-01';
        if (/json/.test(d)) return '{}';
        return d === 'boolean' ? false : 1;
      };
      const all = {
        ...Object.fromEntries(cols.map((x) => [x.c, value(x.d)])),
        ...own,
      };
      const [r] = (await db.execute(
        sql`insert into claims.${sql.raw(t)} (${sql.raw(Object.keys(all).join(', '))})
            values (${sql.join(
              Object.values(all).map((v) => sql`${v}`),
              sql`, `
            )}) returning id`
      )) as unknown as { id: string }[];
      return r.id;
    };
    const [firm] = await db
      .insert(lawFirms)
      .values({ name: `Test firm ${tag}` } as never)
      .returning();
    firmId = firm.id;
    const importId = await row('statement_imports', {
      uploaded_by: manager.id,
      law_firm_id: firmId,
    });
    await row('statement_lines', {
      import_id: importId,
      claim_id: c.id,
      law_firm_id: firmId,
    });
    const p = await preview([c.id]);
    expect(p.blockers).toEqual(['bank_line', 'reference_kept']);
    expect((await remove([c.id], [], p.fingerprint)).status).toBe(409);
    expect(await exists(claimsTable, c.id)).toBe(true);
  });

  it('a file that fails waits and can be tried again', async () => {
    const u = await makeUser();
    const c = await makeClaim(u.id);
    eraseFile.mockRejectedValue(new Error('down'));
    const p = await preview([c.id]);
    expect((await remove([c.id], [], p.fingerprint)).body.filesWaiting).toBe(1);
    expect((await call('GET', '/log')).body.log[0].filesWaiting).toBe(1);
  });
});
