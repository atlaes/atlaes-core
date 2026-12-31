/**
 * Rules of a Kontenklärung (launch task 88, handover v1.2 "Kontenklärung").
 * Pure. The office asks about gaps in the insurance record, or about the
 * whole time from age 17; the client explains every period in English.
 */

/**
 *   internal_review    staff check the letter and the insurance record
 *   with_customer      the client has to answer
 *   response_received  staff check, prepare the German reply and send it
 *   ended              the office decided, or staff ended it with a reason
 */
export const CLARIFICATION_STATES = [
  'internal_review',
  'with_customer',
  'response_received',
  'ended',
] as const;
export type ClarificationState = (typeof CLARIFICATION_STATES)[number];

export type ClarificationScope = 'gaps' | 'full_history';

/**
 * One period or question. `evidence`: only documents are asked for, the
 * answer itself stays as it is.
 */
export type ItemStatus = 'open' | 'evidence' | 'answered' | 'accepted';
export type PeriodAnswer = 'confirmed' | 'corrected' | 'unsure';

export const ACTIVITY_KINDS = [
  'employment',
  'self_employment',
  'school',
  'vocational_training',
  'university',
  'unemployment',
  'illness',
  'maternity',
  'parenting',
  'care',
  'service',
  'other',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** The others need no employer or institution. */
export const NEEDS_INSTITUTION: readonly ActivityKind[] = [
  'employment',
  'school',
  'vocational_training',
  'university',
];

export interface Activity {
  id: string;
  kind: ActivityKind;
  /** YYYY, YYYY-MM or YYYY-MM-DD: as exact as the client knows it. */
  from: string;
  /** Null: the client does not know when it ended. */
  to: string | null;
  approximate: boolean;
  /** ISO 3166-1 alpha-2. */
  country: string;
  institution: string | null;
  address: string | null;
  notes: string | null;
}

/** The checks before anything is sent to the client; all are needed. */
export const REVIEW_CHECKS = {
  original: 'I read the original letter and the insurance record',
  record: 'The insurance record belongs to this client',
  periods: 'The periods below are the ones in the letter',
  evidence: 'The documents the office asks for are listed below',
  deadline: 'The deadline is the one in the letter',
} as const;
export type ReviewCheck = keyof typeof REVIEW_CHECKS;

/** Confirmed one by one before a Feststellungsbescheid goes to the client. */
export const DECISION_CHECKS = {
  customer: 'The decision is addressed to this client',
  claim: 'It belongs to this claim and to this Kontenklärung',
  type: 'It is a Feststellungsbescheid, not a decision about the refund',
  complete: 'All pages and enclosures are there and readable',
  version: 'It is the newest version of this decision',
  dates: 'I compared the periods and dates with the record',
  amounts: 'I compared the amounts; every difference is in the note',
} as const;
export type DecisionCheck = keyof typeof DECISION_CHECKS;

export const LIMITS = {
  items: 40,
  activities: 20,
  files: 20,
  institution: 200,
  address: 300,
  notes: 1000,
  text: 2000,
  german: 6000,
} as const;

// ------------------------------------------------------------------- dates

const DAY = 86_400_000;
const PART = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const plus = (day: string, n: number) => iso(time(day) + n * DAY);

export function isPartialDate(value: string): boolean {
  const m = PART.exec(value);
  if (!m || Number(m[1]) < 1900 || Number(m[1]) > 2100) return false;
  const full = `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'}`;
  const ms = time(full);
  return !Number.isNaN(ms) && iso(ms) === full;
}

/** The first and the last day a date can mean. */
export const firstDay = (d: string): string =>
  d.length === 4 ? `${d}-01-01` : d.length === 7 ? `${d}-01` : d;
export function lastDay(d: string): string {
  if (d.length === 4) return `${d}-12-31`;
  if (d.length === 10) return d;
  const [y, m] = d.split('-').map(Number);
  return iso(Date.UTC(y, m, 0));
}

export interface Span {
  from: string;
  to: string;
}

/** An open end counts to the end of its start: nothing more is known. */
const endOf = (a: Pick<Activity, 'from' | 'to'>) => a.to ?? a.from;

/** Both certainly ran on the same day, however the dates are read. */
export const surelyOverlap = (
  a: Pick<Activity, 'from' | 'to'>,
  b: Pick<Activity, 'from' | 'to'>
): boolean => {
  const start = [lastDay(a.from), lastDay(b.from)].sort()[1];
  const end = [firstDay(endOf(a)), firstDay(endOf(b))].sort()[0];
  return start <= end;
};

/** Days without any activity that are too few to ask about. */
export const GAP_DAYS = 31;

/** Parts of the interval that no activity can cover, longer than a month. */
export function gapsIn(
  interval: Span,
  activities: Pick<Activity, 'from' | 'to'>[]
): Span[] {
  const spans = activities
    .map((a) => ({
      from: firstDay(a.from),
      // An unknown end may reach to the end of the interval.
      to: a.to ? lastDay(a.to) : interval.to,
    }))
    .sort((a, b) => a.from.localeCompare(b.from));
  const gaps: Span[] = [];
  let next = interval.from;
  const note = (to: string) => {
    if ((time(to) - time(next)) / DAY + 1 > GAP_DAYS)
      gaps.push({ from: next, to });
  };
  for (const s of spans) {
    if (s.from > interval.to) break;
    if (s.from > next) note(plus(s.from, -1));
    if (s.to >= next) next = plus(s.to, 1);
  }
  if (next <= interval.to) note(interval.to);
  return gaps;
}

/**
 * The periods to ask about, as a proposal staff check against the letter:
 * between the contributions of the record, and from the 17th birthday when
 * the office wants the whole history.
 */
export function proposeIntervals(
  scope: ClarificationScope,
  periods: Span[],
  dateOfBirth: string | null
): Span[] {
  const sorted = [...periods].sort((a, b) => a.from.localeCompare(b.from));
  if (!sorted.length) return [];
  const out: Span[] = [];
  let next = plus(sorted[0].to, 1);
  if (scope === 'full_history' && dateOfBirth) {
    const age17 = `${Number(dateOfBirth.slice(0, 4)) + 17}${dateOfBirth.slice(4)}`;
    // 29 February in a year without one.
    const start = isPartialDate(age17) ? age17 : `${age17.slice(0, 4)}-03-01`;
    if (start < sorted[0].from)
      out.push({ from: start, to: plus(sorted[0].from, -1) });
  }
  for (const p of sorted.slice(1)) {
    if (p.from > next) out.push({ from: next, to: plus(p.from, -1) });
    if (p.to >= next) next = plus(p.to, 1);
  }
  return out;
}

// ---------------------------------------------------------------- problems

/** Why this answer cannot be saved; null when it can. */
export function activityProblem(a: Activity, today: string): string | null {
  if (!ACTIVITY_KINDS.includes(a.kind)) return 'Choose what you did.';
  if (!isPartialDate(a.from)) return 'Enter when it started.';
  if (firstDay(a.from) > today) return 'The start is in the future.';
  if (a.to !== null) {
    if (!isPartialDate(a.to)) return 'Enter when it ended.';
    if (lastDay(a.to) < firstDay(a.from)) return 'The end is before the start.';
    if (firstDay(a.to) > today) return 'The end is in the future.';
  }
  if (!/^[A-Z]{2}$/.test(a.country)) return 'Choose the country.';
  if (NEEDS_INSTITUTION.includes(a.kind) && !a.institution?.trim())
    return a.kind === 'employment'
      ? 'Enter the employer.'
      : 'Enter the school, university or training provider.';
  return null;
}

export interface AnsweredPeriod extends Span {
  id: string;
  answer: PeriodAnswer | null;
  correctedFrom: string | null;
  correctedTo: string | null;
}

export function periodProblem(
  p: Pick<AnsweredPeriod, 'answer' | 'correctedFrom' | 'correctedTo'>
): string | null {
  if (!p.answer) return 'Please say whether this period is correct.';
  if (p.answer !== 'corrected') return null;
  if (!p.correctedFrom || !isPartialDate(p.correctedFrom))
    return 'Enter the correct start.';
  if (!p.correctedTo || !isPartialDate(p.correctedTo))
    return 'Enter the correct end.';
  return lastDay(p.correctedTo) < firstDay(p.correctedFrom)
    ? 'The end is before the start.'
    : null;
}

export interface AnsweredInterval extends Span {
  id: string;
  activities: Activity[];
  explanation: string | null;
}

/** An explanation in the client's own words is an answer too. */
export const intervalProblem = (i: AnsweredInterval): string | null =>
  i.activities.length || i.explanation?.trim()
    ? null
    : 'Please say what you did in this period, or explain it in your own words.';

// ------------------------------------------------------------------- flags

export type FlagKind =
  | 'record_start'
  | 'record_overlap'
  | 'german_work'
  | 'overlap'
  | 'gap'
  | 'outside';

/** Something to look at again. It never keeps an answer from being sent. */
export interface Flag {
  /** Changes with the answer: a changed answer is confirmed again. */
  key: string;
  kind: FlagKind;
  intervalId: string | null;
  periodId?: string;
  activityIds: string[];
  /** What the client reads. */
  message: string;
}

/** Handover, word for word. */
export const recordStartText = (said: string, record: string): string =>
  `You've indicated that you started working in Germany in ${said}, but your insurance record shows contributions starting in ${record}. Please check whether this information is correct.`;
export const CORRECT_BUTTON = 'Correct my answer';
export const KEEP_BUTTON = 'My answer is correct';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
/** "2015", "March 2015" or "4 March 2015": never more exact than given. */
export const dateWords = (d: string): string => {
  const [y, m, day] = d.split('-');
  return [day && String(Number(day)), m && MONTHS[Number(m) - 1], y]
    .filter(Boolean)
    .join(' ');
};
const spanWords = (s: Span) => `${dateWords(s.from)} to ${dateWords(s.to)}`;
const ownWords = (a: Activity) =>
  a.to
    ? `${dateWords(a.from)} to ${dateWords(a.to)}`
    : `from ${dateWords(a.from)}`;

/** Work that pays contributions in Germany. */
const isGermanWork = (a: Activity) =>
  a.country === 'DE' &&
  (a.kind === 'employment' || a.kind === 'vocational_training');

export function flagsOf(
  periods: AnsweredPeriod[],
  intervals: AnsweredInterval[]
): Flag[] {
  const flags: Flag[] = [];
  const dated = (a: Activity) => `${a.id}@${a.from}/${a.to ?? ''}/${a.country}`;
  const recordStart = periods.map((p) => p.from).sort()[0];
  if (recordStart) {
    const said = (
      [
        ...periods.map((p) =>
          p.answer === 'corrected' && p.correctedFrom
            ? { from: p.correctedFrom, a: null, p, i: null }
            : { from: p.from, a: null, p: null, i: null }
        ),
        ...intervals.flatMap((i) =>
          i.activities
            .filter(
              (a) =>
                isGermanWork(a) ||
                (a.country === 'DE' && a.kind === 'self_employment')
            )
            .map((a) => ({ from: a.from, a, p: null, i }))
        ),
      ] as {
        from: string;
        a: Activity | null;
        p: AnsweredPeriod | null;
        i: AnsweredInterval | null;
      }[]
    ).sort((x, y) => firstDay(x.from).localeCompare(firstDay(y.from)))[0];
    const years = [said.from.slice(0, 4), recordStart.slice(0, 4)];
    if (years[0] !== years[1] && (said.a || said.p))
      flags.push({
        key: `record_start:${years.join('-')}:${said.a ? dated(said.a) : said.p!.id}`,
        kind: 'record_start',
        intervalId: said.i?.id ?? null,
        ...(said.p ? { periodId: said.p.id } : {}),
        activityIds: said.a ? [said.a.id] : [],
        message: recordStartText(years[0], years[1]),
      });
  }
  for (const i of intervals) {
    const own = i.activities;
    own.forEach((a, n) => {
      for (const b of own.slice(n + 1))
        if (surelyOverlap(a, b))
          flags.push({
            key: `overlap:${dated(a)}:${dated(b)}`,
            kind: 'overlap',
            intervalId: i.id,
            activityIds: [a.id, b.id],
            message: `Two of your entries are at the same time (${ownWords(a)} and ${ownWords(b)}). Please check whether this information is correct.`,
          });
      if (lastDay(endOf(a)) < i.from || firstDay(a.from) > i.to)
        flags.push({
          key: `outside:${dated(a)}`,
          kind: 'outside',
          intervalId: i.id,
          activityIds: [a.id],
          message: `This entry (${ownWords(a)}) is not in the period the pension office asks about (${spanWords(i)}). Please check whether this information is correct.`,
        });
      const paid = periods.find((p) => surelyOverlap(a, p));
      if (paid && !isGermanWork(a))
        flags.push({
          key: `record_overlap:${paid.id}:${dated(a)}`,
          kind: 'record_overlap',
          intervalId: i.id,
          activityIds: [a.id],
          message: `Your insurance record shows contributions in Germany from ${spanWords(paid)}, at the same time as this entry (${ownWords(a)}). Please check whether this information is correct.`,
        });
      if (!paid && isGermanWork(a) && surelyOverlap(a, i))
        flags.push({
          key: `german_work:${dated(a)}`,
          kind: 'german_work',
          intervalId: i.id,
          activityIds: [a.id],
          message: `You've indicated that you worked in Germany (${ownWords(a)}), but your insurance record shows no contributions for that time. Please check whether this information is correct.`,
        });
    });
    // With an explanation in words, the client accounted for the time.
    if (own.length)
      for (const g of gapsIn(i, own))
        flags.push({
          key: `gap:${i.id}:${g.from}/${g.to}`,
          kind: 'gap',
          intervalId: i.id,
          activityIds: [],
          message: `There is no entry for ${spanWords(g)}. Please check whether something is missing.`,
        });
  }
  return flags;
}

/** The client has not said "My answer is correct" to these yet. */
export const unconfirmed = (flags: Flag[], confirmed: string[]): Flag[] =>
  flags.filter((f) => !confirmed.includes(f.key));
