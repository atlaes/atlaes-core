/**
 * ATLAES and the payment partner (route B) are paid to the account that is
 * in Settings when the transfer is recorded. The open line keeps the
 * account it was queued with, so that a change can be told: the firm sees
 * the current account with a notice and confirms it with the save, which
 * writes it on the line. Recorded transfers are never touched. The
 * client's own account comes from the signed instruction, not from here.
 */

import type { PayoutLineRow } from '../../drizzle/schema/payout-queue';
import { db } from '../../utils/db';
import { CONVERSION_PROVIDER } from '../payout-flow/providers';
import {
  atlaesAccount,
  collectionAccount,
  type AtlaesAccount,
  type ProviderAccount,
} from './config';
import { MISSING, clientReference } from './lines';

const MISSING_VALUES = new Set<string>(Object.values(MISSING));
/** "No account": nothing can have been sent to it. */
export const hasNoAccount = (account: string): boolean =>
  MISSING_VALUES.has(account);

/** Without spaces and case: how accounts and names are compared. */
export const plain = (v: string | null | undefined) =>
  (v ?? '').replace(/\s+/g, '').toUpperCase();

export interface AccountsNow {
  atlaes: AtlaesAccount;
  /** Null as long as staff have not confirmed who holds it. */
  collection: ProviderAccount | null;
}

/** The partner's account, only once its holder is confirmed. */
export async function confirmedCollection(
  tx: Pick<typeof db, 'select'> = db
): Promise<ProviderAccount | null> {
  const a = await collectionAccount('summitfx_collection', tx);
  return a?.holderVerified ? a : null;
}

export const accountsNow = async (
  tx: Pick<typeof db, 'select'> = db
): Promise<AccountsNow> => ({
  atlaes: await atlaesAccount(tx),
  collection: await confirmedCollection(tx),
});

/** The line with the account to use now, and whether that is another one. */
export function withCurrentAccount(
  line: PayoutLineRow,
  now: AccountsNow,
  clientName: string
): { line: PayoutLineRow; changed: boolean } {
  const partner = line.kind === 'client' && line.route === 'B';
  if (line.status !== 'open' || (line.kind === 'client' && !partner))
    return { line, changed: false };
  const a = partner ? now.collection : now.atlaes;
  if (!a?.iban)
    return {
      line: {
        ...line,
        recipient: partner
          ? `${CONVERSION_PROVIDER} collection account`
          : line.recipient,
        account: partner ? MISSING.collection : MISSING.atlaesIban,
        bic: null,
        bank: null,
      },
      changed: false,
    };
  const own = clientReference('').trim();
  const current: PayoutLineRow = {
    ...line,
    recipient: a.holder,
    account: a.iban,
    bic: a.bic,
    bank: a.bank ?? null,
    // To ATLAES it is the invoice number, whatever the account.
    reference: partner
      ? (now.collection?.reference ??
        (line.reference.startsWith(own)
          ? line.reference
          : clientReference(clientName)))
      : line.reference,
  };
  return {
    line: current,
    changed:
      !hasNoAccount(line.account) &&
      (['recipient', 'account', 'reference'] as const).some(
        (f) => plain(line[f]) !== plain(current[f])
      ),
  };
}
