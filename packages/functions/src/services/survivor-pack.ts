/**
 * Is the DRV pack of a surviving-spouse claim built here (launch task 182)?
 * The setting "survivor packs" says it; off by default. Off: the pack is
 * prepared by hand and nothing goes to the law firm, as before.
 *
 * Whatever maps, gates or signs a claim asks the claim itself
 * (`survivorPack`), so it has to go through withSurvivorPack first. A row
 * that did not counts as "by hand": forgetting it blocks, never releases.
 */
import { eq, sql } from 'drizzle-orm';
import { claimsTable } from '../drizzle/schema/claims';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { db } from '../utils/db';
import {
  isSurvivorClaim,
  withInsuredPerson,
  type LateSpouseDetails,
} from './survivor-claim';

export interface SurvivorPackFlag {
  survivorPack?: boolean;
}
interface Kind {
  claimType?: string | null;
  handlingRoute?: string | null;
  lateSpouse?: LateSpouseDetails | null;
}

/** Never from the cache: it also closes the firm's download. */
export async function survivorPacksOn(exec: any = db): Promise<boolean> {
  const [row] = await exec
    .select({ value: opsSettings.value })
    .from(opsSettings)
    .where(eq(opsSettings.key, 'survivor_packs'));
  return (row?.value as { enabled?: unknown } | undefined)?.enabled === true;
}

/**
 * One read for all of them, and none without a surviving spouse. With the
 * flag the insurance number, the last German address, the day of leaving
 * and the contribution time are the late spouse's: never write such a row
 * back to the claim.
 */
export async function withSurvivorPacks<T extends Kind>(
  claims: T[],
  exec: any = db
): Promise<(T & SurvivorPackFlag)[]> {
  // Never on the direct route: its forms are for the insured person only.
  const survivor = (c: Kind) =>
    isSurvivorClaim(c) && c.handlingRoute !== 'direct';
  if (!claims.some(survivor) || !(await survivorPacksOn(exec))) return claims;
  return claims.map((c) =>
    survivor(c) ? { ...withInsuredPerson(c), survivorPack: true } : c
  );
}

export const withSurvivorPack = async <T extends Kind>(
  claim: T,
  exec: any = db
): Promise<T & SurvivorPackFlag> => (await withSurvivorPacks([claim], exec))[0];

/** Prepared by hand: a surviving spouse without the flag. */
export const packByHand = (claim: Kind & SurvivorPackFlag): boolean =>
  isSurvivorClaim(claim) && !claim.survivorPack;

/** The same in SQL: every claim whose pack is not prepared by hand. */
export const packNotByHand = sql`(${claimsTable.claimType} is distinct from 'surviving_spouse' or exists (select 1 from ${opsSettings} where ${opsSettings.key} = 'survivor_packs' and ${opsSettings.value} -> 'enabled' = 'true'::jsonb))`;

/** Built while the setting was on, and it is off now: not handed out. */
export async function survivorPacksSwitchedOff<
  T extends Kind & { id: string; submissionPackS3Key: string | null },
>(claims: T[], exec: any = db): Promise<Set<string>> {
  const built = claims.filter((c) => c.submissionPackS3Key);
  return new Set(
    (await withSurvivorPacks(built, exec))
      .filter((c) => c.handlingRoute !== 'direct' && packByHand(c))
      .map((c) => c.id)
  );
}

export const PACKS_SWITCHED_OFF =
  'packs for surviving spouses are switched off at the moment. Please do not send this pack. If it was already sent, tell ATLAES the date.';

export async function isSwitchedOff(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  const rows = await exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return (await survivorPacksSwitchedOff(rows as any[], exec)).has(claimId);
}
