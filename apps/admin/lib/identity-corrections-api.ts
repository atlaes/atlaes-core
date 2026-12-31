import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** Corrections of identity data (backend routes/identity-corrections-admin.ts). */
export type IdentityPerson = 'applicant' | 'deceased';
export type CorrectionStage =
  | 'before_release'
  | 'with_firm'
  | 'posted'
  | 'closed';
export type IdentityValues = Record<string, string | null>;

export interface IdentityField {
  field: string;
  label: string;
  value: string | null;
}

export interface IdentityChange {
  field: string;
  label: string;
  before: string | null;
  after: string | null;
}

export interface SignedPaper {
  key: string;
  label: string;
  settledAt: string | null;
  evidenceDocumentId: string | null;
  note: string | null;
}

export interface IdentityCorrection {
  id: string;
  person: IdentityPerson;
  changes: IdentityChange[];
  reason: string;
  evidence: { documentId: string; fileName: string } | null;
  stage: CorrectionStage;
  affected: string[];
  signed: SignedPaper[];
  supersededVersion: number | null;
  by: TaskPerson | null;
  at: string;
}

export interface EvidenceFile {
  documentId: string;
  fileName: string;
  role: string | null;
  addedAt: string | null;
}

export interface IdentityState {
  claimId: string;
  stage: CorrectionStage | 'draft';
  blocked: string | null;
  persons: { person: IdentityPerson; fields: IdentityField[] }[];
  evidence: EvidenceFile[];
  history: IdentityCorrection[];
  allowed: { correct: boolean };
}

export interface CorrectionInput {
  person: IdentityPerson;
  values: IdentityValues;
  shown: IdentityValues;
}

export interface CorrectionPreview {
  stage: CorrectionStage;
  changes: IdentityChange[];
  rebuilt: string[];
  signed: string[];
  nextStep: string;
  warnings: string[];
}

const url = (claimId: string) =>
  `/admin/identity-corrections/claims/${claimId}`;

export async function getIdentity(claimId: string): Promise<IdentityState> {
  const { data } = await apiClient.get(url(claimId));
  return data.identity;
}

export async function previewCorrection(
  claimId: string,
  input: CorrectionInput
): Promise<CorrectionPreview> {
  const { data } = await apiClient.post(`${url(claimId)}/preview`, input);
  return data.identity;
}

export async function saveCorrection(
  claimId: string,
  input: CorrectionInput & { reason: string; evidenceDocumentId: string }
): Promise<IdentityState> {
  const { data } = await apiClient.post(url(claimId), input);
  return data.identity;
}

export async function confirmPaper(
  claimId: string,
  correctionId: string,
  input: {
    key: string;
    evidenceDocumentId: string;
    note: string;
    opened: true;
  }
): Promise<IdentityState> {
  const { data } = await apiClient.post(
    `${url(claimId)}/${correctionId}/papers`,
    input
  );
  return data.identity;
}
