/** The cases of a firm as ./gpr-match.ts compares them. */

import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  payoutDecisions,
  payoutReleases,
  UPLOAD_REJECTED,
} from '../../drizzle/schema/payout';
import { closedCases } from '../closed-cases';
import { isDirectDrvRefund } from '../drv-pack/route';
import { hitsOf, waits, waitText } from '../old-process/blocks';
import { TERMS_CHECK_TEXT } from '../payout-customers/terms';
import { awardState } from '../payout-flow/additional-award';
import type { GprCandidate } from './gpr-match';

type Decision = typeof payoutDecisions.$inferSelect;
type Release = typeof payoutReleases.$inferSelect;

const said = (r: Release) =>
  `EUR ${Number(r.amountReceivedEur).toFixed(2)}, value date ${r.valueDate}`;

const time = (d: Date | null) => d?.getTime() ?? 0;

/**
 * What the verified decision newly awards, in cents. None while a later
 * decision still has to be checked: it may replace the one on file.
 */
function awardOf(decisions: Decision[], releases: Release[]): number | null {
  const latest = [...decisions].sort(
    (a, b) => time(b.createdAt) - time(a.createdAt)
  )[0];
  if (!latest?.publishedAt) return null;
  const { payableEur } = awardState(latest, releases);
  return payableEur != null && payableEur > 0
    ? Math.round(payableEur * 100)
    : null;
}

/** Drafts are no mandate: no case is found through one. */
export async function matchCandidates(firmId: string): Promise<GprCandidate[]> {
  const rows: (typeof claimsTable.$inferSelect)[] = (
    await db
      .select()
      .from(claimsTable)
      .where(
        and(eq(claimsTable.lawFirmId, firmId), isNotNull(claimsTable.lastName))
      )
  ).filter(
    (c: typeof claimsTable.$inferSelect) =>
      c.status !== 'draft' || resolveCaseType(c) !== 'drv_refund'
  );
  const ids = rows
    .filter((c) => resolveCaseType(c) === 'drv_refund')
    .map((c) => c.id);
  const [closed, decisions, releases] = ids.length
    ? await Promise.all([
        closedCases(ids),
        db
          .select()
          .from(payoutDecisions)
          .where(
            and(
              inArray(payoutDecisions.claimId, ids),
              ne(payoutDecisions.source, UPLOAD_REJECTED)
            )
          ) as Promise<Decision[]>,
        db
          .select()
          .from(payoutReleases)
          .where(
            and(
              inArray(payoutReleases.claimId, ids),
              ne(payoutReleases.status, 'cancelled')
            )
          ) as Promise<Release[]>,
      ])
    : [new Map<string, unknown>(), [], []];
  const listed = (
    await hitsOf(rows.filter((c) => resolveCaseType(c) === 'drv_refund'))
  ).filter(waits);
  return rows.map((c) => {
    const old = listed.filter((h) => h.claim.id === c.id);
    const gpr = resolveCaseType(c) === 'drv_refund';
    const paid = releases.filter((r) => r.claimId === c.id);
    const blocked = !gpr
      ? null
      : closed.has(c.id)
        ? 'The case is closed.'
        : isDirectDrvRefund(c)
          ? 'The DRV pays this client directly; no money is expected here.'
          : old.length
            ? waitText(old)
            : paid.length
              ? `The case has a payment already (${paid.map(said).join('; ')}). Check whether this is a second payment, the same money or another case.`
              : c.payoutOnly
                ? TERMS_CHECK_TEXT
                : null;
    return {
      claimId: c.id,
      firstName: c.firstName,
      lastName: c.lastName,
      vsnr: c.vsnr,
      lawFirmRef: c.lawFirmRef,
      gpr,
      blocked,
      awardCents: gpr
        ? awardOf(
            decisions.filter((d) => d.claimId === c.id),
            paid
          )
        : null,
    };
  });
}
