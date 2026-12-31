import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** Backend routes/test-data-admin.ts. Managers only. */
const BASE = '/admin/privacy/test-data';

export interface Selection {
  claimIds: string[];
  userIds: string[];
}
export interface TestDataHit {
  userId: string;
  email: string;
  name: string | null;
  createdAt: string | null;
  claims: {
    id: string;
    status: string;
    createdAt: string | null;
    gpr: boolean;
  }[];
}
export interface TestDataPreview {
  claims: { id: string; name: string | null; status: string }[];
  accounts: { id: string; email: string; name: string | null }[];
  counts: Record<string, number>;
  files: number;
  invoices: {
    number: string | null;
    amount: string;
    status: string;
    inLexware: boolean;
  }[];
  blockers: string[];
  warnings: string[];
  fingerprint: string;
}
export interface TestDataLog {
  id: string;
  at: string;
  by: TaskPerson | null;
  counts: Record<string, number>;
  files: number;
  filesWaiting: number;
  subjects: { type: 'claim' | 'account'; id: string; address: string }[];
}

export const findTestData = async (q: string): Promise<TestDataHit[]> =>
  (await apiClient.get(BASE, { params: { q } })).data.found;
export const previewTestData = async (s: Selection): Promise<TestDataPreview> =>
  (await apiClient.post(`${BASE}/preview`, s)).data.preview;
export const removeTestData = async (
  input: Selection & { fingerprint: string; confirm: string; reason: string }
): Promise<{ filesWaiting: number }> =>
  (await apiClient.post(`${BASE}/remove`, input)).data;
export const getTestDataLog = async (): Promise<TestDataLog[]> =>
  (await apiClient.get(`${BASE}/log`)).data.log;
