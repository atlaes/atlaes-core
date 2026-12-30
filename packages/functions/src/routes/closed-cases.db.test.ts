/**
 * Closed cases against PostgreSQL (handover v1.2 ch. 02 and 08, migration
 * 0069): what a case manager still gets, and a manager giving the access
 * back for one claim.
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
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { currentFileAudience, fileLinkUrl } from '../utils/file-link';
import {
  auditLogs,
  documents,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import {
  claimDocuments,
  claimsTable,
  contractWithdrawals,
} from '../drizzle/schema/claims';
import { closedCaseAccess } from '../drizzle/schema/closed-case-access';
import { payoutLines } from '../drizzle/schema/payout-queue';
import { payoutCustomerInputs, payoutReleases } from '../drizzle/schema/payout';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { FollowUpsService } from '../services/follow-ups';
import admin from './admin';
import claimReviewAdmin from './claim-review-admin';
import clientUpdatesAdmin from './client-updates-admin';
import files from './files';
import { adminPayouts } from './law-firm-payouts';
import payoutAdmin from './payout-admin';

const tag = `cc${Math.random().toString(36).slice(2, 8)}`;
const IBAN = 'DE89370400440532013000';
const ACCOUNT_NO = '0912345678';
const app = new Hono();
app.route('/api/admin', admin);
app.route('/api/admin/payouts', adminPayouts);
app.route('/api/admin/client-updates', clientUpdatesAdmin);
app.route('/api/admin/payout', payoutAdmin);
app.route('/api/admin/review', claimReviewAdmin);
app.route('/api/files', files);

type Who = 'manager' | 'case_manager' | 'caller' | 'client';
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const claims: string[] = [];
const docs: string[] = [];
let firmId = '';

const call = (who: Who, method: string, path: string, body?: unknown) =>
  app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async (res: Response) => (await res.json()) as any;

async function makeClaim(
  status: string,
  over: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      status,
      firstName: 'Mei',
      lastName: 'Tanaka',
      passportNumber: 'X1234567',
      currentCountry: 'Japan',
      accountHolderName: 'Mei Tanaka',
      bankName: 'Testbank',
      iban: IBAN,
      swiftBic: 'TESTDEFFXXX',
      accountNumber: ACCOUNT_NO,
      submittedAt: new Date(),
      ...over,
    })
    .returning();
  claims.push(row.id);
  return row.id;
}

async function addDoc(claimId: string, documentRole: string) {
  const [doc] = await db
    .insert(documents)
    .values({
      userId: ids.client,
      fileName: `${documentRole}.pdf`,
      fileType: 'application/pdf',
      fileSize: 4,
      s3Key: `test/${tag}/${claimId}/${documentRole}.pdf`,
      documentType: documentRole,
    })
    .returning();
  docs.push(doc.id);
  await db
    .insert(claimDocuments)
    .values({ claimId, documentId: doc.id, documentRole });
  return doc.id;
}

async function addRelease(claimId: string) {
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId,
      amountReceivedEur: '4000.00',
      valueDate: '2026-12-01',
      feeEur: '399.00',
      lawFirmFeeEur: '100.00',
      atlaesShareEur: '299.00',
      clientAmountEur: '3601.00',
      status: 'signed',
      route: 'B',
      signedAt: new Date(),
      account: {
        accountHolder: 'Mei Tanaka',
        bank: 'Testbank',
        country: 'IN',
        currency: 'INR',
        accountNumber: ACCOUNT_NO,
        routingLabel: 'IFSC',
        routingValue: 'TEST0001234',
        phone: '+81000000',
      },
    })
    .returning();
  return r.id;
}

const setStatus = (id: string, status: string) =>
  db.update(claimsTable).set({ status }).where(eq(claimsTable.id, id));

const docLink = async (who: Who, claimId: string, docId: string) => {
  const res = await call(
    who,
    'GET',
    `/claims/${claimId}/documents/${docId}/download`
  );
  return { status: res.status, body: await json(res) };
};
const open = (url: string) => app.request(new URL(url).pathname);

beforeAll(async () => {
  for (const who of ['manager', 'case_manager', 'caller', 'client'] as const) {
    const role = who === 'client' ? 'user' : 'admin';
    const [u] = await db
      .insert(users)
      .values({
        email: `${tag}-${who}@example.com`,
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
    if (who !== 'client')
      await db.insert(staffRoles).values({ userId: u.id, role: who });
  }
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, active: true })
    .returning();
  firmId = firm.id;
});

beforeEach(() => {
  // There is no bucket in tests; the link itself is the real one.
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key, expiresIn = 3600, name) => {
      const audience = currentFileAudience();
      return audience
        ? fileLinkUrl(audience, key, expiresIn, name)
        : `https://s3.test/${key}`;
    }
  );
  vi.spyOn(s3, 'openFile').mockResolvedValue({
    bytes: Buffer.from('%PDF'),
    contentType: 'application/pdf',
  });
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  if (claims.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claims));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claims));
  }
  if (docs.length)
    await db.delete(documents).where(inArray(documents.id, docs));
  const all = Object.values(ids);
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, all));
});

describe('migration 0069', () => {
  it('can run twice', async () => {
    const file = fileURLToPath(
      new URL(
        '../drizzle/migrations/0069_closed_case_access.sql',
        import.meta.url
      )
    );
    const statements = (await readFile(file, 'utf8')).split(
      '--> statement-breakpoint'
    );
    for (const s of statements) await db.execute(sql.raw(s));
  });
});

describe('a closed case for the case manager', () => {
  it.each(['completed', 'rejected'])(
    'shows customer data, masked bank data and restricted files (%s)',
    async (status) => {
      const id = await makeClaim(status);
      await addDoc(id, 'passport');
      await addDoc(id, 'abmeldung');
      const res = await call('case_manager', 'GET', `/claims/${id}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(IBAN);
      expect(text).not.toContain(ACCOUNT_NO);
      expect(text).not.toContain('TESTDEFF');
      expect(text).not.toContain(`test/${tag}`);
      const body = JSON.parse(text);
      expect(body.claim).toMatchObject({
        firstName: 'Mei',
        currentCountry: 'Japan',
        iban: '•••• 3000',
        accountNumber: '•••• 5678',
        swiftBic: null,
      });
      expect(body.closedCase).toEqual({ reason: status, access: null });
      const restricted = Object.fromEntries(
        body.documents.map((d: any) => [d.documentRole, d.restricted])
      );
      expect(restricted).toEqual({ passport: true, abmeldung: false });
    }
  );

  it('is unchanged for a manager, and an active case for both', async () => {
    const closed = await makeClaim('completed');
    const active = await makeClaim('processing');
    for (const [who, id] of [
      ['manager', closed],
      ['manager', active],
      ['case_manager', active],
    ] as const) {
      const body = await json(await call(who, 'GET', `/claims/${id}`));
      expect(body.claim).toMatchObject({
        iban: IBAN,
        accountNumber: ACCOUNT_NO,
      });
    }
  });

  it('refuses passport copies by request and by a link copied before', async () => {
    const id = await makeClaim('processing');
    const passport = await addDoc(id, 'passport');
    const abmeldung = await addDoc(id, 'abmeldung');
    const before = await docLink('case_manager', id, passport);
    expect(before.status).toBe(200);
    expect((await open(before.body.downloadUrl)).status).toBe(200);

    await setStatus(id, 'completed');
    expect((await open(before.body.downloadUrl)).status).toBe(403);
    expect(await docLink('case_manager', id, passport)).toMatchObject({
      status: 403,
      body: { code: 'closed_case_restricted' },
    });
    // Evidence without account data stays open.
    const allowed = await docLink('case_manager', id, abmeldung);
    expect((await open(allowed.body.downloadUrl)).status).toBe(200);
    // The manager is not restricted.
    const own = await docLink('manager', id, passport);
    expect((await open(own.body.downloadUrl)).status).toBe(200);
  });

  it('refuses the application documents', async () => {
    const id = await makeClaim('completed', { pdfS3Key: `test/${tag}/p.pdf` });
    for (const path of [
      `/claims/${id}/package`,
      `/review/claims/${id}/preview-pack`,
    ]) {
      const res = await call('case_manager', 'GET', path);
      expect(res.status, path).toBe(403);
      expect((await json(res)).code).toBe('closed_case_restricted');
    }
    const own = await call('manager', 'GET', `/claims/${id}/package`);
    expect(own.status).toBe(200);
  });

  it('refuses changes, but takes notes and contacts', async () => {
    const id = await makeClaim('completed');
    const release = await addRelease(id);
    for (const [method, path] of [
      ['PUT', `/claims/${id}/client-details`],
      ['PUT', `/claims/${id}/status`],
      ['POST', `/claims/${id}/documents`],
      ['POST', `/payout/releases/${release}/clear-review`],
      ['PUT', `/payouts/releases/${release}/priority`],
    ]) {
      const res = await call('case_manager', method, path, {});
      expect(res.status, path).toBe(403);
      expect((await json(res)).code, path).toBe('closed_case_restricted');
    }
    // Restored access would not help here, so that is not suggested.
    for (const path of ['closed-access', 'withdrawal/not-effective']) {
      const res = await call('case_manager', 'POST', `/claims/${id}/${path}`, {
        reason: 'x',
      });
      expect(res.status, path).toBe(403);
      expect((await json(res)).code, path).toBe('role_forbidden');
    }
    const note = await call('case_manager', 'POST', `/claims/${id}/notes`, {
      note: 'Privacy enquiry answered',
    });
    expect(note.status).toBe(200);
    // Reaches the route: its own validation answers.
    const contact = await call(
      'case_manager',
      'POST',
      `/client-updates/claims/${id}/contacts`,
      {}
    );
    expect(contact.status).toBe(400);
  });

  it('masks the payout records', async () => {
    const id = await makeClaim('completed');
    await addRelease(id);
    for (const path of [
      `/payout/claims/${id}`,
      `/payout/claims/${id}/escrow`,
    ]) {
      const res = await call('case_manager', 'GET', path);
      expect(res.status, path).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(ACCOUNT_NO);
      expect(text).not.toContain('TEST0001234');
      expect(text).not.toContain('+81000000');
    }
    const full = await call('manager', 'GET', `/payout/claims/${id}`);
    expect(await full.text()).toContain(ACCOUNT_NO);
  });

  it('masks account numbers in free text, in lists only for closed ones', async () => {
    const closed = await makeClaim('completed');
    const active = await makeClaim('processing');
    const text = `New account ${ACCOUNT_NO}, or DE89 3704 0044 0532 0130 00 please`;
    await db.insert(payoutCustomerInputs).values(
      [closed, active].map((claimId) => ({
        claimId,
        description: text,
        submittedAt: new Date(),
      }))
    );
    const res = await call('case_manager', 'GET', '/payout/customer-inputs');
    const { items } = await json(res);
    const of = (id: string) =>
      items.find((i: any) => i.claimId === id)?.description;
    expect(of(active)).toBe(text);
    expect(of(closed)).toBe('New account •••• 5678, or •••• 3000 please');
  });

  it('masks the transfer export, the row stays', async () => {
    const id = await makeClaim('completed');
    const release = await addRelease(id);
    await db.insert(payoutLines).values({
      claimId: id,
      payoutReleaseId: release,
      lawFirmId: firmId,
      kind: 'client',
      recipient: 'ATLAES',
      amount: '3601.00',
      account: 'provider account',
      transferMethod: 'SEPA',
      reference: `T-${tag}`,
    });
    const row = async (who: Who) =>
      (await (await call(who, 'GET', '/payouts/transfermate.csv')).text())
        .split('\r\n')
        .find((l) => l.includes('3601.00') && l.includes('5678'));
    const masked = await row('case_manager');
    expect(masked).toContain('•••• 5678');
    expect(masked).not.toContain(ACCOUNT_NO);
    expect(masked).not.toContain('TEST0001234');
    expect(await row('manager')).toContain(ACCOUNT_NO);
  });

  it('counts a withdrawal as closed until it is recorded as not effective', async () => {
    const id = await makeClaim('processing');
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'test',
    });
    const iban = async () =>
      (await json(await call('case_manager', 'GET', `/claims/${id}`))).claim
        .iban;
    expect(await iban()).toBe('•••• 3000');
    await call('manager', 'POST', `/claims/${id}/closed-access`, {
      reason: 'Check',
    });
    await ContractWithdrawalService.markNotEffective(
      id,
      { id: ids.manager },
      'Too late'
    );
    expect(await iban()).toBe(IBAN);
    // The access given before does not outlive it.
    await setStatus(id, 'completed');
    expect(await iban()).toBe('•••• 3000');
  });

  it('leaves the other products as they are', async () => {
    const id = await makeClaim('completed', { caseType: 'vbl_refund' });
    const body = await json(await call('case_manager', 'GET', `/claims/${id}`));
    expect(body.claim.iban).toBe(IBAN);
    expect(body.closedCase).toBeNull();
  });

  it('is never open to the caller', async () => {
    const id = await makeClaim('completed');
    vi.spyOn(FollowUpsService, 'onOfficeList').mockResolvedValue(true);
    const path = `/client-updates/claims/${id}/contacts`;
    expect((await call('caller', 'GET', path)).status).toBe(403);
    await setStatus(id, 'processing');
    expect((await call('caller', 'GET', path)).status).toBe(200);
  });
});

describe('giving the access back', () => {
  it('opens one case only, does not reopen it, and can be ended', async () => {
    const id = await makeClaim('completed');
    const other = await makeClaim('completed');
    const passport = await addDoc(id, 'passport');
    const otherPassport = await addDoc(other, 'passport');
    const access = `/claims/${id}/closed-access`;

    const empty = await call('manager', 'POST', access, { reason: '  ' });
    expect(empty.status).toBe(400);
    const given = await call('manager', 'POST', access, {
      reason: 'Late payment problem',
    });
    expect(given.status).toBe(200);
    expect((await json(given)).closedCase.access).toMatchObject({
      by: `${tag}-manager@example.com`,
      reason: 'Late payment problem',
    });
    const twice = await call('manager', 'POST', access, { reason: 'Again' });
    expect(twice.status).toBe(409);

    const body = await json(await call('case_manager', 'GET', `/claims/${id}`));
    expect(body.claim).toMatchObject({ iban: IBAN, status: 'completed' });
    const link = await docLink('case_manager', id, passport);
    expect((await open(link.body.downloadUrl)).status).toBe(200);
    expect((await docLink('case_manager', other, otherPassport)).status).toBe(
      403
    );
    // No extra capability: what only managers may do stays with them.
    const release = await addRelease(id);
    const cancel = await call(
      'case_manager',
      'POST',
      `/payout/releases/${release}/cancel`,
      { reason: 'x' }
    );
    expect(await json(cancel)).toMatchObject({ code: 'role_forbidden' });
    expect((await call('case_manager', 'DELETE', access)).status).toBe(403);

    expect((await call('manager', 'DELETE', access)).status).toBe(200);
    expect((await open(link.body.downloadUrl)).status).toBe(403);
    expect((await docLink('case_manager', id, passport)).status).toBe(403);

    const log = await db
      .select({ action: auditLogs.action, details: auditLogs.details })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, id),
          eq(auditLogs.userId, ids.manager),
          inArray(auditLogs.action, [
            'closed_case_access_restored',
            'closed_case_access_ended',
          ])
        )
      );
    expect(log).toHaveLength(2);
    expect(log).toContainEqual({
      action: 'closed_case_access_restored',
      details: { reason: 'Late payment problem' },
    });
    const rows = await db
      .select()
      .from(closedCaseAccess)
      .where(eq(closedCaseAccess.claimId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0].endedBy).toBe(ids.manager);
  });

  it('is refused for a case that is not closed', async () => {
    const id = await makeClaim('processing');
    const res = await call('manager', 'POST', `/claims/${id}/closed-access`, {
      reason: 'x',
    });
    expect(res.status).toBe(409);
  });
});
