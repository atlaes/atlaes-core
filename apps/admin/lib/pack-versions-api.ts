import apiClient from './api';

/** The law firm's packs of a claim (backend routes/pack-versions-admin.ts). */
export type PackSupersedeReason =
  | 'reference_changed'
  | 'pack_reset'
  | 'release_withdrawn'
  | 'route_changed';

export interface PackVersion {
  id: string;
  version: number;
  /** current: what the firm gets now; posted: what it sent. */
  state: 'current' | 'posted' | 'superseded';
  lawFirmRef: string | null;
  generatedAt: string;
  firstDownloadedAt: string | null;
  downloads: number;
  lastDownloadedAt: string | null;
  documents: { key: string; label: string; pages?: number }[] | null;
  totalPages: number | null;
  supersededAt: string | null;
  supersededBy: string | null;
  supersededReason: PackSupersedeReason | null;
  supersededNote: string | null;
  postedRecordedAt: string | null;
}

export async function getPackVersions(claimId: string): Promise<PackVersion[]> {
  const { data } = await apiClient.get(
    `/admin/pack-versions/claims/${claimId}`
  );
  return data.versions;
}

export async function getPackVersionFile(
  claimId: string,
  versionId: string
): Promise<{ downloadUrl: string | null; fileName: string }> {
  const { data } = await apiClient.get(
    `/admin/pack-versions/claims/${claimId}/${versionId}/file`
  );
  return data;
}
