/**
 * Which pension office was responsible for a claim on which day, replayed
 * from the recorded changes. Pure.
 *
 * Only a transfer moves a claim from one office to the next. An office saved
 * by hand on the case corrects the office that has it now: nobody recorded a
 * day on which it moved. The office on the claim is always the last word on
 * who has it today.
 */

import type { IsoDate } from '../client-updates/schedule';
import { officeKey } from '../office-calls/offices';

export interface OfficeChange {
  kind: 'transfer' | 'staff';
  office: string | null;
  previousOffice: string | null;
  effectiveOn: IsoDate;
}

export interface Stint {
  /** Null: no record names the office. */
  office: string | null;
  from: IsoDate;
}

export interface Timeline {
  /** In order of date; neighbours are different offices. */
  stints: Stint[];
  /** Another office was saved by hand after posting, without a transfer. */
  handChanged: boolean;
  /** A transfer is dated on or before the posting. */
  earlyTransfer: boolean;
}

interface Working extends Stint {
  /** It began with a recorded transfer. */
  transfer: boolean;
  /** The office before a correction by hand. */
  was?: string | null;
  handChanged?: boolean;
}

const same = (a: string | null, b: string | null) =>
  officeKey(a) === officeKey(b);

/** `changes` in the order they were recorded. */
export function timelineOf(
  filedOn: IsoDate,
  changes: OfficeChange[],
  current: string | null,
  today: IsoDate
): Timeline {
  const stints: Working[] = [{ office: null, from: filedOn, transfer: false }];
  let earlyTransfer = false;
  for (const e of changes) {
    const last = stints[stints.length - 1];
    if (e.kind === 'staff') {
      last.office ??= e.previousOffice;
      if (same(last.office, e.office)) continue;
      if (officeKey(last.office)) {
        last.was ??= last.office;
        last.handChanged = e.effectiveOn > filedOn;
      }
      last.office = e.office;
      continue;
    }
    if (e.effectiveOn <= filedOn) {
      // The office had the claim from the start.
      earlyTransfer = true;
      stints[0].office = e.office;
      continue;
    }
    const from = e.effectiveOn > today ? today : e.effectiveOn;
    let i = stints.length - 1;
    while (stints[i].from > from) i--;
    const before = stints[i];
    // What the claim showed when the transfer was recorded.
    if (before === last && officeKey(e.previousOffice)) {
      if (!same(e.previousOffice, before.office)) {
        if (!same(e.previousOffice, e.office)) before.office = e.previousOffice;
        else before.office ??= e.previousOffice;
      }
    }
    if (same(before.office, e.office)) {
      // Heard on a call and confirmed by letter: one transfer.
      if (before.transfer || before !== last) continue;
      // Saved by hand first, the transfer recorded afterwards: until its
      // date another office had the claim.
      before.office = before.was ?? null;
      before.handChanged = false;
    }
    stints.splice(i + 1, 0, { office: e.office, from, transfer: true });
  }
  if (officeKey(current)) stints[stints.length - 1].office = current;
  const merged: Working[] = [];
  for (const s of stints) {
    // Two transfers on one day: the one recorded last counts.
    if (merged.length > 1 && merged[merged.length - 1].from === s.from)
      merged.pop();
    const last = merged[merged.length - 1];
    if (last && same(last.office, s.office)) last.handChanged ||= s.handChanged;
    else merged.push({ ...s });
  }
  return {
    stints: merged.map(({ office, from }) => ({ office, from })),
    handChanged: merged.some((s) => s.handChanged),
    earlyTransfer,
  };
}

/** The stint that was running on a day; before posting: the first. */
export function stintOn(stints: Stint[], day: IsoDate): number {
  let i = stints.length - 1;
  while (i > 0 && stints[i].from > day) i--;
  return i;
}
