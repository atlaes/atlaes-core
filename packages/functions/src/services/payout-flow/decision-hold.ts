/**
 * A newer refund decision stops a payout in two ways (GPR only):
 *
 *  - nobody has checked it yet (unchecked-decisions.ts): the payout is not
 *    signed, and was not matched by hand since that decision came in;
 *  - it is published with another amount (newer-decision.ts), and no
 *    manager has matched the payment again. Signed or not.
 *
 * Letting a payout go on for another reason ("Invite anyway" after a
 * rejection or withdrawal, the notice "You can continue") never lifts
 * these. The text names what has to be done first.
 */
import type { claimsTable } from '../../drizzle/schema/claims';
import type { payoutReleases } from '../../drizzle/schema/payout';
import { db } from '../../utils/db';
import {
  arrivedAfterMatch,
  newerUncheckedOf,
  type UncheckedDecision,
} from '../unchecked-decisions';
import { todayBerlin } from './deadlines';
import { rematchPending, rematchReason } from './match-hold';
import { readinessGated } from './readiness';

type Held = Pick<
  typeof payoutReleases.$inferSelect,
  'status' | 'matchedAt' | 'matchHeldAt' | 'matchHeldReason'
>;

/** What stops it, for staff; null = neither of the two. */
export function decisionHoldText(
  r: Held,
  unchecked: UncheckedDecision | null
): string | null {
  const out: string[] = [];
  if (r.status !== 'cancelled' && (rematchPending(r) || rematchReason(r)))
    out.push(
      `${r.matchHeldReason ?? ''} A manager has to match the payment again first, with a reason.`.trim()
    );
  if (
    unchecked &&
    r.status === 'open' &&
    (!r.matchedAt || arrivedAfterMatch(unchecked, r.matchedAt))
  )
    out.push(
      `A newer decision, recorded on ${todayBerlin(unchecked.recordedAt)}, waits for its check. Verify and publish it, or reject it, first.`
    );
  return out.length ? out.join(' ') : null;
}

/** For a signed payout: said, not stopped. */
export const uncheckedOnSigned = (unchecked: UncheckedDecision): string =>
  `A newer decision, recorded on ${todayBerlin(unchecked.recordedAt)}, waits for its check. Look at it before you let this signed payout go on.`;

/** The same, read now. In a transaction the caller locks the release. */
export async function decisionHold(
  claim: typeof claimsTable.$inferSelect,
  r: Held,
  exec: Pick<typeof db, 'execute'> = db
): Promise<string | null> {
  if (!readinessGated(claim)) return null;
  const found = await newerUncheckedOf([claim.id], exec);
  return decisionHoldText(r, found.get(claim.id) ?? null);
}
