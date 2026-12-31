/**
 * Files staff put into the client's account (handover v1.2 ch. 02 "Manage
 * customer documents"). Pure.
 */

/**
 * Role of such a file among the claim's documents. Not one of
 * CLAIM_DOCUMENT_ROLES: a client cannot send it, and nothing that builds a
 * pack or checks the application reads it.
 */
export const ACCOUNT_FILE_ROLE = 'account_file';

export const ACCOUNT_FILE_LIMITS = {
  bytes: 10 * 1024 * 1024,
  title: 120,
  reason: 1000,
} as const;

/** The client's link; what it opens is checked again on every use. */
export const ACCOUNT_FILE_LINK_SECONDS = 15 * 60;

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

const startsWith = (bytes: Uint8Array, ...head: number[]) =>
  head.every((b, i) => bytes[i] === b);

/** By its content, whatever its name or the browser says. */
export function accountFileType(
  bytes: Uint8Array
): { type: string; ext: string } | null {
  const type = startsWith(bytes, 0x25, 0x50, 0x44, 0x46, 0x2d)
    ? 'application/pdf'
    : startsWith(bytes, 0xff, 0xd8, 0xff)
      ? 'image/jpeg'
      : startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
        ? 'image/png'
        : null;
  return type ? { type, ext: EXTENSIONS[type] } : null;
}

/**
 * Files with a way of their own to the client (or none at all). `label`
 * goes into "This is …".
 */
export const OWN_FLOW = {
  decision:
    'a decision of the pension office. Use “Refund & payout” or the rejection on this claim',
  letter:
    'a letter that is still in the DRV letter queue. Handle it there first',
  other_case:
    'a letter or decision that is not filed on this claim. It may belong to another client: check whose it is and file it there',
  payment:
    'a payout file. Payment instructions, proofs and summaries are published under “Refund & payout”',
  pack: 'an internal pack. Packs are never shown to the client',
} as const;
export type OwnFlow = keyof typeof OWN_FLOW;
