// Words and order of the list "Old process" under Funds received. Plain
// functions, tested from the backend suite.

export interface OldProcessPayout {
  releaseId: string;
  amountEur: number;
  valueDate: string;
  stopped: boolean;
  sent: boolean;
}
export interface OldProcessCase {
  claimId: string;
  name: string;
  by: 'vsnr' | 'az' | 'name';
  waiting: boolean;
  decision: {
    decision: 'same' | 'separate';
    reason: string;
    by: string | null;
    at: string;
  } | null;
  payouts: OldProcessPayout[];
}
export interface OldProcessEntry {
  id: string;
  firstName: string;
  lastName: string;
  vsnr: string | null;
  lawFirmRef: string | null;
  amountEur: number | null;
  receivedOn: string | null;
  reference: string | null;
  note: string | null;
  source: 'manual' | 'import';
  addedAt: string;
  addedBy: string | null;
  cases: OldProcessCase[];
}

const FOUND_BY: Record<OldProcessCase['by'], string> = {
  vsnr: 'same VSNR',
  az: 'same Aktenzeichen',
  name: 'same name only',
};
export const foundBy = (c: Pick<OldProcessCase, 'by'>) => FOUND_BY[c.by];

/** One sentence about where the case stands. */
export function caseState(c: OldProcessCase): string {
  const sent = c.payouts.some((p) => p.sent);
  if (!c.decision)
    return sent
      ? 'Not decided. A payout of this case was already sent here: check at once whether the client was paid twice.'
      : c.payouts.length
        ? 'Not decided. The payout is stopped.'
        : 'Not decided. No payment is booked to this case.';
  if (c.decision.decision === 'separate')
    return 'Another payment. The case goes on here.';
  return c.waiting
    ? 'Paid by the old process. A credit that comes in is not booked: mark it as handled outside the platform.'
    : 'Paid by the old process. The payout here was taken back.';
}

export const needsDecision = (e: OldProcessEntry) =>
  e.cases.some((c) => !c.decision);

export type OldProcessFilter = 'open' | 'all' | 'no_case';
export const filterEntries = (
  entries: OldProcessEntry[],
  filter: OldProcessFilter
) =>
  entries.filter((e) =>
    filter === 'open'
      ? needsDecision(e)
      : filter === 'no_case'
        ? !e.cases.length
        : true
  );

/** What came of adding or importing. */
export function addedText(r: {
  added: number;
  known: number;
  stopped: number;
}): string {
  const entries = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`;
  return [
    `${entries(r.added)} added.`,
    ...(r.known ? [`${entries(r.known)} already on the list.`] : []),
    ...(r.stopped
      ? [
          `${r.stopped} ${r.stopped === 1 ? 'payout' : 'payouts'} stopped until a manager decides.`,
        ]
      : []),
  ].join(' ');
}
