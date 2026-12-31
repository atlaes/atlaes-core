/** Two forms the client signs by hand and posts (`/api/account/originals`). */
import apiClient from './api';

export interface PaperOriginals {
  /** Still to post. */
  papers: ('poa' | 'payment')[];
  /** Both are at the law firm. */
  receivedOn: string | null;
  address: string[];
  reference: string;
  formsReady: boolean;
}

export async function getPaperOriginals(
  claimId: string
): Promise<PaperOriginals | null> {
  const { data } = await apiClient.get(`/account/originals/${claimId}`);
  return data?.originals ?? null;
}

export async function getOriginalsFile(
  claimId: string,
  kind: 'forms' | 'guide'
): Promise<Blob> {
  const { data } = await apiClient.get(
    `/account/originals/${claimId}/${kind}`,
    { responseType: 'blob' }
  );
  return data as Blob;
}
