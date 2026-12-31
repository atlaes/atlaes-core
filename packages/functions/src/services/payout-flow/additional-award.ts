/**
 * Additional awards (refund decision & payout release spec v1.5, 18 Dec
 * 2026, "Additional award"). A further decision and its credit become a
 * new release on the same case. Pure.
 *
 * Two things have to be right before the client hears about it:
 *
 *  - what is newly payable. A further decision states either the additional
 *    amount alone or the revised total of the whole award. Only staff can
 *    tell (`awardBasis`); until then it is unclear and nothing is matched.
 *  - which fees are left. The percentage fee counts against the cap that
 *    earlier payouts already used, and the law firm's retention and the
 *    deregistration service are never charged a second time.
 *
 * Only signed releases count as paid: a signed instruction is an order to
 * the law firm, an open or cancelled release is not. A release the client
 * signs again after a bank change keeps counting.
 */

import { round2 } from '../drv-pack/fee';

export const AWARD_BASES = ['additional', 'cumulative'] as const;
export type AwardBasis = (typeof AWARD_BASES)[number];

export interface InstructedRelease {
  status: string;
  instructionVersion?: number | null;
}

/** Signed, or signed before and waiting for a new account (bank change). */
export const wasInstructed = (r: InstructedRelease): boolean =>
  r.status === 'signed' ||
  (r.status === 'open' && (r.instructionVersion ?? 1) > 1);

/** Fees already charged on the signed releases of a case. */
export interface PriorFees {
  percentageFee: number;
  lawFirmFee: number;
  deregistration: number;
}

/**
 * The one rule for the wording "additional refund" (e-mails, account,
 * summary, instruction, staff): there was an earlier payout, on this case or,
 * known by its fees, before the platform.
 */
export const isAdditionalRefund = (r: {
  previousReleaseId: string | null;
  priorFees: PriorFees | null;
}): boolean => !!r.previousReleaseId || !!r.priorFees;

export interface FeeRow extends InstructedRelease {
  feeEur: string | number;
  lawFirmFeeEur: string | number;
  deregistrationSurchargeEur: string | number | null;
}

/** null: nothing was paid out before. */
export function priorFeesOf(releases: FeeRow[]): PriorFees | null {
  const signed = releases.filter(wasInstructed);
  if (!signed.length) return null;
  const sum = (pick: (r: FeeRow) => number) =>
    round2(signed.reduce((s, r) => s + pick(r), 0));
  const deregistration = (r: FeeRow) =>
    Number(r.deregistrationSurchargeEur ?? 0);
  return {
    percentageFee: sum((r) => Number(r.feeEur) - deregistration(r)),
    lawFirmFee: sum((r) => Number(r.lawFirmFeeEur)),
    deregistration: sum(deregistration),
  };
}

export interface AwardDecision {
  id: string;
  refundAmountEur: string | number | null;
  createdAt?: Date | null;
  awardBasis?: string | null;
  priorAwardEur?: string | number | null;
}

export interface AwardRelease extends InstructedRelease {
  decisionId: string | null;
  signedAt?: Date | null;
}

const num = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v))
    ? null
    : round2(Number(v));

export interface AwardFigures {
  /** Awarded before this decision. */
  priorEur: number;
  /** The whole award including this decision. */
  totalEur: number;
  /** Newly payable. */
  additionalEur: number;
}

/** null until staff said what the stated amount is, or if it cannot be. */
export function awardFigures(d: AwardDecision): AwardFigures | null {
  const stated = num(d.refundAmountEur);
  const prior = num(d.priorAwardEur);
  if (stated === null || prior === null || prior <= 0) return null;
  if (d.awardBasis === 'additional')
    return stated > 0
      ? {
          priorEur: prior,
          totalEur: round2(prior + stated),
          additionalEur: stated,
        }
      : null;
  if (d.awardBasis === 'cumulative')
    return stated > prior
      ? {
          priorEur: prior,
          totalEur: stated,
          additionalEur: round2(stated - prior),
        }
      : null;
  return null;
}

export type AwardState =
  /** First payout of the case: the stated amount is payable. */
  | { kind: 'first'; payableEur: number | null }
  /** This decision was already paid out; a new credit needs a new one. */
  | { kind: 'paid'; payableEur: null }
  /** A further decision, and staff still have to say what its amount is. */
  | { kind: 'unclear'; payableEur: null }
  | { kind: 'additional'; payableEur: number };

/** What the decision still pays out, given the signed releases. */
export function awardState(
  d: AwardDecision,
  releases: AwardRelease[]
): AwardState {
  const signed = releases.filter(wasInstructed);
  if (!signed.length)
    return { kind: 'first', payableEur: num(d.refundAmountEur) };
  const paid = signed.some(
    (r) =>
      r.decisionId === d.id ||
      // Signed before decisions were linked to releases (0049).
      (!r.decisionId &&
        !!r.signedAt &&
        !!d.createdAt &&
        d.createdAt.getTime() <= r.signedAt.getTime())
  );
  if (paid) return { kind: 'paid', payableEur: null };
  const figures = awardFigures(d);
  return figures
    ? { kind: 'additional', payableEur: figures.additionalEur }
    : { kind: 'unclear', payableEur: null };
}

/**
 * The award staff are asked to confirm as "already awarded": the total of
 * the decision paid last, else everything paid out so far.
 */
export function suggestedPriorAward(
  decisions: AwardDecision[],
  releases: (AwardRelease & { amountReceivedEur: string | number })[]
): number | null {
  const signed = releases
    .filter(wasInstructed)
    .sort(
      (a, b) => (a.signedAt?.getTime() ?? 0) - (b.signedAt?.getTime() ?? 0)
    );
  if (!signed.length) return null;
  const last = signed[signed.length - 1];
  const d = decisions.find((x) => x.id === last.decisionId);
  const total = d
    ? (awardFigures(d)?.totalEur ?? num(d.refundAmountEur))
    : null;
  return (
    total ?? round2(signed.reduce((s, r) => s + Number(r.amountReceivedEur), 0))
  );
}
