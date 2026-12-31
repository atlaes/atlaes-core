/**
 * No full second application for a claim whose pension office wants the two
 * papers as originals: its pack has crossed-out pages in their place, the
 * receipt of the originals belongs to the FIRST filing, and new ones cannot
 * be recorded after it. The letter with enclosures is not affected.
 */

import type { claimsTable } from '../../drizzle/schema/claims';
import { originalsOf, type OriginalsView } from '../paper-originals/state';

type ClaimRow = typeof claimsTable.$inferSelect;

/** The part of `OriginalsView` that counts here. */
export type OriginalsAnswer = Pick<
  OriginalsView,
  'need' | 'needed' | 'lapsed'
> & {
  row: Pick<NonNullable<OriginalsView['row']>, 'source' | 'needed'> | null;
};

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

/** null: no claim the question is asked for. */
const originalsAnswer = async (
  claim: ClaimRow,
  exec: any
): Promise<OriginalsAnswer | null> =>
  (await originalsOf([claim], exec)).get(claim.id) ?? null;

export const mayNeedPaperOriginals = async (
  claim: ClaimRow,
  exec: any
): Promise<boolean> =>
  refusesFullApplication(await originalsAnswer(claim, exec));
