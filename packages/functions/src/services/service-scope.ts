/**
 * One account, two services (handover 10-12, 10-14): which claims belong to
 * which. Germany Pension Refund has the DRV refunds, CompanyPension the VBL
 * and bAV claims.
 */

import { and, eq, ne } from 'drizzle-orm';
import { db } from '../utils/db';
import type { SiteService } from '../utils/site-service';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { serviceOfCase } from './service-events';

type CaseKind = Parameters<typeof resolveCaseType>[0];

export const KIND_COLUMNS = {
  caseType: claimsTable.caseType,
  pensionType: claimsTable.pensionType,
  applicationId: claimsTable.applicationId,
};

/** The claim may be shown and changed on this site; null: no known site. */
export const onSite = (site: SiteService | null, claim: CaseKind): boolean =>
  !site || serviceOfCase(resolveCaseType(claim)) === site;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The id names a claim of the other service, whoever's it is. */
export async function isOtherServiceClaim(
  site: SiteService | null,
  claimId: string
): Promise<boolean> {
  if (!site || !UUID.test(claimId)) return false;
  const [claim] = await db
    .select(KIND_COLUMNS)
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  return !!claim && !onSite(site, claim);
}

/**
 * What the GPR account (`/account`, `/account/payout`) works on when nothing
 * names a claim. As soon as the client has a pension refund there, also one
 * they only started, it is never a CompanyPension claim. A client without
 * one keeps theirs: CompanyPension payouts are authorised on these screens.
 */
export async function gprAccountCases<T extends CaseKind>(
  userId: string,
  /** The client's visible claims without drafts. */
  submitted: T[]
): Promise<T[]> {
  const gpr = submitted.filter((c) => onSite('gpr', c));
  if (gpr.length || !submitted.length) return gpr;
  const drafts: CaseKind[] = await db
    .select(KIND_COLUMNS)
    .from(claimsTable)
    .where(
      and(eq(claimsTable.userId, userId), eq(claimsTable.status, 'draft'))
    );
  return drafts.some((c) => onSite('gpr', c)) ? [] : submitted;
}

/**
 * For the payout links in e-mails: names the claim when the account holds
 * another one, so the link never opens that one's payout. Empty otherwise.
 */
export async function payoutLinkQuery(claim: {
  id: string;
  userId: string;
  payoutOnly: boolean;
}): Promise<string> {
  const [other] = claim.payoutOnly
    ? [claim]
    : await db
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(
          and(
            eq(claimsTable.userId, claim.userId),
            ne(claimsTable.id, claim.id)
          )
        )
        .limit(1);
  return other ? `?claim=${claim.id}` : '';
}
