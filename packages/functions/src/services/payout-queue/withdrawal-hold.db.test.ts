/**
 * An open contract withdrawal stops the law firm's own transfer to the
 * client (SEPA and SWIFT) like a hold, and the two ways out of it.
 * Made-up people, public sample IBANs.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { lawFirmMembers, lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { lawFirmDebits, payoutLines } from '../../drizzle/schema/payout-queue';
import { lawFirmPayouts } from '../../routes/law-firm-payouts';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { clearPayoutAccountCache } from '../payout-accounts';
import * as mail from '../client-updates/emails/send';
import { OpsSettingsService } from '../ops-settings';
import { ContractWithdrawalService } from '../contract-withdrawal';
import { PayoutEmailService } from '../payout-emails';
import { PayoutFlowService } from '../payout-flow';
import * as deadlines from '../payout-flow/deadlines';
import * as config from './config';
import { PayoutQueueService, type FirmQueue } from '.';
import { PayoutOnHoldError } from './errors';

const tag = Math.random().toString(36).slice(2, 8);
const IBAN = 'DE89370400440532013000';
const OTHER_IBAN = 'DE02120300000000202051';
const ATLAES_IBAN = 'DE02100100100006820101';
// Tuesday
const TODAY = '2026-12-29';
const collection = {
  holder: 'Sample Collection',
  iban: OTHER_IBAN,
  bic: null,
  bank: 'Sample Bank',
  reference: 'CARD123',
  holderVerified: true,
};
const app = new Hono();
app.route('/payouts', lawFirmPayouts);

let token = '';
let firmId = '';
let userId = '';
let clientId = '';
const claimIds: string[] = [];

async function release(
  over: Partial<typeof payoutReleases.$inferInsert> & {
    name: string;
    client: number;
    atlaes?: number;
    az?: string;
  }
) {
  const { name, client, atlaes = 0, az, ...rest } = over;
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: clientId,
      firstName: name,
      lastName: tag,
      lawFirmId: firmId,
      lawFirmRef: az ?? null,
      handlingRoute: 'law_firm',
    })
    .returning();
  claimIds.push(claim.id);
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: claim.id,
      amountReceivedEur: (client + atlaes + 178.5).toFixed(2),
      valueDate: '2026-12-03',
      feeEur: (atlaes + 178.5).toFixed(2),
      feeCapped: false,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: atlaes.toFixed(2),
      clientAmountEur: client.toFixed(2),
      invoiceNumber: `RE-${name}`,
      status: 'signed',
      signedAt: new Date('2026-12-17T10:00:00Z'),
      route: 'A',
      account: {
        accountHolder: `${name} ${tag}`,
        bank: 'Musterbank',
        country: 'DE',
        currency: 'EUR',
        iban: IBAN,
      },
      ...rest,
    })
    .returning();
  return { claimId: claim.id, releaseId: r.id };
}

const call = async (method: string, path: string, body?: object) => {
  const res = await app.request(`/payouts${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};
const view = async () => (await call('GET', '')).body as FirmQueue;

/** Everything on the page, as the dialog sends it. */
async function shown(releaseId: string, kind = 'client') {
  const v = await view();
  const r = [...v.due.releases, ...v.later.releases, ...v.onHold].find(
    (x) => x.releaseId === releaseId && x.lines.some((l) => l.kind === kind)
  )!;
  const line = r.lines.find((l) => l.kind === kind)!;
  return {
    id: line.id,
    seen: {
      amount: line.amount,
      part: line.part,
      parts: line.parts,
      recipient: line.recipient,
      account: line.account,
      reference: line.reference,
      instructionVersion: r.instructionVersion,
    },
  };
}
const save = (
  s: Awaited<ReturnType<typeof shown>>,
  paidOn = TODAY,
  more: object = {}
) => call('POST', `/lines/${s.id}/paid`, { paidOn, seen: s.seen, ...more });
const lineRow = async (id: string) =>
  (await db.select().from(payoutLines).where(eq(payoutLines.id, id)))[0];

beforeAll(async () => {
  process.env.ATLAES_IBAN = ATLAES_IBAN;
  clearPayoutAccountCache();
  const berlin = deadlines.todayBerlin;
  vi.spyOn(deadlines, 'todayBerlin').mockImplementation((at) =>
    at ? berlin(at) : TODAY
  );
  vi.spyOn(OpsSettingsService, 'closures').mockResolvedValue(new Set());
  vi.spyOn(config, 'dailyTransferLimitEur').mockReturnValue(50_000);
  vi.spyOn(config, 'collectionAccount').mockResolvedValue(collection);
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, contactEmail: `rt-${tag}@example.com` })
    .returning();
  firmId = firm.id;
  const [member, client] = await db
    .insert(users)
    .values([
      {
        email: `rt-member-${tag}@example.com`,
        emailVerified: true,
        role: 'law_firm',
      },
      { email: `rt-client-${tag}@example.com`, emailVerified: true },
    ])
    .returning();
  userId = member.id;
  clientId = client.id;
  await db
    .insert(lawFirmMembers)
    .values({ lawFirmId: firmId, userId, rightPayouts: true });
  token = AuthService.generateTokens({
    userId,
    email: member.email,
    emailVerified: true,
    role: 'law_firm',
    mfa: Math.floor(Date.now() / 1000),
  }).accessToken;
});

async function clean() {
  if (claimIds.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
    claimIds.length = 0;
  }
  await db.delete(lawFirmDebits).where(eq(lawFirmDebits.lawFirmId, firmId));
}
beforeEach(clean);

afterAll(async () => {
  await clean();
  vi.restoreAllMocks();
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

const withdraw = (claimId: string) =>
  db.insert(contractWithdrawals).values({
    claimId,
    userId: clientId,
    policyVersion: 'test',
    declarationText: 'test',
  });
const tasks = (claimId: string) =>
  db.select().from(payoutTasks).where(eq(payoutTasks.claimId, claimId));
const goOn = (releaseId: string) =>
  PayoutFlowService.inviteAnyway(
    releaseId,
    { reason: 'The client wants the money' },
    { id: userId }
  );
const due = async (releaseId: string) =>
  [...(await view()).due.releases, ...(await view()).later.releases].some(
    (r) => r.releaseId === releaseId
  );
const gpr = (claimId: string) =>
  db
    .update(claimsTable)
    .set({ caseType: 'drv_refund' })
    .where(eq(claimsTable.id, claimId));
const bav = (claimId: string) =>
  db
    .update(claimsTable)
    .set({ caseType: 'bav_cashout' })
    .where(eq(claimsTable.id, claimId));

describe('a contract withdrawal after the signature', () => {
  it.each([
    ['GPR, SEPA', gpr, 'A'],
    ['GPR, SWIFT', gpr, 'C'],
    ['CompanyPension, SEPA', bav, 'A'],
  ] as const)(
    '%s: the portal shows the hold and cannot record the transfer',
    async (_name, kind, route) => {
      const r = await release({ name: 'Ada', client: 1000, route });
      await kind(r.claimId);
      const line = await shown(r.releaseId);
      await withdraw(r.claimId);

      const held = (await view()).onHold.find(
        (x) => x.releaseId === r.releaseId
      );
      expect(held?.holdReason).toBe('ATLAES prüft die Auszahlung.');
      const refused = await save(line);
      expect(refused).toMatchObject({
        status: 409,
        body: { code: 'on_hold' },
      });
      expect((await lineRow(line.id)).status).toBe('open');
      // The money may have left: a person is told, once.
      await save(line);
      expect(
        (await tasks(r.claimId)).filter((t) => t.kind === 'transfer_reported')
      ).toHaveLength(1);
      expect(await PayoutQueueService.exportCsv(firmId)).not.toContain('Ada');
    }
  );

  it('no transfer is created or split while it is open', async () => {
    const r = await release({ name: 'Bea', client: 1000 });
    await withdraw(r.claimId);
    expect(await PayoutQueueService.onReleased(r.releaseId)).toEqual([]);
    await db
      .delete(contractWithdrawals)
      .where(eq(contractWithdrawals.claimId, r.claimId));
    const line = await shown(r.releaseId);
    await withdraw(r.claimId);
    await expect(
      PayoutQueueService.splitLine({
        firmId,
        lineId: line.id,
        amounts: [500, 500],
        actorId: userId,
      } as any)
    ).rejects.toThrow(PayoutOnHoldError);
  });

  it.each([
    ['GPR', gpr],
    ['CompanyPension', bav],
  ] as const)(
    '%s: a manager lets the signed payout go on',
    async (_name, kind) => {
      const r = await release({ name: 'Cleo', client: 1000 });
      await kind(r.claimId);
      await withdraw(r.claimId);
      await goOn(r.releaseId);
      // The transfer is created at once, not at the next visit of the firm.
      expect(
        await db
          .select()
          .from(payoutLines)
          .where(eq(payoutLines.payoutReleaseId, r.releaseId))
      ).not.toHaveLength(0);
      expect(await due(r.releaseId)).toBe(true);
      expect((await save(await shown(r.releaseId))).status).toBe(200);
      // Decided once.
      await expect(goOn(r.releaseId)).rejects.toMatchObject({ status: 409 });
    }
  );

  it('CompanyPension: decided before the signature, without a match', async () => {
    const r = await release({
      name: 'Dora',
      client: 1000,
      status: 'open',
      signedAt: null,
    });
    await bav(r.claimId);
    await withdraw(r.claimId);
    await goOn(r.releaseId);
    await db
      .update(payoutReleases)
      .set({ status: 'signed', signedAt: new Date('2026-12-17T10:00:00Z') })
      .where(eq(payoutReleases.id, r.releaseId));
    expect(await due(r.releaseId)).toBe(true);
  });

  it('recorded as not effective: the transfer is back', async () => {
    const r = await release({ name: 'Ella', client: 1000 });
    await gpr(r.claimId);
    await withdraw(r.claimId);
    expect(await due(r.releaseId)).toBe(false);
    await ContractWithdrawalService.markNotEffective(
      r.claimId,
      { id: userId },
      'Received after the 14 days'
    );
    expect(await due(r.releaseId)).toBe(true);
  });

  it.each([
    ['GPR', gpr],
    ['CompanyPension', bav],
  ] as const)('%s: staff get one urgent task', async (_name, kind) => {
    const send = vi.spyOn(mail, 'sendClientUpdateEmail');
    const r = await release({ name: 'Fay', client: 1000 });
    await kind(r.claimId);
    await shown(r.releaseId);
    await withdraw(r.claimId);
    const open = async () =>
      (await tasks(r.claimId)).filter(
        (t) => t.kind === 'ended_claim_payout' && t.status === 'open'
      );
    await PayoutEmailService.run(r.claimId, new Date(), true);
    await PayoutEmailService.run(r.claimId, new Date(), true);
    expect(await open()).toMatchObject([{ urgent: true }]);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
    await goOn(r.releaseId);
    expect(await open()).toEqual([]);
  });

  it('a transfer that was paid before stays recorded', async () => {
    const r = await release({ name: 'Gia', client: 1000 });
    await gpr(r.claimId);
    const line = await shown(r.releaseId);
    expect((await save(line)).status).toBe(200);
    await withdraw(r.claimId);
    expect((await lineRow(line.id)).status).toBe('paid');
    await PayoutEmailService.run(r.claimId, new Date(), true);
    expect(
      (await tasks(r.claimId)).filter((t) => t.kind === 'ended_claim_payout')
    ).toEqual([]);
  });
});
