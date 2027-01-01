import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** Backend routes/retention-delete-admin.ts. Managers only. */
const BASE = '/admin/privacy/deletion';

/** Approved retention items, and test data: a switch for each. */
export type DeletionKind = 'retention' | 'test_data';

export interface LiveDeletion {
  on: boolean;
  changed: { at: string; by: TaskPerson | null; reason: string } | null;
}

export interface DeletionView {
  approved: number;
  deleted: number;
  /** Something of the item was kept. */
  partly: number;
  skipped: number;
  failed: number;
  open: number;
  filesWaiting: number;
  log: {
    itemId: string | null;
    class: string | null;
    result: 'deleted' | 'partly' | 'skipped' | 'failed';
    reasons: string[];
    /** What is still there, and the claims that use it. */
    kept: { records: number; claims: string[] } | null;
    counts: Record<string, number>;
    files: number;
    /** Accounts: when and how the client was told. */
    notice: {
      how: 'sent' | 'informed';
      toldOn: string | null;
      deleteOn: string | null;
    } | null;
    attempts: number;
    at: string;
    by: TaskPerson | null;
  }[];
}

export type NoticeState = 'sending' | 'sent' | 'problem' | 'informed' | 'kept';
export interface DeletionNotice {
  id: string;
  userId: string;
  name: string | null;
  state: NoticeState;
  problem: 'not_sent' | 'returned' | 'no_mail' | 'unknown' | null;
  sentAt: string | null;
  deleteOn: string | null;
  handled: { at: string; by: TaskPerson | null; note: string } | null;
}

export interface DeletionSettings {
  live: LiveDeletion;
  testData: LiveDeletion;
  filesWaiting: Record<DeletionKind, number>;
  noticesStartOn: string | null;
  /** The notice line by line; `when`: used in this case only. */
  noticeLines: { text: string; approved: boolean; when?: string }[];
}
export const getDeletionSettings = async (): Promise<DeletionSettings> =>
  (await apiClient.get(`${BASE}/settings`)).data;

export const setNoticesStart = async (
  startOn: string | null
): Promise<void> => {
  await apiClient.put(`${BASE}/notices`, { startOn });
};

export const getNotices = async (batchId: string): Promise<DeletionNotice[]> =>
  (await apiClient.get(`${BASE}/batches/${batchId}/notices`)).data.notices;

export const noticeReturned = async (id: string): Promise<void> => {
  await apiClient.post(`${BASE}/notices/${id}/returned`, {});
};

export const resolveNotice = async (
  id: string,
  input: { decision: 'informed' | 'kept'; note: string }
): Promise<void> => {
  await apiClient.post(`${BASE}/notices/${id}/resolve`, input);
};

export const setLiveDeletion = async (input: {
  kind: DeletionKind;
  on: boolean;
  reason: string;
  confirm?: string;
}): Promise<LiveDeletion> =>
  (await apiClient.put(`${BASE}/settings`, input)).data.changed;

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
  kind: DeletionKind,
  confirm: string
): Promise<{ deleted: number; failed: number; filesWaiting: number }> =>
  (await apiClient.post(`${BASE}/files/retry`, { kind, confirm })).data;
