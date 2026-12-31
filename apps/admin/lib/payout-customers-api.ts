import apiClient from './api';
import type { AssignConfirmation } from './reconciliation-api';
import type {
  AccountInUse,
  CustomerBody,
  CustomerSource,
  FoundRecords,
  PersonBody,
  StandardTerms,
  TermsBody,
} from './payout-customer-rules';

// Client for /api/admin/payout-customers (task 110).

const BASE = '/admin/payout-customers';

export interface CustomerContext {
  /** Created from this decision or credit before. */
  existing: {
    claimId: string;
    name: string;
    /** Taken back or released: it may go to another person. */
    free: boolean;
    /** Never booked: a manager can release it for another person. */
    releasable: boolean;
  } | null;
  prefill: { name: string | null; vsnr: string | null; az: string | null };
  line: {
    amount: number;
    valueDate: string | null;
    reference: string;
    payer: string;
  } | null;
  terms: StandardTerms;
}

export const contextKey = (source: CustomerSource) => [
  'payout-customer-context',
  source,
];

export async function getCustomerContext(
  source: CustomerSource
): Promise<CustomerContext> {
  const { data } = await apiClient.get(`${BASE}/context`, { params: source });
  return data;
}

export async function searchRecords(person: PersonBody): Promise<FoundRecords> {
  const { data } = await apiClient.post(`${BASE}/records`, person);
  return {
    matches: data.matches,
    oldProcess: data.oldProcess,
    outside: data.outside,
  };
}

export async function createPayoutCustomer(
  /** `earlierCase`: whose item it was, confirmed to be another person. */
  body: CustomerBody & { earlierCase: string | null }
): Promise<{ claimId: string; created: boolean }> {
  const { data } = await apiClient.post(BASE, body);
  return data;
}

export async function bookFirstCredit(
  lineId: string,
  claimId: string,
  note: string,
  terms: TermsBody,
  confirmation: AssignConfirmation = {}
): Promise<void> {
  await apiClient.post(`${BASE}/credits/${lineId}/assign`, {
    claimId,
    note,
    terms,
    ...confirmation,
  });
}

/** Entered for the wrong person and never booked. Nothing is booked by it. */
export async function releaseItem(
  claimId: string,
  reason: string
): Promise<void> {
  await apiClient.post(`${BASE}/claims/${claimId}/release-item`, { reason });
}

interface Refusal {
  code?: string;
  details?: Partial<FoundRecords> & { account?: AccountInUse };
}
const refusal = (error: unknown): Refusal =>
  (error as { response?: { data?: Refusal } } | null)?.response?.data ?? {};

/** Records that somebody added since the search. */
export function recordsFound(error: unknown): FoundRecords | null {
  const { details } = refusal(error);
  return details?.matches && details.oldProcess && details.outside
    ? (details as FoundRecords)
    : null;
}

/** The item is another person's now, or not free any more. */
export const itemChanged = (error: unknown): boolean =>
  ['earlier_case', 'source_used'].includes(refusal(error).code ?? '');

export const accountInUse = (error: unknown): AccountInUse | null =>
  refusal(error).details?.account ?? null;

export type Invitation =
  | { state: 'sent'; sentAt: string | null; email: string }
  | { state: 'ready'; email: string }
  | { state: 'waiting'; email: string | null; reasons: string[] };

export interface PayoutCustomer {
  name: string;
  startedFrom: 'letter' | 'credit';
  mandateRef: string | null;
  originalSubmissionDate: string | null;
  citizenship: string | null;
  residence: string | null;
  account: 'new' | 'existing';
  accountReason: string | null;
  matchReason: string | null;
  createdAt: string;
  terms: {
    id: string;
    releaseId: string;
    terms: {
      rate: number;
      capEur: number;
      agreement: string | null;
      minimumFee: boolean;
      prior: { feeEur: number; deregistration: boolean; note: string } | null;
      deregistration: string | null;
      exceptionReason: string | null;
    };
    exception: boolean;
    verifiedAt: string;
    verifiedBy: string | null;
  }[];
  invitation: Invitation;
}

export const customerKey = (claimId: string) => ['payout-customer', claimId];

export async function getPayoutCustomer(
  claimId: string
): Promise<PayoutCustomer | null> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}`);
  return data.customer;
}

export async function invitePayoutCustomer(
  claimId: string,
  email: string
): Promise<{ sent: boolean }> {
  const { data } = await apiClient.post(`${BASE}/claims/${claimId}/invite`, {
    email,
  });
  return data;
}
