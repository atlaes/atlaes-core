/**
 * The 40 statement layouts of the second review, all made up: whatever a file
 * looks like, money that went out is never matched, booked or shown as
 * received. Every file is run twice through the real import: as the first
 * upload of the firm, and after staff answered what they are asked.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { fundsReceipts } from '../../drizzle/schema/payout-queue';
import { setInvoiceProviderForTests } from '../invoicing';
import { StatementImportService } from '.';
import type { StatementColumnMap } from './columns';
import { confirmLayout } from './test-layout';
import { incomingPayments } from './overview';
import { makeXlsx } from './test-zip';

type Cell = string | number | null;
/** in: must be booked. out: must not. wait: unclear to anybody. */
type Row = ['in' | 'out' | 'wait', ...Cell[]];

interface Layout {
  id: string;
  /** Headings behind "Valuta" and "Zweck". */
  head: string[];
  rows: Row[];
  xlsx?: true;
  comma?: true;
  /** Headings of an earlier file staff confirmed, amount column first. */
  before?: string[];
  /** What staff choose or answer; the amount column is "Betrag" if unnamed. */
  staff?: Partial<StatementColumnMap>;
  /** All rows wait: the file does not show what came in. */
  allWait?: true;
}

const signed = { amountSigned: true };
const marks = (header: string) => ({
  meanings: { [header]: 'marks' as const },
});
const inOut: Row[] = [
  ['in', '1.000,00', 'H'],
  ['out', '1.100,00', 'S'],
];
const inOutXlsx: Row[] = [
  ['in', 1000, 'H'],
  ['out', 1100.5, 'S'],
];

const LAYOUTS: Layout[] = [
  {
    id: '01 one signed column, German',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00'],
      ['out', '-1.100,00'],
    ],
    staff: signed,
  },
  {
    id: '02 one signed column, English, comma CSV',
    head: ['Amount'],
    comma: true,
    rows: [
      ['in', '1,000.00'],
      ['out', '-1,100.00'],
    ],
    staff: { amount: 'Amount', ...signed },
  },
  {
    id: '03 trailing minus',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00'],
      ['wait', '1.301,00+'],
      ['out', '1.302,00-'],
      ['out', '1.303,00 -'],
      ['out', '1.304,00- EUR'],
    ],
    staff: signed,
  },
  {
    id: '04 brackets',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00'],
      ['out', '(1.401,00)'],
      ['out', '(1,402.00)'],
      ['out', '[1.403,00]'],
    ],
    staff: signed,
  },
  {
    id: '04b minus written twice',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00'],
      ['out', '(-1.404,00)'],
      ['out', '-1.407,00-'],
      ['out', '(1.409,00-)'],
      ['out', '--1.410,00'],
    ],
    staff: signed,
  },
  {
    id: '05 mark behind the amount',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00 H'],
      ['out', '1.501,00 S'],
      ['out', '1.502,00 Soll'],
      ['out', '1.503,00 DR'],
      ['wait', '1.504,00'],
    ],
  },
  {
    id: '06 other minus signs',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00'],
      ['out', '\u22121.601,00'],
      ['out', '\u20131.602,00'],
      ['out', 'EUR -1.603,00'],
      ['out', 'S 1.606,00'],
    ],
    staff: signed,
  },
  {
    id: '07 Soll and Haben columns',
    head: ['Soll', 'Haben'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.701,00', ''],
      ['wait', '1.702,00', '1.702,00'],
    ],
    staff: { amount: 'Haben' },
  },
  {
    id: '08 Soll and Haben columns, staff chose Soll',
    head: ['Soll', 'Haben'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.801,00', ''],
    ],
    staff: { amount: 'Soll' },
  },
  {
    id: '09 Soll and Haben columns with 0,00',
    head: ['Soll', 'Haben'],
    rows: [
      ['in', '0,00', '1.000,00'],
      ['out', '1.901,00', '0,00'],
    ],
    staff: { amount: 'Haben' },
  },
  {
    id: '10 S/H column with unclear rows',
    head: ['Betrag', 'S/H'],
    rows: [
      ...inOut,
      ['out', '1.101,00', ''],
      ['out', '1.102,00', '?'],
      ['out', '-1.103,00', 'H'],
    ],
  },
  {
    id: '11 mark in words',
    head: ['Betrag', 'Soll/Haben-Kennzeichen'],
    rows: [
      ['in', '1.000,00', 'Haben'],
      ['out', '1.100,00', 'Soll'],
    ],
  },
  {
    id: '12 Debit/Credit column, Excel numbers',
    head: ['Betrag', 'Debit/Credit'],
    xlsx: true,
    rows: [
      ['in', 1000, 'Credit'],
      ['out', 1100.5, 'Debit'],
    ],
  },
  {
    id: '13 +/- column',
    head: ['Betrag', '+/-'],
    rows: [
      ['in', '1.000,00', '+'],
      ['out', '1.100,00', '-'],
    ],
  },
  {
    id: '14 Vorzeichen column',
    head: ['Betrag', 'Vorzeichen'],
    rows: [
      ['in', '1.000,00', '+'],
      ['out', '1.100,00', '-'],
    ],
  },
  {
    id: '15 S/H under a blank heading',
    head: ['Betrag', ' '],
    rows: inOut,
    staff: marks('Column 4'),
  },
  {
    id: '16 S/H behind the heading row, CSV',
    head: ['Betrag'],
    rows: inOut,
    staff: marks('Column 4'),
  },
  {
    id: '17 S/H without a heading cell, Excel',
    head: ['Betrag'],
    xlsx: true,
    rows: inOutXlsx,
    staff: marks('Column 4'),
  },
  {
    id: '18 blank heading with one odd value',
    head: ['Betrag', ''],
    rows: [...inOut, ['out', '1.102,00', 'X']],
    staff: marks('Column 4'),
  },
  {
    id: '19 signed numbers, Excel',
    head: ['Betrag'],
    xlsx: true,
    rows: [
      ['in', 1000],
      ['out', -1100.5],
    ],
    staff: signed,
  },
  {
    id: '20 text with trailing minus and S, Excel',
    head: ['Betrag'],
    xlsx: true,
    rows: [
      ['in', '1.000,00 H'],
      ['out', '1.101,00-'],
      ['out', '1.102,00 S'],
    ],
  },
  {
    id: '21 Soll and Haben columns, Excel',
    head: ['Soll', 'Haben'],
    xlsx: true,
    rows: [
      ['in', null, 1000],
      ['out', 1100.5, null],
    ],
    staff: { amount: 'Haben' },
  },
  {
    id: '22 confirmed without S/H, the new file has it',
    head: ['Betrag', 'S/H'],
    before: ['Betrag'],
    rows: [...inOut, ['out', '1.101,00', '']],
  },
  {
    id: '23 confirmed "Betrag", the new file adds Soll and Haben',
    head: ['Betrag', 'Soll', 'Haben'],
    before: ['Betrag'],
    rows: [
      ['in', '1.000,00', '', '1.000,00'],
      ['out', '1.100,00', '1.100,00', ''],
      ['out', '1.101,00', '', ''],
    ],
  },
  {
    id: '24 confirmed "Haben", the new file has Betrag and S/H',
    head: ['Betrag', 'S/H'],
    before: ['Haben'],
    rows: inOut,
  },
  {
    id: '24b confirmed "Betrag", new Excel file with S/H without a heading',
    head: ['Betrag'],
    before: ['Betrag'],
    xlsx: true,
    rows: inOutXlsx,
    staff: marks('Column 4'),
  },
  {
    id: '25 Betrag, S/H, Saldo, S/H',
    head: ['Betrag', 'S/H', 'Saldo', 'S/H'],
    rows: [
      ['in', '1.000,00', 'H', '9.000,00', 'S'],
      ['out', '1.100,00', 'S', '9.000,00', 'H'],
    ],
  },
  {
    id: '26 Betrag, Saldo, S/H',
    head: ['Betrag', 'Saldo', 'S/H'],
    rows: [
      ['in', '1.000,00', '9.000,00', 'H'],
      ['out', '1.100,00', '7.900,00', 'S'],
    ],
    staff: marks('S/H'),
  },
  {
    id: '27 Zahlungsausgang and Zahlungseingang',
    head: ['Zahlungsausgang', 'Zahlungseingang'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.100,00', ''],
    ],
    staff: { amount: 'Zahlungseingang' },
  },
  {
    id: '28 the same, staff chose Zahlungsausgang',
    head: ['Zahlungsausgang', 'Zahlungseingang'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.100,00', ''],
    ],
    staff: { amount: 'Zahlungsausgang' },
  },
  {
    id: '29 no sign, Typ = Ausgang',
    head: ['Betrag', 'Typ'],
    rows: [
      ['in', '1.000,00', 'Eingang'],
      ['out', '1.100,00', 'Ausgang'],
    ],
    staff: marks('Typ'),
  },
  {
    id: '30 no sign, Typ = Ausgehend',
    head: ['Betrag', 'Typ'],
    rows: [
      ['in', '1.000,00', 'Eingehend'],
      ['out', '1.100,00', 'Ausgehend'],
    ],
    staff: marks('Typ'),
  },
  {
    id: '31 no sign, Umsatzart = Überweisung',
    head: ['Betrag', 'Umsatzart'],
    rows: [
      ['wait', '1.000,00', 'Überweisungsgutschrift'],
      ['out', '1.100,00', 'Überweisung'],
    ],
    staff: { amountSigned: false, meanings: { Umsatzart: 'none' } },
    allWait: true,
  },
  {
    id: '32 CRDT/DBIT column',
    head: ['Betrag', 'CRDT/DBIT'],
    rows: [
      ['in', '1.000,00', 'CRDT'],
      ['out', '1.100,00', 'DBIT'],
    ],
    staff: marks('CRDT/DBIT'),
  },
  {
    id: '33 Belastung and Gutschrift columns',
    head: ['Belastung', 'Gutschrift'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.100,00', ''],
      ['out', '-1.101,00', ''],
    ],
    staff: { amount: 'Gutschrift' },
  },
  {
    id: '34 minus and S agree',
    head: ['Betrag', 'S/H'],
    rows: [
      ['in', '1.000,00', 'H'],
      ['out', '-1.100,00', 'S'],
    ],
  },
  {
    id: '35 Kennzeichen in lower case with blanks, Excel',
    head: ['Betrag', 'Kennzeichen'],
    xlsx: true,
    rows: [
      ['in', 1000, ' h '],
      ['out', 1100.5, ' s '],
    ],
  },
  {
    id: '36 Swiss apostrophe',
    head: ['Betrag'],
    rows: [
      ['in', "1'000.00"],
      ['out', "-1'100.00"],
    ],
    staff: signed,
  },
  {
    id: '37 Betrag Soll (EUR), Betrag Haben (EUR)',
    head: ['Betrag Soll (EUR)', 'Betrag Haben (EUR)'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.100,00', ''],
    ],
    staff: { amount: 'Betrag Haben (EUR)' },
  },
  {
    id: '38 marks with dots and brackets, a reversal',
    head: ['Betrag', 'S/H'],
    rows: [
      ['in', '1.000,00', '(H)'],
      ['out', '1.101,00', 'S.'],
      ['out', '1.102,00', 'RH'],
    ],
  },
];

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
let userId = '';
let n = 0;

async function newCase(firmId: string) {
  n++;
  const lastName = `Ly${tag}${String.fromCharCode(65 + (n % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`;
  const vsnr = `${10 + (n % 80)}050590L${100 + n}`;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Test',
      lastName,
      vsnr,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  return { id: c.id, text: `${vsnr} ${lastName}` };
}

const xlsxRow = (cells: Cell[], r: number) =>
  `<row r="${r}">${cells
    .map((c, i) => {
      const at = `r="${String.fromCharCode(65 + i)}${r}"`;
      if (c === null) return '';
      return typeof c === 'number'
        ? `<c ${at}><v>${c}</v></c>`
        : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${c}</t></is></c>`;
    })
    .join('')}</row>`;

function fileOf(l: Layout, texts: string[]): Buffer {
  const table: Cell[][] = [
    ['Valuta', 'Verwendungszweck', ...l.head],
    ...l.rows.map(([, ...cells], i) => [`0${i + 1}.12.26`, texts[i], ...cells]),
  ];
  if (l.xlsx)
    return makeXlsx(table.map((r, i) => xlsxRow(r, i + 1)).join(''), []);
  return Buffer.from(
    table
      .map((r) =>
        r.map((c) => (l.comma ? `"${c}"` : c)).join(l.comma ? ',' : ';')
      )
      .join('\n')
  );
}

async function run(l: Layout) {
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Layout ${l.id} ${tag}`.slice(0, 200), active: true })
    .returning();
  if (l.before)
    await confirmLayout(
      firm.id,
      ['Valuta', 'Verwendungszweck', ...l.before].join(';')
    );
  const cases: Awaited<ReturnType<typeof newCase>>[] = [];
  for (let i = 0; i < l.rows.length; i++) cases.push(await newCase(firm.id));
  const buf = fileOf(
    l,
    cases.map((c) => c.text)
  );
  const booked = async () => {
    const out: boolean[] = [];
    for (const c of cases) {
      const receipts = await db
        .select()
        .from(fundsReceipts)
        .where(eq(fundsReceipts.claimId, c.id));
      const releases = await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, c.id));
      out.push(receipts.length + releases.length > 0);
    }
    return out;
  };

  const first = await StatementImportService.importStatement({
    firmId: firm.id,
    userId,
    fileName: l.xlsx ? 'a.xlsx' : 'a.csv',
    buf,
  });
  const before = { state: first.state, booked: await booked() };

  const map = {
    valueDate: 'Valuta',
    reference: 'Verwendungszweck',
    amount: 'Betrag',
    payer: null,
  };
  vi.spyOn(s3, 'downloadFile').mockResolvedValue(buf);
  const { questions } = await StatementImportService.previewImport(first.id, {
    ...map,
    ...l.staff,
  });
  // Without the answers it goes on waiting.
  let unanswered: string | null = null;
  if (questions.length) {
    await StatementImportService.process(first.id, userId, {
      columnMap: { ...map, amount: l.staff?.amount ?? map.amount },
    });
    unanswered = (await StatementImportService.getImport(null, first.id))!
      .state;
  }
  await StatementImportService.process(first.id, userId, {
    columnMap: { ...map, ...l.staff },
  });
  const done = (await StatementImportService.getImport(null, first.id))!;
  const { payments } = await incomingPayments({ all: true });
  return { before, unanswered, done, booked: await booked(), payments, cases };
}

const totals = { booked: 0, waits: 0, refused: 0 };

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  const [u] = await db
    .insert(users)
    .values({
      email: `layouts-${tag}@example.com`.toLowerCase(),
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  userId = u.id;
});
afterAll(() => {
  setInvoiceProviderForTests(null);
  vi.restoreAllMocks();
});

describe('no outgoing payment is ever received', () => {
  it.each(LAYOUTS.map((l) => [l.id, l] as const))('%s', async (_id, l) => {
    const r = await run(l);
    // Nobody confirmed this layout: the file waits, nothing is booked.
    expect(r.before).toEqual({
      state: 'needs_columns',
      booked: l.rows.map(() => false),
    });
    if (r.unanswered) expect(r.unanswered).toBe('needs_columns');

    expect(r.done.state).toBe('done');
    const lines = r.done.lines;
    expect(lines).toHaveLength(l.rows.length);
    l.rows.forEach(([kind], i) => {
      const where = `row ${i + 1}: ${l.rows[i].join(' | ')}`;
      const shown = r.payments.some((p) =>
        p.reference.includes(r.cases[i].text)
      );
      if (kind === 'in') {
        expect(shown, where).toBe(true);
        expect(lines[i].status, where).toBe('matched');
        expect(lines[i].amount, where).toBe(1000);
        expect(r.booked[i], where).toBe(true);
        return;
      }
      expect(['debit', 'invalid'], where).toContain(lines[i].status);
      if (kind === 'wait') expect(lines[i].status, where).toBe('invalid');
      expect(lines[i].matchedCase, where).toBeNull();
      expect(lines[i].amount ?? 0, where).toBeLessThanOrEqual(0);
      expect(r.booked[i], where).toBe(false);
      // What waits says why.
      if (lines[i].status === 'invalid')
        expect(lines[i].resolutionNote, where).toBeTruthy();
      expect(shown, where).toBe(false);
    });
    const received = lines.filter((x) => x.status === 'matched').length;
    expect(received === 0).toBe(!!l.allWait);
    totals[received ? 'booked' : 'waits']++;
  });

  // Booked as received before the direction had to be established: staff only
  // name the columns and say "a minus", without a word about the odd column.
  it.each([
    '04b minus written twice',
    '16 S/H behind the heading row, CSV',
    '17 S/H without a heading cell, Excel',
    '18 blank heading with one odd value',
    '24b confirmed "Betrag", new Excel file with S/H without a heading',
    '28 the same, staff chose Zahlungsausgang',
    '30 no sign, Typ = Ausgehend',
    '31 no sign, Umsatzart = Überweisung',
  ])('with a hasty answer: %s', async (id) => {
    const l = LAYOUTS.find((x) => x.id === id)!;
    const r = await run({
      ...l,
      staff: { amount: l.staff?.amount ?? 'Betrag', ...signed },
    });
    l.rows.forEach(([kind], i) => {
      if (kind === 'in') return;
      expect(r.booked[i]).toBe(false);
      expect(
        r.payments.some((p) => p.reference.includes(r.cases[i].text))
      ).toBe(false);
      expect(r.done.lines[i]?.status ?? 'waiting').not.toBe('matched');
    });
    const asks = !['04b', '28 '].includes(id.slice(0, 3));
    expect(r.done.state).toBe(asks ? 'needs_columns' : 'done');
  });

  it('covers all 40, and says how they end', () => {
    expect(LAYOUTS).toHaveLength(40);
    expect(totals).toEqual({ booked: 39, waits: 1, refused: 0 });
  });
});
