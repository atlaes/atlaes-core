import apiClient from './api';
import type { OldProcessDecision, OldProcessEntry } from './old-process-rules';

// Client for /api/admin/funds/old-process: refunds that the process before
// the platform paid, compared with the cases here.

export interface NewOldProcessEntry {
  firstName: string;
  lastName: string;
  vsnr: string | null;
  lawFirmRef: string | null;
  amount: number | null;
  receivedOn: string | null;
  reference: string | null;
  note: string | null;
}
export interface AddedEntries {
  added: number;
  known: number;
  stopped: number;
  /** Rows with something like an account number, which was not saved. */
  blanked: number;
}

const base = '/admin/funds/old-process';

export async function getOldProcess(): Promise<OldProcessEntry[]> {
  const { data } = await apiClient.get(base);
  return data.entries;
}

export async function addOldProcess(
  entry: NewOldProcessEntry
): Promise<AddedEntries> {
  const { data } = await apiClient.post(base, entry);
  return data;
}

export async function importOldProcess(file: File): Promise<AddedEntries> {
  const { data } = await apiClient.post(`${base}/import`, {
    file: await file.text(),
  });
  return data;
}

export async function decideOldProcess(
  entryId: string,
  input: {
    claimId: string;
    decision: OldProcessDecision;
    reason: string;
    releaseId: string | null;
    lineId: string | null;
    nothingSent: boolean;
  }
) {
  await apiClient.post(`${base}/${entryId}/decide`, input);
}

export async function removeOldProcess(entryId: string, reason: string) {
  await apiClient.post(`${base}/${entryId}/remove`, { reason });
}

export async function downloadOldProcessTemplate(): Promise<void> {
  const { data } = await apiClient.get(`${base}/template.csv`, {
    responseType: 'blob',
  });
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'old-process-template.csv';
  a.click();
  URL.revokeObjectURL(url);
}
