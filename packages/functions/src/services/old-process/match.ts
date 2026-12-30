/**
 * The list of refunds the old process paid (launch handover ch. 07 and 13).
 * Pure: how an entry is read from a file and which case it may be.
 *
 * A hit only pauses a payout until a manager decided. It is wide on purpose:
 * the same VSNR, the same Aktenzeichen or the same full name, also when the
 * other numbers differ. A typing error must not lead to a second payment.
 */

import { createHash } from 'crypto';
import { compact, normalizeText } from '../statement-import/match';
import { parseAmount, parseStatementDate } from '../statement-import/columns';
import { parseCsv } from '../statement-import/csv';
import {
  nameFit,
  referencesIn,
  spellings,
} from '../statement-import/gpr-match';

export interface OldProcessInput {
  firstName: string;
  lastName: string;
  vsnr: string | null;
  lawFirmRef: string | null;
  amount: number | null;
  /** YYYY-MM-DD */
  receivedOn: string | null;
  reference: string | null;
  note: string | null;
}

/** The columns of the file, in this order in the template. */
export const OLD_PROCESS_COLUMNS = [
  'first_name',
  'last_name',
  'vsnr',
  'aktenzeichen',
  'amount',
  'received_on',
  'reference',
  'note',
] as const;
export const OLD_PROCESS_TEMPLATE = `${OLD_PROCESS_COLUMNS.join(';')}\r\n`;
export const MAX_OLD_PROCESS_ROWS = 5000;

const LIMITS: Record<(typeof OLD_PROCESS_COLUMNS)[number], number> = {
  first_name: 255,
  last_name: 255,
  vsnr: 20,
  aktenzeichen: 100,
  amount: 30,
  received_on: 30,
  reference: 500,
  note: 1000,
};

/** All rows, or what has to be corrected first; nothing in between. */
export function parseOldProcessFile(
  text: string
): { rows: OldProcessInput[] } | { errors: string[] } {
  // Saved in another encoding: "Müller" would never be found again.
  if (text.includes('\uFFFD'))
    return {
      errors: [
        'Letters like ä, ö and é cannot be read. Save the file as “CSV UTF-8” and choose it again.',
      ],
    };
  const [head = [], ...body] = parseCsv(text);
  const columns = head.map((h) => h.trim().toLowerCase());
  const unknown = columns.filter(
    (c) => !(OLD_PROCESS_COLUMNS as readonly string[]).includes(c)
  );
  const missing = OLD_PROCESS_COLUMNS.filter((c) => !columns.includes(c));
  if (
    unknown.length ||
    missing.length ||
    new Set(columns).size < columns.length
  )
    return {
      errors: [
        `The first line must have exactly these columns: ${OLD_PROCESS_COLUMNS.join(', ')}.`,
      ],
    };
  const errors: string[] = [];
  const rows: OldProcessInput[] = [];
  body.forEach((cells, i) => {
    if (cells.every((c) => !c.trim())) return;
    const at = `Line ${i + 2}`;
    if (cells.length !== columns.length) {
      errors.push(
        `${at}: ${cells.length} columns instead of ${columns.length}.`
      );
      return;
    }
    const get = (c: (typeof OLD_PROCESS_COLUMNS)[number]) =>
      cells[columns.indexOf(c)].trim();
    for (const c of OLD_PROCESS_COLUMNS)
      if (get(c).length > LIMITS[c]) errors.push(`${at}: ${c} is too long.`);
    if (!get('first_name') || !get('last_name'))
      errors.push(`${at}: first name and last name are needed.`);
    const amount = get('amount') ? parseAmount(get('amount')) : null;
    if (get('amount') && !(amount != null && amount > 0 && amount < 1e9))
      errors.push(`${at}: the amount cannot be read.`);
    const receivedOn = get('received_on')
      ? parseStatementDate(get('received_on'))
      : null;
    if (get('received_on') && !receivedOn)
      errors.push(`${at}: the date cannot be read (YYYY-MM-DD or DD.MM.YYYY).`);
    rows.push({
      firstName: get('first_name'),
      lastName: get('last_name'),
      vsnr: get('vsnr') || null,
      lawFirmRef: get('aktenzeichen') || null,
      amount,
      receivedOn,
      reference: get('reference') || null,
      note: get('note') || null,
    });
  });
  if (!rows.length && !errors.length) errors.push('The file has no rows.');
  if (rows.length > MAX_OLD_PROCESS_ROWS)
    errors.push(`At most ${MAX_OLD_PROCESS_ROWS} rows in one file.`);
  return errors.length ? { errors } : { rows };
}

/** The same entry again, however it is written; the note does not count. */
export const oldProcessHash = (e: OldProcessInput): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        normalizeText(e.firstName).trim(),
        normalizeText(e.lastName).trim(),
        compact(e.vsnr ?? ''),
        normalizeText(e.lawFirmRef ?? '').trim(),
        e.amount == null ? null : Math.round(e.amount * 100),
        e.receivedOn,
        normalizeText(e.reference ?? '').trim(),
      ])
    )
    .digest('hex');

export interface Person {
  firstName: string | null;
  lastName: string | null;
  vsnr: string | null;
  lawFirmRef: string | null;
}
export type OldProcessHit = 'vsnr' | 'az' | 'name';

const vsnrOf = (p: Person) => {
  const v = compact(p.vsnr ?? '');
  return v.length >= 10 ? v : null;
};
/** As the bank writes it too, with zeroes in front. */
const azOf = (p: Person) => {
  const raw = p.lawFirmRef?.trim();
  if (!raw) return null;
  return (referencesIn(`AZ ${raw}`).az[0] ?? normalizeText(raw)).trim();
};
const fullName = (p: Person) => `${p.firstName ?? ''} ${p.lastName ?? ''}`;

/** Why the entry may be this case; null: it is not. */
export function oldProcessHit(
  entry: Person,
  claim: Person
): OldProcessHit | null {
  const vsnr = vsnrOf(entry);
  if (vsnr && vsnr === vsnrOf(claim)) return 'vsnr';
  const az = azOf(entry);
  if (az && az === azOf(claim)) return 'az';
  // Either side may have more given names than the other.
  return nameFit(fullName(entry), claim) === 'full' ||
    nameFit(fullName(claim), entry) === 'full'
    ? 'name'
    : null;
}

/** Everything two people that hit each other have in common one of. */
const keysOf = (p: Person): string[] => {
  const words = [
    ...spellings(p.lastName ?? ''),
    ...spellings(p.firstName ?? ''),
  ];
  const vsnr = vsnrOf(p);
  const az = azOf(p);
  return [
    ...(vsnr ? [`v:${vsnr}`] : []),
    ...(az ? [`a:${az}`] : []),
    ...words.flatMap((w) => [...w, w.join('')]).map((w) => `n:${w}`),
  ];
};

/** All hits between two lists, without comparing everybody with everybody. */
export function oldProcessHits<E extends Person, C extends Person>(
  entries: E[],
  claims: C[]
): { entry: E; claim: C; by: OldProcessHit }[] {
  const index = new Map<string, Set<C>>();
  for (const c of claims)
    for (const k of keysOf(c)) {
      const at = index.get(k) ?? new Set<C>();
      at.add(c);
      index.set(k, at);
    }
  return entries.flatMap((entry) => {
    const near = new Set(
      keysOf(entry).flatMap((k) => [...(index.get(k) ?? [])])
    );
    return [...near].flatMap((claim) => {
      const by = oldProcessHit(entry, claim);
      return by ? [{ entry, claim, by }] : [];
    });
  });
}

/** An entry in one line for staff. */
export const entryText = (e: {
  amount: string | number | null;
  receivedOn: string | null;
  reference: string | null;
}): string =>
  [
    e.amount == null ? 'amount unknown' : `EUR ${Number(e.amount).toFixed(2)}`,
    ...(e.receivedOn ? [`received ${e.receivedOn}`] : []),
    ...(e.reference ? [`reference ${e.reference}`] : []),
  ].join(', ');
