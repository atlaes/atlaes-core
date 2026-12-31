/**
 * Signing changed documents again (/account/sign/[id]); backend
 * routes/document-signing.ts. The texts of the confirmation and the button
 * come from the server, which keeps what the client confirmed.
 */
import apiClient from './api';

export interface SigningDocument {
  id: string;
  label: string;
  url: string | null;
}

export interface AccountSigning {
  requestId: string;
  /** 'outdated': the documents changed or were settled; nothing to sign. */
  state: 'open' | 'signed' | 'outdated';
  message: string;
  dueDate: string | null;
  documents: SigningDocument[];
  confirmationText: string;
  button: string;
}

export const signHref = (requestId: string) =>
  '/account/sign/' + encodeURIComponent(requestId);

/** Each document needs its own tick, and one the client could open. */
export function readyToSign(
  signing: Pick<AccountSigning, 'state' | 'documents'>,
  ticked: readonly string[]
): boolean {
  return (
    signing.state === 'open' &&
    signing.documents.length > 0 &&
    signing.documents.every((d) => !!d.url && ticked.includes(d.id))
  );
}

const url = (requestId: string) =>
  `/account/signing/${encodeURIComponent(requestId)}`;

export async function getSigning(requestId: string): Promise<AccountSigning> {
  const { data } = await apiClient.get(url(requestId));
  return data.signing;
}

/** The versions the client saw; the server refuses any other. */
export async function confirmSigning(
  requestId: string,
  documents: string[]
): Promise<AccountSigning> {
  const { data } = await apiClient.post(`${url(requestId)}/confirm`, {
    documents,
  });
  return data.signing;
}
