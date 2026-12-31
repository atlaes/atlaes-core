import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** "Sign again" (backend routes/document-signing.ts). */
export interface SigningVersion {
  id: string;
  version: number;
  state: 'waiting' | 'authorised' | 'superseded';
  source: 'order' | 'existing' | 'online' | 'paper';
  createdAt: string;
  authorisedAt: string | null;
  supersededAt: string | null;
  supersededReason: string | null;
  requestedBy: TaskPerson | null;
  hasFile: boolean;
}

export interface SigningDocument {
  paper: string;
  label: string;
  status: 'signed' | 'needs_signature' | 'needs_original' | 'waiting';
  waitingSince: string | null;
  scan: boolean;
  versions: SigningVersion[];
}

export interface SigningState {
  claimId: string;
  route: 'direct' | 'law_firm';
  documents: SigningDocument[];
  files: { documentId: string; fileName: string; addedAt: string | null }[];
  blocked: string | null;
  allowed: { ask: boolean; confirmScan: boolean };
}

export interface ScanBody {
  paper: string;
  documentId: string;
  note: string;
  /** The tick "I opened the scan…"; the server refuses without it. */
  opened: true;
}

/** Changed by staff between the signature and the first saved versions. */
export interface ChangedClaim {
  claimId: string;
  name: string;
  reason: 'details' | 'route';
  documents: string[];
  signedAt: string;
  changedAt: string;
}

export interface AskBody {
  message: string;
  dueDate: string | null;
  mail: { subject: string; body: string } | null;
}

const url = (claimId: string) => `/admin/document-signing/claims/${claimId}`;

export async function getSigningState(claimId: string): Promise<SigningState> {
  const { data } = await apiClient.get(url(claimId));
  return data.signing;
}

export async function askToSign(
  claimId: string,
  body: AskBody
): Promise<{ emailed: boolean }> {
  const { data } = await apiClient.post(`${url(claimId)}/ask`, body);
  return data;
}

export async function confirmSignedScan(
  claimId: string,
  body: ScanBody
): Promise<void> {
  await apiClient.post(`${url(claimId)}/scan`, body);
}

export async function signedFileUrl(
  claimId: string,
  versionId: string
): Promise<string | null> {
  const { data } = await apiClient.get(
    `${url(claimId)}/versions/${versionId}/file`
  );
  return data.url;
}

export async function getChangedAfterSigning(): Promise<ChangedClaim[]> {
  const { data } = await apiClient.get(
    '/admin/document-signing/changed-after-signing'
  );
  return data.claims;
}

export async function markSignedDetailsChecked(
  claimId: string,
  note: string
): Promise<void> {
  await apiClient.post(`${url(claimId)}/checked`, { note });
}
