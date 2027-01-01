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

/** What a decision was made for, kept with it. */
export type DecisionFacts = Omit<OfficeFacts, 'applies'>;
const FACTS: [keyof DecisionFacts, string][] = [
  ['carrier', 'pension office'],
  ['citizenship', 'nationality'],
  ['residence', 'country of residence'],
  ['vsnrPrefix', 'insurance number'],
];

/**
 * What is not as it was at the decision, in words; empty: it still counts.
 * "Needed" rests on the office alone. "Not needed" also on the details that
 * let the office be guessed: better one look too many.
 */
export const factsChanged = (
  before: DecisionFacts | null,
  now: DecisionFacts,
  needed: boolean
): string[] =>
  FACTS.filter(
    ([k]) => (k === 'carrier' || !needed) && (!before || before[k] !== now[k])
  ).map(([, w]) => w);

/**
 * Does the claim need them? "Not needed" by staff counts for the office and
 * the details it was made for. "Needed" by staff stays until staff decide
 * again, whatever changes. Otherwise the rule answers. Without a decision: only for an
 * order from the start day on, so that switching the flow on never stops a
 * case that is already under way. What was once needed stays needed as
 * long as the office asks for it, whatever the settings say later.
 */
export function originalsApply(c: {
  decision: {
    needed: boolean;
    source: 'rule' | 'staff';
    /** Something in `factsChanged`. */
    lapsed: boolean;
  } | null;
  need: OriginalsNeed;
  /** Berlin day of the order; null for a draft. */
  orderedOn: string | null;
  startsOn: string | null;
}): boolean {
  if (c.need === 'none') return false;
  if (
    c.decision?.source === 'staff' &&
    (c.decision.needed || !c.decision.lapsed)
  )
    return c.decision.needed;
  if (c.need !== 'required') return false;
  // Staff had looked at it, and only their reason has gone: the start day
  // protects the cases nobody looked at.
  if (c.startsOn && c.decision?.lapsed) return true;
  return (
    !!c.decision?.needed ||
    (!!c.startsOn && !!c.orderedOn && c.orderedOn >= c.startsOn)
  );
}

/**
 * Oldenburg-Bremen takes no online signature, whatever the settings, the day
 * of the order or an earlier "not needed" say. While the case is on the paper
 * route (`needed`) it may go to the firm with the originals in the post: the
 * firm records them, and nothing is posted before. Off that route nothing
 * would stop a pack signed online, so the release waits for both originals.
 */
export const releaseWaitsForOriginals = (c: {
  need: OriginalsNeed;
  needed: boolean;
  state: OriginalsState;
}): boolean => c.need === 'required' && !c.needed && c.state !== 'received';

export type PaperStates = Record<PaperKey, PaperState>;
/** What the portal shows: outstanding, incomplete, or both here. */
export type OriginalsState = 'awaited' | 'incomplete' | 'received';

export function originalsState(papers: PaperStates): OriginalsState {
  const all = PAPERS.map((k) => papers[k]);
  if (all.every((s) => s === 'received')) return 'received';
  return all.every((s) => s === 'awaited') ? 'awaited' : 'incomplete';
}

/** A day of receipt up to a correction: that paper shows the old details. */
export const outdated = (
  receivedOn: string,
  correctedOn: string | null
): boolean => !!correctedOn && receivedOn <= correctedOn;

/** Capitals and spaces make no other name, number or address. */
export const sameText = (a: string | null, b: string | null): boolean =>
  plain(a) === plain(b);
const plain = (v: string | null): string =>
  (v ?? '').normalize('NFC').replace(/\s+/g, '').toLowerCase();

/** What the two papers print (services/drv-pack/originals.ts). */
export interface PrintedDetails {
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  passportNumber: string | null;
  vsnr: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
}
const PRINTS: Record<PaperKey, (keyof PrintedDetails)[]> = {
  poa: [
    'firstName',
    'lastName',
    'dateOfBirth',
    'passportNumber',
    'city',
    'country',
  ],
  payment: [
    'vsnr',
    'lastName',
    'firstName',
    'street',
    'postalCode',
    'city',
    'country',
  ],
};

/** Two versions of a paper print the same when this text is the same. */
export const printedText = (paper: PaperKey, d: PrintedDetails): string =>
  JSON.stringify(PRINTS[paper].map((k) => plain(d[k])));

/** Papers the client still has to post; a problem is staff's first. */
export const papersToPost = (papers: PaperStates): PaperKey[] =>
  PAPERS.filter((k) => papers[k] === 'awaited');

/**
 * The firm reports papers it cannot use. That says nothing about the other
 * one: only a receipt that names a paper makes it received.
 */
export const afterProblem = (
  before: PaperStates,
  bad: readonly PaperKey[]
): PaperStates => ({
  poa: bad.includes('poa') ? 'problem' : before.poa,
  payment: bad.includes('payment') ? 'problem' : before.payment,
});

/** The number the client writes on the envelope. */
export const originalsReference = (claimId: string): string =>
  claimId.slice(0, 8).toUpperCase();

/** As typed by the firm; null when it cannot be one of ours. */
export function readReference(typed: string): string | null {
  const ref = typed.replace(/[^0-9a-z]/gi, '').toUpperCase();
  return /^[0-9A-F]{8}$/.test(ref) ? ref : null;
}
