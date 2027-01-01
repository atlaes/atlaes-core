import apiClient from './api';
import type { PaperKey } from './portal/originals-texts';

// Backend routes/paper-originals.ts.

export interface OriginalsFlow {
  active: boolean;
  missing: ('address' | 'guide' | 'start')[];
}

export interface OriginalsAdminState {
  flow: OriginalsFlow;
  need: 'required' | 'check' | 'normal';
  office: string | null;
  needed: boolean;
  /** The release, or resuming a stopped case, is refused for want of them. */
  holdsRelease: boolean;
  decision: {
    source: 'rule' | 'staff';
    /** What was decided; `needed` above is what counts now. */
    needed: boolean;
    reason: string | null;
    at: string;
    /** Changed since: staff have to decide again. */
    lapsed: string[];
  } | null;
  papers: Record<PaperKey, 'awaited' | 'received' | 'problem'>;
  state: 'awaited' | 'incomplete' | 'received';
  receivedOn: string | null;
  problemNote: string | null;
  askedAt: string | null;
  /** The client only has forms with the old details. */
  askAgain: boolean;
  receiptMail: {
    status: string | null;
    sentAt: string | null;
    /** Nobody knows whether it left. */
    stuck: boolean;
  };
  posted: boolean;
  reference: string;
  history: {
    event: string;
    papers: PaperKey[];
    receivedOn: string | null;
    note: string | null;
    by: string | null;
    at: string;
  }[];
}

export interface GuideStatus {
  guide: { fileName: string; approval: string; uploadedAt: string } | null;
  flow: OriginalsFlow;
}

const STAFF = '/admin/paper-originals';
const FIRM = '/law-firm/originals';

export async function getOriginals(
  claimId: string
): Promise<OriginalsAdminState | null> {
  const { data } = await apiClient.get(`${STAFF}/claims/${claimId}`);
  return data.originals;
}

export async function decideOriginals(
  claimId: string,
  body: { needed: boolean; reason: string }
): Promise<OriginalsAdminState | null> {
  const { data } = await apiClient.post(
    `${STAFF}/claims/${claimId}/decision`,
    body
  );
  return data.originals;
}

export async function askForOriginals(
  claimId: string
): Promise<{ sent: boolean; originals: OriginalsAdminState | null }> {
  const { data } = await apiClient.post(`${STAFF}/claims/${claimId}/ask`, {});
  return data;
}

export async function getGuide(): Promise<GuideStatus> {
  const { data } = await apiClient.get(`${STAFF}/guide`);
  return data;
}

export async function getGuideFile(): Promise<Blob> {
  const { data } = await apiClient.get(`${STAFF}/guide/file`, {
    responseType: 'blob',
  });
  return data;
}

export async function uploadGuide(
  file: File,
  approval: string
): Promise<GuideStatus> {
  const form = new FormData();
  form.append('file', file);
  form.append('approval', approval);
  const { data } = await apiClient.post(`${STAFF}/guide`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function withdrawGuide(): Promise<GuideStatus> {
  const { data } = await apiClient.delete(`${STAFF}/guide`);
  return data;
}

// The law firm

export async function getFirmOriginalsActive(): Promise<boolean> {
  const { data } = await apiClient.get(FIRM);
  return data.active;
}

export async function confirmOriginals(
  claimId: string,
  body: { papers: PaperKey[]; receivedOn: string }
): Promise<void> {
  await apiClient.post(`${FIRM}/claims/${claimId}/receipt`, body);
}

export async function reportOriginals(
  claimId: string,
  body: { papers: PaperKey[]; receivedOn: string; note: string }
): Promise<void> {
  await apiClient.post(`${FIRM}/claims/${claimId}/problem`, body);
}

export async function confirmByReference(body: {
  reference: string;
  papers: PaperKey[];
  receivedOn: string;
}): Promise<void> {
  await apiClient.post(`${FIRM}/by-reference`, body);
}
