import type {
  OfficeGap,
  OfficePeriod,
  OfficeRow,
  OfficeSelection,
  OfficeState,
  WindowFigure,
} from './office-times-api';

// Words and periods of the pension office figures. The numbers themselves
// come from the server; only shares of two of them are worked out here.

export type PeriodChoice = '12' | '24' | 'all';

export const PERIOD_CHOICES: { value: PeriodChoice; label: string }[] = [
  { value: '12', label: 'Posted in the last 12 months' },
  { value: '24', label: 'Posted in the last 24 months' },
  { value: 'all', label: 'All claims' },
];

/** The current month in Berlin, "YYYY-MM". */
export const berlinMonth = (now: Date) =>
  now.toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' }).slice(0, 7);

/** The last 12 months are this month and the eleven before it. */
export function periodOf(choice: PeriodChoice, now: Date): OfficePeriod {
  if (choice === 'all') return { from: null, to: null };
  const to = berlinMonth(now);
  const [year, month] = to.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - Number(choice), 1));
  return { from: first.toISOString().slice(0, 7), to };
}

export const monthLabel = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** "5 of 8 (62.5%)"; a dash when nothing can be counted yet. */
export function share(part: number, whole: number): string {
  if (whole === 0) return '–';
  const percent = Math.round((part / whole) * 1000) / 10;
  return `${part} of ${whole} (${percent}%)`;
}

export const daysText = (days: number | null) =>
  days === null ? '–' : `${days} ${days === 1 ? 'day' : 'days'}`;

/** What stands beside a share: the claims it does not speak for. */
export function windowNote(w: WindowFigure): string | null {
  const parts = [
    w.pending > 0 && `${w.pending} too recent`,
    w.undated > 0 && `${w.undated} without a usable date`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

export const officeLabel = (row: Pick<OfficeRow, 'key' | 'name'>) =>
  row.key === null ? 'All offices' : (row.name ?? 'Office not recorded');

/** Offices are not compared on so few claims. */
export const tooFew = (row: OfficeRow, comparableFrom: number) =>
  row.key !== null && row.handling.total < comparableFrom;

export const STATE_LABEL: Record<OfficeState, string> = {
  decided: 'Decided',
  open: 'No decision yet',
  transferred: 'Transferred before the decision',
  later: 'Took the claim on after the first decision',
  missing_date: 'Decided, date missing',
  inconsistent_date: 'Decided, dates do not fit',
  ended: 'Ended without a decision',
};

export const GAP_LABEL: Record<OfficeGap, string> = {
  office_unknown: 'No record names the pension office',
  office_by_hand: 'Office changed by hand, no transfer recorded',
  move_reported:
    'An office was reported to have the case, no transfer recorded',
  early_transfer: 'A transfer is dated before the application was posted',
  decision_other_office: 'The decision came from another office than recorded',
  complaint_other_office: 'A complaint went to another office than recorded',
  early_complaint: 'A complaint is dated before the application was posted',
  decision_unconfirmed: 'A decision is on file that nobody has confirmed',
};

const WINDOW_WORDS: Record<string, (days: string) => string> = {
  within: (d) => `Decided within ${d} days`,
  mature: (d) => `At least ${d} days old`,
  pending: (d) => `Less than ${d} days old`,
  undated: (d) => `At least ${d} days old, without a usable date`,
};

/** The heading of the opened list: which figure these claims are. */
export function selectionLabel(
  { measure, list, office, period }: OfficeSelection,
  officeName: string
): string {
  if (measure === 'gaps') return GAP_LABEL[list as OfficeGap] ?? list;
  const [word, days] = list.split('_');
  const what =
    list === 'all'
      ? measure === 'handling'
        ? 'All claims'
        : 'All claims with a complaint'
      : list === 'repeat'
        ? 'More than one complaint'
        : list === 'moved'
          ? 'Transferred before the decision'
          : (STATE_LABEL[list as OfficeState] ??
            WINDOW_WORDS[word]?.(days) ??
            list);
  const month =
    period.from && period.from === period.to
      ? `, posted in ${monthLabel(period.from)}`
      : '';
  const from = measure === 'complaints' && list !== 'all' ? 'Complaints: ' : '';
  return `${from}${what} · ${office === null ? 'All offices' : officeName}${month}`;
}

export const sameSelection = (a: OfficeSelection | null, b: OfficeSelection) =>
  !!a &&
  a.measure === b.measure &&
  a.list === b.list &&
  a.office === b.office &&
  a.period.from === b.period.from &&
  a.period.to === b.period.to;
