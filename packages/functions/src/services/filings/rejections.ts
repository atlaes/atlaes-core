/**
 * Which rejection is about which application, and which of them a new
 * application may not go around because of an objection.
 */

import { and, eq } from 'drizzle-orm';
import type { DrvObjectionRow } from '../../drizzle/schema/drv-objections';
import {
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import type { IsoDate } from '../payout-flow/deadlines';
import type { ObjectionOutcome } from '../../utils/objections';
import type { Disposition } from '../../utils/rejections';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { objectionOf } from '../objections/state';

/**
 * What the rejection says about an objection, when that keeps the
 * application from being filed again, and why. The only list of it: a state
 * taken out here stops nothing any more. Whether "under review" stops it is
 * a question to the client; until then it does.
 */
export const BLOCKING_OBJECTIONS: Partial<Record<Disposition, string>> = {
  objection_submitted: 'An objection is pending: wait for its outcome',
  under_review:
    'Whether to object is still under review: decide that in the rejection first',
};

/** Nobody has chosen: it holds the application like "under review". */
export const NOT_CHOSEN =
  'Nobody has decided yet whether to object: choose that in the rejection first';

/**
 * How a filed objection ended, when that still keeps the application from
 * being filed again. Only one without success leaves the way free; "other"
 * says nothing about it, so staff decide.
 */
const BLOCKING_OUTCOMES: Record<ObjectionOutcome, string | null> = {
  upheld:
    'The pension office agreed to the objection: the first application continues, record its new decision instead',
  partly_upheld:
    'The pension office agreed to part of the objection: the first application continues, record its new decision instead',
  rejected: null,
  withdrawn: null,
  other:
    'The objection ended with another outcome: if the application may be filed again, choose “No objection required” in the rejection',
};

/**
 * Why this rejection keeps the application from being filed again; null: it
 * does not. A filed objection counts until its outcome is recorded. The one
 * rule, for whoever has the rows already.
 */
export function objectionBlocks(
  r: Pick<DrvRejectionRow, 'disposition'>,
  objection: Pick<DrvObjectionRow, 'state' | 'outcome'> | null
): string | null {
  if (
    r.disposition === 'objection_submitted' &&
    objection?.state === 'resolved' &&
    objection.outcome
  )
    return BLOCKING_OUTCOMES[objection.outcome];
  return r.disposition
    ? (BLOCKING_OBJECTIONS[r.disposition] ?? null)
    : NOT_CHOSEN;
}

export const blockingObjection = async (
  r: DrvRejectionRow,
  exec: any
): Promise<string | null> =>
  objectionBlocks(
    r,
    r.disposition === 'objection_submitted'
      ? await objectionOf(r.id, exec)
      : null
  );

/**
 * The same for the claim: any recorded rejection counts, also one of an
 * earlier application. Empty: no objection stops a second application.
 */
export async function refilingObjections(
  claimId: string,
  exec: any = db
): Promise<string[]> {
  const rows = await whenTableExists<DrvRejectionRow[]>(
    () =>
      exec
        .select()
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.claimId, claimId),
            eq(drvRejections.state, 'recorded')
          )
        ),
    []
  );
  const reasons = await Promise.all(
    rows.map((r) => blockingObjection(r, exec))
  );
  return [...new Set(reasons.filter((x): x is string => !!x))];
}

/**
 * The number of the application a rejection is about: the one whose date it
 * names; else, since dates get corrected, the last one before its decision.
 */
export function filingOf(
  r: Pick<DrvRejectionRow, 'filedOn' | 'decisionDate'>,
  filings: { number: number; filedOn: IsoDate }[]
): number {
  const named = filings.filter((f) => f.filedOn === r.filedOn).at(-1);
  const before = filings
    .filter((f) => !!r.decisionDate && f.filedOn < r.decisionDate)
    .at(-1);
  return (named ?? before ?? filings[0])?.number ?? 1;
}
