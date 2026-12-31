/**
 * MERGE SEAM, lane X9 (paper originals). The pack of a claim that needs the
 * two papers as originals has crossed-out pages in their place, the receipt
 * of the originals belongs to the FIRST filing, and new ones cannot be
 * recorded after it. So no full second application goes out for such a
 * claim. At the merge replace the body with
 * `(await originalsOf([claim], exec)).get(claim.id)?.needed ?? false`
 * (services/paper-originals/state.ts); drop the reason in ./blocked.ts only
 * when originals are kept per filing.
 */

import type { claimsTable } from '../../drizzle/schema/claims';
import { vsnrPrefix } from '../drv-pack/register';
import { resolveCarrierForPack } from '../drv-pack/resolve-carrier';
import { drvPackClientFromClaim } from '../law-firm-pack';

const POSTAL_OFFICE = 'OLB';
const CHECK_COUNTRY = 'AU';
const CHECK_PREFIX = 28;

/**
 * Needs them, or may: DRV Oldenburg-Bremen, and Australia or the number
 * prefix 28 at any office, where staff have to verify the office and this
 * branch has no place for their answer.
 */
export async function needsPaperOriginals(
  claim: typeof claimsTable.$inferSelect,
  _exec: any
): Promise<boolean> {
  const { citizenshipIso, residenceIso } = drvPackClientFromClaim(claim);
  if (
    citizenshipIso === CHECK_COUNTRY ||
    residenceIso === CHECK_COUNTRY ||
    vsnrPrefix(claim.vsnr) === CHECK_PREFIX
  )
    return true;
  return (
    !!citizenshipIso &&
    !!residenceIso &&
    resolveCarrierForPack({
      lastOffice: 'UNKNOWN',
      vsnr: claim.vsnr ?? '',
      citizenship: citizenshipIso,
      residence: residenceIso,
    }).carrier === POSTAL_OFFICE
  );
}
