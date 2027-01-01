/**
 * The dispatch SummitFX's operator confirmed for a payout, as long as it is
 * the one in force. Its row is never changed: a manager's correction changes
 * the payout only and is logged with the figures before it.
 */

import { and, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import {
  summitfxDispatches,
  type SummitfxDispatch,
} from '../../drizzle/schema/summitfx';
import type { db } from '../../utils/db';

type Reader = Pick<typeof db, 'select'>;

/** Per release; one that came back since no longer counts. */
export async function confirmedDispatches(
  exec: Reader,
  releaseIds: string[]
): Promise<Map<string, SummitfxDispatch>> {
  const out = new Map<string, SummitfxDispatch>();
  if (!releaseIds.length) return out;
  const sent: SummitfxDispatch[] = await exec
    .select()
    .from(summitfxDispatches)
    .where(inArray(summitfxDispatches.releaseId, releaseIds))
    .orderBy(desc(summitfxDispatches.createdAt));
  if (!sent.length) return out;
  const returns: { releaseId: string; at: Date }[] = await exec
    .select({
      releaseId: payoutReturns.releaseId,
      at: payoutReturns.recordedAt,
    })
    .from(payoutReturns)
    .where(
      and(
        inArray(payoutReturns.releaseId, releaseIds),
        eq(payoutReturns.leg, 'onward'),
        // A return recorded by mistake puts the first record back.
        or(isNull(payoutReturns.outcome), ne(payoutReturns.outcome, 'mistake'))
      )
    );
  for (const d of sent)
    if (
      !out.has(d.releaseId) &&
      !returns.some((r) => r.releaseId === d.releaseId && r.at >= d.createdAt)
    )
      out.set(d.releaseId, d);
  return out;
}
