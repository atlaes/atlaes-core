/**
 * Which of several refund decisions is the latest, and which one a payment
 * belongs to. Pure. GPR only: CompanyPension keeps the order of recording.
 *
 * The date on the decision counts. When it was stored is only the tie-break:
 * a client can upload the decision of 20 December before staff record the
 * letter of 1 December. Without a date the day it was stored counts.
 */
import type {
  payoutDecisions,
  payoutReleases,
} from '../../drizzle/schema/payout';
import { payableCents } from '../partial-payment';
import { awardState, wasInstructed } from './additional-award';
import { todayBerlin } from './deadlines';
import { rematchReason } from './match-hold';
import { amountsMatch, autoMatchTarget } from './readiness';

type DecisionRow = typeof payoutDecisions.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;
type Dated = Pick<DecisionRow, 'createdAt' | 'decisionDate'>;

const day = (d: Dated): string =>
  d.decisionDate ?? (d.createdAt ? todayBerlin(d.createdAt) : '');

/** Latest first. */
export function latestFirst<D extends Dated>(decisions: D[]): D[] {
  return [...decisions].sort(
    (a, b) =>
      day(b).localeCompare(day(a)) ||
      (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)
  );
}

export const latestPublished = <
  D extends Dated & Pick<DecisionRow, 'publishedAt'>,
>(
  decisions: D[]
): D | null => latestFirst(decisions.filter((d) => d.publishedAt))[0] ?? null;

/**
 * The one waiting credit fits an older decision to the cent, but a later
 * one names another amount, or none: a manager decides. A later one that a
 * manager recorded as a further award contradicts nothing.
 */
export function outdatedMatch(
  decisions: DecisionRow[],
  releases: ReleaseRow[]
): { release: ReleaseRow; older: DecisionRow; newer: DecisionRow } | null {
  const sorted = latestFirst(decisions.filter((d) => d.publishedAt));
  for (const [i, older] of sorted.entries()) {
    const release = autoMatchTarget(older, releases);
    if (!release) continue;
    // The latest one fits: nothing is outdated.
    if (!i) return null;
    const amount = payableCents(older);
    const newer = sorted
      .slice(0, i)
      .find((d) => !d.awardApprovedBy && payableCents(d) !== amount);
    return newer ? { release, older, newer } : null;
  }
  return null;
}

/**
 * Published decisions this payout can belong to, latest first. What a
 * manager recorded as a further award never takes over the first payout.
 */
export function matchChoices(
  decisions: DecisionRow[],
  releases: ReleaseRow[],
  releaseId: string
): DecisionRow[] {
  const all = latestFirst(decisions.filter((d) => d.publishedAt));
  if (releases.some((r) => r.id !== releaseId && wasInstructed(r))) return all;
  const own = all.filter((d) => !d.awardApprovedBy);
  return own.length ? own : all;
}

/**
 * The one it is matched to unless the manager picks another: the latest. If
 * a newer one stopped the payout and does not name the amount that arrived,
 * it stays with the decision it had, as a signed payout does.
 */
export function suggestedDecision(
  decisions: DecisionRow[],
  releases: ReleaseRow[],
  r: ReleaseRow
): DecisionRow | null {
  const choices = matchChoices(decisions, releases, r.id);
  const latest = choices[0] ?? null;
  const fits = (d: DecisionRow) =>
    amountsMatch(awardState(d, releases).payableEur, r.amountReceivedEur);
  if (!latest || !rematchReason(r) || fits(latest)) return latest;
  return (
    choices.find((d) => d.id === r.decisionId) ?? choices.find(fits) ?? latest
  );
}

/**
 * The decision the client is asked to review and sign for now: the one the
 * open payout was matched to again after a newer decision had stopped it,
 * else the latest published one.
 */
export function clientDecision(
  decisions: DecisionRow[],
  releases: ReleaseRow[]
): DecisionRow | null {
  const latest = latestPublished(decisions);
  const open = releases.find(
    (r) => r.status === 'open' && r.matchedAt && rematchedByHand(r)
  );
  return (
    (open &&
      decisions.find((d) => d.publishedAt && d.id === open.decisionId)) ||
    latest
  );
}

const rematchedByHand = (r: ReleaseRow): boolean =>
  !!r.matchHeldAt &&
  !!rematchReason({ ...r, matchedAt: null }) &&
  r.matchedAt! >= r.matchHeldAt;
