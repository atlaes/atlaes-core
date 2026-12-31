/**
 * Office and complaint measurements (launch handover ch. 12, row 12-6).
 * Pure: facts of the claims in, figures and the rows behind them out. Every
 * count is the length of a list of this file, so a figure always opens
 * exactly the claims it counts.
 *
 * - A claim belongs to the month of its first application (its cohort) for
 *   good, and counts once per office that handled it.
 * - Overall time: from that posting to the date on the decision. An office:
 *   from the day it took the claim on; after a return, from the return.
 * - A complaint belongs to the office responsible when it was sent. After a
 *   transfer it stays there as "transferred before decision" and leaves that
 *   office's times. The clock starts with the first complaint to the office,
 *   overall with the first to any office.
 * - "Within N days" is asked only of rows at least N days old, decided or
 *   still open. Rows without a usable decision date, and those that ended
 *   without a decision, are apart, as under DRV performance
 *   (services/management). The money received is never a decision date.
 */

import { diffDays, type IsoDate } from '../client-updates/schedule';
import {
  drvCaseOf,
  drvState,
  firstDecision,
  letterDay,
  type DecisionLetter,
  type DrvFacts,
} from '../management/rules';
import { officeKey } from '../office-calls/offices';
import { stintOn, timelineOf, type OfficeChange } from './timeline';

export const HANDLING_WINDOWS = [90, 180] as const;
export const COMPLAINT_WINDOWS = [14, 30, 60] as const;
/** Fewer decided than this: marked as too few to compare offices by. */
export const COMPARABLE_FROM = 10;
/** The group of claims for which no record names the office. */
export const NO_OFFICE = 'none';

export interface Decision extends DecisionLetter {
  office: string | null;
  /** A rejection the application was filed again after. */
  answered: boolean;
}

export interface Complaint {
  sentOn: IsoDate;
  /** The office it went to; null: as responsible on that day. */
  office: string | null;
}

export interface ClaimFacts {
  claimId: string;
  claimant: string;
  /** Posting dates, the original one first. */
  filings: IsoDate[];
  /** On the claim today. */
  office: string | null;
  /** In the order they were recorded. */
  changes: OfficeChange[];
  /** Confirmed ones: refund decisions and rejections. */
  decisions: Decision[];
  /** These three as in DrvFacts (services/management/rules.ts). */
  notedOn: IsoDate | null;
  settled: boolean;
  ended: DrvFacts['ended'];
  /** Really sent; no draft, reminder or withdrawn record. */
  complaints: Complaint[];
  /** A decision is on file that nobody has confirmed. */
  unconfirmedDecision: boolean;
  /** An office was heard to have the case; no transfer is recorded. */
  moveReported: boolean;
}

export const STATES = [
  'decided',
  'open',
  'transferred',
  /** It took the claim on after the original application was decided. */
  'later',
  'missing_date',
  'inconsistent_date',
  'ended',
] as const;
export type State = (typeof STATES)[number];

export interface Entry {
  claimId: string;
  claimant: string;
  filedOn: IsoDate;
  /** Key and name as recorded. */
  office: string;
  officeName: string | null;
  /** The clock starts: posting, taking on, or first complaint. */
  startedOn: IsoDate;
  state: State;
  decidedOn: IsoDate | null;
  days: number | null;
  /** The next office took it on. */
  transferredOn: IsoDate | null;
  /** Complaints: every day one was sent. */
  sentOn: IsoDate[];
}

export const GAPS = [
  'office_unknown',
  'office_by_hand',
  'move_reported',
  'early_transfer',
  'decision_other_office',
  'complaint_other_office',
  'early_complaint',
  'decision_unconfirmed',
] as const;
/** What the records cannot answer for a claim. */
export type Gap = (typeof GAPS)[number];

export interface Measured {
  claimId: string;
  claimant: string;
  filedOn: IsoDate;
  handling: Entry;
  /** One per office. */
  offices: Entry[];
  complaint: Entry | null;
  /** One per office it complained to. */
  complaints: Entry[];
  gaps: Gap[];
}

interface Application {
  start: IsoDate;
  /** The next application was filed on this day. */
  until: IsoDate | null;
}

type Outcome = { state: State; decidedOn: IsoDate | null };

export const keyOf = (office: string | null) => officeKey(office) || NO_OFFICE;

const dated = (date: IsoDate | null): Outcome => ({
  state: date ? 'inconsistent_date' : 'missing_date',
  decidedOn: null,
});

/** From the first posting to the first decision, as under DRV performance. */
function originalOutcome(c: ClaimFacts, today: IsoDate): Outcome {
  const drv = drvCaseOf(
    { ...c, postedOn: c.filings[0], letters: c.decisions },
    today
  );
  switch (drvState(drv, today)) {
    case 'decided':
      return { state: 'decided', decidedOn: drv.decisionDate };
    case 'undated':
      return dated(drv.decisionDate);
    case 'open':
      return { state: 'open', decidedOn: null };
    default:
      return { state: 'ended', decidedOn: null };
  }
}

/**
 * The first decision on application `i` that stands on or after `from`, the
 * day of a complaint. An application without any decision was not answered,
 * so the clock runs on into the next one.
 */
function outcomeOf(
  c: ClaimFacts,
  apps: Application[],
  i: number,
  from: IsoDate,
  today: IsoDate
): Outcome {
  const app = apps[i];
  const filedOn = c.filings[0];
  const noted = { date: null, receivedOn: c.notedOn, answered: false };
  const day = (l: DecisionLetter) => letterDay(l, filedOn, today);
  const own = (c.decisions.length || !c.notedOn ? c.decisions : [noted]).filter(
    (l) => {
      // The rejection that led to the last application belongs to the one
      // before it, also when it was entered later.
      if (l.answered && !app.until) return false;
      if (l.answered && i === apps.length - 2 && day(l) > app.until!)
        return true;
      return (
        (i === 0 || day(l) >= app.start) && (!app.until || day(l) <= app.until)
      );
    }
  );
  if (!own.length) {
    if (app.until) return outcomeOf(c, apps, i + 1, from, today);
    if (c.settled) return dated(null);
    return { state: c.ended ? 'ended' : 'open', decidedOn: null };
  }
  const after = own.filter((l) => day(l) >= from);
  // Decided before the complaint, and not again since.
  if (!after.length) return dated(own.find((l) => l.date)?.date ?? null);
  const date = firstDecision(after, filedOn, today);
  return date && date >= filedOn && date <= today
    ? { state: 'decided', decidedOn: date }
    : dated(date);
}

export function measure(c: ClaimFacts, today: IsoDate): Measured {
  const gaps = new Set<Gap>();
  const filedOn = c.filings[0];
  const apps: Application[] = c.filings.map((start, i) => ({
    start,
    until: c.filings[i + 1] ?? null,
  }));
  const appOn = (day: IsoDate) =>
    Math.max(0, apps.filter((a) => a.start <= day).length - 1);
  const { stints, handChanged, earlyTransfer } = timelineOf(
    filedOn,
    c.changes,
    c.office,
    today
  );
  const last = apps.length - 1;
  const original = originalOutcome(c, today);
  const final =
    last > 0 ? outcomeOf(c, apps, last, apps[last].start, today) : original;
  /** Who had the claim when it was decided, or has it still. */
  const endOf = (o: Outcome, app: Application) =>
    stintOn(
      stints,
      o.decidedOn ?? (o.state === 'open' ? today : (app.until ?? today))
    );

  const complaints: Complaint[] = [];
  for (const x of [...c.complaints].sort((a, b) =>
    a.sentOn.localeCompare(b.sentOn)
  )) {
    if (x.sentOn < filedOn || x.sentOn > today) {
      gaps.add('early_complaint');
      continue;
    }
    const stint = stints[stintOn(stints, x.sentOn)];
    // Recorded with the complaint, and nowhere else.
    if (!officeKey(stint.office)) stint.office = x.office;
    const office = officeKey(x.office) ? x.office : stint.office;
    if (keyOf(office) !== keyOf(stint.office))
      gaps.add('complaint_other_office');
    // The same complaint sent twice on a day is one.
    if (
      !complaints.some(
        (o) => o.sentOn === x.sentOn && keyOf(o.office) === keyOf(office)
      )
    )
      complaints.push({ sentOn: x.sentOn, office });
  }

  const base = { claimId: c.claimId, claimant: c.claimant, filedOn };
  const timed = (startedOn: IsoDate, o: Outcome) => ({
    startedOn,
    state: o.state,
    decidedOn: o.decidedOn,
    days: o.decidedOn ? diffDays(startedOn, o.decidedOn) : null,
    transferredOn: null,
    sentOn: [] as IsoDate[],
  });
  const at = endOf(original, apps[0]);
  const handling: Entry = {
    ...base,
    office: keyOf(stints[at].office),
    officeName: stints[at].office,
    ...timed(filedOn, original),
    transferredOn: at > 0 ? stints[1].from : null,
  };

  // Offices that took it on after the last decision had nothing to decide.
  const until = Math.max(at, stintOn(stints, final.decidedOn ?? today));
  const offices: Entry[] = [];
  for (let i = 0; i <= until; i++) {
    const { office } = stints[i];
    const key = keyOf(office);
    if (offices.some((o) => o.office === key)) continue;
    let own = -1;
    for (let j = 0; j <= at; j++) if (keyOf(stints[j].office) === key) own = j;
    const entry = { ...base, office: key, officeName: office };
    if (own === at)
      offices.push({ ...entry, ...timed(stints[at].from, original) });
    else if (own < 0)
      offices.push({
        ...entry,
        ...timed(stints[i].from, { state: 'later', decidedOn: null }),
      });
    else
      offices.push({
        ...entry,
        ...timed(stints[own].from, { state: 'transferred', decidedOn: null }),
        transferredOn: stints[own + 1].from,
      });
  }

  const complaintTo = (list: Complaint[], overall: boolean): Entry => {
    const first = list[0];
    const app = appOn(first.sentOn);
    const outcome = outcomeOf(c, apps, app, first.sentOn, today);
    const end = endOf(outcome, apps[app]);
    const key = keyOf(first.office);
    const moved = key !== keyOf(stints[end].office);
    const sentTo = stintOn(stints, first.sentOn);
    const next = stints.find(
      (s, i) => i > sentTo && i <= end && keyOf(s.office) !== key
    );
    return {
      ...base,
      office: key,
      officeName: first.office,
      ...timed(
        first.sentOn,
        moved && !overall ? { state: 'transferred', decidedOn: null } : outcome
      ),
      transferredOn: moved ? (next?.from ?? null) : null,
      sentOn: list.map((x) => x.sentOn),
    };
  };
  const keys = [...new Set(complaints.map((x) => keyOf(x.office)))];
  const own = keys.map((k) =>
    complaintTo(
      complaints.filter((x) => keyOf(x.office) === k),
      false
    )
  );
  // An office that got a complaint had the claim, whatever else is recorded.
  for (const x of own)
    if (!offices.some((o) => o.office === x.office)) {
      offices.push({
        ...base,
        office: x.office,
        officeName: x.officeName,
        ...timed(x.startedOn, { state: 'transferred', decidedOn: null }),
      });
    }

  if (stints.some((s) => !officeKey(s.office))) gaps.add('office_unknown');
  if (handChanged) gaps.add('office_by_hand');
  if (c.moveReported) gaps.add('move_reported');
  if (earlyTransfer) gaps.add('early_transfer');
  if (c.unconfirmedDecision) gaps.add('decision_unconfirmed');
  for (const d of c.decisions)
    if (
      d.date &&
      d.date >= filedOn &&
      d.date <= today &&
      officeKey(d.office) &&
      keyOf(d.office) !== keyOf(stints[stintOn(stints, d.date)].office)
    )
      gaps.add('decision_other_office');

  return {
    ...base,
    handling,
    offices,
    complaint: complaints.length ? complaintTo(complaints, true) : null,
    complaints: own,
    gaps: GAPS.filter((g) => gaps.has(g)),
  };
}

// ---------------------------------------------------------------- figures

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

const known = (e: Entry) => e.state === 'decided' || e.state === 'open';
const age = (e: Entry, today: IsoDate) => diffDays(e.startedOn, today);

/** The lists behind the figures, by name. */
export const LISTS: Record<string, (e: Entry, today: IsoDate) => boolean> = {
  all: () => true,
  repeat: (e) => e.sentOn.length > 1,
  /** Went to another office before the decision, also in the overall row. */
  moved: (e) => !!e.transferredOn || e.state === 'transferred',
  ...Object.fromEntries(STATES.map((s) => [s, (e: Entry) => e.state === s])),
  ...Object.fromEntries(
    [...HANDLING_WINDOWS, ...COMPLAINT_WINDOWS].flatMap((n) => {
      const mature = (e: Entry, today: IsoDate) =>
        known(e) && age(e, today) >= n;
      return [
        [`mature_${n}`, mature],
        [
          `within_${n}`,
          (e: Entry, today: IsoDate) =>
            mature(e, today) && e.days !== null && e.days <= n,
        ],
        [
          `pending_${n}`,
          (e: Entry, today: IsoDate) => known(e) && !mature(e, today),
        ],
        [
          `undated_${n}`,
          (e: Entry, today: IsoDate) =>
            age(e, today) >= n &&
            (e.state === 'missing_date' || e.state === 'inconsistent_date'),
        ],
      ];
    })
  ),
};

export interface WindowFigure {
  days: number;
  within: number;
  /** Denominator: decided and open rows at least that old. */
  mature: number;
  /** As old, but without a usable decision date: not in the denominator. */
  undated: number;
  /** Too recent to say. */
  pending: number;
}

export interface Figures {
  /** Claims. */
  total: number;
  states: Record<State, number>;
  moved: number;
  /** Calendar days, of the decided ones. */
  medianDays: number | null;
  windows: WindowFigure[];
}

export interface ComplaintFigures extends Figures {
  /** Complaints sent; `total` is the claims they were about. */
  dispatches: number;
  repeat: number;
}

export interface OfficeRow {
  /** Null: all offices together. */
  key: string | null;
  name: string | null;
  handling: Figures;
  complaints: ComplaintFigures;
}

export function figuresOf(
  entries: Entry[],
  windows: readonly number[],
  today: IsoDate
): Figures {
  const count = (list: string) =>
    entries.filter((e) => LISTS[list](e, today)).length;
  return {
    total: entries.length,
    states: Object.fromEntries(STATES.map((s) => [s, count(s)])) as Record<
      State,
      number
    >,
    moved: count('moved'),
    medianDays: median(entries.flatMap((e) => e.days ?? [])),
    windows: windows.map((days) => ({
      days,
      within: count(`within_${days}`),
      mature: count(`mature_${days}`),
      undated: count(`undated_${days}`),
      pending: count(`pending_${days}`),
    })),
  };
}

export type Measure = 'handling' | 'complaints';

/** The rows of one line: of all offices together, or of one. */
export function entriesOf(
  claims: Measured[],
  measure: Measure,
  office: string | null
): Entry[] {
  if (office === null)
    return claims.flatMap((m) =>
      measure === 'handling' ? m.handling : (m.complaint ?? [])
    );
  return claims.flatMap((m) =>
    (measure === 'handling' ? m.offices : m.complaints).filter(
      (e) => e.office === office
    )
  );
}

export function rowOf(
  claims: Measured[],
  office: { key: string; name: string | null } | null,
  today: IsoDate
): OfficeRow {
  const key = office?.key ?? null;
  const complaints = entriesOf(claims, 'complaints', key);
  return {
    key,
    name: office?.name ?? null,
    handling: figuresOf(
      entriesOf(claims, 'handling', key),
      HANDLING_WINDOWS,
      today
    ),
    complaints: {
      ...figuresOf(complaints, COMPLAINT_WINDOWS, today),
      dispatches: complaints.reduce((n, e) => n + e.sentOn.length, 0),
      repeat: complaints.filter((e) => LISTS.repeat(e, today)).length,
    },
  };
}
