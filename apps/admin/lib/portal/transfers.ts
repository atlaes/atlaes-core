/**
 * Rules of "Überweisungen" and "Überweisung erfassen" (launch handover
 * ch. 11). No React and no '@/' imports: tested in packages/functions
 * (services/portal-transfers.test.ts). The server checks all of it again.
 */

import { count, euro, fmtDate, todayBerlin } from './format';

export const TRANSFER_SAVED = 'Überweisung erfasst.';
export const TRANSFER_REPEATED = 'Diese Überweisung wurde bereits erfasst.';
export const DEBIT_SAVED = 'Belastung gespeichert.';
export const NOTHING_TODAY = 'Heute stehen keine Überweisungen an.';
export const NOTHING_LATER = 'Keine weiteren Überweisungen geplant';

export const savedText = (r: { repeated: boolean }): string =>
  r.repeated ? TRANSFER_REPEATED : TRANSFER_SAVED;

/** "1.234,56" and "1,234.56" both work. */
export function parseEuro(v: string): number | null {
  const t = v.replace(/[€\s]/g, '');
  if (!t) return null;
  const comma = t.lastIndexOf(',');
  const dot = t.lastIndexOf('.');
  const normal =
    comma > dot
      ? t.replace(/\./g, '').replace(',', '.')
      : // "50.000" is fifty thousand in Germany, not fifty.
        comma < 0 && /^\d{1,3}(\.\d{3})+$/.test(t)
        ? t.replace(/\./g, '')
        : t.replace(/,/g, '');
  const n = Number(normal);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** What a copy button gives: one line, also where the page wraps it. */
export const oneLine = (v: string): string => v.replace(/\s+/g, ' ').trim();

export const isIban = (account: string): boolean =>
  /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/i.test(account.replace(/\s+/g, ''));

export const accountLabel = (account: string): string =>
  isIban(account) ? 'IBAN' : 'Kontonummer';

/** Head of the account column of one block. */
export function accountHeading(lines: { account: string }[]): string {
  const labels = lines.map((l) => accountLabel(l.account));
  return labels.every((l) => l === labels[0])
    ? (labels[0] ?? 'IBAN')
    : 'IBAN / Kontonummer';
}

/** Last four characters; the row shows the full account. */
export function maskedAccount(account: string): string {
  const raw = account.replace(/\s+/g, '');
  return raw.length >= 4 ? `•••• ${raw.slice(-4)}` : account;
}

/** "Musterbank · SEPA" */
export const bankLine = (l: {
  bank: string | null;
  transferMethod: string;
}): string => [l.bank, l.transferMethod].filter(Boolean).join(' · ');

/** The transfer the firm makes is always in euros. */
export const methodText = (l: { transferMethod: string }): string =>
  `${l.transferMethod} · EUR`;

/** "2 Mandate · 4 Überweisungen · 11.392,52 €" */
export function groupText(g: {
  mandates: number;
  transfers: number;
  totalEur: number;
}): string {
  return [
    count(g.mandates, 'Mandat', 'Mandate'),
    count(g.transfers, 'Überweisung', 'Überweisungen'),
    euro(g.totalEur),
  ].join(' · ');
}

/** Why the execution date cannot be saved, or null. */
export function dateProblem(
  day: string,
  today: string,
  signedAt: string | null
): string | null {
  if (!day) return 'Bitte geben Sie ein gültiges Ausführungsdatum ein.';
  if (day > today)
    return 'Das Ausführungsdatum darf nicht in der Zukunft liegen.';
  const signedOn = signedAt ? todayBerlin(new Date(signedAt)) : null;
  return signedOn && day < signedOn ? beforeSignature(signedOn) : null;
}

/**
 * The signature limits the day of a transfer. One to ATLAES may be older
 * than an instruction the client signed again.
 */
export const signatureFor = (
  line: { kind: 'atlaes' | 'client' },
  release: { signedAt: string | null; instructionVersion: number }
): string | null =>
  line.kind === 'client' || release.instructionVersion === 1
    ? release.signedAt
    : null;

export const ACCOUNT_NEW =
  'Das Konto wurde geändert. Bitte verwenden Sie das neue Konto.';
export const ACCOUNT_NEW_CHECK =
  'Das Konto wurde geändert, seit diese Überweisung eingeplant wurde. Falls Sie bereits an das bisherige Konto überwiesen haben, speichern Sie nicht und wenden Sie sich an ATLAES.';
export const ACCOUNT_NEW_CONFIRM = 'Ich habe an das neue Konto überwiesen.';

export const beforeSignature = (signedOn: string): string =>
  `Das Ausführungsdatum darf nicht vor dem ${fmtDate(signedOn)} liegen.`;

/** The amount as the server wrote it: "1234.50". */
export const limitTooSmall = (day: string, left: string): string =>
  `Das Tageslimit für den ${fmtDate(day)} reicht nicht aus. Es verbleiben ${euro(Number(left))}.`;

/** What the browser can show in the page; anything else is only saved. */
export function previewKind(fileName: string): 'pdf' | 'image' | null {
  if (/\.pdf$/i.test(fileName)) return 'pdf';
  return /\.(png|jpe?g|webp|gif)$/i.test(fileName) ? 'image' : null;
}

/**
 * The transfer whose values were copied last. A failed copy and a copy
 * from the same transfer change nothing; the mark goes with the transfer,
 * not with its place in the list.
 */
export const markAfterCopy = (
  marked: string | null,
  copiedFrom: string,
  ok: boolean
): string | null => (ok ? copiedFrom : marked);
