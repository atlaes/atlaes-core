/** Funds received and the firm's upload receipt; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import type {
  BankStatement,
  FirmMonitoring,
} from '../../../../apps/admin/lib/funds-received-api';
import {
  attentionLabel,
  canProcess,
  day,
  gapText,
  monitoringText,
  openTab,
  outcomeText,
  overdueText,
  allRowsShown,
  effectGroups,
  balanceText,
  effectPeriod,
  skippedReasons,
  overrideText,
  layoutText,
  questionsToAsk,
  statementState,
  statementWarnings,
  totalsText,
  uploadText,
  visibleTabs,
} from '../../../../apps/admin/lib/funds-received-rules';
import {
  assignQuestion,
  type UnmatchedPayment,
} from '../../../../apps/admin/lib/reconciliation-api';
import {
  lastUploadText,
  ONE_FILE,
  receiptText,
  refusedFiles,
  uploadError,
  WRONG_FORMAT,
} from '../../../../apps/admin/lib/portal/statement-rules';

const manager = () => true;
const caseManager = (c: string) => c === 'cases.work';

const firm = (over: Partial<FirmMonitoring> = {}): FirmMonitoring => ({
  firm: { id: 'f', name: 'Test firm' },
  lastUpload: {
    at: '2027-01-04T09:00:00Z',
    day: '2027-01-04',
    fileName: 'a.csv',
    daysAgo: 7,
  },
  overdue: true,
  limitDays: 7,
  coverage: {
    from: '2026-12-01',
    through: '2027-01-03',
    unbrokenThrough: '2026-12-10',
    gaps: [
      { from: '2026-12-11', to: '2026-12-14' },
      { from: '2026-12-20', to: '2026-12-20' },
    ],
  },
  ...over,
});

const statement = (over: Partial<BankStatement> = {}): BankStatement => ({
  id: 's',
  firm: { id: 'f', name: 'Test firm' },
  fileName: 'a.csv',
  uploadedAt: null,
  uploadedBy: null,
  uploadedVia: 'firm',
  override: null,
  confirmed: null,
  state: 'done',
  error: null,
  stored: true,
  period: null,
  rows: 3,
  counts: { matched: 1, unmatched: 1, debit: 1, invalid: 0 },
  check: { complete: true, reasons: [] },
  ...over,
});

describe('tabs', () => {
  it('shows the settlement to managers only', () => {
    expect(visibleTabs(manager).map((t) => t.label)).toEqual([
      'Needs attention',
      'All payments',
      'Bank statements',
      'Small refunds',
      'Old process',
    ]);
    expect(visibleTabs(caseManager).map((t) => t.key)).not.toContain(
      'small-refunds'
    );
    expect(openTab('small-refunds', caseManager)).toBe('attention');
    expect(openTab('small-refunds', manager)).toBe('small-refunds');
    expect(openTab('statements', caseManager)).toBe('statements');
    expect(openTab('x', manager)).toBe('attention');
    expect(openTab(null, manager)).toBe('attention');
  });
});

describe('monitoring', () => {
  it('warns when the statement is late, not before the first upload', () => {
    expect(overdueText(firm())).toBe(
      'No bank statement from Test firm for 7 days (last upload 04.01.2027).'
    );
    expect(overdueText(firm({ overdue: false }))).toBeNull();
    expect(overdueText(firm({ lastUpload: null }))).toBeNull();
  });

  it('keeps last upload, period covered and gaps apart', () => {
    expect(monitoringText(firm())).toEqual([
      'Last upload 04.01.2027, 7 days ago.',
      'Bank activity covered from 01.12.2026 to 03.01.2027.',
    ]);
    expect(monitoringText(firm({ lastUpload: null }))).toEqual([
      'No bank statement uploaded yet.',
    ]);
  });

  it('warns about gaps, also when no statement is late', () => {
    const gaps =
      'Bank statements from Test firm are missing for 11.12.2026 to 14.12.2026; 20.12.2026. Get a statement for these days, or correct the period of the statement that covers them.';
    expect(gapText(firm())).toBe(gaps);
    expect(statementWarnings([firm({ overdue: false })])).toEqual([gaps]);
    expect(statementWarnings([firm()])).toHaveLength(2);
    const coverage = { ...firm().coverage, gaps: [] };
    expect(statementWarnings([firm({ overdue: false, coverage })])).toEqual([]);
  });

  it('shows a day as it is written', () => {
    expect(day('2026-12-31')).toBe('31.12.2026');
    expect(day(null)).toBe('—');
  });
});

describe('statements', () => {
  it('does not call an old import complete', () => {
    expect(statementState(statement()).label).toBe('All rows accounted for');
    const check = (complete: boolean | null) =>
      statementState(statement({ check: { complete, reasons: [] } })).label;
    expect(check(false)).toBe('Check incomplete');
    expect(check(null)).toBe('Processed');
  });

  it('counts every row by its outcome', () => {
    expect(outcomeText(statement())).toBe(
      '3 rows: 1 matched, 1 needs a case, 1 outgoing'
    );
    expect(outcomeText(statement({ rows: 1, counts: {} }))).toBe('1 row');
  });

  it('is processed again only while it is not done and the file is there', () => {
    expect(canProcess(statement({ state: 'failed' }))).toBe(true);
    expect(canProcess(statement({ state: 'needs_columns' }))).toBe(true);
    expect(canProcess(statement({ state: 'failed', stored: false }))).toBe(
      false
    );
    expect(canProcess(statement())).toBe(false);
  });

  it('says that a repeated file was not booked again', () => {
    expect(uploadText({ repeat: true, state: 'done' })).toContain(
      'nothing was booked again'
    );
    expect(uploadText({ repeat: false, state: 'needs_columns' })).toBe(
      'The statement is stored. Nothing is booked yet: open it and check the summary.'
    );
  });
});

describe('needs attention', () => {
  const line = (over: Partial<UnmatchedPayment>) =>
    ({
      status: 'unmatched',
      disputed: false,
      matchReasonText: null,
      ...over,
    }) as UnmatchedPayment;

  it('names the reason', () => {
    expect(attentionLabel(line({}))).toBe('Needs a case');
    expect(attentionLabel(line({ matchReasonText: 'only a name' }))).toBe(
      'only a name'
    );
    expect(attentionLabel(line({ disputed: true }))).toBe('Possible duplicate');
    expect(attentionLabel(line({ status: 'invalid' }))).toBe(
      'Row could not be read'
    );
  });

  it('asks for evidence when the server finds a possible duplicate', () => {
    const refused = (code: string) => ({ response: { data: { code } } });
    expect(assignQuestion(refused('possible_duplicate'))).toBe(
      'possible_duplicate'
    );
    expect(assignQuestion(refused('other'))).toBeNull();
  });
});

describe("the firm's receipt", () => {
  const receipt = {
    fileName: 'a.csv',
    receivedAt: '2027-01-04T09:05:00Z',
    repeat: false,
    transactionCount: 12,
  };
  const rest =
    'ATLAES übernimmt die Zuordnung und Bearbeitung. Für Sie ist nichts weiter zu tun.';

  it('gives the count only when it is certain', () => {
    expect(receiptText(receipt)).toEqual({
      title: 'Kontoauszug erfolgreich hochgeladen.',
      text: `12 Buchungen erhalten. ${rest}`,
    });
    expect(receiptText({ ...receipt, transactionCount: 1 }).text).toBe(
      `1 Buchung erhalten. ${rest}`
    );
    expect(receiptText({ ...receipt, transactionCount: null }).text).toBe(rest);
  });

  it('names the first upload of a repeated file', () => {
    expect(receiptText({ ...receipt, repeat: true })).toEqual({
      title: 'Diese Datei wurde bereits am 04.01.2027 hochgeladen.',
      text: null,
    });
  });

  it('shows the last upload in one line', () => {
    const last = {
      fileName: 'a.csv',
      createdAt: '2027-01-04T09:05:00Z',
      uploadedBy: 'ATLAES',
    };
    expect(lastUploadText(last)).toBe(
      'Letzter Upload am 04.01.2027 um 10:05 Uhr · a.csv · ATLAES'
    );
    expect(lastUploadText({ ...last, uploadedBy: null })).toBe(
      'Letzter Upload am 04.01.2027 um 10:05 Uhr · a.csv'
    );
  });

  it('refuses two files and other formats before sending', () => {
    expect(refusedFiles(['a.csv', 'b.csv'])).toBe(ONE_FILE);
    expect(refusedFiles(['a.pdf'])).toBe(WRONG_FORMAT);
    expect(refusedFiles(['A.XLSX'])).toBeNull();
  });

  it('offers a new try only when it can help', () => {
    const answer = (status: number, code: string, error: string) => ({
      response: { status, data: { code, error } },
    });
    const failed =
      'a.csv konnte nicht hochgeladen werden. Bitte versuchen Sie es erneut.';
    expect(uploadError(new Error('Network Error'), 'a.csv')).toEqual({
      text: failed,
      retry: true,
    });
    expect(
      uploadError(
        answer(503, 'not_stored', 'The file could not be stored.'),
        'a.csv'
      )
    ).toEqual({ text: failed, retry: true });
    expect(uploadError(answer(400, 'one_file', 'x'), 'a.csv').retry).toBe(
      false
    );
    expect(
      uploadError(
        answer(400, 'empty_file', 'Invalid file: the file is empty'),
        'a.csv'
      )
    ).toEqual({ text: 'Die Datei ist leer.', retry: false });
    expect(
      uploadError(
        answer(400, 'too_large', 'Invalid upload: file larger than 5 MB'),
        'a.csv'
      )
    ).toEqual({
      text: 'Die Datei ist zu groß. Maximal 5 MB pro Datei.',
      retry: false,
    });
  });
});

describe('questions about the columns', () => {
  it('a column of marks makes the question about the minus superfluous', () => {
    const column = { kind: 'column' as const, header: 'Typ', values: ['S'] };
    const all = [column, { kind: 'signed' as const }];
    expect(questionsToAsk(all, undefined)).toEqual(all);
    expect(questionsToAsk(all, { Typ: 'none' })).toEqual(all);
    expect(questionsToAsk(all, { Typ: 'marks' })).toEqual([column]);
  });
});

describe('what confirming would do', () => {
  const row = {
    line: 1,
    valueDate: '2026-12-01',
    written: '5,00',
    amount: 5,
    reference: 'A',
    payer: '',
    other: '',
    reason: null,
  };
  const effect = (outgoing: number) => ({
    incoming: { count: 2, total: 1234.5, rows: [row] },
    outgoing: { count: outgoing, total: outgoing * 10, rows: [] },
    unclear: {
      count: 1,
      rows: [],
      reasons: [{ reason: 'The amount is zero.', count: 1 }],
    },
    period: { from: '2026-12-01', to: '2026-12-05' },
  });

  it('says number, total and period', () => {
    expect(effectGroups(effect(3)).map((g) => g.label)).toEqual([
      'Incoming: 2, €1,234.50',
      'Outgoing, not booked: 3, €30.00',
      'Skipped, not booked: 1',
    ]);
    expect(effectPeriod(effect(3))).toBe(
      'Bookings from 01.12.2026 to 05.12.2026.'
    );
    expect(effectPeriod({ ...effect(3), period: null })).toContain('No row');
  });

  it('says what is skipped and whether the balance was checked', () => {
    expect(skippedReasons(effect(0))).toEqual(['1 row: The amount is zero.']);
    const summary = (
      status: 'matches' | 'differs' | 'not_checked',
      text: string | null
    ) => ({
      hash: '',
      confirmBy: 'staff' as const,
      why: [],
      balance: { status, text },
    });
    expect(balanceText(summary('matches', null), effect(0))).toBe(
      'Balance check: matches.'
    );
    expect(balanceText(summary('differs', 'x'), effect(0))).toContain(
      'does not match. x'
    );
    expect(balanceText(summary('not_checked', 'no balance.'), effect(0))).toBe(
      'Warning: the balance was not checked, no balance. Compare the incoming total of €1,234.50 and every incoming row with the bank statement.'
    );
  });

  it('is confirmed only with every row on the screen', () => {
    const all = {
      ...effect(0),
      incoming: { count: 1, total: 5, rows: [row] },
      unclear: { count: 0, rows: [], reasons: [] },
    };
    expect(allRowsShown(all)).toBe(true);
    for (const key of ['incoming', 'outgoing', 'unclear'] as const)
      expect(
        allRowsShown({ ...all, [key]: { ...all[key], count: 2 } }),
        key
      ).toBe(false);
  });

  it('says why a refused file was booked', () => {
    expect(overrideText('checked', 'm@example.com')).toBe(
      'The bank statement was refused and booked by a manager (m@example.com): checked'
    );
    expect(overrideText('checked')).toContain('by a manager: checked');
  });

  it('puts a saved answer into sentences', () => {
    expect(
      layoutText({
        valueDate: 'Valuta',
        amount: 'Betrag',
        reference: 'Zweck',
        payer: null,
        amountSigned: true,
        meanings: { Typ: 'none' },
      })
    ).toEqual([
      'Value date: Valuta. Amount: Betrag. Reference: Zweck.',
      'Outgoing amounts have a minus; every other amount came in.',
      '"Typ" says nothing about the direction.',
    ]);
  });
});

describe('the totals of a statement', () => {
  it('name what was handled outside the platform, if anything was', () => {
    const t = { credits: 300, booked: 200, outside: 0 };
    expect(totalsText(t)).toMatch(/300\.00 received, .*200\.00 on cases$/);
    expect(totalsText({ ...t, outside: 100 })).toMatch(
      /on cases, .*100\.00 handled outside the platform$/
    );
  });
});
