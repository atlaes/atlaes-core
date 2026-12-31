import { crc32, deflateSync } from 'zlib';
import { db } from '../utils/db';
import { payoutDecisions } from '../drizzle/schema/payout';

/**
 * A published refund decision, as staff leave it. Recorded before the
 * funds it matches them by itself (GPR invoices wait for that match).
 */
export async function publishedDecision(claimId: string, amountEur: number) {
  const today = new Date().toISOString().slice(0, 10);
  const [row] = await db
    .insert(payoutDecisions)
    .values({
      claimId,
      receivedAt: today,
      atlaesReceivedAt: today,
      clientReviewBy: today,
      refundAmountEur: amountEur.toFixed(2),
      publishedAt: new Date(),
    })
    .returning();
  return row;
}

/** Minimal RGBA PNG with a diagonal stroke. */
export function signaturePng(w = 120, h = 40): string {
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

/**
 * A payment that came back: all of it is with the law firm again, and a
 * manager lets it be sent once more.
 */
export async function resendReturned(
  claimId: string,
  releaseId: string,
  actor: { id: string }
): Promise<void> {
  const { ReturnedPaymentService } =
    await import('../services/payout-flow/returned-payments');
  const open = async () =>
    (await ReturnedPaymentService.views(claimId))[releaseId];
  await ReturnedPaymentService.check(
    claimId,
    releaseId,
    {
      location: 'law_firm',
      returnedAmount: (await open()).open!.sentEur,
      returnedOn: null,
      evidence: 'Statement of the law firm',
      atlaesError: false,
    },
    actor
  );
  const v = await open();
  await ReturnedPaymentService.authorise(
    claimId,
    releaseId,
    {
      note: 'Checked the bank details',
      bankDetailsChecked: true,
      seen: {
        returnId: v.open!.id,
        instructionVersion: v.instructionVersion,
        retryEur: v.proposedEur!,
      },
    },
    actor
  );
}
