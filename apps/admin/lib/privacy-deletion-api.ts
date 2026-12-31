import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** Backend routes/retention-delete-admin.ts. Managers only. */
const BASE = '/admin/privacy/deletion';

export interface LiveDeletion {
  on: boolean;
  changed: { at: string; by: TaskPerson | null; reason: string } | null;
}

export interface DeletionView {
  approved: number;
  deleted: number;
  skipped: number;
  failed: number;
  open: number;
  filesWaiting: number;
  log: {
    itemId: string | null;
    class: string | null;
    result: 'deleted' | 'skipped' | 'failed';
    reasons: string[];
    counts: Record<string, number>;
    files: number;
    attempts: number;
    at: string;
    by: TaskPerson | null;
  }[];
}

export const getLiveDeletion = async (): Promise<LiveDeletion> =>
  (await apiClient.get(`${BASE}/settings`)).data.live;

export const setLiveDeletion = async (input: {
  on: boolean;
  reason: string;
  confirm?: string;
}): Promise<LiveDeletion> =>
  (await apiClient.put(`${BASE}/settings`, input)).data.live;

export const getDeletion = async (batchId: string): Promise<DeletionView> =>
  (await apiClient.get(`${BASE}/batches/${batchId}`)).data.deletion;

/** One pass over the approved items, a few per request. */
export async function deleteApproved(
  batchId: string,
  confirm: string,
  onProgress: (d: DeletionView) => void
): Promise<void> {
  let since: string | undefined;
  for (;;) {
    const { data } = await apiClient.post(`${BASE}/batches/${batchId}`, {
      confirm,
      since,
    });
    since = data.since;
    onProgress(data.deletion);
    if (!data.left) return;
  }
}

export const retryFiles = async (
  confirm: string
): Promise<{ deleted: number; failed: number; filesWaiting: number }> =>
  (await apiClient.post(`${BASE}/files/retry`, { confirm })).data;
