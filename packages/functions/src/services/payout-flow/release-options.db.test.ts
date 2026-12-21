import { crc32, deflateSync } from 'node:zlib';
/**
 * Payout method first (spec v1.5, screens 3 and 3a) against PostgreSQL:
 * destination, staff clearance, the stored estimate, and the signature on
 * exactly the text the client reviewed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutAccounts } from '../../drizzle/schema/payout-accounts';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutTasks } from '../../drizzle/schema/payout-emails';

import { PayoutFlowService } from '.';
import { clearPayoutAccountCache } from '../payout-accounts';
import { todayBerlin } from './deadlines';
import * as ecb from './ecb';

const rate = { value: 99 as number | null };

const tag = Math.random().toString(36).slice(2, 8);
let userId = '';
let adminId = '';
let claimId = '';
let releaseId = '';
let hadCollection = true;

function png(w = 120, h = 40): string {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // pseudo-random ink so the PNG is not trivially compressible
      if ((x * 7919 + y * 104729) % 13 < 3)
        raw[y * (w * 4 + 1) + 1 + x * 4 + 3] = 255;
    }
  }
  const buf = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + buf.toString('base64');
}
const inr = {
  accountHolder: 'Mei Tanaka',
  bank: 'Example Bank',
  account: '50100123456789',
  routing: 'HDFC0001234',
  accountType: 'Resident',
};
const row = async () =>
  (
    await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
  )[0];
const tasks = (status: 'open' | 'done') =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.claimId, claimId),
        eq(payoutTasks.kind, 'payout_options_check'),
        eq(payoutTasks.status, status)
      )
    );

beforeAll(async () => {
  vi.spyOn(ecb, 'ecbReferenceRate').mockImplementation(async () =>
    rate.value === null
      ? null
      : { rate: rate.value, date: new Date().toISOString().slice(0, 10) }
  );
  process.env.ATLAES_IBAN = 'DE02 1001 0010 0006 8201 01';
  const [u] = await db
    .insert(users)
    .values({ email: `opt-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [a] = await db
    .insert(users)
    .values({
      email: `opt-admin-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  userId = u.id;
  adminId = a.id;
  const existing = await db
    .select()
    .from(payoutAccounts)
    .where(eq(payoutAccounts.key, 'summitfx_collection'));
  hadCollection = existing.length > 0;
  clearPayoutAccountCache();
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      status: 'submitted',
      firstName: 'Mei',
      lastName: 'Tanaka',
      currentCountry: 'India',
      bankCountry: 'India',
      preferredCurrency: 'INR',
      lawFirmRef: '06303-26',
    })
    .returning();
  claimId = c.id;
  const d = await PayoutFlowService.recordDecision(
    claimId,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: todayBerlin(),
      refundAmountEur: 4250,
      runExtraction: false,
    },
    { id: adminId }
  );
  const r = await PayoutFlowService.onFundsRecorded(claimId, {
    amountEur: 4250,
    valueDate: todayBerlin(),
  });
  releaseId = r.id;
  await PayoutFlowService.confirmDecision(userId, d.id);
  await PayoutFlowService.setInvoiceNumber(releaseId, `RE-${tag}`);
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (!hadCollection)
    await db
      .delete(payoutAccounts)
      .where(eq(payoutAccounts.key, 'summitfx_collection'));
  clearPayoutAccountCache();
  if (claimId) {
    await db.delete(payoutLines).where(eq(payoutLines.claimId, claimId));
    await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
  }
});

describe('payout options (db)', () => {
  it('takes country and currency from the claim', async () => {
    const o = await PayoutFlowService.payoutOptions(userId, releaseId);
    expect(o.destination).toEqual({ country: 'IN', currency: 'INR' });
    expect(o.amountEur).toBe(3835.62);
    expect(o.methods.map((m) => m.route)).toEqual(['B', 'C', 'A']);
    expect(o.quote).toMatchObject({ estimate: 374030.48, costEur: 57.53 });
  });

  it('staff clear an unclear destination; the client is asked once', async () => {
    const o = await PayoutFlowService.chooseDestination(userId, releaseId, {
      country: 'PH',
      currency: 'PHP',
    });
    expect(o.methods[0]).toEqual({ route: 'B', state: 'check' });
    expect(o.quote).toBeNull();
    await PayoutFlowService.payoutOptions(userId, releaseId);
    expect(await tasks('open')).toHaveLength(1);
    await expect(
      PayoutFlowService.saveBankDetails(userId, releaseId, 'B', inr)
    ).rejects.toMatchObject({ code: 'method_unavailable' });

    await PayoutFlowService.clearDestination(releaseId, { id: adminId });
    expect(await tasks('open')).toHaveLength(0);
    expect(await tasks('done')).toHaveLength(1);
    const after = await PayoutFlowService.payoutOptions(userId, releaseId);
    expect(after.methods[0]).toEqual({ route: 'B', state: 'ready' });
    // Another destination is not covered by that clearance.
    const usd = await PayoutFlowService.chooseDestination(userId, releaseId, {
      country: 'PH',
      currency: 'USD',
    });
    expect(usd.methods[0].state).toBe('check');
  });

  it('offers nothing for a country under review and keeps the choice', async () => {
    const o = await PayoutFlowService.chooseDestination(userId, releaseId, {
      country: 'RU',
      currency: 'EUR',
    });
    expect(o).toMatchObject({
      restricted: true,
      methods: [],
      destination: { country: 'RU', currency: 'EUR' },
    });
    await expect(
      PayoutFlowService.saveBankDetails(userId, releaseId, 'A', {
        ...inr,
        account: 'DE89370400440532013000',
      })
    ).rejects.toMatchObject({ code: 'method_unavailable' });
  });

  it('switching the method leaves nothing of the other one behind', async () => {
    await PayoutFlowService.chooseDestination(userId, releaseId, {
      country: 'IN',
      currency: 'INR',
    });
    await PayoutFlowService.saveBankDetails(userId, releaseId, 'C', {
      ...inr,
      bic: 'HDFCINBB',
      bankStreet: '12 Example Road',
      bankCity: 'Chennai',
      bankPostalCode: '600001',
      eurConfirmed: true,
    });
    let r = await row();
    expect(r.route).toBe('C');
    expect(r.account?.routingValue).toBeNull();
    expect(r.account?.bankAddress?.city).toBe('Chennai');
    expect(r.routeChoice?.eurReceiptConfirmedAt).toBeTruthy();
    await PayoutFlowService.saveBankDetails(userId, releaseId, 'B', inr);
    r = await row();
    expect(r.route).toBe('B');
    expect(r.account).not.toHaveProperty('bankAddress');
    expect(r.account?.bic).toBeNull();
    expect(r.routeChoice?.quote?.estimate).toBe(374030.48);
    expect(r.routeChoice?.eurReceiptConfirmedAt).toBeNull();
  });

  it('refuses managed conversion while no rate is available', async () => {
    rate.value = null;
    const o = await PayoutFlowService.payoutOptions(userId, releaseId);
    expect(o.quote).toBeNull();
    await expect(
      PayoutFlowService.saveBankDetails(userId, releaseId, 'B', inr)
    ).rejects.toMatchObject({ code: 'quote_unavailable' });
    rate.value = 99;
  });

  it('never overwrites a release that changed while the rate was read', async () => {
    const before = await row();
    vi.mocked(ecb.ecbReferenceRate).mockImplementationOnce(async () => {
      await db
        .update(payoutReleases)
        .set({ status: 'signed', signedAt: new Date() })
        .where(eq(payoutReleases.id, releaseId));
      return { rate: 99, date: todayBerlin() };
    });
    await expect(
      PayoutFlowService.saveBankDetails(userId, releaseId, 'B', {
        ...inr,
        account: '50100999999999',
      })
    ).rejects.toMatchObject({ status: 409 });
    expect((await row()).account).toEqual(before.account);
    await db
      .update(payoutReleases)
      .set({ status: 'open', signedAt: null })
      .where(eq(payoutReleases.id, releaseId));
    // Changed, but still open: the same.
    vi.mocked(ecb.ecbReferenceRate).mockImplementationOnce(async () => {
      await db
        .update(payoutReleases)
        .set({ updatedAt: new Date(Date.now() + 5000) })
        .where(eq(payoutReleases.id, releaseId));
      return { rate: 99, date: todayBerlin() };
    });
    await expect(
      PayoutFlowService.saveBankDetails(userId, releaseId, 'B', inr)
    ).rejects.toMatchObject({ code: 'release_changed' });
  });

  it('a review covers only the bank details staff had on screen', async () => {
    const seen = (await row()).accountConfirmedAt!.toISOString();
    await PayoutFlowService.saveBankDetails(userId, releaseId, 'B', inr);
    await expect(
      PayoutFlowService.clearReview(releaseId, { id: adminId }, seen)
    ).rejects.toMatchObject({ code: 'details_changed' });
    const now = (await row()).accountConfirmedAt!.toISOString();
    await PayoutFlowService.clearReview(releaseId, { id: adminId }, now);
    expect((await row()).reviewRequired).toBe(false);
  });

  it('needs the funding account, then signs only the reviewed estimate', async () => {
    if (!hadCollection) {
      const before = await PayoutFlowService.previewZe(userId, releaseId);
      expect(before.blockers).toContain('funding_account_missing');
      expect(before.text).toBeNull();
      await db.insert(payoutAccounts).values({
        key: 'summitfx_collection',
        holder: 'Example Payments Ltd',
        iban: 'DE89 3704 0044 0532 0130 00',
      } as typeof payoutAccounts.$inferInsert);
      clearPayoutAccountCache();
    }
    const flagged = await row();
    if (flagged.reviewRequired)
      await PayoutFlowService.clearReview(releaseId, { id: adminId });
    const shown = await PayoutFlowService.previewZe(userId, releaseId);
    expect(shown.blockers).toEqual([]);
    expect(shown.estimateChanged).toBe(false);
    expect(shown.text!.english.flatMap((s) => s.lines).join('\n')).toContain(
      'INR 374,030.48'
    );

    // A day later at another rate: the old text cannot be signed.
    const r = await row();
    await db
      .update(payoutReleases)
      .set({
        routeChoice: {
          ...r.routeChoice!,
          quote: {
            ...r.routeChoice!.quote!,
            expiresAt: '2026-01-01T00:00:00.000Z',
          },
        },
      })
      .where(eq(payoutReleases.id, releaseId));
    rate.value = 98;
    await expect(
      PayoutFlowService.sign(userId, releaseId, {
        signatureDataUrl: png(),
        ip: null,
        version: shown.version!,
      })
    ).rejects.toMatchObject({ code: 'instruction_changed' });
    const fresh = await PayoutFlowService.previewZe(userId, releaseId);
    expect(fresh.quote?.referenceRate).toBe(98);
    expect(fresh.version).not.toBe(shown.version);
    // Two clicks at once: one signed instruction.
    const both = await Promise.all(
      [1, 2].map(() =>
        PayoutFlowService.sign(userId, releaseId, {
          signatureDataUrl: png(),
          ip: null,
          version: fresh.version!,
        })
      )
    );
    expect(both.map((b) => b.release.status)).toEqual(['signed', 'signed']);
    const signed = await row();
    expect(signed.auditRecord).toMatchObject({
      documentVersion: fresh.version,
      route: 'B',
    });
  });
});
