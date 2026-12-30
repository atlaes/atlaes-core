import apiClient from './api';

/** Employer directory (backend routes/employers-admin.ts). */
export type EmployerKind =
  | 'private_company'
  | 'university_research'
  | 'government'
  | 'municipal'
  | 'church'
  | 'healthcare'
  | 'performing_arts';

export type EmployerScheme =
  | 'vbl'
  | 'zvk'
  | 'vddb'
  | 'vddko'
  | 'company_pension'
  | 'other';

export type EvidenceStatus = 'observed' | 'confirmed';

export interface Employer {
  id: string;
  name: string;
  city: string | null;
  aliases: string[];
  kind: EmployerKind | null;
  isActive: boolean;
  /** Added or changed by staff: an import leaves it as it is. */
  staffEdited: boolean;
  updatedAt: string;
}

export interface EmployerListRow extends Employer {
  /** Evidence that still stands. */
  evidence: { scheme: EmployerScheme; status: EvidenceStatus }[];
}

export interface EmployerEvidence {
  id: string;
  scheme: EmployerScheme;
  schemeName: string | null;
  status: EvidenceStatus;
  source: string;
  verifiedOn: string;
  note: string | null;
  createdAt: string;
  /** Who recorded it; null when the account is gone. */
  recordedBy: string | null;
  withdrawnAt: string | null;
  withdrawnBy: string | null;
  withdrawnReason: string | null;
}

export interface EmployerHistoryEntry {
  id: string;
  action: string;
  details: unknown;
  at: string | null;
  by: string | null;
}

export interface EmployerDetail extends Employer {
  importedAs: string | null;
  evidence: EmployerEvidence[];
  history: EmployerHistoryEntry[];
}

export interface EmployerFields {
  name: string;
  city: string | null;
  aliases: string[];
  kind: EmployerKind | null;
  isActive: boolean;
}

export interface EvidenceFields {
  scheme: EmployerScheme;
  schemeName: string;
  status: EvidenceStatus;
  source: string;
  verifiedOn: string;
  note: string;
}

export type ImportAction =
  | 'new'
  | 'updated'
  | 'attached'
  | 'unchanged'
  | 'kept'
  | 'skipped';

export interface ImportRow {
  row: number;
  action: ImportAction;
  seedId: string;
  name: string;
  city: string | null;
  aliases: string[];
  employerId: string | null;
  /** The entry had no id of the file yet and gets this row's. */
  adoptsSeedId: boolean;
  reason: string | null;
  similar: string[];
}

export interface ImportResult {
  dryRun: boolean;
  counts: Record<ImportAction, number>;
  rows: ImportRow[];
}

export interface EmployerPage {
  employers: EmployerListRow[];
  total: number;
  page: number;
  limit: number;
}

const BASE = '/admin/employers';
export const EMPLOYERS_KEY = ['admin-employers'];

export async function listEmployers(
  params: Record<string, string | number>
): Promise<EmployerPage> {
  const { data } = await apiClient.get(BASE, { params });
  return data;
}

export async function getEmployer(id: string): Promise<EmployerDetail> {
  const { data } = await apiClient.get(`${BASE}/${id}`);
  return data.employer;
}

export async function addEmployer(fields: EmployerFields): Promise<Employer> {
  const { data } = await apiClient.post(BASE, fields);
  return data.employer;
}

export async function saveEmployer(
  id: string,
  fields: EmployerFields & { updatedAt: string }
): Promise<Employer> {
  const { data } = await apiClient.put(`${BASE}/${id}`, fields);
  return data.employer;
}

export async function addEvidence(
  id: string,
  fields: EvidenceFields
): Promise<void> {
  await apiClient.post(`${BASE}/${id}/evidence`, fields);
}

export async function withdrawEvidence(
  evidenceId: string,
  reason: string
): Promise<void> {
  await apiClient.post(`${BASE}/evidence/${evidenceId}/withdraw`, { reason });
}

export async function importEmployers(
  csv: string,
  dryRun: boolean
): Promise<ImportResult> {
  const { data } = await apiClient.post(`${BASE}/import`, { csv, dryRun });
  return data.result;
}
