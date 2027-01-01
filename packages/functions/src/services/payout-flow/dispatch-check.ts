/**
 * GPR, managed conversion, with the SummitFX portal switched off: what must
 * be true before staff record that SummitFX paid the client. The portal
 * checks the same itself. A manager who records what had left before a hold
 * (bank-change.ts) is not stopped here: that is a fact, not a plan.
 */

import { and, eq } from 'drizzle-orm';
import type { db } from '../../utils/db';
import type { PayoutAccount } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { clientTransfer } from '../payout-queue/lines';
import { PayoutFlowError } from '.';
import { normaliseCurrency } from './currency-routing';

/** Call it in the saving transaction, with the release locked. */
export async function assertDispatchAllowed(
  tx: Pick<typeof db, 'select'>,
  release: { id: string; account: PayoutAccount | null },
  recorded: { onwardOn: string | null; currency: string | null },
  /** The currency being saved; null: it is not changed. */
  currency: string | null
): Promise<void> {
  // A correction may leave an older, different record as it is.
  const signedFor = release.account?.currency
    ? normaliseCurrency(release.account.currency)
    : null;
  if (currency && currency !== signedFor && currency !== recorded.currency)
    throw new PayoutFlowError(
      signedFor
        ? `The client signed for a payment in ${signedFor}, not in ${currency}. Nothing was saved. If SummitFX paid in another currency, ask a manager before anything else happens.`
        : 'The signed payment instruction names no currency. Nothing was saved; ask a manager.',
      409,
      'currency_mismatch'
    );
  if (recorded.onwardOn) return;
  const lines = await tx
    .select()
    .from(payoutLines)
    .where(
      and(
        eq(payoutLines.payoutReleaseId, release.id),
        eq(payoutLines.kind, 'client')
      )
    );
  if (!clientTransfer(lines)?.completedOn)
    throw new PayoutFlowError(
      'The law firm’s transfer to SummitFX is not recorded as paid yet, so SummitFX cannot have paid the client. Record the payment to the client after that.',
      409,
      'funding_missing'
    );
}
