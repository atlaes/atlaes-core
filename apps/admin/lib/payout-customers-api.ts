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
    /** The payment was taken back: it may go to another person. */
    free: boolean;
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
  body: CustomerBody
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
