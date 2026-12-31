/**
 * Two paper originals (launch handover v1.2, ch. 03): who needs them and
 * what their state allows. Pure; services/paper-originals asks it.
 */

export const PAPERS = ['poa', 'payment'] as const;
export type PaperKey = (typeof PAPERS)[number];
/** `problem`: the firm says it is missing or cannot be used. */
export type PaperState = 'awaited' | 'received' | 'problem';

export interface OfficeFacts {
  /** A DRV refund of the person themselves, filed by the law firm. */
  applies: boolean;
  /** Office the application goes to; null while not known. */
  carrier: string | null;
  citizenship: string | null;
  residence: string | null;
  vsnrPrefix: number | null;
}

/**
 * - `required`: DRV Oldenburg-Bremen, whatever the nationality.
 * - `check`: Australia or number prefix 28, but another office or none yet:
 *   staff verify the office.
 * - `normal`: the usual route.
 */
export type OriginalsNeed = 'none' | 'required' | 'check' | 'normal';

const POSTAL_OFFICE = 'OLB';
const CHECK_COUNTRY = 'AU';
const CHECK_PREFIX = 28;

export function originalsNeed(f: OfficeFacts): OriginalsNeed {
  if (!f.applies) return 'none';
  if (f.carrier === POSTAL_OFFICE) return 'required';
  return f.citizenship === CHECK_COUNTRY ||
    f.residence === CHECK_COUNTRY ||
    f.vsnrPrefix === CHECK_PREFIX
    ? 'check'
    : 'normal';
}

/**
 * Does the claim need them? What was decided for the claim counts. Without
 * a decision only an order from the start day on, so that switching the
 * flow on never stops a case that is already under way.
 */
export function originalsApply(c: {
  decision: boolean | null;
  need: OriginalsNeed;
  /** Berlin day of the order; null for a draft. */
  orderedOn: string | null;
  startsOn: string | null;
}): boolean {
  if (c.need === 'none') return false;
  if (c.decision !== null) return c.decision;
  return (
    c.need === 'required' &&
    !!c.startsOn &&
    !!c.orderedOn &&
    c.orderedOn >= c.startsOn
  );
}

export type PaperStates = Record<PaperKey, PaperState>;
/** What the portal shows: outstanding, incomplete, or both here. */
export type OriginalsState = 'awaited' | 'incomplete' | 'received';

export function originalsState(papers: PaperStates): OriginalsState {
  const all = PAPERS.map((k) => papers[k]);
  if (all.every((s) => s === 'received')) return 'received';
  return all.every((s) => s === 'awaited') ? 'awaited' : 'incomplete';
}

/**
 * An original received up to the day the client's details on it were
 * corrected is out of date: a new one has to come by post.
 */
export const outdated = (
  receivedOn: string | null,
  correctedOn: string | null
): boolean => !!receivedOn && !!correctedOn && receivedOn <= correctedOn;

/** Papers the client still has to post; a problem is staff's first. */
export const papersToPost = (papers: PaperStates): PaperKey[] =>
  PAPERS.filter((k) => papers[k] === 'awaited');

/**
 * The firm reports papers it cannot use. The other one was in the same
 * envelope and is kept.
 */
export function afterProblem(
  before: PaperStates,
  bad: readonly PaperKey[]
): PaperStates {
  const state = (k: PaperKey): PaperState =>
    bad.includes(k) ? 'problem' : 'received';
  return bad.length ? { poa: state('poa'), payment: state('payment') } : before;
}

/** The number the client writes on the envelope. */
export const originalsReference = (claimId: string): string =>
  claimId.slice(0, 8).toUpperCase();

/** As typed by the firm; null when it cannot be one of ours. */
export function readReference(typed: string): string | null {
  const ref = typed.replace(/[^0-9a-z]/gi, '').toUpperCase();
  return /^[0-9A-F]{8}$/.test(ref) ? ref : null;
}
