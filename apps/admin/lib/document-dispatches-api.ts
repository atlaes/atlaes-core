import apiClient from './api';

/**
 * Documents forwarded to the pension office
 * (backend routes/document-dispatches-admin.ts).
 */
export type DispatchChannel = 'portal' | 'post';
export type ItemSource =
  | 'client_file'
  | 'answer'
  | 'claim_document'
  | 'upload'
  | 'clarification'
  | 'clarification_form'
  | 'clarification_file';

export interface DispatchCandidate {
  source: ItemSource;
  id: string;
  documentId: string | null;
  requestId: string | null;
  requestText: string | null;
  fileName: string | null;
  fileType: string | null;
  answer: string | null;
  label: string;
  /** Of a child-raising form or its answers. */
  version: number | null;
  /** YYYY-MM-DD */
  receivedOn: string | null;
  /** The days it was recorded as sent. */
  sentOn: string[];
}

export interface DispatchRecord {
  id: string;
  forwardedOn: string;
  channelLabel: string;
  pensionOffice: string;
  officeReference: string | null;
  submittedBy: string;
  notes: string | null;
  /** YYYY-MM-DD, until when the office's portal access code works. */
  accessCodeExpiresOn: string | null;
  /** The reply deadline of the step with the office that it closed. */
  replyDue: string | null;
  recordedAt: string;
  recordedBy: string | null;
  items: {
    source: ItemSource;
    label: string;
    fileName: string | null;
    documentId: string | null;
    fileType: string | null;
    answer: string | null;
    version: number | null;
    requestId: string | null;
  }[];
  proofs: { documentId: string; fileName: string; fileType: string }[];
  draftStatus: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface DispatchPage {
  applicable: boolean;
  dispatches: DispatchRecord[];
  candidates: DispatchCandidate[];
  pensionOffice: string | null;
  officeAction: { id: string; label: string; dueDate: string } | null;
  people: { id: string; name: string }[];
  letters: { id: string; label: string; receivedOn: string }[];
  /** YYYY-MM-DD: no dispatch can be older. */
  firstDay: string | null;
}

export interface DispatchInput {
  key: string;
  forwardedOn: string;
  channel: DispatchChannel;
  pensionOffice: string;
  officeReference: string | null;
  letterId: string | null;
  submittedBy: string;
  notes: string | null;
  items: { source: ItemSource; id: string; label: string }[];
  proofIds: string[];
  officeActionId: string | null;
  accessCodeExpiresOn: string | null;
  sentAgain: boolean;
}

export interface TakenBack {
  clientWasTold: boolean;
  reopened: {
    requests: number;
    officeStep: 'reopened' | 'covered' | 'changed' | null;
  };
}

export interface UploadedFile {
  documentId: string;
  fileName: string;
}

const base = (claimId: string) =>
  `/admin/document-dispatches/claims/${claimId}`;

export async function getDispatches(claimId: string): Promise<DispatchPage> {
  const { data } = await apiClient.get(base(claimId));
  return data;
}

export async function uploadDispatchFile(
  claimId: string,
  file: File,
  purpose: 'proof' | 'sent'
): Promise<UploadedFile> {
  const form = new FormData();
  form.append('file', file);
  form.append('purpose', purpose);
  const { data } = await apiClient.post(`${base(claimId)}/files`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function openDispatchFile(
  claimId: string,
  documentId: string
): Promise<{ downloadUrl: string | null }> {
  const { data } = await apiClient.get(`${base(claimId)}/files/${documentId}`);
  return data;
}

export async function recordDispatch(
  claimId: string,
  input: DispatchInput
): Promise<{ dispatchId: string; repeated: boolean }> {
  const { data } = await apiClient.post(base(claimId), input);
  return data;
}

export async function takeBackDispatch(
  claimId: string,
  dispatchId: string,
  reason: string
): Promise<TakenBack> {
  const { data } = await apiClient.post(
    `${base(claimId)}/${dispatchId}/take-back`,
    { reason }
  );
  return data;
}

export async function setAccessCodeExpiry(
  claimId: string,
  dispatchId: string,
  expiresOn: string | null
): Promise<void> {
  await apiClient.put(`${base(claimId)}/${dispatchId}/access-code`, {
    expiresOn,
  });
}
