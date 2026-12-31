/**
 * "Überweisungen" (launch handover ch. 08 and 11) through the portal's
 * routes against PostgreSQL: what the firm sees, and every rule of a save.
 * Made-up people, public sample IBANs.
 */
import { randomUUID } from 'crypto';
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
import { Hono } from 'hono';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import * as s3 from '../../utils/s3';
import {
  auditLogs,
  lawFirmMembers,
  lawFirms,
  users,
} from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutReleaseHolds } from '../../drizzle/schema/payout-holds';
import { lawFirmDebits, payoutLines } from '../../drizzle/schema/payout-queue';
import { lawFirmPayouts } from '../../routes/law-firm-payouts';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { clearPayoutAccountCache } from '../payout-accounts';
import * as mail from '../client-updates/emails/send';
import { OpsSettingsService } from '../ops-settings';
import { taskCapability } from '../payout-emails';
import * as deadlines from '../payout-flow/deadlines';
import * as config from './config';
import { MISSING, PayoutQueueService, type FirmQueue } from '.';
import { saveTransfer } from './record-transfer';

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
const paidAudits = (claimId: string) =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, 'payout_line_paid'),
        eq(auditLogs.resourceId, claimId)
      )
    );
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

describe('what the firm sees', () => {
  it('the example of the handover, down to the cent', async () => {
    const lea = await release({
      name: 'Lea',
      client: 6768.32,
      atlaes: 552.7,
      az: '00001-26',
    });
    await release({
      name: 'Tom',
      client: 3835.62,
      atlaes: 235.88,
      az: '00002-26',
      route: 'B',
      signedAt: new Date('2026-12-18T10:00:00Z'),
      account: {
        accountHolder: `Tom ${tag}`,
        bank: 'Sample Bank',
        country: 'US',
        currency: 'USD',
        accountNumber: '000123456789',
      },
    });
    const v = await view();
    expect(v).toMatchObject({
      today: TODAY,
      dailyLimitEur: 50_000,
      recordedTodayEur: 0,
      remainingTodayEur: 50_000,
      afterTodayEur: 38_607.48,
      due: { mandates: 2, transfers: 4, totalEur: 11_392.52 },
      later: { transfers: 0 },
    });
    expect(
      v.due.releases.flatMap((r) => r.lines).map((l) => [l.amount, l.leftAfter])
    ).toEqual([
      [6768.32, 43_231.68],
      [552.7, 42_678.98],
      [3835.62, 38_843.36],
      [235.88, 38_607.48],
    ]);
    expect(v.due.releases[0]).toMatchObject({
      aktenzeichen: '00001-26',
      received: 7499.52,
      lawFirmFee: 178.5,
      atlaesShare: 552.7,
    });
    // No archive and nothing internal.
    expect(v).not.toHaveProperty('recent');
    expect(v.due.releases[0]).not.toHaveProperty('sumOk');

    // The client's line goes, the one to ATLAES stays.
    expect((await save(await shown(lea.releaseId))).body).toMatchObject({
      success: true,
      repeated: false,
      paidOn: TODAY,
    });
    const after = await view();
    expect(after.due.releases[0].lines.map((l) => l.kind)).toEqual(['atlaes']);
    expect(after).toMatchObject({
      recordedTodayEur: 6768.32,
      remainingTodayEur: 43_231.68,
      afterTodayEur: 38_607.48,
      due: { transfers: 3 },
    });
  });

  it('78,000 with 20,000 left today: tomorrow and the day after', async () => {
    await release({ name: 'Big', client: 78_000, atlaes: 100 });
    await call('POST', '/debits', { paidOn: TODAY, amount: 30_000 });
    const v = await view();
    expect(v.due.transfers).toBe(0);
    const [client, atlaes] = v.later.releases[0].lines;
    expect(client).toMatchObject({
      state: 'split',
      split: [
        { amount: 50_000, date: '2026-12-30' },
        { amount: 28_000, date: '2026-12-31' },
      ],
    });
    // ATLAES never comes before the client has everything.
    expect(atlaes.plannedOn).toBe('2026-12-31');
  });

  it('a stopped payout is shown without totals, plan or internal reason', async () => {
    const r = await release({ name: 'Held', client: 1000 });
    await view();
    await db
      .update(claimsTable)
      .set({
        payoutHoldAt: new Date(),
        payoutHoldReason: 'internal words',
      })
      .where(eq(claimsTable.id, r.claimId));
    const v = await view();
    expect(v.due.transfers).toBe(0);
    expect(v.later.transfers).toBe(0);
    expect(v.onHold).toHaveLength(1);
    expect(v.onHold[0].holdReason).toBeTruthy();
    expect(JSON.stringify(v)).not.toContain('internal words');
  });

  it('an account entered later appears on the waiting transfer', async () => {
    const none = vi.mocked(config.collectionAccount).mockResolvedValue(null);
    const r = await release({ name: 'Wait', client: 900, route: 'B' });
    const s = await shown(r.releaseId);
    expect((await lineRow(s.id)).account).toBe(MISSING.collection);
    expect((await view()).later.releases[0].lines[0].state).toBe('no_account');
    expect((await save(s)).status).toBe(409);
    none.mockResolvedValue(collection);
    expect((await view()).due.releases[0].lines[0]).toMatchObject({
      account: OTHER_IBAN,
      reference: 'CARD123',
      state: 'open',
    });
  });

  it('opens a document for reading or as a file, and logs which', async () => {
    const r = await release({
      name: 'Doc',
      client: 10,
      zeS3Key: 'test/ze.pdf',
    });
    await view();
    const link = vi
      .spyOn(s3, 'getPresignedUrl')
      .mockResolvedValue('https://files.example.com/x');
    const path = `/claims/${r.claimId}/ze?release=${r.releaseId}`;
    expect((await call('GET', `${path}&mode=view`)).status).toBe(200);
    expect(link.mock.calls[0]).toEqual([
      'test/ze.pdf',
      expect.any(Number),
      undefined,
    ]);
    expect((await call('GET', `${path}&mode=download`)).status).toBe(200);
    expect(link.mock.calls[1][2]).toMatch(/\.pdf$/);
    link.mockRestore();
    const log = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, r.claimId));
    expect(log.map((l) => l.action)).toEqual(
      expect.arrayContaining(['law_firm_ze_view', 'law_firm_ze_download'])
    );
  });
});

describe('recording a transfer', () => {
  it('over the day limit is refused, also when the page insists', async () => {
    const a = await release({ name: 'One', client: 30_000 });
    const b = await release({ name: 'Two', client: 30_000 });
    const second = await shown(b.releaseId);
    expect((await save(await shown(a.releaseId))).status).toBe(200);
    const res = await save(second, TODAY, { confirmOverrun: true });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('over_limit');
    expect(res.body.error).toContain(`${TODAY}: EUR 20000.00 left`);
    expect((await lineRow(second.id)).status).toBe('open');
    // It did go out the day before.
    expect((await save(second, '2026-12-28')).status).toBe(200);
  });

  it('two saves at once record it once', async () => {
    const r = await release({ name: 'Twice', client: 500 });
    const s = await shown(r.releaseId);
    const results = await Promise.all([save(s), save(s)]);
    expect(results.map((x) => x.status)).toEqual([200, 200]);
    expect(results.map((x) => x.body.repeated).sort()).toEqual([false, true]);
    // Again with another date: the first entry stays.
    const again = await save(s, '2026-12-28');
    expect(again.body).toMatchObject({ repeated: true, paidOn: TODAY });
    expect(await paidAudits(r.claimId)).toHaveLength(1);
    expect((await view()).recordedTodayEur).toBe(500);
  });

  it('a hold set after the page was opened stops it, with the reason', async () => {
    const r = await release({ name: 'Stop', client: 500 });
    const s = await shown(r.releaseId);
    await db
      .update(payoutReleases)
      .set({ heldAt: new Date() })
      .where(eq(payoutReleases.id, r.releaseId));
    await db.insert(payoutReleaseHolds).values({
      releaseId: r.releaseId,
      claimId: r.claimId,
      kind: 'bank_change',
      reason: 'internal',
      firmReason: 'Neue Bankverbindung.',
    } as typeof payoutReleaseHolds.$inferInsert);
    for (let i = 0; i < 2; i++) {
      const res = await save(s);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: 'on_hold',
        reason: 'Neue Bankverbindung.',
      });
    }
    expect((await lineRow(s.id)).status).toBe('open');
  });

  it('a new version or another destination stops it', async () => {
    const r = await release({ name: 'New', client: 500 });
    const s = await shown(r.releaseId);
    const change = (set: Partial<typeof payoutReleases.$inferInsert>) =>
      db
        .update(payoutReleases)
        .set(set)
        .where(eq(payoutReleases.id, r.releaseId));
    const [before] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, r.releaseId));
    await change({ instructionVersion: before.instructionVersion + 1 });
    const version = await save(s);
    expect(version.status).toBe(409);
    expect(version.body.error).toMatch(/has changed/);
    // Same version, but the signed account is not the one of the line.
    await change({
      instructionVersion: before.instructionVersion,
      account: { ...before.account!, iban: OTHER_IBAN },
    });
    expect((await save(s)).body.error).toMatch(/has changed/);
    // What was on screen differs from the line.
    await change({ account: before.account });
    const wrong = { ...s, seen: { ...s.seen, account: OTHER_IBAN } };
    expect((await save(wrong)).body.error).toMatch(/has changed/);
    expect(await paidAudits(r.claimId)).toHaveLength(0);
    expect((await save(s)).status).toBe(200);
  });

  it('takes a real day from the signature through today', async () => {
    const r = await release({ name: 'Day', client: 500 });
    const s = await shown(r.releaseId);
    expect((await save(s, '2026-12-30')).body.error).toMatch(/future/);
    expect((await save(s, '2026-02-31')).status).toBe(400);
    const early = await save(s, '2026-12-16');
    expect(early.body.error).toMatch(/\(2026-12-17\)/);
    expect((await save(s, '2026-12-17')).status).toBe(200);
  });

  it('ATLAES may have been paid before the client signed again', async () => {
    const r = await release({
      name: 'Again',
      client: 500,
      atlaes: 50,
      instructionVersion: 2,
    });
    const early = '2026-12-16';
    expect((await save(await shown(r.releaseId), early)).status).toBe(409);
    const s = await shown(r.releaseId, 'atlaes');
    expect((await save(s, early)).body).toMatchObject({
      success: true,
      paidOn: early,
    });
  });

  it('the right is read again with the save', async () => {
    const r = await release({ name: 'Right', client: 500 });
    const s = await shown(r.releaseId);
    const setRight = (rightPayouts: boolean) =>
      db
        .update(lawFirmMembers)
        .set({ rightPayouts })
        .where(eq(lawFirmMembers.userId, userId));
    await setRight(false);
    // Past the route's own check, as when the right goes meanwhile.
    await expect(
      saveTransfer({
        firmId,
        lineId: s.id,
        releaseId: r.releaseId,
        paidOn: TODAY,
        checkRight: true,
        actorId: userId,
      })
    ).rejects.toThrow(/do not have access/);
    await setRight(true);
    expect((await lineRow(s.id)).status).toBe('open');
  });
});

describe('an account changed in Settings after the transfer was queued', () => {
  const compact = (v: string) => v.replace(/\s/g, '');
  const setCollection = (over: Partial<typeof collection>) =>
    vi
      .mocked(config.collectionAccount)
      .mockResolvedValue({ ...collection, ...over });
  const lineOf = async (releaseId: string, kind = 'client') => {
    const v = await view();
    return [...v.due.releases, ...v.later.releases]
      .filter((r) => r.releaseId === releaseId)
      .flatMap((r) => r.lines)
      .find((l) => l.kind === kind)!;
  };
  afterEach(() => {
    setCollection({});
    process.env.ATLAES_IBAN = ATLAES_IBAN;
  });

  it('SummitFX: shows the new account and saves only once it is confirmed', async () => {
    const sent = await release({ name: 'Sent', client: 100, route: 'B' });
    const r = await release({ name: 'Fund', client: 900, route: 'B' });
    const old = await shown(r.releaseId);
    expect((await lineOf(r.releaseId)).accountChanged).toBe(false);
    const first = await shown(sent.releaseId);
    expect((await save(first)).status).toBe(200);

    setCollection({ holder: 'New Collection', iban: IBAN, reference: 'NEW9' });
    // The page was opened before the change.
    expect((await save(old)).body.error).toMatch(/has changed/);
    expect(await lineOf(r.releaseId)).toMatchObject({
      recipient: 'New Collection',
      account: IBAN,
      reference: 'NEW9',
      accountChanged: true,
      state: 'open',
    });
    const now = await shown(r.releaseId);
    expect((await save(now)).body.error).toMatch(/account of this transfer/);
    const wrong = await save(now, TODAY, { confirmedAccount: OTHER_IBAN });
    expect(wrong.status).toBe(409);
    expect((await lineRow(now.id)).status).toBe('open');
    const done = await save(now, TODAY, { confirmedAccount: IBAN });
    expect(done.status).toBe(200);
    expect(await lineRow(now.id)).toMatchObject({
      status: 'paid',
      recipient: 'New Collection',
      account: IBAN,
      reference: 'NEW9',
    });
    const [log] = await paidAudits(r.claimId);
    expect(log.details).toMatchObject({
      accountConfirmed: { from: '…2051', to: '…3000' },
    });
    // Recorded before the change: where it was sent.
    expect(await lineRow(first.id)).toMatchObject({
      recipient: 'Sample Collection',
      account: OTHER_IBAN,
    });
  });

  it('ATLAES: the same, and the invoice number stays the reference', async () => {
    const r = await release({ name: 'Fee', client: 500, atlaes: 50 });
    await view();
    process.env.ATLAES_IBAN = IBAN;
    const line = await lineOf(r.releaseId, 'atlaes');
    expect(compact(line.account)).toBe(IBAN);
    expect(line).toMatchObject({ accountChanged: true, reference: 'RE-Fee' });
    const s = await shown(r.releaseId, 'atlaes');
    expect((await save(s)).status).toBe(409);
    const ok = await save(s, TODAY, { confirmedAccount: line.account });
    expect(ok.status).toBe(200);
    expect(compact((await lineRow(s.id)).account)).toBe(IBAN);
  });

  it('a holder nobody has confirmed: neither queued, filled nor saved', async () => {
    // Entered after the transfer was made without any account.
    vi.mocked(config.collectionAccount).mockResolvedValue(null);
    const r = await release({ name: 'Unsure', client: 900, route: 'B' });
    const s = await shown(r.releaseId);
    setCollection({ holderVerified: false });
    expect((await lineOf(r.releaseId)).state).toBe('no_account');
    expect((await lineRow(s.id)).account).toBe(MISSING.collection);
    // Changed after it was queued.
    setCollection({});
    expect((await lineOf(r.releaseId)).state).toBe('open');
    setCollection({ iban: IBAN, holderVerified: false });
    const line = await lineOf(r.releaseId);
    expect(line.state).toBe('no_account');
    expect(JSON.stringify(line)).not.toContain(IBAN);
    const blind = { ...s, seen: { ...s.seen, account: line.account } };
    expect((await save(blind)).status).toBe(409);
    expect((await lineRow(s.id)).status).toBe('open');
  });
});

describe('what ATLAES learns of the day limit', () => {
  it('one task per firm and day, no e-mail', async () => {
    const send = vi.spyOn(mail, 'sendTaskNoticeEmail');
    const a = await release({ name: 'First', client: 30_000 });
    const b = await release({ name: 'Over', client: 30_000, az: 'AZ-7' });
    const c = await release({ name: 'Third', client: 40_000 });
    const [sb, sc] = [await shown(b.releaseId), await shown(c.releaseId)];
    expect((await save(await shown(a.releaseId))).status).toBe(200);
    const tasks = () =>
      db
        .select()
        .from(payoutTasks)
        .where(inArray(payoutTasks.claimId, claimIds));
    expect(await tasks()).toEqual([]);
    for (const s of [sb, sb, sc])
      expect((await save(s)).body.code).toBe('over_limit');
    const [task, ...more] = await tasks();
    expect(more).toEqual([]);
    expect(task).toMatchObject({
      kind: 'transfer_over_limit',
      claimId: b.claimId,
      releaseId: b.releaseId,
      status: 'open',
    });
    expect(task.detail).toContain(`Over ${tag}`);
    expect(task.detail).toContain('AZ AZ-7');
    expect(task.detail).toContain('EUR 10000.00 over');
    expect(taskCapability(task.kind, false)).toBe('payout_hold.release');
    // Another day is another question.
    await call('POST', '/debits', { paidOn: '2026-12-28', amount: 45_000 });
    expect((await save(sc, '2026-12-28')).status).toBe(409);
    expect(await tasks()).toHaveLength(2);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });

  it('money sent under a replaced instruction uses up its day', async () => {
    const r = await release({ name: 'Old', client: 500 });
    await db.insert(payoutReleaseHolds).values({
      releaseId: r.releaseId,
      claimId: r.claimId,
      kind: 'bank_change',
      reason: 'internal',
      liftedAt: new Date(),
      removedLines: [
        {
          id: randomUUID(),
          part: 1,
          parts: 2,
          amount: '20000.00',
          plannedOn: null,
          sentOn: TODAY,
        },
        {
          id: randomUUID(),
          part: 2,
          parts: 2,
          amount: '7000.00',
          plannedOn: null,
        },
      ],
    } as typeof payoutReleaseHolds.$inferInsert);
    expect(await view()).toMatchObject({
      recordedTodayEur: 20_000,
      remainingTodayEur: 30_000,
    });
    const other = await release({ name: 'Next', client: 30_000.01 });
    expect((await save(await shown(other.releaseId))).body.code).toBe(
      'over_limit'
    );
  });
});

describe('other debits and corrections', () => {
  it('the same debit sent twice counts once', async () => {
    const debit = { id: randomUUID(), paidOn: TODAY, amount: 15_000 };
    expect((await call('POST', '/debits', debit)).status).toBe(200);
    expect((await call('POST', '/debits', debit)).status).toBe(200);
    expect(await view()).toMatchObject({
      recordedTodayEur: 15_000,
      remainingTodayEur: 35_000,
    });
    const other = await call('POST', '/debits', { ...debit, amount: 1 });
    expect(other.status).toBe(409);
  });

  it('a recorded transfer is found again and corrected, not listed', async () => {
    const r = await release({ name: 'Fix', client: 500, az: `F-${tag}` });
    const s = await shown(r.releaseId);
    await save(s);
    const find = async (query: string) =>
      (await call('GET', `/recorded?${query}`)).body.transfers as {
        id: string;
        paidOn: string;
      }[];
    expect(await find('')).toEqual([]);
    expect(await find('q=Fi')).toEqual([]);
    expect(await find('q=%25%25%25')).toEqual([]);
    expect(await find(`q=F-${tag}`)).toMatchObject([
      { id: s.id, paidOn: TODAY },
    ]);
    expect(await find(`day=${TODAY}`)).toHaveLength(1);
    const res = await call('POST', `/lines/${s.id}/correct`, {
      paidOn: '2026-12-28',
      reason: 'Wrong day',
    });
    expect(res.status).toBe(200);
    expect(await find(`day=${TODAY}`)).toEqual([]);
    const early = await call('POST', `/lines/${s.id}/correct`, {
      paidOn: '2026-12-16',
      reason: 'Too early',
    });
    expect(early.status).toBe(409);
    expect((await lineRow(s.id)).paidOn).toBe('2026-12-28');
  });

  it('another firm finds nothing', async () => {
    const r = await release({ name: 'Mine', client: 500, az: `M-${tag}` });
    await save(await shown(r.releaseId));
    const found = await PayoutQueueService.findRecorded(
      randomUUID(),
      { q: `M-${tag}` },
      TODAY
    );
    expect(found.transfers).toEqual([]);
  });
});
