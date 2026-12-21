/**
 * Which day each open transfer fits the firm's daily limit (spec v1.5 C,
 * "Vividius · Payout queue"). Pure. Lines come in queue order (oldest
 * signature first, client line before the ATLAES line) and that order is
 * kept: a line that has to wait never lets a later one overtake it.
 *
 * The result is a plan for staff. It never marks anything paid and is
 * never shown to the client.
 */

import { round2 } from '../drv-pack/fee';
import type { IsoDate } from '../client-updates/schedule';
import {
  businessDayOnOrAfter,
  nextBusinessDay,
  type Closures,
} from '../working-days';

/** Enough working days to look ahead for free capacity. */
const HORIZON = 250;

export interface ForecastLine {
  id: string;
  amount: number;
  /** Held, or no valid account: takes no capacity. */
  blocked?: boolean;
  /** A confirmed part of a split transfer. */
  part?: { releaseId: string; number: number; plannedOn: IsoDate } | null;
}

export interface ProposedPart {
  amount: number;
  date: IsoDate;
}

export interface LineForecast {
  date: IsoDate;
  /** Free capacity of that day once this line is sent. */
  leftAfter: number;
  /** Over the limit and not split yet: the transfers to confirm. */
  proposal?: ProposedPart[];
}

export interface ForecastInput {
  today: IsoDate;
  limit: number;
  closures: Closures;
  /** Recorded debits per actual transfer date. */
  usedByDate: ReadonlyMap<IsoDate, number>;
  lines: readonly ForecastLine[];
}

export function planTransfers(input: ForecastInput): Map<string, LineForecast> {
  const { limit, closures } = input;
  const planned = new Map<IsoDate, number>();
  const free = (d: IsoDate) =>
    round2(
      Math.max(
        0,
        limit - (input.usedByDate.get(d) ?? 0) - (planned.get(d) ?? 0)
      )
    );
  const take = (d: IsoDate, amount: number) => {
    planned.set(d, round2((planned.get(d) ?? 0) + amount));
    return free(d);
  };
  const firstFit = (from: IsoDate, amount: number): IsoDate | null => {
    let d = businessDayOnOrAfter(from, closures);
    for (let i = 0; i < HORIZON; i++) {
      if (free(d) >= amount) return d;
      d = nextBusinessDay(d, closures);
    }
    return null;
  };

  const out = new Map<string, LineForecast>();
  let cursor = businessDayOnOrAfter(input.today, closures);
  const lastPartDay = new Map<string, IsoDate>();

  for (const line of input.lines) {
    if (line.blocked || !(line.amount > 0)) continue;

    if (line.part) {
      // Two parts never share a banking day.
      const previous = lastPartDay.get(line.part.releaseId);
      let from =
        line.part.plannedOn > input.today ? line.part.plannedOn : input.today;
      if (previous && from <= previous)
        from = nextBusinessDay(previous, closures);
      const date = firstFit(from, line.amount);
      if (!date) continue;
      lastPartDay.set(line.part.releaseId, date);
      out.set(line.id, { date, leftAfter: take(date, line.amount) });
      continue;
    }

    if (line.amount > limit) {
      const proposal = proposeParts(line.amount, cursor, limit, closures, free);
      if (!proposal) continue;
      proposal.forEach((p) => take(p.date, p.amount));
      cursor = proposal[0].date;
      out.set(line.id, {
        date: proposal[0].date,
        leftAfter: free(proposal[0].date),
        proposal,
      });
      continue;
    }

    const date = firstFit(cursor, line.amount);
    if (!date) continue;
    cursor = date;
    out.set(line.id, { date, leftAfter: take(date, line.amount) });
  }
  return out;
}

/**
 * The fewest transfers for an amount over the daily limit, on consecutive
 * working days, starting on the first day that makes that possible: with
 * EUR 20,000 free today, EUR 78,000 starts tomorrow.
 */
export function proposeParts(
  amount: number,
  from: IsoDate,
  limit: number,
  closures: Closures,
  free: (d: IsoDate) => number = () => limit
): ProposedPart[] | null {
  const count = Math.ceil(round2(amount) / limit);
  let start = businessDayOnOrAfter(from, closures);
  for (let i = 0; i < HORIZON; i++) {
    const parts: ProposedPart[] = [];
    let left = round2(amount);
    let d = start;
    for (let k = 0; k < count && left > 0; k++) {
      const part = Math.min(left, free(d));
      if (part <= 0) break;
      parts.push({ amount: round2(part), date: d });
      left = round2(left - part);
      d = nextBusinessDay(d, closures);
    }
    if (left === 0) return parts;
    start = nextBusinessDay(start, closures);
  }
  return null;
}

/** Why a staff-edited split cannot be used, or null. */
export function splitProblem(
  parts: readonly ProposedPart[],
  amount: number,
  limit: number,
  closures: Closures,
  today: IsoDate
): string | null {
  if (parts.length < 2) return 'Enter at least two transfers.';
  if (parts.some((p) => !(p.amount > 0)))
    return 'Each transfer must be more than zero.';
  if (parts.some((p) => round2(p.amount) !== p.amount))
    return 'Use at most two decimal places.';
  if (parts.some((p) => p.amount > limit))
    return 'A transfer is over the daily limit.';
  if (round2(parts.reduce((s, p) => s + p.amount, 0)) !== round2(amount))
    return 'The transfers must add up to the authorised amount.';
  for (const [i, p] of parts.entries()) {
    if (p.date < today) return 'Choose today or a later date.';
    if (businessDayOnOrAfter(p.date, closures) !== p.date)
      return 'Choose working days only.';
    if (i > 0 && p.date <= parts[i - 1].date)
      return 'Each transfer needs its own, later day.';
  }
  return null;
}
