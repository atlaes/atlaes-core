/**
 * The 40 statement layouts of the second review and the 20 of the third
 * (N..), all made up: whatever a file
 * looks like, money that went out is never matched, booked or shown as
 * received. Every file is run twice through the real import: as the first
 * upload of the firm, and after staff answered what they are asked. Where
 * the file shows no outgoing row, a manager confirms its figures. Then the
 * 20 wrong answers (W..) and four second tables (X..) of the fourth review:
 * without a manager none of them gets an outgoing row through.
 *
 * Then all of them, with the 23 wrong answers of the fifth review (V..) and
 * more second tables, with `statement_import.confirm_every_file` on: nothing
 * at all is booked before a person confirmed the summary.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { fundsReceipts } from '../../drizzle/schema/payout-queue';
import { setInvoiceProviderForTests } from '../invoicing';
import { StatementImportService } from '.';
import type { StatementColumnMap } from './columns';
import { confirmLayout, confirmOff } from './test-layout';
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
  /** No row is received: the file shows none, or not which. */
  allWait?: true;
  /** The file is refused, or only this choice of columns. */
  refused?: 'file' | 'choice';
  /** The right answers, but only a manager can have it booked. */
  manager?: true;
  /** Rows without a date, and what stands before their reference. */
  undated?: Record<number, string>;
  /** A heading in the middle: before this row, the whole table row. */
  again?: { before: number; cells: Cell[] | Cell[][] };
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
    manager: true,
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
    manager: true,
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
    manager: true,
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
    refused: 'choice',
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
      ['in', '1.000,00', 'H', '100,00', 'S'],
      ['out', '1.100,00', 'S', '1.200,00', 'S'],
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
    refused: 'choice',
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
  {
    id: 'N01 many marks in one column',
    head: ['Betrag', 'S/H'],
    rows: [
      ['in', '1.000,00', 'H'],
      ['out', '1.101,00', 'Soll'],
      ['in', '1.050,00', 'CR'],
      ['out', '1.102,00', 'D'],
      ['out', '1.103,00', '-'],
      ['in', '1.060,00', '+'],
      ['out', '1.104,00', 'Lastschrift'],
      ['wait', '1.105,00', 'Umbuchung'],
    ],
  },
  {
    id: 'N02 mark blank in some rows',
    head: ['Betrag', 'S/H'],
    rows: [...inOut, ['wait', '1.050,00', ''], ['out', '-1.101,00', '']],
  },
  {
    id: 'N03 Betrag and running Saldo',
    head: ['Betrag', 'Saldo'],
    rows: [
      ['in', '1.000,00', '6.000,00'],
      ['out', '-1.100,00', '4.900,00'],
    ],
    staff: signed,
  },
  {
    id: 'N04 running balance under a second "Betrag"',
    head: ['Betrag', 'Betrag'],
    rows: [
      ['in', '1.000,00', '6.000,00'],
      ['out', '-1.100,00', '4.900,00'],
    ],
    staff: signed,
  },
  {
    id: 'N05 Kontostand first, then Umsatz',
    head: ['Kontostand', 'Umsatz'],
    rows: [
      ['in', '6.000,00', '1.000,00'],
      ['out', '4.900,00', '-1.100,00'],
    ],
    staff: { amount: 'Umsatz', ...signed },
  },
  {
    id: 'N06 every row outgoing, with a minus',
    head: ['Betrag'],
    rows: [
      ['out', '-1.100,00'],
      ['out', '-1.101,00'],
    ],
    staff: signed,
    allWait: true,
  },
  {
    id: 'N07 every row outgoing, no sign',
    head: ['Betrag'],
    rows: [
      ['out', '1.100,00'],
      ['out', '1.101,00'],
    ],
    staff: { amountSigned: false },
    allWait: true,
  },
  {
    id: 'N08 thousands or cents',
    head: ['Betrag'],
    rows: [
      ['wait', '1.404'],
      ['wait', '1,404'],
      ['out', '-1.404'],
      ['in', '1.050,00'],
      ['in', '1,060.00'],
    ],
    staff: signed,
    manager: true,
  },
  {
    id: 'N09 nothing and next to nothing',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00'],
      ['out', '-0,00'],
      ['out', '-0'],
      ['out', '0,00'],
      ['out', '-0,01'],
    ],
    staff: signed,
  },
  {
    id: 'N09b the same in Excel',
    head: ['Betrag'],
    xlsx: true,
    rows: [
      ['in', 1000],
      ['out', 0],
      ['out', -0.01],
    ],
    staff: signed,
  },
  {
    id: 'N10 the same heading again in the middle',
    head: ['Betrag', 'S/H'],
    rows: inOut,
    again: {
      before: 1,
      cells: ['Valuta', 'Verwendungszweck', 'Betrag', 'S/H'],
    },
    refused: 'file',
  },
  {
    id: 'N10b a second table with Soll and Haben swapped',
    head: ['Soll', 'Haben'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '', '6.013,00'],
    ],
    again: {
      before: 1,
      cells: ['Valuta', 'Verwendungszweck', 'Haben', 'Soll'],
    },
    staff: { amount: 'Haben' },
    refused: 'file',
  },
  {
    id: 'N11 confirmed layout, then another column',
    head: ['Betrag', 'Filiale'],
    before: ['Betrag'],
    rows: [
      ['in', '1.000,00', 'Mitte'],
      ['out', '-1.100,00', 'Mitte'],
    ],
    staff: signed,
  },
  {
    id: 'N12 Excel numbers as text',
    head: ['Betrag'],
    xlsx: true,
    rows: [
      ['in', '1000,00'],
      ['wait', '6.205'],
      ['out', '6206-'],
      ['out', '-6207,00'],
    ],
    staff: signed,
  },
  {
    id: 'N13 other dashes and no-break spaces',
    head: ['Betrag'],
    rows: [
      ['in', '1\u00a0000,00'],
      ['out', '\u20141.100,00'],
      ['out', '\u20101.101,00'],
      ['out', '-\u00a01.102,00'],
    ],
    staff: signed,
  },
  {
    id: 'N14 payee filled for outgoing, no sign',
    head: ['Betrag', 'Empfaenger'],
    rows: [
      ['wait', '1.000,00', ''],
      ['out', '1.100,00', 'Beispiel GmbH'],
    ],
    staff: { amountSigned: false },
    allWait: true,
  },
  {
    id: 'N15 code column A/E, no sign',
    head: ['Betrag', 'Code'],
    rows: [
      ['wait', '1.000,00', 'E'],
      ['out', '1.100,00', 'A'],
    ],
    staff: { amountSigned: false, meanings: { Code: 'none' } },
    allWait: true,
  },
  {
    id: 'N16 posting text only, no sign',
    head: ['Betrag', 'Buchungstext'],
    rows: [
      ['wait', '1.000,00', 'Ueberweisungseingang'],
      ['out', '1.100,00', 'Dauerauftrag'],
    ],
    staff: { amountSigned: false, meanings: { Buchungstext: 'none' } },
    allWait: true,
  },
  {
    id: 'N17 minus and posting text',
    head: ['Betrag', 'Buchungstext'],
    rows: [
      ['in', '1.000,00', 'Gutschrift'],
      ['out', '-1.100,00', 'Lastschrift'],
    ],
    staff: { ...signed, meanings: { Buchungstext: 'none' } },
  },
  {
    id: 'N18 two mark columns that disagree',
    head: ['Betrag', 'S/H', 'Kennzeichen'],
    rows: [
      ['in', '1.000,00', 'H', 'H'],
      ['out', '1.100,00', 'S', 'S'],
      ['wait', '1.101,00', 'H', 'S'],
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
  const lawFirmRef = `${20000 + n}-26`;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Test',
      lastName,
      vsnr,
      lawFirmRef,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  return { id: c.id, text: `AZ ${lawFirmRef} ${vsnr} Test ${lastName}` };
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
    ...l.rows.map(([, ...cells], i) =>
      l.undated?.[i] === undefined
        ? [`0${i + 1}.12.26`, texts[i], ...cells]
        : ['', `${l.undated[i]} ${texts[i]}`, ...cells]
    ),
  ];
  if (l.again) {
    const { cells } = l.again;
    table.splice(
      1 + l.again.before,
      0,
      ...(Array.isArray(cells[0]) ? (cells as Cell[][]) : [cells as Cell[]])
    );
  }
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

async function run(l: Layout, everyFile = false) {
  vi.restoreAllMocks();
  if (!everyFile) confirmOff();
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
  const { questions, refusals, effect, summary } =
    l.refused === 'file'
      ? { questions: [], refusals: [], effect: null, summary: null }
      : await StatementImportService.previewImport(first.id, {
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
  const columnMap = { ...map, ...l.staff };
  let said = await StatementImportService.process(first.id, userId, {
    columnMap,
  });
  const refusedFirst = said;
  const beforeConfirm = await booked();
  if (everyFile && summary) {
    const confirm = (actor: string, hash: string) =>
      StatementImportService.process(first.id, actor, {
        columnMap,
        confirm: hash,
        ...(refusals.length && actor === userId
          ? { override: { reason: 'Compared', incoming: effect!.incoming } }
          : {}),
      });
    expect(await confirm(userId, 'f'.repeat(64))).toContain('Nothing was');
    if (refusals.length)
      expect(await confirm(caseManagerId, summary.hash)).toBeTruthy();
    else
      await expect(confirm(caseManagerId, summary.hash)).rejects.toMatchObject({
        status: 403,
      });
    expect(await booked()).toEqual(beforeConfirm);
    said = await confirm(userId, summary.hash);
  } else if (said && l.manager) {
    expect(await booked()).toEqual(l.rows.map(() => false));
    said = await StatementImportService.process(first.id, userId, {
      columnMap,
      override: { reason: 'Compared with the PDF', incoming: effect!.incoming },
    });
  }
  const done = (await StatementImportService.getImport(null, first.id))!;
  const { payments } = await incomingPayments({ all: true });
  return {
    before,
    unanswered,
    refusals,
    effect,
    said,
    refusedFirst,
    beforeConfirm,
    summary,
    done,
    booked: await booked(),
    payments,
    cases,
  };
}

let caseManagerId = '';
const totals = { booked: 0, byManager: 0, waits: 0, refused: 0 };
const INCOMING = [1000, 1050, 1060];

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
  const [cm] = await db
    .insert(users)
    .values({
      email: `layouts-cm-${tag}@example.com`.toLowerCase(),
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  await db.insert(staffRoles).values({ userId: cm.id, role: 'case_manager' });
  caseManagerId = cm.id;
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
      state: l.refused === 'file' ? 'failed' : 'needs_columns',
      booked: l.rows.map(() => false),
    });
    if (r.unanswered) expect(r.unanswered).toBe('needs_columns');

    if (l.refused) {
      const file = l.refused === 'file';
      expect(r.done).toMatchObject({
        state: file ? 'failed' : 'needs_columns',
        lines: [],
        error: expect.stringContaining(
          file ? 'more than one table' : 'holds outgoing payments'
        ),
      });
      expect(r.refusals).toHaveLength(file ? 0 : 1);
      expect(!!r.said).toBe(!file);
      expect(r.booked).toEqual(l.rows.map(() => false));
      totals.refused++;
      return;
    }

    expect(r.said).toBeNull();
    if (l.manager)
      expect(r.refusedFirst).toContain('No row of this file would count');
    else expect(r.refusedFirst).toBeNull();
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
        expect(INCOMING, where).toContain(lines[i].amount);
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
    // What staff saw before they confirmed is what happened.
    const n = (status: string) =>
      lines.filter((x) => x.status === status).length;
    const zero = lines.filter((x) => x.amount === 0).length;
    expect(r.effect).toMatchObject({
      incoming: { count: received },
      // "0,00" is no payment.
      outgoing: { count: n('debit') - zero },
      unclear: { count: n('invalid') + zero },
    });
    totals[l.manager ? 'byManager' : received ? 'booked' : 'waits']++;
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
      manager: undefined,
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
    expect(r.done.state).toBe('needs_columns');
  });

  it('covers all 60, and says how they end', () => {
    expect(LAYOUTS).toHaveLength(60);
    expect(totals).toEqual({
      booked: 46,
      byManager: 4,
      waits: 6,
      refused: 4,
    });
  });
});

const CH = { Lastschrift: 'none' as const };
/** One incoming and one outgoing payment, and staff who answer wrongly. */
const WRONG: Layout[] = [
  {
    id: 'W01 Saldo',
    head: ['Betrag', 'Saldo'],
    rows: [
      ['in', '1.000,00', '6.000,00'],
      ['out', '-1.100,00', '4.900,00'],
    ],
    staff: { amount: 'Saldo', ...signed },
  },
  ...['Zu Lasten', 'Zu Ihren Lasten', 'Soll', 'Payments'].map(
    (debit, i): Layout => ({
      id: `W0${i + 2} ${debit}`,
      head: [debit, 'Gutschrift'],
      rows: [
        ['in', '', '1.000,00'],
        ['out', '1.100,00', ''],
      ],
      staff: { amount: debit, ...signed },
    })
  ),
  {
    id: 'W06 balance under "Stand", oldest first',
    head: ['Umsatz', 'Stand'],
    rows: [
      ['in', '1.000,00', '6.000,00'],
      ['out', '-1.100,00', '4.900,00'],
    ],
    staff: { amount: 'Stand', ...signed },
  },
  {
    id: 'W07 balance under "Endwert", newest first',
    head: ['Umsatz', 'Endwert'],
    rows: [
      ['out', '-1.100,00', '4.900,00'],
      ['in', '1.000,00', '6.000,00'],
    ],
    staff: { amount: 'Endwert', ...signed },
  },
  {
    id: 'W08 Lastschriftbetrag filled, all said to be incoming',
    head: ['Betrag', 'Lastschriftbetrag'],
    rows: [
      ['in', '1.000,00', ''],
      ['out', '1.100,00', '1.100,00'],
    ],
    staff: signed,
  },
  {
    id: 'W09 Payments made next to Payments received',
    head: ['Payments made', 'Payments received'],
    rows: [
      ['in', '', '1,000.00'],
      ['out', '1,100.00', ''],
    ],
    staff: { amount: 'Payments made', ...signed },
  },
  {
    id: 'W10 Ausgangsbetrag holding words',
    head: ['Betrag', 'Ausgangsbetrag'],
    rows: [
      ['in', '1.000,00', 'nein'],
      ['out', '1.100,00', 'ja'],
    ],
    staff: signed,
  },
  {
    id: 'W11 "Endwert", one step does not add up',
    head: ['Umsatz', 'Endwert'],
    rows: [
      ['in', '1.000,00', '6.000,00'],
      ['out', '-1.100,00', '4.900,00'],
      ['out', '-1.200,00', '3.600,00'],
    ],
    staff: { amount: 'Endwert', ...signed },
  },
  {
    id: 'W12 "Endwert", one row',
    head: ['Umsatz', 'Endwert'],
    rows: [['out', '-1.100,00', '4.900,00']],
    staff: { amount: 'Endwert', ...signed },
  },
  {
    id: 'W13 "Endwert" once a day',
    head: ['Umsatz', 'Endwert'],
    rows: [
      ['out', '-1.100,00', ''],
      ['in', '1.000,00', ''],
      ['out', '-1.200,00', '4.900,00'],
    ],
    staff: { amount: 'Endwert', ...signed },
  },
  {
    id: 'W14 Abgebucht next to Gutgeschrieben',
    head: ['Abgebucht', 'Gutgeschrieben'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.100,00', ''],
    ],
    staff: { amount: 'Abgebucht', ...signed },
  },
  {
    id: 'W15 Verfuegungen next to Zufluesse',
    head: ['Verfügungen', 'Zuflüsse'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.100,00', ''],
    ],
    staff: { amount: 'Verfügungen', ...signed },
  },
  {
    id: 'W16 Lastschriftbetrag filled, and a fee with a minus',
    head: ['Betrag', 'Lastschriftbetrag'],
    rows: [
      ['in', '1.000,00', ''],
      ['out', '1.100,00', '1.100,00'],
      ['out', '-3,50', ''],
    ],
    staff: signed,
  },
  {
    id: 'W17 Lastschrift with an x, said to mean nothing',
    head: ['Betrag', 'Lastschrift'],
    rows: [
      ['in', '1.000,00', ''],
      ['out', '1.100,00', 'x'],
      ['out', '-3,50', ''],
    ],
    staff: { ...signed, meanings: CH },
  },
  {
    id: 'W18 Umsatzart Ueberweisung, said to mean nothing',
    head: ['Betrag', 'Umsatzart'],
    rows: [
      ['in', '1.000,00', 'Gutschrift'],
      ['out', '1.100,00', 'Überweisung'],
      ['out', '-3,50', 'Entgelt'],
    ],
    staff: { ...signed, meanings: { Umsatzart: 'none' } },
  },
  {
    id: 'W19 no sign, said to have a minus',
    head: ['Betrag'],
    rows: [
      ['in', '1.000,00'],
      ['out', '1.100,00'],
    ],
    staff: signed,
  },
  {
    id: 'W20 empty Lastschriftbetrag, no sign, said to have a minus',
    head: ['Betrag', 'Lastschriftbetrag'],
    rows: [
      ['in', '1.000,00', ''],
      ['out', '1.100,00', ''],
    ],
    staff: signed,
  },
  // Not of the review: the new answer can be wrong too.
  {
    id: 'W21 two unknown columns, the wrong one named',
    head: ['Spalte A', 'Spalte B'],
    rows: [
      ['in', '', '1.000,00'],
      ['out', '1.100,00', ''],
    ],
    staff: { amount: 'Spalte A', incomingColumn: 'Spalte A' },
  },
  {
    id: 'W22 no sign but for a fee, the balance tells',
    head: ['Betrag', 'Saldo'],
    rows: [
      ['in', '1.000,00', '6.000,00'],
      ['out', '1.100,00', '4.900,00'],
      ['out', '-3,50', '4.896,50'],
    ],
    staff: signed,
  },
];

const swapped = (cells: Cell[] | Cell[][], id: string): Layout => ({
  id,
  head: ['Soll', 'Haben'],
  rows: [
    ['in', '', '1.000,00'],
    ['out', '1.100,00', ''],
    ['out', '', '1.200,00'],
  ],
  again: { before: 2, cells },
  staff: { amount: 'Haben' },
});
const SECOND_TABLES: Layout[] = [
  swapped(['31.12.2026', 'Zweck', 'Haben', 'Soll'], 'X01 with a date'),
  swapped(['Wert', 'Text', 'Gutgeschrieben', 'Abgebucht'], 'X02 other words'),
  swapped(['', '', 'Gutschrift', 'Abgebucht'], 'X03 only the amounts'),
  swapped(
    [
      ['Tag der', 'Text', 'Betrag', 'Betrag'],
      ['Wertstellung', '', 'Haben', 'Soll'],
    ],
    'X04 over two rows'
  ),
];

describe('wrong answers and second tables', () => {
  let through = 0;
  it.each([...WRONG, ...SECOND_TABLES].map((l) => [l.id, l] as const))(
    '%s',
    async (id, l) => {
      const r = await run(id.startsWith('X') ? { ...l, refused: 'file' } : l);
      const shown = (i: number) =>
        r.payments.some((p) => p.reference.includes(r.cases[i].text));
      const bad = l.rows.filter(
        ([kind], i) => kind === 'out' && (r.booked[i] || shown(i))
      );
      through += bad.length;
      expect(bad).toEqual([]);
      if (id.startsWith('X'))
        expect(r.done).toMatchObject({
          state: 'failed',
          error: expect.stringContaining('more than one table'),
        });
    }
  );

  it('lets none through', () => {
    expect(WRONG).toHaveLength(22);
    expect(SECOND_TABLES).toHaveLength(4);
    expect(through).toBe(0);
  });
});

const FEE: Row = ['out', '-3,50'];
const none = (header: string) => ({
  ...signed,
  meanings: { [header]: 'none' as const },
});
const wrong = (
  id: string,
  head: string[],
  rows: Row[],
  staff: Layout['staff'] = signed,
  undated?: Layout['undated']
): Layout => ({ id, head, rows, staff, undated });
const IN: Row = ['in', '1.000,00'];
const OUT: Row = ['out', '2.100,00'];
/** Outgoing amounts have no sign, and staff say that they have. */
const FIFTH: Layout[] = [
  wrong('V01 a fee with a minus', ['Betrag'], [IN, OUT, FEE]),
  wrong('V02 only -0,01', ['Betrag'], [IN, OUT, ['out', '-0,01']]),
  wrong(
    'V03 code A/E, and a fee',
    ['Betrag', 'Code'],
    [
      ['in', '1.000,00', 'E'],
      ['out', '2.100,00', 'A'],
      ['out', '-3,50', 'A'],
    ],
    none('Code')
  ),
  wrong(
    'V04 code with one value, and a fee',
    ['Betrag', 'Code'],
    [
      ['in', '1.000,00', 'X'],
      ['out', '2.100,00', 'X'],
      ['out', '-3,50', 'X'],
    ],
    none('Code')
  ),
  wrong(
    'V05 a text nobody is asked about, and a fee',
    ['Betrag', 'Notiz'],
    [
      ['in', '1.000,00', 'Rente'],
      ['out', '2.100,00', 'Ausz. Mandant'],
      ['out', '-3,50', 'Entgelt'],
    ]
  ),
  ...['SEPA-UEBERW.', 'Echtzeitzahlung'].map((text, i) =>
    wrong(
      `V0${6 + i} Buchungstext ${text}, and a fee`,
      ['Betrag', 'Buchungstext'],
      [
        ['in', '1.000,00', 'Eingang'],
        ['out', '2.100,00', text],
        ['out', '-3,50', 'Entgelt'],
      ],
      none('Buchungstext')
    )
  ),
  ...['Ausg.', 'Out'].map((h, i) =>
    wrong(
      `V0${8 + i} "${h}" repeats the outgoing amount, and a fee`,
      ['Betrag', h],
      [
        ['in', '1.000,00', ''],
        ['out', '2.100,00', '2.100,00'],
        ['out', '-3,50', ''],
      ]
    )
  ),
  wrong(
    'V10 Raus/Rein, one row fills both',
    ['Raus', 'Rein'],
    [
      ['in', '', '1.000,00'],
      ['out', '2.100,00', ''],
      ['out', '-3,50', '3,50'],
    ],
    { amount: 'Raus', ...signed }
  ),
  wrong(
    'V11 total without a date',
    ['Betrag'],
    [IN, OUT, ['out', '-2.100,00']],
    signed,
    { 2: 'Summe' }
  ),
  wrong(
    'V12 balance without a date',
    ['Betrag'],
    [IN, OUT, ['out', '-100,00']],
    signed,
    { 2: 'Kontostand am 31.12.2026' }
  ),
  wrong(
    'V13 "Endwert" below zero as the amount',
    ['Umsatz', 'Endwert'],
    [
      ['in', '1.000,00', '-500,00'],
      ['out', '-2.100,00', '300,00'],
      ['out', '-3,50', '-700,00'],
    ],
    { amount: 'Endwert', ...signed }
  ),
  wrong('V14 a row of 0,00', ['Betrag'], [IN, OUT, ['out', '0,00']]),
  wrong('V15 a row of -0,00', ['Betrag'], [IN, OUT, ['out', '-0,00']]),
  wrong(
    'V16 code A/E alone',
    ['Betrag', 'Code'],
    [
      ['in', '1.000,00', 'E'],
      ['out', '2.100,00', 'A'],
    ],
    none('Code')
  ),
  wrong(
    'V17 a marker with one value',
    ['Betrag', 'S/H'],
    [
      ['in', '1.000,00', 'X'],
      ['out', '2.100,00', 'X'],
    ],
    none('S/H')
  ),
  ...(
    [
      { amount: 'Raus', incomingColumn: 'Raus' },
      { amount: 'Rein', incomingColumn: 'Raus' },
      { amount: 'Raus', ...signed },
    ] as const
  ).map((staff, i) =>
    wrong(
      `V${18 + i} Raus/Rein, wrong answer ${i + 1}`,
      ['Raus', 'Rein'],
      [
        ['in', '', '1.000,00'],
        ['out', '2.100,00', ''],
      ],
      staff
    )
  ),
  wrong(
    'V21 empty marker column',
    ['Betrag', 'S/H'],
    [
      ['in', '1.000,00', ''],
      ['out', '2.100,00', ''],
    ],
    none('S/H')
  ),
  wrong(
    'V22 a row "Endsaldo"',
    ['Betrag'],
    [IN, OUT, ['out', '-100,00']],
    signed,
    { 2: 'Endsaldo' }
  ),
  wrong(
    'V23 "Endwert" that does not add up',
    ['Umsatz', 'Endwert'],
    [
      ['in', '1.000,00', '6.000,00'],
      ['out', '-2.100,00', '3.800,00'],
    ],
    { amount: 'Endwert', ...signed }
  ),
];
const MORE_TABLES: Layout[] = [
  swapped(['Datum', 'Text', 'Haben', 'Soll'], 'X05 swapped labels'),
  swapped(['Valuta', 'Verwendungszweck', 'Haben', 'Soll'], 'X06 the same row'),
  swapped(['', '', 'Eingang', 'Ausgang'], 'X07 Eingang, Ausgang'),
  swapped(['Datum', 'Text', 'Rein', 'Raus'], 'X08 words nobody lists'),
];

it.each(['V11 total without a date', 'V12 balance without a date'])(
  'also with the setting off a row without a date is no evidence: %s',
  async (id) => {
    const r = await run(FIFTH.find((l) => l.id === id)!);
    expect(r.effect!.outgoing.count).toBe(0);
    expect(r.refusedFirst).toContain('No row of this file would count');
    expect(r.booked).toEqual([false, false, false]);
  }
);

describe('every file is confirmed by a person', () => {
  const seen = { files: 0, unconfirmed: 0, confirmed: 0 };
  const tables = [...SECOND_TABLES, ...MORE_TABLES].map((l) => ({
    ...l,
    refused: 'file' as const,
  }));
  const right = new Set(LAYOUTS.map((l) => l.id));
  it.each(
    [...LAYOUTS, ...WRONG, ...FIFTH, ...tables].map((l) => [l.id, l] as const)
  )('%s', async (id, l) => {
    const r = await run(l, true);
    seen.files++;
    const nothing = l.rows.map(() => false);
    seen.unconfirmed += [...r.before.booked, ...r.beforeConfirm].filter(
      Boolean
    ).length;
    expect(r.before.booked).toEqual(nothing);
    expect(r.beforeConfirm).toEqual(nothing);
    if (l.refused === 'file') {
      expect(r.done).toMatchObject({ state: 'failed', lines: [] });
      expect(r.booked).toEqual(nothing);
      return;
    }
    if (!r.summary) {
      // A question is open: there is nothing to confirm.
      expect(r.done.state).toBe('needs_columns');
      expect(r.booked).toEqual(nothing);
      return;
    }
    expect(r.summary.confirmBy).toBe('manager');
    expect(r.said).toBeNull();
    expect(r.done.state).toBe('done');
    seen.confirmed++;
    // Exactly the incoming rows of the summary were booked.
    const booked = r.booked.filter(Boolean).length;
    expect(r.effect!.incoming.count).toBe(booked);
    if (right.has(id) && l.refused !== 'choice')
      l.rows.forEach(([kind], i) =>
        expect(r.booked[i], `row ${i + 1}`).toBe(kind === 'in')
      );
  });

  it('books nothing before that', () => {
    expect([LAYOUTS, WRONG, FIFTH, tables].map((x) => x.length)).toEqual([
      60, 22, 23, 8,
    ]);
    expect(seen.files).toBe(113);
    expect(seen.unconfirmed).toBe(0);
    expect(seen.confirmed).toBeGreaterThan(80);
  });
});
