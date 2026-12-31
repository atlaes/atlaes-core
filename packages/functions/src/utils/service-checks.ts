/**
 * "Other refunds from Germany" (handover v1.2 ch. 10): which card a client
 * sees, what a check shows them, and what staff have to do. Pure.
 */
import type { EmployerKind, EmployerScheme } from './employers';

export const CHECK_SCHEMES = [
  'unknown',
  'company_pension',
  'vbl',
  'zvk',
  'vddb',
  'vddko',
] as const;
export type CheckScheme = (typeof CHECK_SCHEMES)[number];

/** Names of the schemes as clients and staff read them. */
export const SCHEME_NAMES: Record<CheckScheme, string> = {
  unknown: 'Not known yet',
  company_pension: 'Company pension',
  vbl: 'VBL',
  zvk: 'ZVK',
  vddb: 'VddB',
  vddko: 'VddKO',
};

export const CHECK_OUTCOMES = [
  'indication',
  'inconclusive',
  'more_information',
  'next_step',
] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

/** Upload limits per check. */
export const MAX_CHECK_FILES = 20;
export const MAX_CHECK_FILE_BYTES = 10 * 1024 * 1024;

// -------------------------------------------------------------------- card

export interface EmployerFacts {
  /** The name to show: of the directory entry, else as the client wrote it. */
  name: string;
  /** Null: not in the directory, or not clearly one entry. */
  kind: EmployerKind | null;
  /** Evidence that still stands. */
  schemes: EmployerScheme[];
}

export type CardChoice =
  | { variant: 'employer'; employer: string }
  | { variant: 'supplementary'; employer: string; scheme: CheckScheme | null }
  | { variant: 'general' };

const PUBLIC_SCHEMES = ['vbl', 'zvk', 'vddb', 'vddko'] as const;
const PUBLIC_KINDS: EmployerKind[] = [
  'university_research',
  'government',
  'municipal',
  'performing_arts',
];

/**
 * An employer is named as offering a company pension only on evidence about
 * that employer. A public employer leads to the supplementary pension; the
 * scheme is named only on evidence. Everyone else gets the general check.
 */
export function chooseCard(employers: readonly EmployerFacts[]): CardChoice {
  const company = employers.find((e) => e.schemes.includes('company_pension'));
  if (company) return { variant: 'employer', employer: company.name };
  for (const e of employers) {
    const schemes = PUBLIC_SCHEMES.filter((s) => e.schemes.includes(s));
    if (schemes.length)
      return {
        variant: 'supplementary',
        employer: e.name,
        scheme: schemes.length === 1 ? schemes[0] : null,
      };
  }
  const publicOne = employers.find(
    (e) => e.kind && PUBLIC_KINDS.includes(e.kind)
  );
  return publicOne
    ? { variant: 'supplementary', employer: publicOne.name, scheme: null }
    : { variant: 'general' };
}

// ------------------------------------------------------------------- check

/** What is known about the refund the check was asked from. */
export interface RefundFacts {
  /** A verified positive decision is on file. */
  approved: boolean;
  /** The client heard of it from us. */
  told: boolean;
  /** A rejection was published to the client. */
  rejected: boolean;
}

export interface FindingFacts {
  outcome: CheckOutcome;
  needsDecision: boolean;
}

/** Only a private company pension can depend on the refund decision. */
export function mayNeedDecision(
  scheme: CheckScheme,
  outcome: CheckOutcome
): boolean {
  return (
    scheme === 'company_pension' &&
    (outcome === 'indication' || outcome === 'next_step')
  );
}

export type ClientStage =
  | 'in_review'
  | 'more_information'
  | 'inconclusive'
  | 'finding'
  | 'waiting'
  | 'available'
  | 'on_hold'
  | 'closed';

/**
 * What the client sees. A decision the client was not told about changes
 * nothing here: 'waiting' stays until `told`.
 */
export function clientStage(
  check: { closed: boolean; reviewing: boolean },
  finding: FindingFacts | null,
  refund: RefundFacts
): ClientStage {
  if (check.closed) return 'closed';
  if (check.reviewing || !finding) return 'in_review';
  if (finding.outcome === 'more_information') return 'more_information';
  if (finding.outcome === 'inconclusive') return 'inconclusive';
  if (finding.needsDecision) {
    if (refund.approved && refund.told) return 'available';
    return refund.rejected ? 'on_hold' : 'waiting';
  }
  return finding.outcome === 'next_step' ? 'available' : 'finding';
}

export type CheckWork = 'review' | 'decision' | 'client_wants' | 'action';

/** What staff have to do next; null: nothing (so no task). */
export function checkWork(
  check: {
    closed: boolean;
    reviewing: boolean;
    decisionFollowedUp: boolean;
    nextStepWanted: boolean;
    nextActionOn: string | null;
  },
  finding: FindingFacts | null,
  refund: RefundFacts
): CheckWork | null {
  if (check.closed) return null;
  if (check.reviewing) return 'review';
  if (finding?.needsDecision && refund.approved && !check.decisionFollowedUp)
    return 'decision';
  if (check.nextStepWanted) return 'client_wants';
  return check.nextActionOn ? 'action' : null;
}

/** The list of staff: work, waiting for somebody else, or closed. */
export type CheckList = 'work' | 'waiting' | 'closed';
export const listOf = (
  closed: boolean,
  work: CheckWork | null,
  /** A finding only has to be shown to the client. */
  toShow = false
): CheckList => (closed ? 'closed' : work || toShow ? 'work' : 'waiting');

/**
 * A finding that leaves the next move with us needs that move and its day;
 * one that waits for the refund decision is brought back by the decision.
 */
export function findingProblem(
  f: FindingFacts & {
    scheme: CheckScheme;
    nextAction: string | null;
    nextActionOn: string | null;
  },
  today: string
): string | null {
  if (f.needsDecision && !mayNeedDecision(f.scheme, f.outcome))
    return f.scheme === 'company_pension'
      ? 'Only an indication or a next step can wait for the refund decision.'
      : 'Only a private company pension can wait for the refund decision. VBL, ZVK, VddB and VddKO go on without it.';
  if (f.scheme === 'unknown' && ['indication', 'next_step'].includes(f.outcome))
    return 'Choose which pension the finding is about.';
  if (!!f.nextAction !== !!f.nextActionOn)
    return 'Enter the next action together with its date.';
  if (f.nextActionOn && f.nextActionOn < today)
    return 'The date of the next action is in the past.';
  if (!f.nextAction && !f.needsDecision && f.outcome !== 'inconclusive')
    return 'Enter the next action and its date.';
  return null;
}
