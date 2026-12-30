/** "Anfangssaldo 5.000,00": a row or title line with a balance of the account. */

import type { CellValue } from './xlsx';

const OPENING =
  /^(anfangs(saldo|bestand|kontostand)|er(oe|ö)ffnungssaldo|start(saldo|bestand)|saldovortrag|(alter|letzter) (konto)?(saldo|stand)|opening balance|balance brought forward)/i;
const CLOSING =
  /^((end|schluss|abschluss)(saldo|bestand|kontostand)|neuer (konto)?(saldo|stand)|closing balance|balance carried forward)/i;
/** "Kontostand am 31.12.2026": of which day is not worked out. */
const OTHER = /^(konto)?(stand|saldo) (am|per|zum|vom)( |$)/i;
const AMOUNT =
  /(?<![\d.,])[+-]?(\d[\d.']*,\d{2}|\d[\d,']*\.\d{2})(?![\d.]*\d)(?!\.)/g;

export interface BalanceLine {
  kind: 'opening' | 'closing' | 'other';
  /** In cents; null if it could not be read. */
  cents: number | null;
}

function readCents(text: string): number | null {
  const last = [...text.matchAll(AMOUNT)].at(-1);
  if (!last) return null;
  const digits = Number(last[0].replace(/\D/g, ''));
  const after = text.slice(last.index! + last[0].length);
  return last[0].startsWith('-') || /^\s*(EUR|€)?\s*(-|S|Soll)\s*$/i.test(after)
    ? -digits
    : digits;
}

export function balanceLine(cells: CellValue[]): BalanceLine | null {
  for (const [i, cell] of cells.entries()) {
    if (typeof cell !== 'string') continue;
    const text = cell.trim();
    const kind = OPENING.test(text)
      ? 'opening'
      : CLOSING.test(text)
        ? 'closing'
        : OTHER.test(text)
          ? 'other'
          : null;
    if (!kind) continue;
    for (const c of cells.slice(i)) {
      const cents =
        typeof c === 'number'
          ? Math.round(c * 100)
          : typeof c === 'string'
            ? readCents(c)
            : null;
      if (cents != null) return { kind, cents };
    }
    return { kind, cents: null };
  }
  return null;
}
