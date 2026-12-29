import apiClient from './api';
import type { ClaimCaseType } from './admin-api';

// Client for /api/admin/follow-ups: dated actions pulled out of the cases,
// one list for the pension office and one for client updates.

export type FollowUpList = 'office' | 'client';
export type FollowUpRange = 'due' | 'week' | 'all';
export type FollowUpKind =
  | 'office_action'
  | 'decision_missing'
  | 'office_change'
  | 'client_update'
  | 'client_promise'
  | 'customer_task';

export interface FollowUpItem {
  claimId: string;
  claimant: string;
  caseType: ClaimCaseType;
  lawFirmRef: string | null;
  pensionOffice: string | null;
  kind: FollowUpKind;
  label: string;
  dueDate: string; // YYYY-MM-DD
  /** Days past the due date (0 = today, negative = still ahead). */
  overdueDays: number;
  owner: string | null;
}

export const FOLLOW_UP_COUNTS_KEY = ['admin-follow-up-counts'];

export async function getFollowUps(
  list: FollowUpList,
  range: FollowUpRange
): Promise<{ today: string; items: FollowUpItem[] }> {
  const { data } = await apiClient.get('/admin/follow-ups', {
    params: { list, range },
  });
  return { today: data.today, items: data.items };
}

export async function getFollowUpCounts(): Promise<
  Record<FollowUpList, number>
> {
  const { data } = await apiClient.get('/admin/follow-ups/counts');
  return data.due;
}
