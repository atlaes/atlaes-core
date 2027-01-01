/** Friend referrals (backend routes/friend-referrals.ts). */
import apiClient from './api';
import type { HoldReason, RewardStatus } from './friend-referral-rules';

export interface Person {
  id: string;
  name: string | null;
  email: string | null;
}

export interface Introduction {
  id: string;
  referrer: Person | null;
  friendEmail: string;
  friend: Person | null;
  entry: string;
  introducedAt: string;
  dayOnly: boolean;
  confirmed: boolean;
  note: string | null;
  conflict: { note: string | null; at: string; by: string | null } | null;
  voided: { at: string; reason: string | null } | null;
}

export interface PartnerInRecords {
  partner: string;
  at: string | null;
  dayOnly: boolean;
  order: 'partner_first' | 'friend_first' | 'unclear';
}

export interface ClaimReferral {
  introductions: Introduction[];
  partners: PartnerInRecords[];
  reward: { status: RewardStatus; holdReasons: HoldReason[] } | null;
}

export interface Reward {
  id: string;
  status: RewardStatus;
  holdReasons: HoldReason[];
  amountCents: number;
  minRefundCents: number;
  refundCents: number;
  earnedAt: string;
  claimId: string | null;
  referrer: Person | null;
  friend: Person | null;
  referralId: string | null;
  introductions: Introduction[];
  partners: PartnerInRecords[];
  remarks: string[];
  bank: {
    state: 'missing' | 'other' | 'changed' | 'chosen';
    account: {
      holder: string | null;
      bank: string | null;
      accountLabel: string;
      accountEnding: string;
    } | null;
  };
  decision: { at: string; by: string | null; note: string | null } | null;
  settled: { on: string; by: string | null; note: string | null } | null;
  late: { approvedOn: string | null; goneOn: string } | null;
  recovery: {
    state: 'open' | 'get_back' | 'keep';
    at: string | null;
    by: string | null;
    note: string | null;
  } | null;
}

export const FRIENDS_KEY = ['admin-friend-referrals'];
const BASE = '/admin/friend-referrals';

export async function getClaimReferral(id: string): Promise<ClaimReferral> {
  return (await apiClient.get(`${BASE}/claims/${id}`)).data.referral;
}

export async function reportReferralConflict(
  claimId: string,
  note: string
): Promise<ClaimReferral> {
  const { data } = await apiClient.post(`${BASE}/claims/${claimId}/conflict`, {
    note,
  });
  return data.referral;
}

export async function getRewards(filter: 'todo' | 'all'): Promise<{
  rewards: Reward[];
  total: number;
  terms: { amountCents: number; minRefundCents: number };
}> {
  return (await apiClient.get(`${BASE}/rewards`, { params: { filter } })).data;
}

export async function getIntroductions(
  search: string,
  page: number
): Promise<{
  introductions: Introduction[];
  total: number;
  page: number;
  limit: number;
}> {
  const { data } = await apiClient.get(`${BASE}/introductions`, {
    params: { search: search || undefined, page },
  });
  return data;
}

export async function recordIntroduction(input: {
  referrerEmail: string;
  friendEmail: string;
  introducedOn: string;
  note: string;
}): Promise<void> {
  await apiClient.post(`${BASE}/introductions`, input);
}

export async function withdrawIntroduction(
  id: string,
  reason: string
): Promise<void> {
  await apiClient.post(`${BASE}/introductions/${id}/withdraw`, { reason });
}

export async function approveReward(
  id: string,
  input: {
    note: string | null;
    seenReasons: HoldReason[];
    partnerNotPaid: boolean;
  }
): Promise<void> {
  await apiClient.post(`${BASE}/rewards/${id}/approve`, input);
}

export async function decideReward(
  id: string,
  what: 'decline' | 'reopen',
  note: string
): Promise<void> {
  await apiClient.post(`${BASE}/rewards/${id}/${what}`, { note });
}

export async function settleReward(
  id: string,
  settledOn: string,
  note: string | null
): Promise<void> {
  await apiClient.post(`${BASE}/rewards/${id}/settle`, { settledOn, note });
}

/** A transfer made before the refund was gone, recorded afterwards. */
export async function recordLatePayment(
  id: string,
  input: { settledOn: string; reason: string; madeAnyway: string | null }
): Promise<void> {
  await apiClient.post(`${BASE}/rewards/${id}/late-payment`, input);
}

export async function decideRecovery(
  id: string,
  decision: 'get_back' | 'keep',
  note: string
): Promise<void> {
  await apiClient.post(`${BASE}/rewards/${id}/recovery`, { decision, note });
}

/** Logged on the server; never cached. */
export async function getRewardBankDetails(
  id: string
): Promise<{ rows: { label: string; value: string }[] }> {
  return (await apiClient.post(`${BASE}/rewards/${id}/bank-details`)).data
    .details;
}
