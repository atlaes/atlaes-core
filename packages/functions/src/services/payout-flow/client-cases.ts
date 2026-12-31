/**
 * An account with a payout customer's case (task 110) can hold a second
 * refund case. Which one the client sees is then never a guess: the link of
 * an invitation names its case, and without one the client chooses.
 * Accounts without such a case are not touched by this.
 */

import { inArray } from 'drizzle-orm';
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

/** Not yet invited: never the default where the account has another case. */
export function withoutUninvited(
  submitted: ClaimRow[],
  cases: PayoutCase[]
): ClaimRow[] {
  const rest = submitted.filter(
    (c) => !c.payoutOnly || cases.some((x) => x.claim.id === c.id)
  );
  return rest.length ? rest : submitted;
}
