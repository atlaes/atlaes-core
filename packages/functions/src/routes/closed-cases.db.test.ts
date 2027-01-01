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
import { randomUUID } from 'crypto';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { addDaysIso } from '../services/payout-flow/deadlines';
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
  claimWorkflowStates,
  contractWithdrawals,
} from '../drizzle/schema/claims';
import { closedCaseAccess } from '../drizzle/schema/closed-case-access';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { payoutLines } from '../drizzle/schema/payout-queue';
import { payoutCustomerInputs, payoutReleases } from '../drizzle/schema/payout';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { FollowUpsService } from '../services/follow-ups';
import { ClaimsApplicationService } from '../services/claims-application';
import { ClosedCasesService, redactClaims } from '../services/closed-cases';
import { LawFirmService } from '../services/law-firm';
import { LawFirmLettersService } from '../services/law-firm-letters';
import { StatementImportService } from '../services/statement-import';
import admin from './admin';
import claimReviewAdmin from './claim-review-admin';
import clientUpdatesAdmin from './client-updates-admin';
import files from './files';
import { adminLetters } from './law-firm-letters';
import { adminPayouts } from './law-firm-payouts';
import payoutAdmin from './payout-admin';
import staffTasksAdmin from './staff-tasks-admin';

const tag = `cc${Math.random().toString(36).slice(2, 8)}`;
const IBAN = 'DE89370400440532013000';
const ACCOUNT_NO = '0912345678';
const OFFICE_ACTION = {
  type: 'status_enquiry',
  label: 'Call the office',
  dueDate: '2027-01-15',
  owner: 'Caller',
};
const app = new Hono();
app.route('/api/admin', admin);
app.route('/api/admin/payouts', adminPayouts);
app.route('/api/admin/client-updates', clientUpdatesAdmin);
app.route('/api/admin/payout', payoutAdmin);
app.route('/api/admin/review', claimReviewAdmin);
app.route('/api/admin/letters', adminLetters);
app.route('/api/admin/staff-tasks', staffTasksAdmin);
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
  vi.spyOn(s3, 'openFile').mockImplementation(async () => ({
    stream: new Blob(['%PDF']).stream() as ReadableStream,
    size: 4,
    contentType: 'application/pdf',
  }));
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  if (claims.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claims));
    await db.delete(lawFirmLetters).where(eq(lawFirmLetters.lawFirmId, firmId));
    await db.delete(staffTasks).where(inArray(staffTasks.claimId, claims));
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

  it('masks account numbers for a manager and on an active case too', async () => {
    const closed = await makeClaim('completed');
    const active = await makeClaim('processing');
    for (const [who, id] of [
      ['manager', closed],
      ['manager', active],
      ['case_manager', active],
    ] as const) {
      const body = await json(await call(who, 'GET', `/claims/${id}`));
      // In full only through the logged "Show bank details".
      expect(body.claim).toMatchObject({
        iban: '•••• 3000',
        accountNumber: '•••• 5678',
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

  it('takes staff tasks as follow-up work, in any spelling of the id', async () => {
    const id = await makeClaim('completed');
    const made = await call('case_manager', 'POST', '/staff-tasks', {
      claimId: id.toUpperCase(),
      type: 'customer_update',
      title: 'Answer the privacy enquiry',
      dueDate: '2027-02-01',
    });
    expect(made.status).toBe(201);
    const task = (await json(made)).task.id as string;
    // The task names the claim: the guard finds it, and still lets it be
    // worked, for the owner and under a capital-letter id alike.
    for (const taskId of [task, task.toUpperCase()]) {
      const moved = await call(
        'case_manager',
        'POST',
        `/staff-tasks/${taskId}/due-date`,
        { dueDate: '2027-02-02', reason: 'Client asked for a later call' }
      );
      expect(moved.status, taskId).toBe(200);
    }
    const done = await call(
      'case_manager',
      'POST',
      `/staff-tasks/${task}/close`,
      {
        note: 'Answered by e-mail',
      }
    );
    expect(done.status).toBe(200);
    // The claim itself stays closed to changes.
    const change = await call(
      'case_manager',
      'PUT',
      `/claims/${id}/status`,
      {}
    );
    expect(change.status).toBe(403);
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
    // Masked for a manager too: the full account comes only through "Show bank
    // details", which is logged (payout-release-detail.db.test.ts).
    const general = await call('manager', 'GET', `/payout/claims/${id}`);
    expect(general.status).toBe(200);
    expect(await general.text()).not.toContain(ACCOUNT_NO);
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
    // Masked rows are not logged as looked at; the manager's download is.
    const logged = () =>
      db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.resourceId, id),
            eq(auditLogs.action, 'payout_provider_list_downloaded')
          )
        );
    expect(await logged()).toHaveLength(0);
    expect(await row('manager')).toContain(ACCOUNT_NO);
    expect(await logged()).toMatchObject([{ userId: ids.manager }]);
    const denied = await call('caller', 'GET', '/payouts/transfermate.csv');
    expect(denied.status).toBe(403);
    expect(await logged()).toHaveLength(1);
  });

  it('the transfer export is named after the day in Berlin', async () => {
    const day = new Date().toISOString().slice(0, 10);
    vi.useFakeTimers({ now: new Date(`${day}T23:30:00Z`), toFake: ['Date'] });
    try {
      const { accessToken } = AuthService.generateTokens({
        userId: ids.manager,
        email: `closed-manager-${tag}@example.com`,
        emailVerified: true,
        role: 'admin',
      });
      const res = await app.request('/api/admin/payouts/transfermate.csv', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Disposition')).toContain(
        `TransferMate_transfers_${addDaysIso(day, 1)}.csv`
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a withdrawal as closed until it is recorded as not effective', async () => {
    const id = await makeClaim('processing');
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'test',
    });
    const closedCase = async () =>
      (await json(await call('case_manager', 'GET', `/claims/${id}`)))
        .closedCase;
    expect(await closedCase()).toMatchObject({ access: null });
    await call('manager', 'POST', `/claims/${id}/closed-access`, {
      reason: 'Check',
    });
    await ContractWithdrawalService.markNotEffective(
      id,
      { id: ids.manager },
      'Too late'
    );
    expect(await closedCase()).toBeNull();
    // The access given before does not outlive it.
    await setStatus(id, 'completed');
    expect(await closedCase()).toMatchObject({ access: null });
  });

  it('leaves the other products as they are', async () => {
    const id = await makeClaim('completed', { caseType: 'vbl_refund' });
    const body = await json(await call('case_manager', 'GET', `/claims/${id}`));
    expect(body.claim.iban).toBe(IBAN);
    expect(body.closedCase).toBeNull();
  });

  it('knows the claim however its id is written', async () => {
    const id = await makeClaim('completed', { pdfS3Key: `test/${tag}/p.pdf` });
    const passport = await addDoc(id, 'passport');
    vi.spyOn(FollowUpsService, 'onOfficeList').mockResolvedValue(true);
    const encoded = `%${id.charCodeAt(0).toString(16)}${id.slice(1)}`;
    for (const other of [id.toUpperCase(), encoded]) {
      const read = await call('case_manager', 'GET', `/claims/${other}`);
      expect(read.status, other).toBe(200);
      const text = await read.text();
      expect(text).not.toContain(IBAN);
      expect(text).not.toContain('TESTDEFF');
      const refused = [
        await call('case_manager', 'PUT', `/claims/${other}/client-details`, {
          firstName: 'Changed',
        }),
        await call(
          'case_manager',
          'GET',
          `/claims/${other}/documents/${passport}/download`
        ),
        await call('case_manager', 'GET', `/claims/${other}/package`),
        await call('caller', 'GET', `/client-updates/claims/${other}`),
      ];
      expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403]);
    }
    const [row] = await db
      .select({ firstName: claimsTable.firstName })
      .from(claimsTable)
      .where(eq(claimsTable.id, id));
    expect(row.firstName).toBe('Mei');
    // For a manager as well: the same claim, with its state.
    const own = await call('manager', 'GET', `/claims/${id.toUpperCase()}`);
    expect((await json(own)).closedCase).toMatchObject({ reason: 'completed' });
  });

  it('refuses to book a credit on it', async () => {
    const closed = await makeClaim('completed');
    const active = await makeClaim('processing');
    const assign = vi
      .spyOn(StatementImportService, 'assign')
      .mockResolvedValue(undefined as never);
    vi.spyOn(StatementImportService, 'wasBookedBefore').mockResolvedValue(
      false
    );
    const path = `/payouts/reconciliation/${closed}/assign`;
    for (const claimId of [closed, closed.toUpperCase()]) {
      const res = await call('case_manager', 'POST', path, { claimId });
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe('closed_case_restricted');
    }
    // The routes read JSON under any content type, in any chunks.
    const send = (type: string, claimId: string) => {
      const bytes = new TextEncoder().encode(
        `\uFEFF${JSON.stringify({ claimId })}`
      );
      return app.request(`/api/admin${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokens.case_manager}`,
          'Content-Type': type,
        },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, 1));
            controller.enqueue(bytes.slice(1));
            controller.close();
          },
        }),
        duplex: 'half',
      } as RequestInit);
    };
    for (const type of [
      'text/plain',
      'application/octet-stream',
      'application/x-www-form-urlencoded',
      'text/plain; x=multipart/form-data',
    ])
      expect((await send(type, closed)).status, type).toBe(403);
    // An upload has no JSON for any route.
    const upload = await send('multipart/form-data; boundary=x', closed);
    expect(upload.status).toBeGreaterThanOrEqual(400);
    expect(assign).not.toHaveBeenCalled();
    expect((await send('text/plain', active)).status).toBe(200);
    assign.mockClear();
    // The route still gets its body after the guard has read it.
    const ok = await call('case_manager', 'POST', path, { claimId: active });
    expect(ok.status).toBe(200);
    expect(assign.mock.calls[0][0]).toMatchObject({ claimId: active });
    const own = await call('manager', 'POST', path, { claimId: closed });
    expect(own.status).toBe(200);
  });

  it('takes an upload on an open claim, whatever its boundary', async () => {
    const open = await makeClaim('processing');
    const closed = await makeClaim('completed');
    const bytes: number[][] = [];
    vi.spyOn(
      ClaimsApplicationService,
      'attachExtraDocument'
    ).mockImplementation(async (_claim, _user, file) => {
      bytes.push([...new Uint8Array(await (file as File).arrayBuffer())]);
      return { id: 'doc' } as never;
    });
    const upload = (who: Who, id: string, boundary: string) =>
      app.request(`/api/admin/claims/${id}/documents`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokens[who]}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body: Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n`
          ),
          Buffer.from([0x25, 0xff, 0x00, 0xfe]),
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });
    for (const who of ['case_manager', 'manager'] as const)
      for (const boundary of ['x1', 'aJsOnb'])
        expect((await upload(who, open, boundary)).status).toBe(201);
    expect(bytes).toEqual(Array(4).fill([0x25, 0xff, 0x00, 0xfe]));
    expect((await upload('case_manager', closed, 'aJsOnb')).status).toBe(403);
    expect(bytes).toHaveLength(4);
  });

  it('files letters, but records no decision from one', async () => {
    const id = await makeClaim('completed');
    const [letter] = await db
      .insert(lawFirmLetters)
      .values({
        lawFirmId: firmId,
        fileName: 'letter.pdf',
        fileType: 'application/pdf',
        fileSize: 4,
        fileSha256: tag.padEnd(64, '0'),
        s3Key: `test/${tag}/letter.pdf`,
        status: 'matched',
        ocrStatus: 'done',
        matchReason: 'manual' as never,
        claimId: id,
        nextStepStatus: 'pending',
      })
      .returning();
    const complete = vi
      .spyOn(LawFirmLettersService, 'complete')
      .mockResolvedValue({ result: {} } as never);
    const path = `/letters/${letter.id}/complete`;
    const refused = await call('case_manager', 'POST', path, {
      action: 'record_decision',
      confirmRefundDecision: true,
    });
    expect(refused.status).toBe(403);
    expect((await json(refused)).code).toBe('closed_case_restricted');
    expect(complete).not.toHaveBeenCalled();
    const handled = await call('case_manager', 'POST', path, {
      action: 'mark_handled',
      note: 'Read',
    });
    expect(handled.status).toBe(200);
    const assign = vi
      .spyOn(LawFirmLettersService, 'assign')
      .mockResolvedValue({ id: letter.id } as never);
    const filed = await call(
      'case_manager',
      'POST',
      `/letters/${letter.id}/assign`,
      { claimId: id }
    );
    expect(filed.status).toBe(200);
    expect(assign).toHaveBeenCalled();
  });

  it('hides tax ID and bank codes, in texts too', async () => {
    const id = await makeClaim('completed', {
      taxId: '12 345 678 901',
      bankRoutingCode: 'TEST0009876',
    });
    await db.insert(claimWorkflowStates).values({
      claimId: id,
      state: 'completed',
      triggeredBy: 'admin',
      metadata: {
        note: 'BIC TESTDEFFXXX (TESTDEFF), code test0009876, Steuer-ID 12345678901. Ref GP26 GB82 WEST 1234 5698 7654 32 paid',
      },
    });
    const res = await call('case_manager', 'GET', `/claims/${id}`);
    const body = await json(res);
    expect(body.claim.taxId).toBeNull();
    expect(body.workflow[0].metadata.note).toBe(
      'BIC •••• (••••), code ••••, Steuer-ID ••••. Ref GP26 •••• 5432 paid'
    );
  });

  it('is closed as long as the firm portal says so', async () => {
    // The withdrawal is not effective, but its hold is still there.
    const id = await makeClaim('processing', {
      submissionHold: 'withdrawal_received',
    });
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'test',
      notEffectiveAt: new Date(),
    });
    const closedCase = async () =>
      (await json(await call('case_manager', 'GET', `/claims/${id}`)))
        .closedCase;
    expect(await closedCase()).toMatchObject({ reason: 'withdrawn' });
    await db
      .update(claimsTable)
      .set({ submissionHold: null })
      .where(eq(claimsTable.id, id));
    expect(await closedCase()).toBeNull();
  });

  it('a failure to end the restored access does not hold up the release', async () => {
    const id = await makeClaim('processing');
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'test',
    });
    vi.spyOn(ClosedCasesService, 'endIfActive').mockRejectedValue(
      new Error('connection lost')
    );
    const release = vi.spyOn(LawFirmService, 'releaseAfterHoldCleared');
    await ContractWithdrawalService.markNotEffective(
      id,
      { id: ids.manager },
      'Too late'
    );
    expect(release).toHaveBeenCalledWith(id, ids.manager);
  });

  it('is not on the call list of the caller', async () => {
    const open = await makeClaim('processing');
    const done = await makeClaim('completed');
    const withdrawn = await makeClaim('processing');
    const all = [open, done, withdrawn];
    for (const id of all) {
      const res = await call(
        'manager',
        'PUT',
        `/client-updates/claims/${id}/office-action`,
        OFFICE_ACTION
      );
      expect(res.status).toBe(200);
    }
    await db.insert(contractWithdrawals).values({
      claimId: withdrawn,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'test',
    });
    const listed = async (who: Who) => {
      const res = await call(who, 'GET', '/follow-ups?list=office&range=all');
      const { items } = await json(res);
      return all.filter((id) => items.some((i: any) => i.claimId === id));
    };
    expect(await listed('manager')).toContain(done);
    expect(await listed('caller')).toEqual([open]);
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

it('leaves ids as they are: some look like an IBAN', async () => {
  const id = await makeClaim('completed');
  // The first one was masked before.
  const sample = [
    '08fe0afc-acd6-4fbe-be00-f22d63344a41',
    ...Array.from({ length: 100_000 }, () => randomUUID()),
  ];
  const out = (await redactClaims({ ids: sample }, [id])) as { ids: string[] };
  expect(out.ids.filter((v, i) => v !== sample[i])).toEqual([]);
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
    expect(body.claim).toMatchObject({
      iban: '•••• 3000',
      status: 'completed',
    });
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
