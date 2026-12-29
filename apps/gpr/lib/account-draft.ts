import type { Claim } from './claims-api';

type DraftClaim = Pick<Claim, 'id' | 'status' | 'caseType' | 'updatedAt'>;

/**
 * What the account shows a user without a submitted application: the GPR
 * draft they touched last, and how many there are. Null = really nothing
 * started yet.
 */
export function draftToContinue(
  claims: DraftClaim[]
): { id: string; count: number } | null {
  const drafts = claims
    .filter(
      (c) =>
        c.status === 'draft' && (!c.caseType || c.caseType === 'drv_refund')
    )
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return drafts.length ? { id: drafts[0].id, count: drafts.length } : null;
}
