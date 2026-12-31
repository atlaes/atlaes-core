/**
 * Which partner terms were valid when (launch task 138). A quarter shows the
 * terms of each part of it. Terms entered or withdrawn afterwards do change
 * the past, so the report names every such change with its day, person and
 * reason.
 */

import type { PartnerTermsRow } from '../drizzle/schema/partners';
import { todayBerlin, type IsoDate } from './payout-flow/deadlines';

interface Days {
  from: IsoDate;
  to: IsoDate;
}

/** Without a start date: incomplete, and shown from the day of entry. */
const startOf = (t: PartnerTermsRow): IsoDate =>
  t.startsOn ?? todayBerlin(t.createdAt);

/**
 * The terms of a placement on a day: its own before the partner's, the
 * latest start before that day first. Terms without a start date only say
 * what is still missing.
 */
export function termsOn(
  terms: PartnerTermsRow[],
  partner: string,
  placement: string | null,
  day: IsoDate
): PartnerTermsRow | null {
  const usable = terms
    .filter((t) => t.partner === partner && !t.withdrawnAt && startOf(t) <= day)
    .sort(
      (a, b) =>
        (b.startsOn ?? '').localeCompare(a.startsOn ?? '') ||
        b.createdAt.getTime() - a.createdAt.getTime()
    );
  return (
    (placement && usable.find((t) => t.placement === placement)) ||
    usable.find((t) => !t.placement) ||
    null
  );
}

export interface TermsPeriod extends Days {
  row: PartnerTermsRow | null;
}

const dayBefore = (day: IsoDate): IsoDate =>
  new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);

/** The terms of every part of the range, in order. */
export function termsWithin(
  terms: PartnerTermsRow[],
  partner: string,
  placement: string | null,
  range: Days
): TermsPeriod[] {
  const starts = new Set([range.from]);
  for (const t of terms) {
    const start = startOf(t);
    if (t.partner === partner && start > range.from && start <= range.to)
      starts.add(start);
  }
  const periods: TermsPeriod[] = [];
  for (const from of [...starts].sort()) {
    const row = termsOn(terms, partner, placement, from);
    const last = periods.at(-1);
    if (last && last.row?.id === row?.id) continue;
    if (last) last.to = dayBefore(from);
    periods.push({ from, to: range.to, row });
  }
  return periods;
}

export interface TermsChange {
  action: 'added' | 'withdrawn';
  at: Date;
  by: string | null;
  reason: string | null;
  row: PartnerTermsRow;
}

/** The terms as they stood at a moment. */
const asOf = (terms: PartnerTermsRow[], at: number): PartnerTermsRow[] =>
  terms
    .filter(
      (t) =>
        t.createdAt.getTime() <= at &&
        !(t.withdrawnAt && t.withdrawnAt.getTime() <= at)
    )
    .map((t) => ({ ...t, withdrawnAt: null }));

/** Changes made after days of this range they apply to. */
export function changesWithin(
  terms: PartnerTermsRow[],
  partner: string,
  placement: string | null,
  range: Days
): TermsChange[] {
  // Was this version the valid one on a day before the change?
  const touched = (t: PartnerTermsRow, known: number, made: Date) =>
    termsWithin(asOf(terms, known), partner, placement, range).some(
      (p) => p.row?.id === t.id && p.from < todayBerlin(made)
    );
  const out: TermsChange[] = [];
  for (const t of terms) {
    if (t.partner !== partner) continue;
    if (touched(t, t.createdAt.getTime(), t.createdAt))
      out.push({
        action: 'added',
        at: t.createdAt,
        by: t.createdBy,
        reason: t.backdatedReason,
        row: t,
      });
    if (t.withdrawnAt && touched(t, t.withdrawnAt.getTime() - 1, t.withdrawnAt))
      out.push({
        action: 'withdrawn',
        at: t.withdrawnAt,
        by: t.withdrawnBy,
        reason: t.withdrawnReason,
        row: t,
      });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}
