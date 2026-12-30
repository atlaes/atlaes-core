/**
 * Payment confirmations (spec v1.5, screen 6): the bank's or TransferMate's
 * evidence of a transfer to the client. It stays private until staff have
 * checked the document against the recorded transfer and publish it; the
 * client is then notified once per payout.
 *
 * One confirmation per transfer part. Withdrawing one (wrong document,
 * returned payment) keeps it on file and lets a new one notify again.
 */

import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  payoutConfirmations,
  payoutReleases,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { round2 } from '../drv-pack/fee';
import { clientTransfer, type ClientTransfer } from '../payout-queue/lines';
import { isIsoDate, todayBerlin, type IsoDate } from './deadlines';
import { clientDueEur } from './due';
import { normaliseCurrency } from './currency-routing';

export type ConfirmationRow = typeof payoutConfirmations.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

/** The transfer on record that a confirmation has to match. */
export interface TransferFactsRecord {
  /** Managed conversion: evidence shows the destination amount. */
  converted: boolean;
  /** Euros of this part (managed: the full amount converted). */
  amountEur: number;
  /** What was sent to the client's bank; null while not recorded. */
  amount: number | null;
  currency: string | null;
  date: IsoDate | null;
}

/** Rounding of the destination amount against euros times the rate. */
const RATE_TOLERANCE = 0.002;

/** Why this evidence cannot be published; empty = it matches. */
export function confirmationProblems(
  c: Pick<ConfirmationRow, 'amount' | 'currency' | 'transferDate' | 'rate'>,
  t: TransferFactsRecord,
  duplicate: 'file' | 'reference' | null = null
): string[] {
  const out: string[] = [];
  if (t.date === null || t.amount === null) {
    out.push('The transfer to the client is not recorded as sent yet.');
  } else {
    if (round2(Number(c.amount)) !== round2(t.amount))
      out.push(
        `The amount differs from the recorded transfer (${t.amount.toFixed(2)} ${t.currency}).`
      );
    if (c.currency !== t.currency)
      out.push(`The currency differs from the recorded one (${t.currency}).`);
    if (c.transferDate !== t.date)
      out.push(
        `The transfer date differs from the recorded one (${t.date.split('-').reverse().join('.')}).`
      );
  }
  if (t.converted) {
    const rate = c.rate === null ? null : Number(c.rate);
    if (!rate) out.push('The exchange rate used is missing.');
    else {
      const expected = t.amountEur * rate;
      if (
        Math.abs(expected - Number(c.amount)) >
        Math.max(1, expected * RATE_TOLERANCE)
      )
        out.push(
          `EUR ${t.amountEur.toFixed(2)} at this rate gives ${expected.toFixed(2)}, not the amount sent. Check that the full amount was converted.`
        );
    }
  }
  if (duplicate === 'file')
    out.push('The same file is already on file for another transfer.');
  if (duplicate === 'reference')
    out.push('Another transfer has the same reference and amount.');
  return out;
}

export function transferRecord(
  r: Pick<
    ReleaseRow,
    | 'route'
    | 'clientAmountEur'
    | 'onwardAmount'
    | 'onwardCurrency'
    | 'onwardTransferDate'
  > &
    Partial<Pick<ReleaseRow, 'returnShortfallEur'>>,
  transfer: ClientTransfer | null,
  part: number
): TransferFactsRecord {
  if (r.route === 'B')
    return {
      converted: true,
      amountEur: clientDueEur(r),
      amount: r.onwardAmount === null ? null : Number(r.onwardAmount),
      currency: r.onwardCurrency ?? null,
      date: r.onwardTransferDate ?? null,
    };
  const p = transfer?.parts.find((x) => x.part === part);
  return {
    converted: false,
    amountEur: p?.amount ?? 0,
    amount: p?.paidOn ? p.amount : null,
    currency: 'EUR',
    date: p?.paidOn ?? null,
  };
}

/** How many confirmations a payout needs. */
export const partsToConfirm = (
  r: Pick<ReleaseRow, 'route'>,
  t: ClientTransfer | null
): number => (r.route === 'B' ? 1 : (t?.parts.length ?? 1));

/** Every transfer of the payout has a published confirmation. */
export function fullyConfirmed(
  r: Pick<ReleaseRow, 'id' | 'route'>,
  t: ClientTransfer | null,
  rows: readonly ConfirmationRow[]
): boolean {
  const done = new Set(
    rows
      .filter((c) => c.releaseId === r.id && c.publishedAt && !c.withdrawnAt)
      .map((c) => c.part)
  );
  for (let p = 1; p <= partsToConfirm(r, t); p++)
    if (!done.has(p)) return false;
  return true;
}

export interface PayoutDelay {
  reason: string;
  updateBy: IsoDate;
}

/**
 * The delay the client is told about. While a missing payment is being
 * investigated, only a date set since then counts.
 */
export function activeDelay(
  r: Pick<
    ReleaseRow,
    | 'delayReason'
    | 'delayUpdateBy'
    | 'delaySetAt'
    | 'receiptStatus'
    | 'receiptStatusAt'
  >
): PayoutDelay | null {
  if (!r.delayReason || !r.delayUpdateBy) return null;
  if (
    r.receiptStatus === 'not_received' &&
    (!r.delaySetAt || !r.receiptStatusAt || r.delaySetAt < r.receiptStatusAt)
  )
    return null;
  return { reason: r.delayReason, updateBy: r.delayUpdateBy };
}

export class PayoutConfirmationService {
  /** Current confirmations, by part. */
  static async forReleases(ids: string[]): Promise<ConfirmationRow[]> {
    if (!ids.length) return [];
    return db
      .select()
      .from(payoutConfirmations)
      .where(
        and(
          inArray(payoutConfirmations.releaseId, ids),
          isNull(payoutConfirmations.withdrawnAt)
        )
      )
      .orderBy(asc(payoutConfirmations.part));
  }

  static async problems(
    c: ConfirmationRow,
    r: ReleaseRow,
    t: ClientTransfer | null
  ): Promise<string[]> {
    const others = await db
      .select({
        sha256: payoutConfirmations.sha256,
        reference: payoutConfirmations.reference,
        amount: payoutConfirmations.amount,
      })
      .from(payoutConfirmations)
      .where(
        and(
          isNull(payoutConfirmations.withdrawnAt),
          ne(payoutConfirmations.id, c.id)
        )
      );
    const duplicate = others.some((o) => o.sha256 === c.sha256)
      ? 'file'
      : others.some(
            (o) =>
              o.reference.toLowerCase() === c.reference.toLowerCase() &&
              o.amount === c.amount
          )
        ? 'reference'
        : null;
    return confirmationProblems(c, transferRecord(r, t, c.part), duplicate);
  }

  static async transferOf(releaseId: string): Promise<ClientTransfer | null> {
    return clientTransfer(
      await db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, releaseId))
    );
  }

  /** Stores evidence privately; it replaces one not yet published. */
  static async add(
    releaseId: string,
    input: ConfirmationInput & {
      part: number;
      documentId: string;
      bytes: Buffer;
    },
    actorId: string
  ): Promise<ConfirmationRow> {
    return db.transaction(async (tx) => {
      await tx
        .update(payoutConfirmations)
        .set({ withdrawnAt: new Date(), withdrawnBy: actorId })
        .where(
          and(
            eq(payoutConfirmations.releaseId, releaseId),
            eq(payoutConfirmations.part, input.part),
            isNull(payoutConfirmations.withdrawnAt),
            isNull(payoutConfirmations.publishedAt)
          )
        );
      const [row] = await tx
        .insert(payoutConfirmations)
        .values({
          releaseId,
          part: input.part,
          documentId: input.documentId,
          sha256: createHash('sha256').update(input.bytes).digest('hex'),
          amount: input.amount.toFixed(2),
          currency: input.currency,
          reference: input.reference,
          transferDate: input.transferDate,
          rate: input.rate === null ? null : String(input.rate),
          chargesEur:
            input.chargesEur === null ? null : input.chargesEur.toFixed(2),
          uploadedBy: actorId,
        })
        .returning();
      return row;
    });
  }

  static async markPublished(
    id: string,
    actorId: string,
    proof = false
  ): Promise<boolean> {
    const [row] = await db
      .update(payoutConfirmations)
      .set({ publishedAt: new Date(), publishedBy: actorId, proof })
      .where(
        and(
          eq(payoutConfirmations.id, id),
          isNull(payoutConfirmations.publishedAt),
          isNull(payoutConfirmations.withdrawnAt)
        )
      )
      .returning({ id: payoutConfirmations.id });
    return !!row;
  }

  /**
   * Takes confirmations back. The notice of a published one is freed, so
   * its replacement notifies the client again.
   */
  static async withdraw(
    releaseId: string,
    where: { id?: string; part?: number },
    actorId: string | null
  ): Promise<number> {
    const rows = await db
      .update(payoutConfirmations)
      .set({ withdrawnAt: new Date(), withdrawnBy: actorId })
      .where(
        and(
          eq(payoutConfirmations.releaseId, releaseId),
          isNull(payoutConfirmations.withdrawnAt),
          where.id ? eq(payoutConfirmations.id, where.id) : undefined,
          where.part ? eq(payoutConfirmations.part, where.part) : undefined
        )
      )
      .returning({ publishedAt: payoutConfirmations.publishedAt });
    if (rows.some((r) => r.publishedAt))
      await this.freeNotices(releaseId, ['E4']);
    return rows.length;
  }

  /** Lets a transfer notice go out again; the sent mail stays on record. */
  static async freeNotices(
    releaseId: string,
    keys: ('E4' | 'E4D')[]
  ): Promise<number> {
    let n = 0;
    for (const k of keys) {
      const freed = await db
        .update(payoutEmailLog)
        .set({ eventKey: `${k}:${releaseId}:withdrawn:${Date.now()}` })
        .where(eq(payoutEmailLog.eventKey, `${k}:${releaseId}`))
        .returning({ id: payoutEmailLog.id });
      n += freed.length;
    }
    return n;
  }

  /**
   * The law firm took back a client transfer it had recorded. If the
   * client was already told it was on its way, the payout is under
   * investigation until it is sent again.
   */
  static async onClientLineReopened(
    releaseId: string,
    part: number,
    actorId: string
  ): Promise<void> {
    // Was the client told? Asked first: the withdrawal below may free E4.
    const told = await db
      .select({ id: payoutEmailLog.id })
      .from(payoutEmailLog)
      .where(
        inArray(payoutEmailLog.eventKey, [
          `E4:${releaseId}`,
          `E4D:${releaseId}`,
        ])
      )
      .limit(1);
    await this.withdraw(releaseId, { part }, actorId);
    await db
      .update(payoutReleases)
      .set({ expectedArrivalDate: null, updatedAt: new Date() })
      .where(eq(payoutReleases.id, releaseId));
    await this.freeNotices(releaseId, ['E4D', 'E4']);
    if (!told.length) return;
    await db
      .update(payoutReleases)
      .set({
        receiptStatus: 'not_received',
        receiptStatusAt: new Date(),
        delayReason: null,
        delayUpdateBy: null,
        updatedAt: new Date(),
      })
      .where(eq(payoutReleases.id, releaseId));
  }

  /**
   * A transfer to the client went out: one that had come back is no longer
   * missing, and an arrival date entered for the first part of two does
   * not speak for the second.
   */
  static async onClientTransferSent(
    releaseId: string,
    part = 1
  ): Promise<void> {
    if (part > 1)
      await db
        .update(payoutReleases)
        .set({ expectedArrivalDate: null, updatedAt: new Date() })
        .where(eq(payoutReleases.id, releaseId));
    await db
      .update(payoutReleases)
      .set({
        receiptStatus: null,
        receiptStatusAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.receiptStatus, 'not_received')
        )
      );
  }
}

export interface ConfirmationInput {
  amount: number;
  currency: string;
  reference: string;
  transferDate: IsoDate;
  rate: number | null;
  chargesEur: number | null;
}

/** Form values as staff type them from the document. */
export function parseConfirmation(
  input: {
    amount: number | null;
    currency: string | null;
    reference: string | null;
    transferDate: string | null;
    rate: number | null;
    chargesEur: number | null;
  },
  converted: boolean
): { ok: false; error: string } | { ok: true; value: ConfirmationInput } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!input.amount || !(input.amount > 0))
    return fail('Enter the amount shown on the confirmation');
  const currency = normaliseCurrency(input.currency ?? 'EUR');
  if (!/^[A-Z]{3}$/.test(currency)) return fail('Invalid currency');
  const reference = input.reference?.trim() ?? '';
  if (!reference) return fail('Enter the transfer reference');
  if (reference.length > 140) return fail('The reference is too long');
  if (!input.transferDate || !isIsoDate(input.transferDate))
    return fail('Enter the transfer date');
  if (input.transferDate > todayBerlin())
    return fail('The transfer date is in the future');
  if (converted && !(input.rate && input.rate > 0))
    return fail('Enter the exchange rate used');
  if (input.chargesEur !== null && !(input.chargesEur >= 0))
    return fail('Invalid charges');
  return {
    ok: true,
    value: {
      amount: round2(input.amount),
      currency,
      reference,
      transferDate: input.transferDate,
      rate: converted ? input.rate : null,
      chargesEur: input.chargesEur,
    },
  };
}
