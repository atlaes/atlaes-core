/**
 * One account, two services (handover 10-12, 10-14): which claims belong to
 * which. Germany Pension Refund has the DRV refunds, CompanyPension the VBL
 * and bAV claims.
 */

import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  otherSite,
  type OtherSite,
  type SiteService,
} from '../utils/site-service';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { readinessGated, releaseOpenToClient } from './payout-flow/readiness';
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
 * What the GPR account (`/account`) works on: never a CompanyPension claim
 * next to a submitted pension refund. A draft displaces nothing, and a client
 * without a refund keeps their claim: CompanyPension payouts are authorised
 * on these screens.
 */
export function gprAccountCases<T extends CaseKind>(
  /** The client's visible claims without drafts. */
  submitted: T[]
): T[] {
  const gpr = submitted.filter((c) => onSite('gpr', c));
  return gpr.length ? gpr : submitted;
}

type PayoutKind = CaseKind &
  Parameters<typeof readinessGated>[0] & { id: string };

/** 2: an open payout, 1: something else the client can see, 0: nothing. */
async function payoutStandings(
  claims: PayoutKind[]
): Promise<(claim: PayoutKind) => number> {
  const ids = claims.map((c) => c.id);
  const [releases, decisions] = await Promise.all([
    db
      .select()
      .from(payoutReleases)
      .where(inArray(payoutReleases.claimId, ids)) as Promise<
      (typeof payoutReleases.$inferSelect)[]
    >,
    db
      .select({ claimId: payoutDecisions.claimId })
      .from(payoutDecisions)
      .where(
        and(
          inArray(payoutDecisions.claimId, ids),
          isNotNull(payoutDecisions.publishedAt)
        )
      ) as Promise<{ claimId: string }[]>,
  ]);
  return (c) => {
    const gated = readinessGated(c);
    const shown = releases.filter(
      (r) => r.claimId === c.id && releaseOpenToClient(gated, r)
    );
    if (shown.some((r) => r.status === 'open')) return 2;
    const decided = !gated && decisions.some((d) => d.claimId === c.id);
    return shown.length || decided ? 1 : 0;
  };
}

/** The first of these claims with an open payout. */
export async function withOpenPayout<T extends PayoutKind>(
  claims: T[]
): Promise<T | undefined> {
  const standing = await payoutStandings(claims);
  return claims.find((c) => standing(c) === 2);
}

/**
 * The CompanyPension claim a payout link without a claim is about: links
 * sent while it was the client's only claim name none. That is so when it
 * has an open payout and the pension refunds have none, or when it has one
 * the client already dealt with (or a decision to review) and they have
 * nothing to show yet. Else null: the refund comes first.
 */
export async function companyPayoutFirst<T extends PayoutKind>(
  /** The client's visible claims without drafts, the newest first. */
  submitted: T[]
): Promise<T | null> {
  const company = submitted.filter((c) => !onSite('gpr', c));
  if (!company.length || submitted.length < 2) return null;
  const standing = await payoutStandings(submitted);
  const refunds = Math.max(
    0,
    ...submitted.filter((c) => onSite('gpr', c)).map(standing)
  );
  const best = company.reduce((a, b) => (standing(b) > standing(a) ? b : a));
  return standing(best) > refunds ? best : null;
}

/** Of these claims, the one with the most to see; null: none has anything. */
async function mostToSee<T extends PayoutKind>(
  claims: T[]
): Promise<{ claim: T; open: boolean } | null> {
  if (!claims.length) return null;
  const standing = await payoutStandings(claims);
  const best = claims.reduce((a, b) => (standing(b) > standing(a) ? b : a));
  return standing(best) ? { claim: best, open: standing(best) === 2 } : null;
}

/** The CompanyPension claim with a payout or decision the client can open. */
export const companyPayoutOf = async (
  submitted: PayoutKind[]
): Promise<string | null> =>
  (await mostToSee(submitted.filter((c) => !onSite('gpr', c))))?.claim.id ??
  null;

/** Next to the payout on the screen: another one of the same account. */
export interface OtherPayoutView {
  claimId: string;
  service: SiteService;
  /** The client still has to authorise it. */
  open: boolean;
}

export async function otherPayoutOf(
  claimId: string,
  submitted: PayoutKind[]
): Promise<OtherPayoutView | null> {
  const other = await mostToSee(submitted.filter((c) => c.id !== claimId));
  return (
    other && {
      claimId: other.claim.id,
      service: onSite('gpr', other.claim) ? 'gpr' : 'company_pension',
      open: other.open,
    }
  );
}

/** On a client site: where the client's claims of the other service are. */
export function otherSiteOf(
  site: SiteService | null,
  origin: string | null | undefined,
  claims: CaseKind[]
): OtherSite | null {
  if (!site || claims.every((c) => onSite(site, c))) return null;
  return otherSite(site, origin);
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
