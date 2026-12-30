/**
 * Additional awards against PostgreSQL (spec v1.5): the first payout stays
 * as it is, a further decision and its credit become their own release, and
 * the client hears of it only once staff know what is newly payable.
 */
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { clearPayoutAccountCache } from '../payout-accounts';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  payoutLines,
} from '../../drizzle/schema/payout-queue';
import * as s3 from '../../utils/s3';
import { PayoutQueueService } from '../payout-queue';
import { FundsService } from '../payout-queue/funds';
import { DEFAULT_LAW_FIRM_ID } from '../law-firm';
import { PayoutFlowService } from '.';
import { PayoutEscrowService } from './escrow';
import { todayBerlin } from './deadlines';

const tag = Math.random().toString(36).slice(2, 8);
let userId = '';
let adminId = '';
let claimId = '';
const ids: string[] = [];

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
  for (let i = 0; i < w * h; i++)
    if ((i * 7919) % 13 < 3)
      raw[Math.floor(i / w) * (w * 4 + 1) + 1 + (i % w) * 4 + 3] = 255;
  return (
    'data:image/png;base64,' +
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]).toString('base64')
  );
}

const admin = () => ({ id: adminId });
const decide = (refundAmountEur: number) =>
  PayoutFlowService.recordDecision(
    claimId,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: todayBerlin(),
      decisionDate: todayBerlin(),
      refundAmountEur,
      runExtraction: false,
      confirmRefundDecision: true,
    },
    admin()
  );
const credit = async (amountEur: number) => {
  const r = await FundsService.recordFundsReceived({
    claimId,
    amountEur,
    valueDate: todayBerlin(),
    actorId: adminId,
  });
  ids.push(r.payoutReleaseId);
  return r;
};
const state = () => PayoutFlowService.getClientState(userId);
const release = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
const adminRelease = async (id: string) => {
  const v = await PayoutEscrowService.adminView(claimId);
  return {
    decision: v.decision,
    release: v.releases.find((r) => r.releaseId === id)!,
  };
};
const sign = async (id: string) => {
  await PayoutFlowService.chooseDestination(userId, id, {
    country: 'DE',
    currency: 'EUR',
  });
  const saved = await PayoutFlowService.saveBankDetails(userId, id, 'A', {
    accountHolder: 'Mei Tanaka',
    bank: 'Example Bank',
    account: 'DE89 3704 0044 0532 0130 00',
  } as never);
  expect(saved.validation.errors).toEqual({});
  if (saved.release.reviewRequired)
    await PayoutFlowService.clearReview(id, admin());
  const z = await PayoutFlowService.previewZe(userId, id);
  expect(z.blockers).toEqual([]);
  await PayoutFlowService.sign(userId, id, {
    signatureDataUrl: png(),
    ip: null,
    version: z.version!,
  });
  return z.text!.german.flatMap((s) => s.lines);
};
const lines = (id: string) =>
  db.select().from(payoutLines).where(eq(payoutLines.payoutReleaseId, id));

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02 1001 0010 0006 8201 01';
  // Another file may have cached "no ATLAES account" in this worker.
  clearPayoutAccountCache();
  const [u, a] = await db
    .insert(users)
    .values([
      { email: `award-client-${tag}@example.com`, emailVerified: true },
      {
        email: `award-admin-${tag}@example.com`,
        emailVerified: true,
        role: 'admin',
      },
    ])
    .returning();
  userId = u.id;
  adminId = a.id;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Mei',
      lastName: 'Tanaka',
      currentCountry: 'Germany',
      bankCountry: 'Germany',
      preferredCurrency: 'EUR',
      iban: 'DE89370400440532013000',
      lawFirmRef: `T-${tag}`,
      deregistrationSurcharge: true,
    })
    .returning();
  claimId = c.id;
  const d = await decide(24000);
  await credit(24000);
  await PayoutFlowService.setInvoiceNumber(ids[0], `TEST-${tag}-1`);
  await PayoutFlowService.confirmDecision(userId, d.id);
  await sign(ids[0]);
});

afterAll(async () => {
  if (!claimId) return;
  await db.delete(payoutLines).where(eq(payoutLines.claimId, claimId));
  await db.delete(invoices).where(eq(invoices.claimId, claimId));
  await db.delete(fundsReceipts).where(eq(fundsReceipts.claimId, claimId));
  await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
});

describe('additional award (db)', () => {
  let further = '';

  it('a first payout has no history and no additional labels', async () => {
    const s = await state();
    expect(s.release).toMatchObject({ status: 'signed', additional: false });
    expect(s.history).toEqual([]);
    expect(await release(ids[0])).toMatchObject({
      feeEur: '2390.00',
      previousReleaseId: null,
      priorFees: null,
    });
  });

  it('records the further credit against the fees already charged', async () => {
    const r = await credit(3000);
    expect(r.split).toMatchObject({
      fee: 160,
      capped: true,
      lawFirmFee: 0,
      deregistrationSurcharge: 0,
      clientAmount: 2840,
    });
    expect(r.amountMismatch).toBe(false);
    expect(r.receipt).toMatchObject({ fee: '160.00', clientAmount: '2840.00' });
    expect(await release(ids[1])).toMatchObject({
      feeEur: '160.00',
      previousReleaseId: ids[0],
      priorFees: { percentageFee: 2340, lawFirmFee: 178.5, deregistration: 50 },
      matchedAt: null,
    });
    // The client still sees the first payout only.
    const s = await state();
    expect(s.release?.id).toBe(ids[0]);
    expect(s.history).toEqual([]);
    expect((await adminRelease(ids[1])).release.readiness.gap).toBe(
      'decision_paid'
    );
  });

  it('waits for staff to say what the further amount stands for', async () => {
    further = (await decide(27000)).id;
    const v = await adminRelease(ids[1]);
    expect(v.release.readiness.gap).toBe('award_unclear');
    expect(v.decision?.award).toMatchObject({
      state: 'unclear',
      basis: null,
      suggestedPriorEur: 24000,
    });
    await expect(
      PayoutFlowService.matchRelease(ids[1], { note: 'looks right' }, admin())
    ).rejects.toMatchObject({ code: 'award_unclear' });
    expect((await state()).release?.id).toBe(ids[0]);
    await expect(
      PayoutFlowService.updateDecision(
        claimId,
        further,
        { awardBasis: 'cumulative', priorAwardEur: 27000 },
        admin()
      )
    ).rejects.toThrow(/higher than/);
    await expect(
      PayoutFlowService.updateDecision(
        claimId,
        further,
        { awardBasis: 'cumulative' },
        admin()
      )
    ).rejects.toThrow();
  });

  it('opens once the difference matches the credit', async () => {
    await PayoutFlowService.updateDecision(
      claimId,
      further,
      { awardBasis: 'cumulative', priorAwardEur: 24000 },
      admin()
    );
    expect(await release(ids[1])).toMatchObject({
      decisionId: further,
      matchedBy: 'auto',
    });
    const s = await state();
    expect(s.tasks[0]).toMatchObject({
      kind: 'review_decision',
      title: 'Review additional refund',
    });
    expect(s.decision?.award).toEqual({
      priorEur: 24000,
      totalEur: 27000,
      additionalEur: 3000,
    });
    expect(s.release).toMatchObject({ id: ids[1], additional: true });
    expect(s.release?.breakdown?.rows.map((r) => r.label)).toEqual([
      'Additional refund amount',
      'Service fee (capped, including VAT)',
      'Amount available for payout',
    ]);
    expect(s.history).toMatchObject([
      {
        releaseId: ids[0],
        additional: false,
        amountEur: 21610,
        open: null,
        transfer: { releaseId: ids[0], stage: 'queued' },
      },
      {
        releaseId: ids[1],
        additional: true,
        amountEur: 2840,
        open: 'review',
        transfer: null,
      },
    ]);
  });

  it('gets its own instruction and transfers', async () => {
    const before = await release(ids[0]);
    await PayoutFlowService.confirmDecision(userId, further);
    expect((await state()).tasks[0].title).toBe(
      'Release your additional refund'
    );
    expect((await release(ids[1])).invoiceNumber).toBeNull();
    expect((await state()).release?.blockers).toContain('invoice_missing');
    await PayoutFlowService.setInvoiceNumber(ids[1], `TEST-${tag}-2`);
    const text = await sign(ids[1]);
    expect(text).toContain('Zusätzlicher Erstattungsbetrag · 3.000,00 EUR');
    expect(text.filter((l) => /^\d\. /.test(l))).toEqual([
      '1. Überweisung an ATLAES GmbH · 160,00 EUR',
      '2. Auszahlung des Restbetrags · 2.840,00 EUR',
    ]);
    expect(
      (await lines(ids[1])).map((l) => [l.kind, Number(l.amount)]).sort()
    ).toEqual([
      ['atlaes', 160],
      ['client', 2840],
    ]);
    expect(await release(ids[0])).toEqual(before);
    await expect(
      PayoutFlowService.updateDecision(
        claimId,
        further,
        { awardBasis: 'additional', priorAwardEur: 24000 },
        admin()
      )
    ).rejects.toMatchObject({ code: 'decision_paid' });
  });

  it('the law firm opens the documents of the payout it pays', async () => {
    const spy = vi
      .spyOn(s3, 'getPresignedUrl')
      .mockImplementation(async (key: string) => key);
    await db
      .update(payoutLines)
      .set({ lawFirmId: DEFAULT_LAW_FIRM_ID })
      .where(eq(payoutLines.claimId, claimId));
    const open = async (releaseId: string, kind: 'ze' | 'bescheid') =>
      (await PayoutQueueService.getDownload({
        firmId: DEFAULT_LAW_FIRM_ID,
        claimId,
        releaseId,
        kind,
        actorId: adminId,
      }))!.url;
    for (const id of ids.slice(0, 2)) {
      expect(await open(id, 'ze')).toBe((await release(id)).zeS3Key);
    }
    expect(await open(ids[0], 'bescheid')).not.toBe(
      await open(ids[1], 'bescheid')
    );
    spy.mockRestore();
  });

  it('records the same money once, also at the same moment', async () => {
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId,
        caseType: 'drv_refund',
        status: 'draft',
        firstName: 'Mei',
        lastName: 'Tanaka',
      })
      .returning();
    const record = () =>
      PayoutFlowService.onFundsRecorded(c.id, {
        amountEur: 900,
        valueDate: todayBerlin(),
      });
    const done = await Promise.allSettled([record(), record(), record()]);
    expect(done.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await PayoutFlowService.releases(c.id)).toHaveLength(1);
    await db.delete(claimsTable).where(eq(claimsTable.id, c.id));
  });

  it('needs no invoice once the cap is used up', async () => {
    const d = await decide(500);
    const r = await credit(500);
    expect(r.split).toMatchObject({ fee: 0, clientAmount: 500 });
    expect(r.invoiceStatus).toBeNull();
    await PayoutFlowService.updateDecision(
      claimId,
      d.id,
      { awardBasis: 'additional', priorAwardEur: 27000 },
      admin()
    );
    const v = await adminRelease(ids[2]);
    expect(v.release).toMatchObject({
      invoiceNeeded: false,
      additional: {
        priorFees: {
          percentageFee: 2500,
          lawFirmFee: 178.5,
          deregistration: 50,
        },
      },
    });
    await PayoutFlowService.confirmDecision(userId, d.id);
    const text = await sign(ids[2]);
    expect(text.filter((l) => /^\d\. /.test(l))).toEqual([
      '1. Auszahlung des Restbetrags · 500,00 EUR',
    ]);
    expect((await lines(ids[2])).map((l) => l.kind)).toEqual(['client']);
    expect((await state()).history).toHaveLength(3);
  });
});
