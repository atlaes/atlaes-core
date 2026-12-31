/**
 * No full second application for a claim whose pension office wants the two
 * papers as originals: its pack has crossed-out pages in their place, the
 * receipt of the originals belongs to the FIRST filing, and new ones cannot
 * be recorded after it. The letter with enclosures is not affected.
 */

import type { claimsTable } from '../../drizzle/schema/claims';
import { vsnrPrefix } from '../drv-pack/register';
import { resolveCarrierForPack } from '../drv-pack/resolve-carrier';
import { drvPackClientFromClaim } from '../law-firm-pack';

type ClaimRow = typeof claimsTable.$inferSelect;

/** The part of lane X9's `OriginalsView` that counts here. */
export interface OriginalsAnswer {
  need: 'none' | 'required' | 'check' | 'normal';
  needed: boolean;
  /** Changed since staff decided: their decision does not count any more. */
  lapsed: string[];
  row: { source: 'rule' | 'staff'; needed: boolean } | null;
}

/**
 * `needed` alone is too loose: it is false for an order from before the
 * start day of the paper flow, also at an office that wants originals.
 */
export function refusesFullApplication(v: OriginalsAnswer | null): boolean {
  if (!v || v.need === 'none') return false;
  if (v.needed || v.need === 'required') return true;
  const staffSaidNo =
    v.row?.source === 'staff' && !v.row.needed && !v.lapsed.length;
  return v.need === 'check' && !staffSaidNo;
}

const POSTAL_OFFICE = 'OLB';
const CHECK_COUNTRY = 'AU';
const CHECK_PREFIX = 28;

/**
 * MERGE SEAM, lane X9 (paper originals): replace the body with
 * `(await originalsOf([claim], exec)).get(claim.id) ?? null`
 * (services/paper-originals/state.ts). Until then nobody can record a
 * decision, so every claim to check counts as one that needs them.
 */
async function originalsAnswer(
  claim: ClaimRow,
  _exec: any
): Promise<OriginalsAnswer | null> {
  const { citizenshipIso, residenceIso } = drvPackClientFromClaim(claim);
  const carrier =
    citizenshipIso && residenceIso
      ? resolveCarrierForPack({
          lastOffice: 'UNKNOWN',
          vsnr: claim.vsnr ?? '',
          citizenship: citizenshipIso,
          residence: residenceIso,
        }).carrier
      : null;
  const need =
    carrier === POSTAL_OFFICE
      ? 'required'
      : citizenshipIso === CHECK_COUNTRY ||
          residenceIso === CHECK_COUNTRY ||
          vsnrPrefix(claim.vsnr) === CHECK_PREFIX
        ? 'check'
        : 'normal';
  return { need, needed: need === 'required', lapsed: [], row: null };
}

export const mayNeedPaperOriginals = async (
  claim: ClaimRow,
  exec: any
): Promise<boolean> =>
  refusesFullApplication(await originalsAnswer(claim, exec));
