/**
 * Client review-and-release flow against PostgreSQL: decision (E2) →
 * funds (E1) → tasks → confirm → bank details (review flag) → invoice →
 * sign → claim enters the payout queue; missing-period report.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { crc32, deflateSync } from 'zlib';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutCustomerInputs,
  payoutReleases,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { PayoutFlowService } from '.';
import { DecisionReportService } from './decision-report';
import { clearPayoutAccountCache } from '../payout-accounts';
import { OpsSettingsService, clearOpsSettingsCache } from '../ops-settings';
import { opsSettings } from '../../drizzle/schema/ops-settings';

const tag = Math.random().toString(36).slice(2, 8);
let userId = '';
let adminId = '';
let claimId = '';

/** Minimal RGBA PNG with a diagonal stroke. */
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

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02 1001 0010 0006 8201 01';
  clearPayoutAccountCache();
  const [u] = await db
    .insert(users)
    .values({ email: `p1-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [a] = await db
    .insert(users)
    .values({
      email: `p1-admin-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  userId = u.id;
  adminId = a.id;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      status: 'submitted',
      firstName: 'Joseph',
      lastName: 'Okafor',
      nationality: 'Nigeria',
      currentCountry: 'Nigeria',
      accountHolderName: 'Joseph Okafor',
      bankName: 'Commerzbank',
      iban: 'DE89370400440532013000',
      swiftBic: 'COBADEFFXXX',
      bankCountry: 'Germany',
      preferredCurrency: 'EUR',
      lawFirmRef: '06153-26',
    })
    .returning();
  claimId = c.id;
});

afterAll(async () => {
  if (!claimId) return;
  // Signing queues the payout lines (PayoutQueueService.onReleased).
  await db.delete(payoutLines).where(eq(payoutLines.claimId, claimId));
  await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
});

describe('payout flow (db)', () => {
  it('records the decision with a review date and shows the review task', async () => {
    const file = new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
      type: 'application/pdf',
    });
    const d = await PayoutFlowService.recordDecision(
      claimId,
      {
        file,
        receivedAt: '2026-09-21',
        refundAmountEur: 29601.9,
        periods: [
          {
            from: '2019-03-01',
            to: '2019-12-31',
            entgeltEur: 38250,
            contributionsEur: 3557.25,
          },
        ],
        runExtraction: false,
        confirmRefundDecision: true,
      },
      { id: adminId }
    );
    // Never calculated from the receipt date (spec v1.5).
    expect(d.formalDeadline).toEqual({ status: 'unverified', date: null });
    expect(d.clientReviewBy).toBe('2026-10-14');
    // Spec v1.5: nothing reaches the client before the funds are matched.
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.tasks).toEqual([]);
    expect(st.decision).toBeNull();
    await expect(
      PayoutFlowService.confirmDecision(userId, d.id)
    ).rejects.toMatchObject({ status: 404 });
  });

  it('records funds (E1) and opens the release task with panel C', async () => {
    const r = await PayoutFlowService.onFundsRecorded(claimId, {
      amountEur: 29601.9,
      valueDate: '2026-09-22',
    });
    expect(Number(r.clientAmountEur)).toBe(27101.9);
    // Same amount as the decision to the cent: matched automatically.
    const st = await PayoutFlowService.getClientState(userId);
    // The review comes first (spec v1.5); the payout opens after it.
    expect(st.tasks.map((t) => t.kind)).toEqual(['review_decision']);
    // One period of 3,557.25 does not explain 29,601.90: no table.
    expect(st.decision?.periodsCheck).toBe('check');
    expect(st.decision?.periods).toEqual([]);
    expect(st.release?.breakdown?.allocation).not.toBeNull();
    // Own EUR account in Germany on file.
    expect(st.release?.sepaReady).toBe(true);
    expect(st.release?.blockers).toEqual(
      expect.arrayContaining(['bank_details_missing', 'invoice_missing'])
    );
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(claim.payoutSmallRefund).toBe(false);
    expect(claim.payoutAmountMismatch).toBe(false);
  });

  it('refuses to record funds again while a release is open (409)', async () => {
    await expect(
      PayoutFlowService.onFundsRecorded(claimId, {
        amountEur: 29601.9,
        valueDate: '2026-09-23',
      })
    ).rejects.toMatchObject({ status: 409 });
    const open = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId));
    expect(open).toHaveLength(1);
  });

  it('confirms the decision', async () => {
    const st = await PayoutFlowService.getClientState(userId);
    await PayoutFlowService.confirmDecision(userId, st.decision!.id);
    await expect(
      PayoutFlowService.confirmDecision(userId, st.decision!.id)
    ).rejects.toThrow(/no longer open/);
    const after = await PayoutFlowService.getClientState(userId);
    expect(after.tasks.map((t) => t.kind)).toEqual(['release_refund']);
  });

  it('validates bank details and flags the country mismatch for review', async () => {
    const st = await PayoutFlowService.getClientState(userId);
    const bad = await PayoutFlowService.saveBankDetails(
      userId,
      st.release!.id,
      'A',
      {
        accountHolder: 'Joseph Okafor',
        bank: 'Commerzbank',
        account: 'DE89370400440532013001',
      }
    );
    expect(bad.validation.ok).toBe(false);
    const ok = await PayoutFlowService.saveBankDetails(
      userId,
      st.release!.id,
      'A',
      {
        accountHolder: 'Joseph Okafor',
        bank: 'Commerzbank',
        account: 'DE89370400440532013000',
      }
    );
    expect(ok.validation.ok).toBe(true);
    expect(ok.release.route).toBe('A');
    expect(ok.release.reviewRequired).toBe(true); // DE account, Nigerian resident
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(claim.payoutDetailsReviewRequired).toBe(true);
  });

  it('keeps a review clearance for the same account but not for a new one', async () => {
    const st = await PayoutFlowService.getClientState(userId);
    const id = st.release!.id;
    const details = {
      accountHolder: 'Joseph Okafor',
      bank: 'Commerzbank',
      account: 'DE89370400440532013000',
    };
    const flag = async () =>
      (
        await db
          .select({ f: claimsTable.payoutDetailsReviewRequired })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
      )[0].f;
    await PayoutFlowService.clearReview(id, { id: adminId });
    expect(await flag()).toBe(false);

    // Same account saved again: still reviewed.
    const same = await PayoutFlowService.saveBankDetails(
      userId,
      id,
      'A',
      details
    );
    expect(same.release.reviewRequired).toBe(false);
    expect(await flag()).toBe(false);

    // A different account: a new review, the old clearance is gone.
    const changed = await PayoutFlowService.saveBankDetails(userId, id, 'A', {
      ...details,
      account: 'DE02120300000000202051',
      bank: 'DKB',
    });
    expect(changed.validation.ok).toBe(true);
    expect(changed.release.reviewRequired).toBe(true);
    const [rel] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, id));
    expect(rel.reviewClearedAt).toBeNull();
    expect(rel.reviewClearedBy).toBeNull();
    expect(await flag()).toBe(true);
  });

  it('refuses to sign without an invoice number, then signs and releases', async () => {
    const st = await PayoutFlowService.getClientState(userId);
    const id = st.release!.id;
    await expect(
      PayoutFlowService.sign(userId, id, {
        signatureDataUrl: png(),
        ip: '203.0.113.9',
        version: '',
      })
    ).rejects.toThrow(/cannot be signed yet/);
    await PayoutFlowService.setInvoiceNumber(id, 'RE-2026-0415');
    // The changed account waits for staff, not for the client (v1.5, 3a).
    expect((await PayoutFlowService.previewZe(userId, id)).blockers).toEqual([
      'details_review',
    ]);
    await PayoutFlowService.clearReview(id, { id: adminId });
    const preview = await PayoutFlowService.previewZe(userId, id);
    expect(preview.blockers).toEqual([]);
    expect(
      (await PayoutFlowService.draftZePdf(userId, id)).length
    ).toBeGreaterThan(1000);
    // Another version than the one reviewed (old tab) is refused.
    await expect(
      PayoutFlowService.sign(userId, id, {
        signatureDataUrl: png(),
        ip: null,
        version: 'other',
      })
    ).rejects.toMatchObject({ status: 409, code: 'instruction_changed' });
    expect(preview.text!.german.flatMap((s) => s.lines).join('\n')).toContain(
      'Verwendungszweck RE-2026-0415'
    );
    // Paused by another container, so this one still has "open" cached: the
    // document already on the client's screen is refused, nothing is stored.
    expect(await OpsSettingsService.signingPaused()).toBe(false);
    await db
      .insert(opsSettings)
      .values({ key: 'payout_signing', value: { paused: true } });
    try {
      await expect(
        PayoutFlowService.sign(userId, id, {
          signatureDataUrl: png(),
          ip: null,
          version: preview.version!,
        })
      ).rejects.toMatchObject({ status: 409, code: 'signing_paused' });
      const paused = await PayoutFlowService.previewZe(userId, id);
      expect(paused).toMatchObject({
        text: null,
        version: null,
        blockers: ['signing_paused'],
      });
      const state = await PayoutFlowService.getClientState(userId);
      expect(state.release?.status).toBe('open');
      expect(state.tasks.map((t) => t.kind)).not.toContain('release_refund');
    } finally {
      await db.delete(opsSettings).where(eq(opsSettings.key, 'payout_signing'));
      clearOpsSettingsCache();
    }
    const res = await PayoutFlowService.sign(userId, id, {
      signatureDataUrl: png(),
      ip: '203.0.113.9',
      version: preview.version!,
    });
    expect(res.release.status).toBe('signed');
    // Repeated after a lost answer: the same signed instruction.
    const again = await PayoutFlowService.sign(userId, id, {
      signatureDataUrl: png(),
      ip: null,
      version: preview.version!,
    });
    expect(again.release.signedAt).toEqual(res.release.signedAt);
    const [rel] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, id));
    expect(rel.zeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect((rel.auditRecord as any).ip).toBe('203.0.113.9');
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(claim.payoutReleasedAt).toBeInstanceOf(Date);
    expect(claim.payoutReleaseId).toBe(id);
    expect(claim.payoutZeDocumentId).toBe(rel.zeDocumentId);
    expect(claim.payoutDetailsReviewRequired).toBe(false);
  });

  it('additional refund + missing-period report on a second decision', async () => {
    const r = await PayoutFlowService.onFundsRecorded(claimId, {
      amountEur: 1500,
      valueDate: '2026-11-02',
    });
    // The law firm had its share of the first payout already.
    expect(r).toMatchObject({ smallRefund: false, lawFirmFeeEur: '0.00' });
    const file = new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid2.pdf', {
      type: 'application/pdf',
    });
    const d = await PayoutFlowService.recordDecision(
      claimId,
      {
        file,
        receivedAt: '2026-01-31',
        runExtraction: false,
        confirmRefundDecision: true,
      },
      { id: adminId }
    );
    expect(d.formalDeadline).toEqual({ status: 'unverified', date: null });
    // No amount on the decision: staff enter it before anything opens.
    await expect(
      DecisionReportService.submit(userId, d.id, {
        description: 'x',
        noEvidence: true,
      })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      PayoutFlowService.matchRelease(r.id, {}, { id: adminId })
    ).rejects.toMatchObject({ code: 'award_unclear' });
    await PayoutFlowService.updateDecision(
      claimId,
      d.id,
      { refundAmountEur: 1500, awardBasis: 'additional', priorAwardEur: 4250 },
      { id: adminId }
    );
    const slip = new File([Buffer.from('%PDF-1.4\n%%EOF')], 'payslip.pdf', {
      type: 'application/pdf',
    });
    const { inputId } = await DecisionReportService.submit(userId, d.id, {
      description: 'March 2019 to August 2019 at Acme, Berlin missing',
      noEvidence: false,
      files: [slip],
    });
    const [input] = await db
      .select()
      .from(payoutCustomerInputs)
      .where(eq(payoutCustomerInputs.id, inputId));
    // Unverified: staff are told to check, no estimated date is stored.
    expect(input.objectionDeadline).toBeNull();
    expect(input.documentIds).toHaveLength(1);
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.decision?.reviewOutcome).toBe('disputed');
    expect(st.release?.breakdown?.allocation).toBeNull();
    expect(st.tasks.map((t) => t.kind)).toEqual(['release_refund']);
  });
});
