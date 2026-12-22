import apiClient from './api';

export type PayoutAccountKey =
  | 'atlaes'
  | 'summitfx_collection'
  | 'wise_collection';

export interface PayoutAccount {
  key: PayoutAccountKey;
  source: 'admin' | 'env';
  holder: string;
  iban: string;
  bic: string | null;
  bank: string | null;
  reference: string | null;
  updatedAt: string | null;
  updatedByEmail: string | null;
  /** Staff confirmed who holds the account; null: not confirmed. */
  holderVerifiedAt: string | null;
  holderVerifiedByEmail: string | null;
}

export interface PayoutAccountEntry {
  key: PayoutAccountKey;
  label: string;
  account: PayoutAccount | null;
}

export interface PayoutAccountInput {
  holder: string;
  iban: string;
  bic: string | null;
  bank: string | null;
  reference: string | null;
}

export async function getPayoutAccounts(): Promise<PayoutAccountEntry[]> {
  const { data } = await apiClient.get('/admin/integrations/payout-accounts');
  return data.accounts;
}

/** For the account on screen; 409 when it has changed since. */
export async function confirmPayoutAccountHolder(
  a: Pick<PayoutAccount, 'key' | 'holder' | 'iban'>
): Promise<PayoutAccount> {
  const { data } = await apiClient.post(
    `/admin/integrations/payout-accounts/${a.key}/confirm-holder`,
    { holder: a.holder, iban: a.iban }
  );
  return data.account;
}

export async function savePayoutAccount(
  key: PayoutAccountKey,
  input: PayoutAccountInput
): Promise<PayoutAccount> {
  const { data } = await apiClient.put(
    `/admin/integrations/payout-accounts/${key}`,
    input
  );
  return data.account;
}
