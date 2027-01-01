import apiClient from './api';

// Client for /api/admin/payout/overview: every signed GPR payout for
// customer service (payout handover v1.6, H01). Read-only.

export type OverviewStatus =
  | 'on_hold'
  | 'unsigned'
  | 'preparing'
  | 'part_sent'
  | 'funding'
  | 'in_transit'
  | 'not_received'
  | 'received'
  | 'completed';

export interface PayoutOverviewRow {
  claimId: string;
  releaseId: string;
  payoutId: string;
  clientName: string;
  netEur: number;
  signedAt: string | null;
  /** Null while a reopened payout is not signed again. */
  method: 'SEPA' | 'SWIFT' | 'FX' | null;
  methodName: string | null;
  currency: string | null;
  destination: string;
  sentOn: string | null;
  fundedOn: string | null;
  expectedArrival: string | null;
  receivedOn: string | null;
  parts: { sent: number; total: number };
  status: OverviewStatus;
  statusLabel: string;
  /** On hold: how far it had come. */
  progress: string | null;
  outstandingEur: number;
  /** Of a hold or an investigation. */
  reason: string | null;
  nextAction: string;
  owner: string | null;
  nextFollowUpOn: string | null;
  alerts: string[];
  summary: 'pending' | 'ready' | 'failed' | null;
}

export interface PayoutOverview {
  today: string;
  counts: { open: number; attention: number; expectedToday: number };
  rows: PayoutOverviewRow[];
}

export const PAYOUT_OVERVIEW_KEY = ['admin-payout-overview'];

export async function getPayoutOverview(): Promise<PayoutOverview> {
  const { data } = await apiClient.get('/admin/payout/overview');
  return { today: data.today, counts: data.counts, rows: data.rows };
}

export const PAYOUT_ATTENTION_KEY = [...PAYOUT_OVERVIEW_KEY, 'attention'];

/** Payouts that need attention, for the menu. */
export async function getPayoutAttention(): Promise<number> {
  const { data } = await apiClient.get('/admin/payout/overview/counts');
  return data.counts.attention;
}

/** A payout e-mail that was started and never confirmed as sent. */
export interface StuckEmail {
  id: string;
  claimId: string;
  client: string | null;
  template: string;
  startedAt: string;
  /** False: gets its task when one of the open ones is closed. */
  hasTask: boolean;
}

export async function getStuckEmails(): Promise<{
  total: number;
  items: StuckEmail[];
}> {
  const { data } = await apiClient.get('/admin/payout/stuck-emails');
  return { total: data.total, items: data.items };
}
