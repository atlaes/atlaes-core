/**
 * An account with a payout customer's case (task 110) can hold a second
 * refund case. Which one the client sees is then never a guess: the link of
 * an invitation names its case, and without one the client chooses.
 * Accounts without such a case are not touched by this.
 */

import { and, inArray, isNotNull, ne, or } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { readinessGated, releaseOpenToClient } from './readiness';

type ClaimRow = typeof claimsTable.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

export interface PayoutCase {
  claim: ClaimRow;
  /** The payout it stands for: the open one, else the latest. */
  release: ReleaseRow;
}

/** For the choice in the account. */
export interface PayoutCaseView {
  claimId: string;
  /** Whose refund: the insured person of a survivor's claim, too. */
  name: string;
  insuredName: string | null;
  receivedOn: string;
  /** null while staff check the figures. */
  amountEur: number | null;
  open: boolean;
}

const at = (d: Date | null | undefined) => d?.getTime() ?? 0;

/**
 * Payout customers' cases without an invitation. Only a person sends it, so
 * until then nothing of the case is shown to the client: no money, decision
 * or task, not the case itself. The same again after its payment was taken
 * back. No other case is ever in here.
 */
export async function uninvitedCases(
  claims: { id: string; payoutOnly: boolean }[]
): Promise<Set<string>> {
  const ids = claims.filter((c) => c.payoutOnly).map((c) => c.id);
  if (!ids.length) return new Set();
  const invited: { claimId: string }[] = await db
    .select({ claimId: payoutReleases.claimId })
    .from(payoutReleases)
    .where(
      and(
        inArray(payoutReleases.claimId, ids),
        ne(payoutReleases.status, 'cancelled'),
        or(
          isNotNull(payoutReleases.invitedAt),
          isNotNull(payoutReleases.signedAt)
        )
      )
    );
  const seen = new Set(invited.map((r) => r.claimId));
  return new Set(ids.filter((id) => !seen.has(id)));
}

/**
 * The refund cases with a payout the client can see, the open and last
 * invited first; null for an account without a payout customer's case.
 */
export async function payoutCasesOf(
  submitted: ClaimRow[]
): Promise<PayoutCase[] | null> {
  if (!submitted.some((c) => c.payoutOnly)) return null;
  const drv = submitted.filter((c) => resolveCaseType(c) === 'drv_refund');
  if (!drv.length) return [];
  const releases: ReleaseRow[] = await db
    .select()
    .from(payoutReleases)
    .where(
      inArray(
        payoutReleases.claimId,
        drv.map((c) => c.id)
      )
    );
  const cases = drv.flatMap((claim) => {
    const shown = releases
      .filter(
        (r) =>
          r.claimId === claim.id &&
          releaseOpenToClient(readinessGated(claim), r)
      )
      .sort((a, b) => at(b.createdAt) - at(a.createdAt));
    // Only a person invites a payout customer; until then it stays internal.
    if (claim.payoutOnly && !shown.some((r) => r.invitedAt || r.signedAt))
      return [];
    const release = shown.find((r) => r.status === 'open') ?? shown[0];
    return release ? [{ claim, release }] : [];
  });
  const rank = (c: PayoutCase) =>
    c.release.status !== 'open' ? 2 : c.release.invitedAt ? 0 : 1;
  return cases.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      at(b.release.invitedAt ?? b.release.createdAt) -
        at(a.release.invitedAt ?? a.release.createdAt)
  );
}
