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
import { amountsMatch, autoMatchTarget } from './readiness';

type DecisionRow = typeof payoutDecisions.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;
type Dated = Pick<DecisionRow, 'createdAt' | 'decisionDate'>;

const day = (d: Dated): string =>
  d.decisionDate ?? (d.createdAt ? todayBerlin(d.createdAt) : '');

/**
 * Recorded later, or dated later. A date can be typed wrongly or missing, so
 * for stopping a payment either one is enough; `latestFirst` only says which
 * decision is shown and used first.
 */
export const isNewer = (d: Dated, than: Dated): boolean =>
  (d.createdAt && than.createdAt ? d.createdAt > than.createdAt : false) ||
  (!!d.decisionDate &&
    !!than.decisionDate &&
    d.decisionDate > than.decisionDate);

/** `a` was the later one of the two before a correction, now `b` is. */
export const orderTurned = (
  before: { a: Dated; b: Dated },
  now: { a: Dated; b: Dated }
): boolean =>
  latestFirst([before.a, before.b])[0] === before.a &&
  latestFirst([now.a, now.b])[0] === now.b;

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
 * The one waiting credit fits a decision to the cent, but another one,
 * dated or recorded later, names another amount, or none: a manager decides.
 * One that a manager recorded as a further award contradicts nothing.
 */
export function outdatedMatch(
  decisions: DecisionRow[],
  releases: ReleaseRow[]
): { release: ReleaseRow; older: DecisionRow; newer: DecisionRow } | null {
  const sorted = latestFirst(decisions.filter((d) => d.publishedAt));
  for (const older of sorted) {
    const release = autoMatchTarget(older, releases);
    if (!release) continue;
    const amount = payableCents(older);
    const newer = sorted.find(
      (d) =>
        !d.awardApprovedBy && payableCents(d) !== amount && isNewer(d, older)
    );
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
 * The one it is matched to unless the manager picks another: the latest, if
 * it names the amount that arrived. If not, the decision the payout had
 * before it was stopped, as a signed payout keeps its own; else the one that
 * names the amount; else the latest.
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
  if (!latest || fits(latest)) return latest;
  return (
    choices.find((d) => d.id === r.decisionId) ?? choices.find(fits) ?? latest
  );
}

/**
 * The decision the client is asked to review and sign for now: the one a
 * person matched the open payout to, else the latest published one.
 */
export function clientDecision(
  decisions: DecisionRow[],
  releases: ReleaseRow[]
): DecisionRow | null {
  const latest = latestPublished(decisions);
  const open = releases.find((r) => r.status === 'open' && byPerson(r));
  return (
    (open &&
      decisions.find((d) => d.publishedAt && d.id === open.decisionId)) ||
    latest
  );
}

/**
 * No payment is awaited for this decision: a person matched the money of the
 * case to another one. While that payout is open, always. Once it is signed,
 * if this decision was there when they chose. A decision that staff recorded
 * as a further award has a payment of its own.
 */
export const settledByChoice = (
  d: Pick<DecisionRow, 'id' | 'publishedAt' | 'awardBasis'>,
  releases: ReleaseRow[]
): boolean =>
  !d.awardBasis &&
  releases.some(
    (r) =>
      r.status !== 'cancelled' &&
      byPerson(r) &&
      !!r.decisionId &&
      r.decisionId !== d.id &&
      (!wasInstructed(r) || (!!d.publishedAt && d.publishedAt <= r.matchedAt!))
  );

const byPerson = (r: ReleaseRow): boolean =>
  !!r.matchedAt && !!r.matchedBy && !['auto', 'backfill'].includes(r.matchedBy);
