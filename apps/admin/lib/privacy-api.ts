import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';
import type {
  CLOSURE_KINDS,
  HOLD_KINDS,
  IDENTITY_STATUSES,
  REQUEST_CHANNELS,
  REQUEST_KINDS,
  REQUEST_OUTCOMES,
  REQUEST_STATUSES,
} from './privacy-rules';

/** Backend routes/privacy-admin.ts. Nothing here deletes or sends;
 * the deletion is in privacy-deletion-api.ts. */
const BASE = '/admin/privacy';
export const PRIVACY_KEY = ['privacy'] as const;

export type RequestKind = keyof typeof REQUEST_KINDS;
export type RequestStatus = keyof typeof REQUEST_STATUSES;
export type IdentityStatus = keyof typeof IDENTITY_STATUSES;
export type RequestChannel = keyof typeof REQUEST_CHANNELS;
export type RequestOutcome = keyof typeof REQUEST_OUTCOMES;
export type HoldKind = keyof typeof HOLD_KINDS;
export type ClosureKind = keyof typeof CLOSURE_KINDS;

export interface PrivacyRequestView {
  id: string;
  kind: RequestKind;
  status: RequestStatus;
  claimId: string | null;
  leadId: string | null;
  person: { name: string | null; email: string | null };
  receivedOn: string;
  receivedVia: RequestChannel;
  detail: string | null;
  responseDueOn: string;
  overdue: boolean;
  owner: TaskPerson | null;
  createdAt: string;
  createdBy: TaskPerson | null;
  outcome: RequestOutcome | null;
  completedAt: string | null;
}

export interface PrivacyRequestDetail extends PrivacyRequestView {
  identity: {
    status: IdentityStatus;
    note: string | null;
    at: string | null;
    by: TaskPerson | null;
  };
  actionTaken: string | null;
  exceptions: string | null;
  outstandingWork: string | null;
  completionEvidence: string | null;
  responseText: string | null;
  responseSentOn: string | null;
  responseChannel: RequestChannel | null;
  deletionAuthorised: {
    at: string;
    by: TaskPerson | null;
    note: string | null;
  } | null;
  events: {
    id: string;
    action: string;
    detail: string | null;
    by: TaskPerson | null;
    at: string;
  }[];
  allowed: { manage: boolean };
}

export interface LinkedRecords {
  claims: {
    id: string;
    name: string;
    status: string | null;
    product: string;
  }[];
  enquiries: { id: string; type: string; createdAt: string }[];
  counts: {
    documents: number;
    correspondence: number;
    invoices: number;
    friendReferrals: number;
  };
  friendReferrals: {
    id: string;
    role: 'referrer' | 'friend';
    introducedAt: string;
    reward: {
      status: string;
      amountCents: number;
      paidOn: string | null;
    } | null;
  }[];
  friendCode: string | null;
  processors: { name: string; why: string }[];
}

export interface NewPrivacyRequest {
  kind: RequestKind;
  claimId?: string;
  leadId?: string;
  personName?: string;
  personEmail?: string;
  receivedOn: string;
  receivedVia: RequestChannel;
  detail?: string;
  requestId: string;
}

export interface PeriodView {
  key: string;
  label: string;
  starts: string;
  amount: number;
  unit: string;
  defaultAmount: number;
  max: number;
  confirmed: { at: string; by: TaskPerson | null; note: string | null } | null;
}

export type Cadence = 'quarterly' | 'annual';

export interface BatchView {
  id: string;
  cadence: Cadence;
  periodKey: string;
  trigger: 'automatic' | 'manual';
  status: 'prepared' | 'approved' | 'dismissed';
  asOf: string;
  preparedAt: string;
  preparedBy: TaskPerson | null;
  decidedAt: string | null;
  decidedBy: TaskPerson | null;
  decisionNote: string | null;
  recheckedAt: string | null;
  /** Items deleted for good, and those of which something was kept. */
  deleted: number;
  deletedPartly: number;
  /** All eligible items that were set aside before. Only when one run is read. */
  setAsideBefore?: RetentionItem[];
  /** All eligible items; the approval names them. As above. */
  eligibleIds?: string[];
  classes: {
    class: string;
    label: string;
    amount: number;
    unit: string;
    confirmed: boolean;
    changed: boolean;
    eligible: number;
    eligibleRecords: number;
    excluded: number;
    setAside: number;
    approved: number;
    skipped: number;
    /** Of `eligible`: set aside in an earlier run. Only when one run is read. */
    setAsideBefore?: number;
  }[];
}

export type ItemState = 'eligible' | 'excluded' | 'set_aside' | 'approved';
/** `set_aside_before`: the eligible items that were set aside before. */
export type ItemFilter = ItemState | 'set_aside_before';

interface Subject {
  type: 'claim' | 'user' | 'lead';
  id: string;
  name: string | null;
}

export interface RetentionItem {
  id: string;
  class: string;
  subject: Subject;
  clockBasis: string;
  clockOn: string | null;
  keepUntil: string | null;
  records: { table: string; count: number }[];
  state: ItemState;
  reasons: string[];
  setAside: { reason: string; at: string; by: TaskPerson | null } | null;
  /** The last time in a run decided before this one was prepared. */
  setAsideBefore?: { reason: string; at: string; by: TaskPerson | null } | null;
  recheck: { ok: boolean; reasons: string[] } | null;
}

export interface HoldView {
  id: string;
  subject: Subject;
  class: string | null;
  kind: HoldKind;
  reason: string;
  placedAt: string;
  placedBy: TaskPerson | null;
  released: { at: string; by: TaskPerson | null; reason: string } | null;
}

export interface ClaimRetention {
  /** Why the newest entry does not count. */
  problem: string | null;
  /** What is still open and protects the claim: keys of REASONS. */
  open: string[];
  /** Second applications recorded as given up; newest first. */
  givenUp: {
    id: string;
    on: string;
    evidence: string;
    by: TaskPerson | null;
    at: string;
    withdrawn: { at: string; by: TaskPerson | null; reason: string } | null;
  }[];
  closures: {
    id: string;
    kind: ClosureKind;
    closedOn: string;
    evidence: string;
    by: TaskPerson | null;
    at: string;
    withdrawn: { at: string; by: TaskPerson | null; reason: string } | null;
  }[];
  holds: HoldView[];
}

const get = async (path: string, params?: object) =>
  (await apiClient.get(`${BASE}${path}`, { params })).data;
const post = async (path: string, body: object = {}) =>
  (await apiClient.post(`${BASE}${path}`, body)).data;

// ---------------------------------------------------------------- requests

export const getPrivacyRequests = (
  view: 'open' | 'completed',
  page: number
): Promise<{
  requests: PrivacyRequestView[];
  open: number;
  completed: number;
  page: number;
  limit: number;
}> => get('/requests', { view, page });

export const getRequestsOf = async (
  record: 'claim' | 'lead',
  id: string
): Promise<PrivacyRequestView[]> =>
  (await get(`/requests/for-${record}/${id}`)).requests;

export const getPrivacyRequest = async (
  id: string
): Promise<PrivacyRequestDetail> => (await get(`/requests/${id}`)).request;

export const getLinkedRecords = async (id: string): Promise<LinkedRecords> =>
  (await get(`/requests/${id}/records`)).records;

export const createPrivacyRequest = async (
  input: NewPrivacyRequest
): Promise<PrivacyRequestDetail> => (await post('/requests', input)).request;

export const patchPrivacyRequest = async (
  id: string,
  patch: object
): Promise<PrivacyRequestDetail> =>
  (await apiClient.patch(`${BASE}/requests/${id}`, patch)).data.request;

export type RequestAction =
  | 'notes'
  | 'identity'
  | 'response-due'
  | 'authorise-deletion'
  | 'complete'
  | 'reopen';

export const actOnRequest = async (
  id: string,
  action: RequestAction,
  body: object
): Promise<PrivacyRequestDetail> =>
  (await post(`/requests/${id}/${action}`, body)).request;

// --------------------------------------------------------------- retention

export const getPeriods = async (): Promise<PeriodView[]> =>
  (await get('/periods')).periods;

export const savePeriod = async (
  key: string,
  input: { amount: number; confirm: boolean; note?: string }
): Promise<PeriodView[]> =>
  (await apiClient.put(`${BASE}/periods/${key}`, input)).data.periods;

export const getRetention = (): Promise<{
  automatic: boolean;
  batches: BatchView[];
  holds: HoldView[];
}> => get('/retention');

export const setAutomaticRuns = async (automatic: boolean): Promise<void> => {
  await apiClient.put(`${BASE}/retention`, { automatic });
};

export const prepareBatch = async (cadence: Cadence): Promise<BatchView> =>
  (await post('/retention/batches', { cadence })).batch;

export const getBatch = async (id: string): Promise<BatchView> =>
  (await get(`/retention/batches/${id}`)).batch;

export const getBatchItems = (
  id: string,
  filter: { class?: string; state?: ItemFilter; page: number }
): Promise<{
  items: RetentionItem[];
  total: number;
  page: number;
  limit: number;
}> => get(`/retention/batches/${id}/items`, filter);

export const actOnBatch = async (
  id: string,
  action: 'approve' | 'dismiss' | 'recheck',
  body: object = {}
): Promise<BatchView> =>
  (await post(`/retention/batches/${id}/${action}`, body)).batch;

export const setItemAside = async (
  id: string,
  reason: string | null
): Promise<RetentionItem> =>
  (await post(`/retention/items/${id}/set-aside`, { reason })).item;

export const getClaimRetention = (claimId: string): Promise<ClaimRetention> =>
  get(`/retention/claims/${claimId}`);

export const recordClosure = (
  claimId: string,
  input: { kind: ClosureKind; closedOn: string; evidence: string }
): Promise<ClaimRetention> =>
  post(`/retention/claims/${claimId}/closures`, input);

export const withdrawClosure = (
  id: string,
  reason: string
): Promise<ClaimRetention> =>
  post(`/retention/closures/${id}/withdraw`, { reason });

export const recordGivenUp = (
  claimId: string,
  input: { on: string; evidence: string }
): Promise<ClaimRetention> =>
  post(`/retention/claims/${claimId}/given-up`, input);

export const withdrawGivenUp = (
  id: string,
  reason: string
): Promise<ClaimRetention> =>
  post(`/retention/given-up/${id}/withdraw`, { reason });

export const placeHold = async (input: {
  subject: { type: 'claim' | 'user' | 'lead'; id: string };
  kind: HoldKind;
  reason: string;
}): Promise<HoldView> => (await post('/retention/holds', input)).hold;

export const releaseHold = async (
  id: string,
  reason: string
): Promise<HoldView> =>
  (await post(`/retention/holds/${id}/release`, { reason })).hold;
