import apiClient from './api';

/** Files in the client's account (backend routes/account-files-admin.ts). */
export interface AccountFile {
  documentId: string;
  /** The name the client sees. */
  title: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  publishedAt: string;
  publishedBy: string | null;
  publishedTo: string;
  opened: number;
  lastOpenedAt: string | null;
  /** Null while the client sees it. */
  withdrawn: {
    at: string;
    by: string | null;
    reason: string | null;
    replacedBy: string | null;
  } | null;
}

export interface AccountFiles {
  applicable: boolean;
  destination: { name: string | null; email: string; claimRef: string };
  blocked: string | null;
  files: AccountFile[];
}

const BASE = '/admin/account-files/claims';

export async function getAccountFiles(claimId: string): Promise<AccountFiles> {
  const { data } = await apiClient.get(`${BASE}/${claimId}`);
  return data;
}

export async function publishAccountFile(
  claimId: string,
  input: {
    file: File;
    title: string;
    /** The same one again publishes nothing twice. */
    requestKey: string;
    confirmedEmail: string;
    confirmedSha256: string;
    confirmedOrdinary: boolean;
    replaces?: string;
    replaceReason?: string;
  }
): Promise<{ documentId: string; repeated: boolean }> {
  const form = new FormData();
  form.append('file', input.file);
  form.append('title', input.title);
  form.append('requestKey', input.requestKey);
  form.append('confirmedEmail', input.confirmedEmail);
  form.append('confirmedSha256', input.confirmedSha256);
  form.append('confirmedOrdinary', String(input.confirmedOrdinary));
  if (input.replaces) {
    form.append('replaces', input.replaces);
    form.append('replaceReason', input.replaceReason ?? '');
  }
  const { data } = await apiClient.post(`${BASE}/${claimId}`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function withdrawAccountFile(
  claimId: string,
  documentId: string,
  reason: string
): Promise<{ repeated: boolean }> {
  const { data } = await apiClient.post(
    `${BASE}/${claimId}/${documentId}/withdraw`,
    { reason }
  );
  return data;
}

export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    await file.arrayBuffer()
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
