import apiClient from './api';

/** Backend routes/service-checks.ts. Nothing here sends an e-mail. */
const BASE = '/admin/service-checks';
export const SERVICE_CHECKS_KEY = ['service-checks'] as const;

export type CheckScheme =
  | 'unknown'
  | 'company_pension'
  | 'vbl'
  | 'zvk'
  | 'vddb'
  | 'vddko';
export type CheckOutcome =
  | 'indication'
  | 'inconclusive'
  | 'more_information'
  | 'next_step';
export type CheckWork = 'review' | 'decision' | 'client_wants' | 'action';
export type CheckList = 'work' | 'waiting' | 'closed';

export interface CheckRow {
  id: string;
  claimId: string;
  client: { name: string | null; email: string };
  employer: string | null;
  scheme: CheckScheme;
  requestedVia: string;
  requestedAt: string;
  outcome: CheckOutcome | null;
  work: CheckWork | null;
  list: CheckList;
  /** Open, and the newest finding was not shown to the client. */
  findingHidden: boolean;
  nextAction: string | null;
  nextActionOn: string | null;
  owner: string | null;
  dueDate: string | null;
}

export interface CheckDetail extends CheckRow {
  refund: { approved: boolean; told: boolean; rejected: boolean };
  decisionFollowedUp: boolean;
  nextStepWantedAt: string | null;
  linkedClaimId: string | null;
  linkable: { id: string; status: string; createdAt: string | null }[];
  closed: { at: string; reason: string | null } | null;
  directory: { id: string; name: string; schemes: string[] } | null;
  files: {
    id: string;
    fileName: string;
    addedAt: string;
    byClient: boolean;
    url: string | null;
  }[];
  findings: {
    id: string;
    outcome: CheckOutcome;
    needsDecision: boolean;
    heading: string;
    body: string;
    internalNote: string | null;
    publishedAt: string;
    publishedBy: string | null;
    shownAt: string | null;
  }[];
  history: {
    id: string;
    action: string;
    note: string | null;
    byClient: boolean;
    at: string;
    by: string | null;
  }[];
  email: { subject: string; body: string };
  /** False: the setting is off, the client sees none of this. */
  clientSees: boolean;
  /** False: only staff see this check so far. */
  shown: boolean;
}

export interface FindingFields {
  outcome: CheckOutcome;
  scheme: CheckScheme;
  needsDecision: boolean;
  heading: string;
  body: string;
  internalNote: string;
  nextAction: string;
  nextActionOn: string;
}

export async function listServiceChecks(list: CheckList): Promise<CheckRow[]> {
  const { data } = await apiClient.get(BASE, { params: { list } });
  return data.checks;
}

export async function getServiceCheck(id: string): Promise<CheckDetail> {
  const { data } = await apiClient.get(`${BASE}/${id}`);
  return data.check;
}

export async function getChecksOfClaim(
  claimId: string
): Promise<{ checks: CheckRow[]; employers: string[]; clientSees: boolean }> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}`);
  return data;
}

export async function createServiceCheck(
  claimId: string,
  fields: { employer: string; scheme: CheckScheme; note: string }
): Promise<string> {
  const { data } = await apiClient.post(`${BASE}/claims/${claimId}`, fields);
  return data.checkId;
}

export async function getFindingDraft(
  outcome: CheckOutcome,
  scheme: CheckScheme,
  employer: string | null
): Promise<{ heading: string; body: string }> {
  const { data } = await apiClient.get(`${BASE}/draft`, {
    params: { outcome, scheme, ...(employer ? { employer } : {}) },
  });
  return data.draft;
}

/** A finding saved while the setting was off. */
export async function showFinding(id: string, findingId: string) {
  await apiClient.post(`${BASE}/${id}/findings/${findingId}/show`);
}

/** `path`: files, findings, steps, notes, link or close. */
export async function actOnCheck(
  id: string,
  path: 'findings' | 'steps' | 'notes' | 'link' | 'close',
  body: object
): Promise<void> {
  await apiClient.post(`${BASE}/${id}/${path}`, body);
}

export async function addCheckFiles(id: string, files: File[]): Promise<void> {
  const form = new FormData();
  for (const f of files) form.append('files', f);
  await apiClient.post(`${BASE}/${id}/files`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}
