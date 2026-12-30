/**
 * The summary of a bank statement that a person confirms before anything of
 * it is booked: what came in, what went out, what is skipped, and whether it
 * fits the balance. It is worked out the same way for the screen and for the
 * booking, and its hash ties the two together: another file, another answer
 * or another state of the saved layout is another summary.
 *
 * Nothing here guesses whether a person has to look. With the setting
 * `statement_import.confirm_every_file` (default on) somebody always does; a
 * manager unless the file is like those a manager confirmed. Without it only
 * refused files, new layouts and files that differ wait (./gate.ts).
 */

import { createHash } from 'crypto';
import type { StatementLayoutRow } from '../../drizzle/schema/payout-queue';
import { checkBalance, type BalanceCheck } from './balance';
import {
  extractRows,
  type ParsedStatement,
  type StatementColumnMap,
} from './columns';
import { implausible, layoutEffect, type LayoutEffect } from './effect';
import { misfits, needsManager, profileOf } from './gate';
import { sameAnswers } from './layouts';
import type { CellValue } from './xlsx';

/**
 * A balance that was not checked is a warning, and a file with a warning is
 * one for a manager. Set it to false once the real export of the escrow
 * account is known and shows no opening balance: a case manager may then
 * confirm such a file if it is like those a manager confirmed.
 */
export const UNCHECKED_BALANCE_NEEDS_MANAGER = true;

export interface FileSummary {
  /** Sent back to confirm exactly this. */
  hash: string;
  confirmBy: 'manager' | 'staff';
  /** Why it is a manager who confirms, apart from refusals. */
  why: string[];
  balance: BalanceCheck;
}

export interface FileCheck {
  parsed: ParsedStatement;
  /** Booked only by a manager with a written reason. */
  refusals: string[];
  /** Compared with the saved answer. */
  differs: string[];
  profile: string[];
  effect: LayoutEffect;
  summary: FileSummary;
}

export function checkFile(
  /** The stored file: a summary is confirmed for this one only. */
  importId: string | null,
  table: { grid: CellValue[][]; headerRowIndex: number },
  map: StatementColumnMap,
  /** The saved answer that counts for these columns. */
  saved: StatementLayoutRow | null,
  everyFile: boolean
): FileCheck {
  const { grid, headerRowIndex } = table;
  const parsed = extractRows(grid, map, headerRowIndex);
  const effect = layoutEffect(parsed, map);
  const wrong = implausible(grid, headerRowIndex, map);
  const balance = checkBalance(grid, headerRowIndex, map.amount, parsed);
  const refusals =
    wrong.length || parsed.questions.length
      ? wrong
      : [
          ...(balance.status === 'differs' ? [balance.text!] : []),
          ...needsManager(parsed),
        ];
  const profile = profileOf(grid, headerRowIndex, map, parsed);
  const known =
    saved && sameAnswers(saved.columnMap as StatementColumnMap, map)
      ? saved
      : null;
  const differs = known ? misfits(known.profile, profile) : [];
  const layout = !known
    ? ['It is the first file with these columns and answers.']
    : !known.managerConfirmed
      ? ['No manager has confirmed these columns and answers yet.']
      : differs;
  const why = !everyFile
    ? []
    : [
        ...layout,
        ...(UNCHECKED_BALANCE_NEEDS_MANAGER && balance.status === 'not_checked'
          ? ['The balance could not be checked.']
          : []),
      ];
  return {
    parsed,
    refusals,
    differs,
    profile,
    effect,
    summary: {
      hash: createHash('sha256')
        .update(
          JSON.stringify([
            importId,
            sameAnswers.key(map),
            saved?.id ?? null,
            parsed.rows,
            effect,
            refusals,
            why,
            balance,
          ])
        )
        .digest('hex'),
      confirmBy: refusals.length || why.length ? 'manager' : 'staff',
      why,
      balance,
    },
  };
}
