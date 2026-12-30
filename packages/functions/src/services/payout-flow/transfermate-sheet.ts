/**
 * TransferMate transfers sheet (owner file "TransferMate / Direct currency
 * routing overview — transfers columns", 30 Oct 2026): one row per
 * route-B payout in the column order A–Y of the "All" tab, so ops can
 * paste or import it until the Google Sheets API write is set up.
 *
 * Columns C, T, U, V, W and X must stay raw (leading zeros): import with
 * "Convert text to numbers, dates and formulas" switched off.
 */

import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { maskNumber, restrictedClaims } from '../closed-cases';

export const TRANSFERMATE_SHEET_HEADER = [
  'Amount',
  'Bank name',
  'Account No.',
  'SWIFT',
  'Account holder name ',
  'Buying',
  'Added Bene',
  'Status Katja',
  'Broker',
  'Status',
  'Payment date',
  'Value Date',
  'Notes',
  'Beneficiary type',
  'Reason for transfer',
  'Country Code',
  'Account type',
  'DOB',
  'Address',
  'IFSC',
  'BSB',
  'ABA',
  'Transit',
  'Institution Number',
  'DOB',
] as const;

export interface TransferMateSheetInput {
  amountEur: number;
  account: PayoutAccount;
  client: {
    firstName: string | null;
    lastName: string | null;
    dateOfBirth: string | null; // YYYY-MM-DD
    addressLine1: string | null;
    addressLine2: string | null;
    postalCode: string | null;
    city: string | null;
    country: string | null; // name or ISO alpha-2
  };
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');

let regionIndex: Map<string, string> | null = null;

/** ISO 3166 alpha-2 for a stored country name (or code). */
export function countryCode(value: string | null | undefined): string {
  const v = (value ?? '').trim();
  if (!v) return '';
  if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase();
  if (!regionIndex) {
    regionIndex = new Map();
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    const A = 'A'.charCodeAt(0);
    for (let i = 0; i < 26; i++)
      for (let j = 0; j < 26; j++) {
        const code = String.fromCharCode(A + i, A + j);
        const name = names.of(code);
        if (name && name !== code) regionIndex.set(norm(name), code);
      }
  }
  return regionIndex.get(norm(v)) ?? '';
}

function dob(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

const holderKey = (s: string) => norm(s.split(/\s+/).sort().join(' '));

/**
 * [transit, institution]. Nine digits are 0 + institution (3) + transit
 * (5); the order of eight digits is not certain, so they stay in the notes.
 */
function canadianCodes(a: PayoutAccount): [string, string] {
  const v = a.routingValue ?? '';
  if (a.routingLabel === 'Transit/Institution') {
    const [transit, institution] = v.split('-');
    return [transit ?? '', institution ?? ''];
  }
  return a.currency.toUpperCase() === 'CAD' && /^0\d{8}$/.test(v)
    ? [v.slice(4), v.slice(1, 4)]
    : ['', ''];
}

/** One sheet row, columns A–Y. */
export function transferMateSheetRow(input: TransferMateSheetInput): string[] {
  const { account: a, client: c } = input;
  const currency = a.currency.toUpperCase();
  const clientName = [c.firstName, c.lastName].filter(Boolean).join(' ');
  const residence = countryCode(c.country);
  const routing = (label: string) =>
    a.routingLabel === label ? (a.routingValue ?? '') : '';
  const [transit, institution] = canadianCodes(a);
  // Local codes without a column of their own go into the notes.
  const otherCode =
    a.routingLabel &&
    a.routingValue &&
    !['IFSC', 'BSB', 'Routing number'].includes(a.routingLabel) &&
    !transit
      ? `${a.routingLabel}: ${a.routingValue}`
      : '';
  const address = [
    c.addressLine1,
    c.addressLine2,
    [a.postalCode || c.postalCode, c.city].filter(Boolean).join(' '),
    a.region,
  ]
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
    .join(', ');
  return [
    input.amountEur.toFixed(2),
    a.bank,
    a.iban || a.accountNumber || '',
    a.bic ?? '',
    a.accountHolder,
    currency,
    '',
    '',
    'TransferMate',
    '',
    '',
    '',
    [
      clientName && holderKey(clientName) !== holderKey(a.accountHolder)
        ? `Client name: ${clientName}`
        : '',
      otherCode,
      a.taxId ? `Tax ID: ${a.taxId}` : '',
      a.phone ? `Mobile: ${a.phone}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    'Individual',
    'Professinal services',
    residence,
    // As confirmed by the client; releases before v1.5 did not ask.
    a.accountType ||
      (currency === 'INR'
        ? residence === 'IN'
          ? 'Resident'
          : 'Non-Resident'
        : ''),
    dob(c.dateOfBirth),
    address,
    routing('IFSC'),
    routing('BSB'),
    routing('Routing number'),
    transit,
    institution,
    '',
  ];
}

const csvCell = (v: string) =>
  /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

export function transferMateSheetCsv(rows: string[][]): string {
  return `${[TRANSFERMATE_SHEET_HEADER as readonly string[], ...rows]
    .map((r) => r.map(csvCell).join(','))
    .join('\r\n')}\r\n`;
}

/** The account of a closed case: the ending only, so nobody can pay it. */
const maskedAccount = (a: PayoutAccount): PayoutAccount => ({
  ...a,
  iban: a.iban ? maskNumber(a.iban) : null,
  accountNumber: a.accountNumber ? maskNumber(a.accountNumber) : null,
  bic: null,
  routingValue: null,
  taxId: null,
  phone: null,
});

/**
 * Signed route-B payouts whose onward transfer is not recorded yet,
 * oldest first. `maskClosed`: for staff without access to closed cases;
 * the row stays, so that the payout is not forgotten.
 */
export async function pendingTransferMateRows(
  opts: { maskClosed?: boolean } = {}
): Promise<string[][]> {
  const rows = await db
    .select({ release: payoutReleases, claim: claimsTable })
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .innerJoin(
      payoutLines,
      and(
        eq(payoutLines.payoutReleaseId, payoutReleases.id),
        eq(payoutLines.kind, 'client'),
        // One row per payout: funding in two parts is still one conversion.
        eq(payoutLines.part, 1)
      )
    )
    .where(
      and(
        eq(payoutReleases.status, 'signed'),
        eq(payoutReleases.route, 'B'),
        isNull(payoutReleases.onwardTransferDate),
        // ATLAES payout hold: not on the transfer list until cleared.
        isNull(claimsTable.payoutHoldAt),
        isNull(payoutReleases.heldAt)
      )
    )
    .orderBy(asc(payoutReleases.signedAt));
  const masked = opts.maskClosed
    ? await restrictedClaims(rows.map((r) => r.claim.id as string))
    : new Set<string>();
  return rows
    .filter((r) => r.release.account)
    .map(({ release, claim }) =>
      transferMateSheetRow({
        amountEur: Number(release.clientAmountEur),
        account: masked.has(claim.id)
          ? maskedAccount(release.account as PayoutAccount)
          : (release.account as PayoutAccount),
        client: {
          firstName: claim.firstName,
          lastName: claim.lastName,
          dateOfBirth: claim.dateOfBirth,
          addressLine1: claim.currentAddressLine1,
          addressLine2: claim.currentAddressLine2,
          postalCode: claim.currentPostalCode,
          city: claim.currentCity,
          country: claim.currentCountry,
        },
      })
    );
}
