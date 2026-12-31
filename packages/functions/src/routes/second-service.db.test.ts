/**
 * One account with claims of both services (handover 10-12, 10-14), against
 * PostgreSQL: each client site sees and changes its own claims only, and
 * payout screens and e-mails work on the right one. All people are made up.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import app from '../index';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import {
  claimDocuments,
  claimsTable,
  contractWithdrawals,
} from '../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { clearPayoutAccountCache } from '../services/payout-accounts';
import * as updateMails from '../services/client-updates/emails/send';
import { WITHDRAWAL_NOT_FOUND_MESSAGE } from '../services/contract-withdrawal';
import { PaymentService } from '../services/payment';
import { PayoutEmailService } from '../services/payout-emails';
import * as send from '../services/payout-emails/send';
import { PayoutFlowService } from '../services/payout-flow';
import { todayBerlin } from '../services/payout-flow/deadlines';

const GPR = 'https://staging.gpr.atlaes.de';
const COMPANY = 'https://staging.vbl.atlaes.de';
const tag = Math.random().toString(36).slice(2, 8);
const claimIds: string[] = [];
const userIds: string[] = [];
let n = 0;

async function person() {
  n += 1;
  const email = `two-${n}-${tag}@example.com`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true })
    .returning();
  userIds.push(u.id);
  const token = AuthService.generateTokens({
    userId: u.id,
    email,
    emailVerified: true,
  }).accessToken;
  return { id: u.id as string, email, token };
}
type Person = Awaited<ReturnType<typeof person>>;

async function claim(
  p: Person,
  caseType: 'drv_refund' | 'bav_cashout' | 'vbl_refund',
  status = 'submitted'
): Promise<string> {
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: p.id,
      caseType,
      pensionType:
        caseType === 'drv_refund'
          ? null
          : caseType === 'bav_cashout'
            ? 'private'
            : 'public',
      status,
      firstName: 'Robin',
      lastName: 'Example',
      currentCountry: 'Austria',
      lawFirmRef: `06${100 + claimIds.length}-26`,
    })
    .returning();
  claimIds.push(c.id);
  return c.id;
}

const call = (
  who: Person | null,
  origin: string | null,
  path: string,
  method = 'GET',
  body?: unknown
) =>
  app.request(`/api${path}`, {
    method,
    headers: {
      ...(who ? { Authorization: `Bearer ${who.token}` } : {}),
      ...(origin ? { Origin: origin } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      'X-Forwarded-For': `10.7.0.${(n % 250) + 1}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const listed = async (who: Person, origin: string | null) => {
  const res = await call(who, origin, '/claims');
  expect(res.status).toBe(200);
  return ((await res.json()) as any).claims.map((c: any) => c.id).sort();
};

let both: Person;
let drv = '';
let bav = '';
let vbl = '';

beforeAll(async () => {
  both = await person();
  drv = await claim(both, 'drv_refund', 'draft');
  bav = await claim(both, 'bav_cashout', 'draft');
  vbl = await claim(both, 'vbl_refund', 'draft');
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db
    .delete(contractWithdrawals)
    .where(inArray(contractWithdrawals.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
});

describe('the claims of each site', () => {
  it('lists only the claims of its own service', async () => {
    expect(await listed(both, GPR)).toEqual([drv]);
    expect(await listed(both, COMPANY)).toEqual([bav, vbl].sort());
    // Not a client site: as before.
    expect(await listed(both, null)).toEqual([drv, bav, vbl].sort());
  });

  it('changes nothing for a client of one service', async () => {
    const p = await person();
    const [a, b] = [
      await claim(p, 'bav_cashout'),
      await claim(p, 'vbl_refund'),
    ];
    expect(await listed(p, COMPANY)).toEqual([a, b].sort());
    expect((await call(p, COMPANY, `/claims/${a}`)).status).toBe(200);
    const g = await person();
    const own = await claim(g, 'drv_refund');
    expect(await listed(g, GPR)).toEqual([own]);
    expect((await call(g, GPR, `/claims/${own}`)).status).toBe(200);
  });

  it('says where the claims of the other service are', async () => {
    const other = async (p: Person, site: string | null) =>
      ((await (await call(p, site, '/claims')).json()) as any).otherSite;
    const p = await person();
    await claim(p, 'bav_cashout');
    expect(await listed(p, GPR)).toEqual([]);
    expect(await other(p, GPR)).toMatchObject({
      name: 'CompanyPension',
      url: COMPANY,
    });
    expect(await other(p, COMPANY)).toBeNull();
    expect(await other(p, null)).toBeNull();
  });

  it.each([
    ['a company pension from the GPR site', GPR, () => bav, () => drv],
    ['a VBL refund from the GPR site', GPR, () => vbl, () => drv],
    ['a pension refund from CompanyPension', COMPANY, () => drv, () => bav],
  ])('does not open or change %s', async (_what, site, other, own) => {
    const id = other();
    const before = (
      await db.select().from(claimsTable).where(eq(claimsTable.id, id))
    )[0];
    for (const [method, path, body] of [
      ['GET', ''],
      ['PUT', '', { firstName: 'Changed' }],
      ['DELETE', ''],
      ['GET', '/documents'],
      [
        'POST',
        '/documents',
        { documentId: randomUUID(), documentRole: 'passport' },
      ],
      ['GET', '/steps'],
      ['GET', '/validate'],
      ['GET', '/prefill'],
      ['GET', '/intake-checks'],
      ['POST', '/stop', { reasons: ['x'] }],
      ['POST', '/submit', {}],
      ['POST', '/generate-pdf', {}],
    ] as [string, string, unknown?][]) {
      const res = await call(both, site, `/claims/${id}${path}`, method, body);
      expect([path, res.status]).toEqual([path, 404]);
      expect(await res.json()).toEqual({
        success: false,
        error: 'Claim not found',
      });
    }
    // Written another way the id is the same claim.
    const spelled = id.replace('-', '%2D').toUpperCase();
    expect((await call(both, site, `/claims/${spelled}`)).status).toBe(404);
    const [after] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, id));
    expect(after).toEqual(before);
    expect((await call(both, site, `/claims/${own()}`)).status).toBe(200);
  });

  it('asks for the sign-in first', async () => {
    expect((await call(null, GPR, `/claims/${bav}`)).status).toBe(401);
    expect((await call(null, COMPANY, '/account/case')).status).toBe(401);
  });

  it('starts claims of its own service only', async () => {
    const p = await person();
    const start = async (site: string, body: object) => {
      const res = await call(p, site, '/claims', 'POST', body);
      const json = (await res.json()) as any;
      if (json.claim) claimIds.push(json.claim.id);
      return [res.status, json.claim?.caseType];
    };
    expect(await start(COMPANY, { caseType: 'drv_refund' })).toEqual([
      400,
      undefined,
    ]);
    expect(await start(GPR, { caseType: 'bav_cashout' })).toEqual([
      400,
      undefined,
    ]);
    expect(await start(COMPANY, {})).toEqual([200, 'vbl_refund']);
    expect(await start(GPR, { caseType: 'drv_refund' })).toEqual([
      200,
      'drv_refund',
    ]);
  });

  it('takes no deposit for a claim of the other service', async () => {
    const checkout = vi
      .spyOn(PaymentService, 'createCheckoutSession')
      .mockResolvedValue({
        url: 'https://pay.test',
        sessionId: 's',
        reused: false,
      });
    const pay = async (site: string, claimId: string) =>
      (
        await call(both, site, '/payments/create-checkout-session', 'POST', {
          claimId,
        })
      ).status;
    expect(await pay(COMPANY, drv)).toBe(404);
    expect(await pay(GPR, bav)).toBe(404);
    expect(checkout).not.toHaveBeenCalled();
    expect(await pay(COMPANY, bav)).toBe(200);
  });

  it('withdraws from its own contracts only', async () => {
    const p = await person();
    const [d, b] = [
      await claim(p, 'drv_refund'),
      await claim(p, 'bav_cashout'),
    ];
    const input = (claimId: string) => ({
      claimId,
      fullName: 'Robin Example',
      email: p.email,
      pensionTypeOrInstitution: 'Example',
    });
    const attempts = (id: string) =>
      db
        .select({
          userId: auditLogs.userId,
          resource: auditLogs.resource,
          details: auditLogs.details,
        })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.resourceId, id),
            eq(auditLogs.action, 'contract_withdrawal_attempt_other_site')
          )
        );
    const answer = async (
      who: Person | null,
      site: string,
      step: string,
      body: object
    ) => {
      const res = await call(who, site, `/withdrawals/${step}`, 'POST', body);
      return [res.status, ((await res.json()) as any).error];
    };
    for (const [site, id, url] of [
      [COMPANY, d, GPR],
      [GPR, b, COMPANY],
    ])
      for (const step of ['identify', 'confirm']) {
        await db.delete(auditLogs).where(eq(auditLogs.resourceId, id));
        // Neutral, and not noted, for somebody who did not identify it.
        expect(
          await answer(null, site, step, {
            ...input(id),
            email: 'someone-else@example.com',
          })
        ).toEqual([404, WITHDRAWAL_NOT_FOUND_MESSAGE]);
        expect(await attempts(id)).toEqual([]);
        // Refused, with the way to the right site.
        for (const who of [p, null]) {
          const [status, error] = await answer(who, site, step, input(id));
          expect(status).toBe(404);
          expect(error).toContain(`${url}/withdraw-contract`);
        }
        // Noted for the owner, once a day.
        expect(await attempts(id)).toEqual([
          {
            userId: p.id,
            resource: 'claim',
            details: {
              site: site === GPR ? 'gpr' : 'company_pension',
              step,
              signedIn: true,
            },
          },
        ]);
        await db
          .update(auditLogs)
          .set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
          .where(eq(auditLogs.resourceId, id));
        await answer(null, site, step, input(id));
        expect(await attempts(id)).toHaveLength(2);
      }
    expect(
      await db
        .select()
        .from(contractWithdrawals)
        .where(inArray(contractWithdrawals.claimId, [d, b]))
    ).toEqual([]);
    expect(
      (await call(p, COMPANY, '/withdrawals/identify', 'POST', input(b))).status
    ).toBe(200);
  });

  it('lists no document of the other service', async () => {
    const p = await person();
    const [d, b] = [
      await claim(p, 'drv_refund'),
      await claim(p, 'bav_cashout'),
    ];
    const file = async (name: string, attached: string[], under = '') => {
      const [doc] = await db
        .insert(documents)
        .values({
          userId: p.id,
          fileName: name,
          fileType: 'application/pdf',
          fileSize: 1,
          s3Key: under
            ? `claims/${under}/letters/${randomUUID()}.pdf`
            : `documents/${p.id}/${randomUUID()}.pdf`,
          status: 'completed',
        })
        .returning();
      for (const claimId of attached)
        await db
          .insert(claimDocuments)
          .values({ claimId, documentId: doc.id, documentRole: 'passport' });
    };
    await file('loose', []);
    await file('refund', [d]);
    await file('company', [b]);
    await file('shared', [d, b]);
    await file('letter', [], d);
    const names = async (site: string | null) =>
      ((await (await call(p, site, '/documents')).json()) as any).documents
        .map((x: any) => x.fileName)
        .sort();
    expect(await names(GPR)).toEqual(['letter', 'loose', 'refund', 'shared']);
    expect(await names(COMPANY)).toEqual(['company', 'loose', 'shared']);
    expect(await names(null)).toHaveLength(5);
  });
});

describe('the account of the GPR site', () => {
  const shown = async (p: Person, path: string) => {
    const res = await call(p, GPR, path);
    return res.status === 200
      ? ((await res.json()) as any).claimId
      : res.status;
  };

  it('is not there on the CompanyPension site', async () => {
    const p = await person();
    await claim(p, 'drv_refund');
    for (const path of ['case', 'documents', 'updates', 'payout'])
      expect((await call(p, COMPANY, `/account/${path}`)).status).toBe(404);
  });

  it('opens on the submitted refund, not on the company pension', async () => {
    const p = await person();
    const b = await claim(p, 'bav_cashout');
    // Only that service: its payout is authorised here, as before.
    expect(await shown(p, '/account/case')).toBe(b);
    expect(await shown(p, '/account/payout')).toBe(b);

    // A draft displaces nothing.
    const d = await claim(p, 'drv_refund', 'draft');
    expect(await shown(p, '/account/case')).toBe(b);
    expect(await shown(p, '/account/payout')).toBe(b);

    await db
      .update(claimsTable)
      .set({ status: 'submitted' })
      .where(eq(claimsTable.id, d));
    // The company pension is the one touched last.
    await db
      .update(claimsTable)
      .set({ updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(claimsTable.id, b));
    expect(await shown(p, '/account/case')).toBe(d);
    expect(await shown(p, `/account/case?claim=${b}`)).toBe(d);
    expect(await shown(p, '/account/payout')).toBe(d);
    // Named by the link of its payout e-mail.
    expect(await shown(p, `/account/payout?claim=${b}`)).toBe(b);
  });

  const release = (claimId: string, status: 'open' | 'signed') =>
    db.insert(payoutReleases).values({
      claimId,
      amountReceivedEur: '5000.00',
      valueDate: todayBerlin(),
      feeEur: '487.50',
      feeCapped: false,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '309.00',
      clientAmountEur: '4512.50',
      status,
      signedAt: status === 'signed' ? new Date() : null,
      matchedAt: new Date(),
    });
  const setRelease = (claimId: string, status: string) =>
    db
      .update(payoutReleases)
      .set({ status, signedAt: new Date() })
      .where(eq(payoutReleases.claimId, claimId));

  it.each(['bav_cashout', 'vbl_refund'] as const)(
    'keeps the payout link of a %s claim after a refund was started',
    async (kind) => {
      const p = await person();
      const b = await claim(p, kind);
      await release(b, 'open');
      expect(await shown(p, '/account/payout')).toBe(b);

      const res = await call(p, GPR, '/claims', 'POST', {
        caseType: 'drv_refund',
      });
      const d = ((await res.json()) as any).claim.id as string;
      claimIds.push(d);
      expect(await shown(p, '/account/payout')).toBe(b);
      expect(await shown(p, `/account/payout?claim=${b}`)).toBe(b);
      expect(await shown(p, '/account/case')).toBe(b);

      // Submitted, without a payout: the link still means the other claim,
      // also once that one is signed. The overview names it.
      await db
        .update(claimsTable)
        .set({ status: 'submitted' })
        .where(eq(claimsTable.id, d));
      const overview = async () =>
        (await (await call(p, GPR, '/account/case')).json()) as any;
      expect(await shown(p, '/account/payout')).toBe(b);
      expect(await overview()).toMatchObject({ claimId: d, companyPayout: b });
      await setRelease(b, 'signed');
      expect(await shown(p, '/account/payout')).toBe(b);

      // The refund's own payout comes first, unless only the other is open.
      await release(d, 'open');
      expect(await shown(p, '/account/payout')).toBe(d);
      // The company pension stays within reach in every state of the refund.
      expect(await overview()).toMatchObject({ claimId: d, companyPayout: b });
      await setRelease(d, 'signed');
      expect(await overview()).toMatchObject({ claimId: d, companyPayout: b });
      await setRelease(b, 'open');
      expect(await shown(p, '/account/payout')).toBe(b);
    }
  );

  it('names the second payout, also after the first was signed', async () => {
    const p = await person();
    const d = await claim(p, 'drv_refund');
    const b = await claim(p, 'bav_cashout');
    const other = async (path: string) =>
      ((await (await call(p, GPR, path)).json()) as any).otherPayout;
    await release(d, 'open');
    expect(await other('/account/payout')).toBeNull();
    await release(b, 'open');
    const company = { claimId: b, service: 'company_pension', open: true };
    expect(await shown(p, '/account/payout')).toBe(d);
    expect(await other('/account/payout')).toEqual(company);
    await setRelease(d, 'signed');
    // The tab stays on the claim it opened (claimToKeep).
    expect(await shown(p, `/account/payout?claim=${d}`)).toBe(d);
    expect(await other(`/account/payout?claim=${d}`)).toEqual(company);
    expect(await other(`/account/payout?claim=${b}`)).toEqual({
      claimId: d,
      service: 'gpr',
      open: false,
    });
  });

  it('opens the refund with the open payout, of two', async () => {
    const p = await person();
    const open = await claim(p, 'drv_refund');
    const done = await claim(p, 'drv_refund');
    await release(open, 'open');
    await release(done, 'signed');
    expect(await shown(p, '/account/payout')).toBe(open);
    await setRelease(open, 'signed');
    await setRelease(done, 'open');
    expect(await shown(p, '/account/payout')).toBe(done);
  });

  it('shows no payout of somebody else', async () => {
    const p = await person();
    await claim(p, 'drv_refund');
    expect(await shown(p, `/account/payout?claim=${bav}`)).toBe(404);
  });
});

describe('payout e-mails', () => {
  const mails: { to: string; text: string }[] = [];
  beforeAll(() => {
    // A published sample number, not a real account.
    process.env.ATLAES_IBAN = 'DE75 5121 0800 1245 1261 99';
    clearPayoutAccountCache();
    vi.spyOn(send, 'sendRawPayoutEmail').mockImplementation(async (m: any) => {
      mails.push({ to: m.to, text: JSON.stringify(m) });
      return true;
    });
  });

  async function payout(claimId: string) {
    const [d] = await db
      .insert(payoutDecisions)
      .values({
        claimId,
        source: 'admin',
        decisionDate: todayBerlin(),
        receivedAt: todayBerlin(),
        refundAmountEur: '5000.00',
        publishedAt: new Date(),
        clientReviewBy: '2099-01-01',
      })
      .returning();
    await db.insert(payoutReleases).values({
      claimId,
      decisionId: d.id,
      amountReceivedEur: '5000.00',
      valueDate: todayBerlin(),
      feeEur: '487.50',
      feeCapped: false,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '309.00',
      clientAmountEur: '4512.50',
      invoiceNumber: `RE-${tag}-${claimId.slice(0, 6)}`,
      status: 'open',
      matchedAt: new Date(),
    });
    await PayoutEmailService.run(claimId);
  }
  const linksTo = (p: Person) =>
    mails
      .filter((m) => m.to === p.email)
      .flatMap(
        (m) => m.text.match(/\/account\/payout\/[a-z]+[^"\\\s<)]*/g) ?? []
      );

  it('name the claim when the account has another one', async () => {
    const p = await person();
    const [d, b] = [
      await claim(p, 'drv_refund'),
      await claim(p, 'bav_cashout'),
    ];
    await payout(b);
    const company = linksTo(p);
    expect(company.length).toBeGreaterThan(0);
    for (const link of company) expect(link).toContain(`?claim=${b}`);
    mails.length = 0;
    await payout(d);
    const refund = linksTo(p);
    expect(refund.length).toBeGreaterThan(0);
    for (const link of refund) expect(link).toContain(`?claim=${d}`);
    // Each link leads to its own payout.
    for (const id of [b, d]) {
      const state = await PayoutFlowService.getClientState(p.id, id);
      expect(state.claimId).toBe(id);
      expect(state.release).not.toBeNull();
    }

    // Bank details belong to one payout; the other claim keeps its own.
    const stateOf = async (id: string) => [
      await db.select().from(claimsTable).where(eq(claimsTable.id, id)),
      await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, id)),
    ];
    const releaseOf = async (id: string) =>
      (await PayoutFlowService.getClientState(p.id, id)).release!.id;
    for (const [id, other] of [
      [b, d],
      [d, b],
    ]) {
      const before = await stateOf(other);
      await PayoutFlowService.chooseDestination(p.id, await releaseOf(id), {
        country: 'DE',
        currency: 'EUR',
      });
      const saved = await PayoutFlowService.saveBankDetails(
        p.id,
        await releaseOf(id),
        'A',
        {
          accountHolder: 'Robin Example',
          bank: 'Example Bank',
          // The example number of the IBAN standard.
          account: 'DE89 3704 0044 0532 0130 00',
        }
      );
      expect(saved.validation.ok).toBe(true);
      expect(await stateOf(other)).toEqual(before);
    }
  });

  it('name the claim when a payout can go on', async () => {
    const links: string[] = [];
    const mail = vi
      .spyOn(updateMails, 'sendClientUpdateEmail')
      .mockImplementation(async (m: any) => {
        links.push(JSON.stringify(m));
        return true;
      });
    const p = await person();
    const b = await claim(p, 'bav_cashout');
    await PayoutFlowService.notifyCanContinue(b);
    await claim(p, 'drv_refund');
    await PayoutFlowService.notifyCanContinue(b);
    expect(links).toHaveLength(2);
    expect(links[0]).not.toContain('claim=');
    expect(links[1]).toContain(`/payout/release?claim=${b}`);
    mail.mockRestore();
  });

  it('stay as they were for a client with one claim', async () => {
    const p = await person();
    await payout(await claim(p, 'bav_cashout'));
    const links = linksTo(p);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link).not.toContain('claim=');
  });
});
