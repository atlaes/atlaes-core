/**
 * Words and choices of Funds received, apart from React. Tested in
 * packages/functions/src/utils/funds-received-rules.test.ts (this app has
 * no test runner), so import types only.
 */
import type {
  BankStatement,
  ColumnEffect,
  ColumnMap,
  ColumnQuestion,
  FileSummary,
  FirmMonitoring,
  IncomingPayment,
  LineStatus,
} from './funds-received-api';
import type { UnmatchedPayment } from './reconciliation-api';

export type FundsTab =
  | 'attention'
  | 'all'
  | 'statements'
  | 'small-refunds'
  | 'old-process';
export const FUNDS_TABS: {
  key: FundsTab;
  label: string;
  /** Hidden without it. */
  capability?: string;
}[] = [
  { key: 'attention', label: 'Needs attention' },
  { key: 'all', label: 'All payments' },
  { key: 'statements', label: 'Bank statements' },
  {
    key: 'small-refunds',
    label: 'Small refunds',
    capability: 'finance.view',
  },
  { key: 'old-process', label: 'Old process', capability: 'cases.work' },
];

type Can = (capability: string) => boolean;

export const visibleTabs = (can: Can) =>
  FUNDS_TABS.filter((t) => !t.capability || can(t.capability));

/** An unknown tab, or one the role may not see, opens the first one. */
export const openTab = (wanted: string | null, can: Can): FundsTab =>
  visibleTabs(can).find((t) => t.key === wanted)?.key ?? 'attention';

export const eur = (n: number | null): string =>
  n == null
    ? '—'
    : new Intl.NumberFormat('en-GB', {
        style: 'currency',
        currency: 'EUR',
      }).format(n);

/** An ISO day is never moved by the browser's time zone. */
export const day = (iso: string | null): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '—';
};
const span = (p: { from: string; to: string }) =>
  p.from === p.to ? day(p.from) : `${day(p.from)} to ${day(p.to)}`;

const ago = (n: number) =>
  n === 0 ? 'today' : `${n} ${n === 1 ? 'day' : 'days'} ago`;

/** The statement is late. Shown to staff; nobody writes to the firm. */
export const overdueText = (m: FirmMonitoring): string | null =>
  m.overdue && m.lastUpload
    ? `No bank statement from ${m.firm.name} for ${m.lastUpload.daysAgo} days (last upload ${day(m.lastUpload.day)}).`
    : null;

/** Working days no statement covers, whether or not one is late. */
export const gapText = (m: FirmMonitoring): string | null =>
  m.coverage.gaps.length
    ? `Bank statements from ${m.firm.name} are missing for ${m.coverage.gaps.map(span).join('; ')}. Get a statement for these days, or correct the period of the statement that covers them.`
    : null;

/** Everything to warn staff about, per firm: late first, then gaps. */
export const statementWarnings = (firms: FirmMonitoring[]): string[] =>
  firms
    .flatMap((m) => [overdueText(m), gapText(m)])
    .filter((t): t is string => t !== null);

/**
 * Last upload and days covered are two facts and stay two sentences. Gaps
 * are a warning of their own (`gapText`).
 */
export function monitoringText(m: FirmMonitoring): string[] {
  if (!m.lastUpload) return ['No bank statement uploaded yet.'];
  const c = m.coverage;
  return [
    `Last upload ${day(m.lastUpload.day)}, ${ago(m.lastUpload.daysAgo)}.`,
    c.through
      ? `Bank activity covered from ${day(c.from)} to ${day(c.through)}.`
      : 'No processed statement with a period yet.',
  ];
}

export type StateTone = 'neutral' | 'info' | 'wait' | 'good' | 'bad';
interface State {
  label: string;
  tone: StateTone;
}

export function statementState(s: BankStatement): State {
  switch (s.state) {
    case 'not_stored':
      return { label: 'Not stored', tone: 'bad' };
    case 'received':
      return { label: 'Not processed yet', tone: 'wait' };
    case 'needs_columns':
      return { label: 'Waits for confirmation', tone: 'wait' };
    case 'failed':
      return { label: 'Could not be processed', tone: 'bad' };
    case 'done':
      if (s.check.complete === null)
        return { label: 'Processed', tone: 'neutral' };
      return s.check.complete
        ? { label: 'All rows accounted for', tone: 'good' }
        : { label: 'Check incomplete', tone: 'wait' };
  }
}

/** Staff can process it (again); the file itself has to be there. */
export const canProcess = (s: BankStatement): boolean =>
  s.stored && ['received', 'needs_columns', 'failed'].includes(s.state);

export const PERIOD_SOURCES: Record<string, string> = {
  rows: 'first to last booking',
  value_days: 'first to last value date, the file has no booking dates',
  file: 'stated in the file',
  staff: 'confirmed by staff',
};

export const periodText = (s: BankStatement): string =>
  s.period ? span(s.period) : '—';

export const LINE_STATES: Record<LineStatus, State> = {
  matched: { label: 'Matched', tone: 'good' },
  assigned: { label: 'Assigned by staff', tone: 'good' },
  unmatched: { label: 'Needs a case', tone: 'wait' },
  dismissed: { label: 'Dismissed', tone: 'neutral' },
  outside: { label: 'Handled outside platform', tone: 'neutral' },
  debit: { label: 'Outgoing', tone: 'neutral' },
  duplicate: { label: 'In an earlier statement', tone: 'neutral' },
  invalid: { label: 'Could not be read', tone: 'bad' },
};

/** "12 rows: 3 matched, 1 needs a case, 8 outgoing". */
export function outcomeText(s: BankStatement): string {
  const parts = (Object.keys(LINE_STATES) as LineStatus[])
    .filter((k) => s.counts[k])
    .map((k) => `${s.counts[k]} ${LINE_STATES[k].label.toLowerCase()}`);
  const rows = `${s.rows} ${s.rows === 1 ? 'row' : 'rows'}`;
  return parts.length ? `${rows}: ${parts.join(', ')}` : rows;
}

/** Money handled outside the platform is accounted for, not missing. */
export const totalsText = (t: NonNullable<BankStatement['totals']>): string =>
  [
    `${eur(t.credits)} received`,
    `${eur(t.booked)} on cases`,
    t.outside > 0 && `${eur(t.outside)} handled outside the platform`,
  ]
    .filter(Boolean)
    .join(', ');

const PAYOUTS: Record<NonNullable<IncomingPayment['payout']>, string> = {
  waiting_for_decision: 'Waits for the match with the decision',
  waiting_for_client: 'Waits for the client',
  waiting_for_transfer: 'Waits for the transfer',
  partly_paid: 'Partly paid out',
  paid: 'Paid out',
};
export const payoutText = (p: IncomingPayment): string =>
  p.payout ? PAYOUTS[p.payout] : '—';

/** What is wrong with a credit in the queue, in a few words. */
export function attentionLabel(l: UnmatchedPayment): string {
  if (l.status === 'invalid') return 'Row could not be read';
  if (l.dispute) return 'Disputed duplicate';
  if (l.disputed) return 'Possible duplicate';
  if (l.bookedBefore) return 'Came back from a cancelled payout';
  return l.matchReasonText ?? 'Needs a case';
}

/** After an upload by staff. */
export function uploadText(r: {
  repeat: boolean;
  state: BankStatement['state'];
}): string {
  const first = r.repeat
    ? 'This file was uploaded before. Its first upload is kept, and nothing was booked again.'
    : 'The statement is stored.';
  const next =
    r.state === 'needs_columns'
      ? ' Nothing is booked yet: open it and check the summary.'
      : r.state === 'failed'
        ? ' It could not be processed; open it to see why.'
        : '';
  return first + next;
}

/**
 * The questions still to ask for the chosen columns: a column that marks
 * incoming and outgoing makes the one about the minus superfluous.
 */
export const questionsToAsk = (
  questions: ColumnQuestion[],
  meanings: ColumnMap['meanings']
): ColumnQuestion[] =>
  questions.some((q) => q.kind === 'column' && meanings?.[q.header] === 'marks')
    ? questions.filter((q) => q.kind !== 'signed')
    : questions;

/** What confirming would do, in the order staff should check it. */
export const effectGroups = (e: ColumnEffect) => [
  {
    key: 'incoming' as const,
    label: `Incoming: ${e.incoming.count}, ${eur(e.incoming.total ?? 0)}`,
    ...e.incoming,
  },
  {
    key: 'outgoing' as const,
    label: `Outgoing, not booked: ${e.outgoing.count}, ${eur(e.outgoing.total ?? 0)}`,
    ...e.outgoing,
  },
  {
    key: 'unclear' as const,
    label: `Skipped, not booked: ${e.unclear.count}`,
    ...e.unclear,
  },
];

/** "2 rows: The amount is zero." */
export const skippedReasons = (e: ColumnEffect): string[] =>
  e.unclear.reasons.map(
    (r) => `${r.count} ${r.count === 1 ? 'row' : 'rows'}: ${r.reason}`
  );

/** Nobody confirms rows that are not on the screen. */
export const allRowsShown = (e: ColumnEffect): boolean =>
  [e.incoming, e.outgoing, e.unclear].every((g) => g.rows.length === g.count);

export const balanceText = (s: FileSummary, e: ColumnEffect): string =>
  s.balance.status === 'matches'
    ? 'Balance check: matches.'
    : s.balance.status === 'differs'
      ? `Balance check: does not match. ${s.balance.text ?? ''}`
      : `Warning: the balance was not checked, ${s.balance.text ?? ''} Compare the incoming total of ${eur(e.incoming.total ?? 0)} and every incoming row with the bank statement.`;

/** "Bookings from 01.12.2026 to 05.12.2026." */
export const effectPeriod = (e: ColumnEffect): string =>
  e.period
    ? `Bookings from ${day(e.period.from)} to ${day(e.period.to)}.`
    : 'No row has a date.';

/** On everything booked from a file that was refused. */
export const overrideText = (reason: string, by?: string | null): string =>
  `The bank statement was refused and booked by a manager${by ? ` (${by})` : ''}: ${reason}`;

/** A saved answer in sentences. */
export function layoutText(m: ColumnMap): string[] {
  return [
    `Value date: ${m.valueDate}. Amount: ${m.amount}. Reference: ${m.reference}.${m.payer ? ` Payer: ${m.payer}.` : ''}`,
    ...(m.amountSigned === undefined
      ? []
      : [
          m.amountSigned
            ? 'Outgoing amounts have a minus; every other amount came in.'
            : 'The file does not show outgoing payments; every row waits.',
        ]),
    ...(m.incomingColumn
      ? [`Incoming payments are in the column "${m.incomingColumn}".`]
      : []),
    ...Object.entries(m.meanings ?? {}).map(([header, meaning]) =>
      meaning === 'marks'
        ? `"${header}" says whether the payment came in or went out.`
        : `"${header}" says nothing about the direction.`
    ),
  ];
}
