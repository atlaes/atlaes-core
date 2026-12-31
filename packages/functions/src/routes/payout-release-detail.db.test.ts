/**
 * Payout detail, "Show bank details" and the Payouts list (launch handover
 * ch. 08) against PostgreSQL: two releases and a changed profile never mix,
 * bank data is masked until somebody who may look asks, and every look is
 * logged. Sample IBANs only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { auditLogs, users } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases, type PayoutAccount } from '../drizzle/schema/payout';
import { payoutInstructions } from '../drizzle/schema/payout-holds';
import { payoutLines } from '../drizzle/schema/payout-queue';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { PayoutOverviewService } from '../services/payout-flow/overview';
import * as s3 from '../utils/s3';
import { claimDocuments } from '../drizzle/schema/claims';
import { claimDocumentVersions } from '../drizzle/schema/client-requests';
import { documents } from '../drizzle/schema/shared';
import admin from './admin';
import payoutAdmin from './payout-admin';

const FIRST = 'DE89370400440532013000';
const SECOND = 'DE02120300000000202051';
const PROFILE = 'DE02100100100006820101';
const tag = `pd${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/admin', admin);
app.route('/api/admin/payout', payoutAdmin);

type Who = 'manager' | 'case_manager' | 'caller' | 'client';
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
let claimId = '';
let otherClaim = '';
let first = '';
let second = '';

const call = (who: Who, method: string, path: string, body?: unknown) =>
  request(who, method, `/payout${path}`, body);
const request = (who: Who, method: string, path: string, body?: unknown) =>
  app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async (res: Response) => (await res.json()) as any;
const account = (iban: string): PayoutAccount => ({
  accountHolder: 'Robin Example',
  bank: 'Test Bank',
  country: 'DE',
  currency: 'EUR',
  iban,
  bic: 'TESTDEFFXXX',
});
const claim = async (status = 'submitted') => {
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      status,
      caseType: 'drv_refund',
      firstName: 'Robin',
      lastName: 'Example',
      currentCountry: 'Germany',
      iban: PROFILE,
    })
    .returning();
  return c.id;
};
const release = async (
  id: string,
  over: Partial<typeof payoutReleases.$inferInsert>
) => {
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: id,
      amountReceivedEur: '30000.00',
      valueDate: '2027-01-04',
      feeEur: '2500.00',
      feeCapped: true,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '2321.50',
      clientAmountEur: '27500.00',
      status: 'signed',
      signedAt: new Date('2027-01-05T09:00:00Z'),
      matchedAt: new Date('2027-01-04T09:00:00Z'),
      route: 'A',
      account: account(FIRST),
      ...over,
    })
    .returning();
  return r.id;
};
const looks = () =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, claimId),
        eq(auditLogs.action, 'payout_bank_details_shown')
      )
    );
const reveal = (who: Who, releaseId: string, version = 1, id = claimId) =>
  call(who, 'POST', `/claims/${id}/releases/${releaseId}/bank-details`, {
    version,
  });

beforeAll(async () => {
  for (const who of ['manager', 'case_manager', 'caller', 'client'] as const) {
    const role = who === 'client' ? 'user' : 'admin';
    const [u] = await db
      .insert(users)
      .values({ email: `${tag}-${who}@example.com`, emailVerified: true, role })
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
  claimId = await claim();
  otherClaim = await claim();
  first = await release(claimId, {});
  second = await release(claimId, {
    previousReleaseId: first,
    amountReceivedEur: '1000.00',
    clientAmountEur: '1000.00',
    feeEur: '0.00',
    lawFirmFeeEur: '0.00',
    atlaesShareEur: '0.00',
    route: 'C',
    account: account(SECOND),
  });
  await db.insert(payoutLines).values(
    [1, 2].map((part) => ({
      claimId,
      payoutReleaseId: first,
      kind: 'client' as const,
      route: 'A',
      recipient: 'Robin Example',
      amount: '13750.00',
      account: FIRST,
      transferMethod: 'SEPA',
      reference: 'Beitragserstattung',
      part,
      parts: 2,
      status: part === 1 ? 'paid' : 'open',
      paidOn: part === 1 ? '2027-01-06' : null,
    }))
  );
});
afterAll(async () => {
  vi.restoreAllMocks();
  const both = [claimId, otherClaim];
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, both));
  await db.delete(claimsTable).where(inArray(claimsTable.id, both));
});

describe('payout detail', () => {
  it('shows one release with its own figures, bank data masked', async () => {
    const res = await call(
      'case_manager',
      'GET',
      `/claims/${claimId}/releases/${first}`
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const iban of [FIRST, SECOND, PROFILE])
      expect(text).not.toContain(iban);
    const { detail } = JSON.parse(text);
    expect(detail).toMatchObject({
      releaseId: first,
      state: {
        status: 'part_sent',
        outstandingEur: 13750,
        methodName: 'SEPA in EUR',
      },
      instruction: {
        version: 1,
        method: 'SEPA in EUR',
        beneficiary: {
          holder: 'Robin Example',
          bank: 'Test Bank',
          country: 'Germany',
          currency: 'EUR',
          accountEnding: '•••• 3000',
        },
      },
      figures: { grossEur: 30000, netEur: 27500 },
    });
    expect(detail.transfers.map((t: any) => t.paidOn)).toEqual([
      '2027-01-06',
      null,
    ]);
    const other = await json(
      await call('case_manager', 'GET', `/claims/${claimId}/releases/${second}`)
    );
    expect(other.detail).toMatchObject({
      instruction: {
        method: 'SWIFT in EUR',
        beneficiary: { accountEnding: '•••• 2051' },
      },
      figures: { grossEur: 1000, netEur: 1000 },
      transfers: [],
    });
    // Looking at the masked page is not logged as a look at bank details.
    expect(await looks()).toHaveLength(0);
  });

  it('the older payout answer has no full account number either', async () => {
    const res = await call('manager', 'GET', `/claims/${claimId}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const iban of [FIRST, SECOND, PROFILE, 'TESTDEFFXXX'])
      expect(text).not.toContain(iban);
    expect(text).toContain('•••• 3000');
  });

  it('is not found through another claim', async () => {
    const path = `/claims/${otherClaim}/releases/${first}`;
    expect((await call('manager', 'GET', path)).status).toBe(404);
    expect((await reveal('manager', first, 1, otherClaim)).status).toBe(404);
  });
});

describe('full bank data outside "Show bank details"', () => {
  const opened = () =>
    db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, claimId),
          eq(auditLogs.action, 'payout_instruction_opened')
        )
      );

  it('the claim answer keeps the ending only; other services are unchanged', async () => {
    await db
      .update(claimsTable)
      .set({ swiftBic: 'TESTDEFFXXX', accountNumber: '000123456789' })
      .where(eq(claimsTable.id, claimId));
    for (const who of ['manager', 'case_manager'] as const) {
      const res = await request(who, 'GET', `/claims/${claimId}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      for (const x of [PROFILE, 'TESTDEFFXXX', '000123456789'])
        expect(text).not.toContain(x);
      expect(JSON.parse(text).claim).toMatchObject({
        iban: '•••• 0101',
        accountNumber: '•••• 6789',
        swiftBic: '••••',
      });
    }
    await db
      .update(claimsTable)
      .set({ caseType: 'bav_cashout' })
      .where(eq(claimsTable.id, otherClaim));
    const bav = await json(
      await request('manager', 'GET', `/claims/${otherClaim}`)
    );
    expect(bav.claim.iban).toBe(PROFILE);
    await db
      .update(claimsTable)
      .set({ caseType: 'drv_refund' })
      .where(eq(claimsTable.id, otherClaim));
  });

  it('the signed PDF needs the right and is logged, on both ways', async () => {
    vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://files.test/ze');
    const key = `claims/${claimId}/ze.pdf`;
    await db
      .update(payoutReleases)
      .set({ zeS3Key: key })
      .where(eq(payoutReleases.id, first));
    const page = await (
      await call('manager', 'GET', `/claims/${claimId}/releases/${first}`)
    ).text();
    expect(page).not.toContain('files.test');
    expect(JSON.parse(page).detail.instruction.hasDocument).toBe(true);

    const open = (who: Who) =>
      call(who, 'POST', `/claims/${claimId}/releases/${first}/instruction`, {
        version: 1,
      });
    expect((await open('caller')).status).toBe(403);
    expect(await opened()).toHaveLength(0);
    const res = await open('case_manager');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await json(res)).url).toBe('https://files.test/ze');
    expect(await opened()).toHaveLength(1);

    const [doc] = await db
      .insert(documents)
      .values({
        userId: ids.client,
        fileName: 'ze.pdf',
        fileType: 'application/pdf',
        fileSize: 1,
        s3Key: key,
        s3Bucket: 'test',
        category: 'other',
      } as typeof documents.$inferInsert)
      .returning();
    await db.insert(claimDocuments).values({
      claimId,
      documentId: doc.id,
      documentRole: 'zahlungserklaerung_superseded',
    } as typeof claimDocuments.$inferInsert);
    const path = `/claims/${claimId}/documents/${doc.id}/download`;
    expect((await request('caller', 'GET', path)).status).toBe(403);
    expect(await opened()).toHaveLength(1);
    expect((await request('manager', 'GET', path)).status).toBe(200);
    expect(await opened()).toHaveLength(2);

    // The same as an earlier version; another earlier document just opens.
    await db
      .delete(claimDocuments)
      .where(eq(claimDocuments.documentId, doc.id));
    const [version] = await db
      .insert(claimDocumentVersions)
      .values({
        claimId,
        documentId: doc.id,
        documentRole: 'zahlungserklaerung_superseded',
      })
      .returning();
    expect((await request('caller', 'GET', path)).status).toBe(403);
    expect((await request('manager', 'GET', path)).status).toBe(200);
    expect(await opened()).toHaveLength(3);
    await db
      .update(claimDocumentVersions)
      .set({ documentRole: 'passport' })
      .where(eq(claimDocumentVersions.id, version.id));
    expect((await request('manager', 'GET', path)).status).toBe(200);
    expect(await opened()).toHaveLength(3);
  });
});

describe('Show bank details', () => {
  it('gives the signed account of that release and logs the look', async () => {
    const res = await reveal('case_manager', second);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { details } = await json(res);
    expect(details.method).toBe('SWIFT in EUR');
    expect(details.rows).toContainEqual({ label: 'IBAN', value: SECOND });
    expect(JSON.stringify(details)).not.toContain(PROFILE);
    const log = await looks();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      userId: ids.case_manager,
      details: { releaseId: second, instructionVersion: 1 },
    });
    expect(JSON.stringify(log)).not.toContain(SECOND);
  });

  it('refuses callers, clients, unknown versions and unsigned drafts', async () => {
    const before = (await looks()).length;
    expect((await reveal('caller', first)).status).toBe(403);
    expect((await reveal('client', first)).status).toBe(403);
    expect((await reveal('manager', first, 2)).status).toBe(404);
    const draft = await release(otherClaim, { status: 'open', signedAt: null });
    expect((await reveal('manager', draft, 1, otherClaim)).status).toBe(404);
    expect(await looks()).toHaveLength(before);
  });

  it('a replaced instruction keeps its own account', async () => {
    await db.insert(payoutInstructions).values({
      claimId,
      releaseId: first,
      version: 1,
      route: 'A',
      account: account(FIRST),
      signedAt: new Date(),
    });
    await db
      .update(payoutReleases)
      .set({ instructionVersion: 2, account: account(PROFILE) })
      .where(eq(payoutReleases.id, first));
    const ibanOf = async (version: number) =>
      (await json(await reveal('manager', first, version))).details.rows.find(
        (r: { label: string }) => r.label === 'IBAN'
      ).value;
    expect(await ibanOf(1)).toBe(FIRST);
    expect(await ibanOf(2)).toBe(PROFILE);
  });

  it('closed case: a manager only', async () => {
    await db
      .update(claimsTable)
      .set({ status: 'withdrawn' })
      .where(eq(claimsTable.id, claimId));
    expect((await reveal('case_manager', second)).status).toBe(403);
    expect((await reveal('manager', second)).status).toBe(200);
    await db
      .update(claimsTable)
      .set({ status: 'submitted' })
      .where(eq(claimsTable.id, claimId));
  });
});

describe('Payouts list', () => {
  const rowOf = async (id: string) =>
    (await PayoutOverviewService.list('2027-01-07')).rows.find(
      (r) => r.releaseId === id
    );

  it('keeps the progress during a hold and says why', async () => {
    await db
      .update(claimsTable)
      .set({ payoutHoldAt: new Date(), payoutHoldReason: 'Identity check' })
      .where(eq(claimsTable.id, claimId));
    expect(await rowOf(first)).toMatchObject({
      status: 'on_hold',
      statusLabel: 'On hold',
      progress: 'First transfer sent',
      outstandingEur: 13750,
      reason: 'Identity check',
    });
    await db
      .update(claimsTable)
      .set({ payoutHoldAt: null, payoutHoldReason: null })
      .where(eq(claimsTable.id, claimId));
  });

  it('a reopened payout stays listed without its draft account', async () => {
    await db
      .update(payoutReleases)
      .set({ status: 'open', signedAt: null, instructionVersion: 2 })
      .where(eq(payoutReleases.id, second));
    expect(await rowOf(second)).toMatchObject({
      status: 'unsigned',
      method: null,
      destination: '—',
    });
  });

  it('completed without an answer: under History', async () => {
    await db
      .update(payoutReleases)
      .set({ completedAt: new Date(), completionReason: 'no_issue_reported' })
      .where(eq(payoutReleases.id, first));
    expect(await rowOf(first)).toMatchObject({
      status: 'completed',
      statusLabel: 'No issue reported',
      nextAction: 'Done',
      receivedOn: null,
    });
  });
});

describe('a returned payment (ch. 09)', () => {
  const at = (releaseId: string, step = '') =>
    `/claims/${claimId}/releases/${releaseId}/returned${step}`;
  const returned = async () =>
    (
      await json(
        await call(
          'case_manager',
          'GET',
          `/claims/${claimId}/releases/${first}`
        )
      )
    ).detail.returned;

  it('who opens payouts records and checks it; only a manager decides', async () => {
    const reason = { reason: 'Returned by the bank of the client' };
    for (const who of ['caller', 'client'] as const) {
      expect((await call(who, 'POST', at(first), reason)).status).toBe(403);
      const list = await call(
        who,
        'GET',
        `/claims/${claimId}/returned-payments`
      );
      expect(list.status).toBe(403);
    }
    const res = await call('case_manager', 'POST', at(first), reason);
    expect(res.status).toBe(200);
    const check = {
      location: 'law_firm',
      returnedAmount: 13700,
      returnedOn: null,
      evidence: 'Statement of the law firm',
      atlaesError: false,
    };
    expect(
      (await call('caller', 'POST', at(first, '/check'), check)).status
    ).toBe(403);
    expect(
      (await call('case_manager', 'POST', at(first, '/check'), check)).status
    ).toBe(200);
    const v = await returned();
    expect(v.open).toMatchObject({ sentEur: 13750, chargesEur: 50 });
    const seen = {
      returnId: v.open.id,
      instructionVersion: v.instructionVersion,
      retryEur: v.proposedEur,
    };
    const allow = { note: 'Checked with the client', bankDetailsChecked: true };
    const end = { outcome: 'mistake', note: 'It had arrived', seen };
    for (const who of ['case_manager', 'caller', 'client'] as const) {
      expect(
        (await call(who, 'POST', at(first, '/authorise'), { ...allow, seen }))
          .status
      ).toBe(403);
      expect((await call(who, 'POST', at(first, '/close'), end)).status).toBe(
        403
      );
    }
    // Without the check of the bank details there is no authority.
    expect(
      (
        await call('manager', 'POST', at(first, '/authorise'), {
          ...allow,
          bankDetailsChecked: false,
          seen,
        })
      ).status
    ).toBe(400);
    expect((await returned()).open).not.toBeNull();
    expect(
      (
        await call('manager', 'POST', at(first, '/authorise'), {
          ...allow,
          seen,
        })
      ).status
    ).toBe(200);
    expect((await returned()).open).toBeNull();
  });
});
