/** Refer a friend (`/api/account/friend-referral`). */
import apiClient from './api';
import type { CodeQuestion } from './friend-referral';

export interface FriendAccount {
  releaseId: string;
  version: number;
  holder: string | null;
  bank: string | null;
  accountLabel: string;
  accountEnding: string;
}

export interface FriendReferralCardData {
  offered: boolean;
  code: string | null;
  rewardEur: number;
  minRefundEur: number;
  /** Approved rewards; nothing about the friend. */
  rewards: {
    amountEur: number;
    approvedOn: string;
    settledOn: string | null;
  }[];
  /** Accounts of the client's own signed payment instructions. */
  accounts: FriendAccount[];
  account: {
    state: 'missing' | 'other' | 'changed' | 'chosen';
    chosen: FriendAccount | null;
  };
}

const PATH = '/account/friend-referral';

let asked: Promise<boolean> | null = null;
/**
 * "Refer a friend" is switched on, so the public forms ask for a code. Not
 * asked when the answer does not come; the server takes no code either way
 * while it is off.
 */
export function friendCodesOpen(): Promise<boolean> {
  asked ??= apiClient
    .get('/friend-referrals', { timeout: 4000 })
    .then(({ data }) => data?.open === true)
    .catch(() => {
      asked = null;
      return false;
    });
  return asked;
}

export async function getCodeQuestion(): Promise<CodeQuestion | null> {
  const { data } = await apiClient.get(PATH);
  return data?.question ?? null;
}

export async function getFriendReferral(): Promise<FriendReferralCardData | null> {
  const { data } = await apiClient.get(PATH);
  return data?.referral ?? null;
}

/** The card is shown: makes the code the first time. */
export async function openFriendReferral(): Promise<FriendReferralCardData | null> {
  const { data } = await apiClient.post(`${PATH}/open`);
  return data?.referral ?? null;
}

export async function chooseFriendAccount(
  choice: { releaseId: string; version: number } | { other: true }
): Promise<FriendReferralCardData | null> {
  const { data } = await apiClient.put(`${PATH}/account`, choice);
  return data?.referral ?? null;
}

export async function sendFriendCode(code: string): Promise<void> {
  await apiClient.post(`${PATH}/code`, { code });
}
