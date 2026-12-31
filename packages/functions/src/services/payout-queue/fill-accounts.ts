/**
 * Transfer lines created before ATLAES had entered an account or before the
 * invoice had its number hold a note instead of the value (lines.ts,
 * MISSING). The firm cannot send or record them. Once the value exists it
 * is written on the open line; the partner's account only once staff have
 * confirmed its holder, as for the signature (funding_holder_unverified).
 */

import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { db } from '../../utils/db';
import { atlaesAccount } from './config';
import { confirmedCollection } from './current-accounts';
import { MISSING } from './lines';

export async function fillMissingValues(firmId: string): Promise<void> {
  const open = and(
    eq(payoutLines.lawFirmId, firmId),
    eq(payoutLines.status, 'open')
  );
  const rows = await db
    .select({
      account: payoutLines.account,
      reference: payoutLines.reference,
      releaseId: payoutLines.payoutReleaseId,
    })
    .from(payoutLines)
    .where(open);
  if (rows.some((l) => l.account === MISSING.atlaesIban)) {
    const a = await atlaesAccount();
    if (a.iban)
      await db
        .update(payoutLines)
        .set({ recipient: a.holder, account: a.iban, bic: a.bic, bank: a.bank })
        .where(and(open, eq(payoutLines.account, MISSING.atlaesIban)));
  }
  if (rows.some((l) => l.account === MISSING.collection)) {
    const a = await confirmedCollection();
    if (a)
      await db
        .update(payoutLines)
        .set({
          recipient: a.holder,
          account: a.iban,
          bic: a.bic,
          bank: a.bank ?? null,
          ...(a.reference ? { reference: a.reference } : {}),
        })
        .where(and(open, eq(payoutLines.account, MISSING.collection)));
  }
  const pending = rows
    .filter((l) => l.reference === MISSING.invoice)
    .map((l) => l.releaseId);
  if (!pending.length) return;
  const numbers = await db
    .select({ id: payoutReleases.id, number: payoutReleases.invoiceNumber })
    .from(payoutReleases)
    .where(
      and(
        inArray(payoutReleases.id, pending),
        isNotNull(payoutReleases.invoiceNumber)
      )
    );
  for (const r of numbers)
    await db
      .update(payoutLines)
      .set({ reference: r.number as string })
      .where(
        and(
          open,
          eq(payoutLines.payoutReleaseId, r.id),
          eq(payoutLines.reference, MISSING.invoice)
        )
      );
}
