/**
 * Retention rules, part (b): what has to be true right before an approved
 * item is deleted (handover v1.2 ch. 03). Pure.
 */

import { RETENTION_CLASS_KEYS, type RetentionClass } from './privacy-periods';
import {
  RECHECK_REASONS,
  cadenceOf,
  evaluate,
  recheckItem,
  type Candidate,
  type Item,
  type Periods,
  type Records,
} from './retention-rules';
import type { IsoDate } from '../services/payout-flow/deadlines';

/** Typed by a manager; the server compares it. */
export const DELETE_PHRASE = 'DELETE';
/** One switch per kind; turning one on leaves the other as it is. */
export const TURN_ON_PHRASES = {
  retention: 'TURN ON DELETION',
  test_data: 'TURN ON TEST DATA DELETION',
} as const;

/** Why an approved item was not deleted, or what stayed. */
export const DELETION_REASONS: Record<string, string> = {
  ...RECHECK_REASONS,
  period_changed: 'The period changed since the approval',
  records_kept: 'Records that are still kept would go with it',
  set_aside:
    'A manager set it aside in this run, in one that was open when this run was prepared, or later',
  set_aside_before:
    'A manager set it aside before this run, and it was not confirmed separately',
  reference_kept: 'Another record that is kept still refers to it',
  other_claim: 'A record of another claim would go with it',
  shared_kept: 'What another claim still uses was kept',
  shared_gone:
    'Something another claim still used was kept at first and is deleted since',
  unconfirmed_kept:
    'Kept: a record this claim shared was set aside and not confirmed then',
  notice_missing: 'The client was not told about the deletion yet',
  notice_waiting: 'The date named to the client is not reached yet',
  notice_failed: 'The notice to the client did not arrive: a person decides',
  notice_kept: 'A person decided to keep the account',
  signed_in: 'The client signed in after the notice',
  error: 'Technical error, nothing was deleted; it can be tried again',
};

/**
 * What belongs to a claim goes before the claim, uploads before the
 * account.
 */
export const DELETE_ORDER: RetentionClass[] = [
  'prospect_email',
  'account_uploads',
  'contract_identity',
  'contract_case',
  'accounting',
  'contract_correspondence',
  'account_data',
];

/**
 * All items that may go today. A class without a confirmed period protects
 * its records, also where another class lists them.
 */
export function strictItems(
  candidates: Candidate[],
  periods: Periods,
  asOf: IsoDate
): Map<string, Item> {
  const strict = candidates.map(
    (c): Candidate =>
      periods[c.class].confirmed
        ? c
        : { ...c, exclusions: [...c.exclusions, 'period_not_confirmed'] }
  );
  const cadences = new Set(
    RETENTION_CLASS_KEYS.map((c) => cadenceOf(periods[c]))
  );
  return new Map(
    [...cadences]
      .flatMap((cadence) => evaluate(strict, periods, cadence, asOf))
      .map((i): [string, Item] => [i.key, i])
  );
}

export interface ApprovedItem {
  key: string;
  class: RetentionClass;
  records: Records[];
}

export const keysOf = (records: Records[]) =>
  records.flatMap((r) => r.ids.map((id) => `${r.table}:${id}`));

/** Empty: the item passes. */
export function deletionProblems(
  item: ApprovedItem,
  approvedPeriod: { amount: number; unit: string } | undefined,
  periods: Periods,
  candidates: Candidate[],
  asOf: IsoDate
): string[] {
  const now = periods[item.class];
  if (!now?.confirmed) return ['period_not_confirmed'];
  if (
    !approvedPeriod ||
    approvedPeriod.amount !== now.amount ||
    approvedPeriod.unit !== now.unit
  )
    return ['period_changed'];
  return recheckItem(item, strictItems(candidates, periods, asOf).get(item.key))
    .reasons;
}

/**
 * True when a row that would go is listed by the rules and is not part of
 * the approved item: it has its own period, was set aside, or is new. An
 * account or a claim nobody approved never goes with something else, and
 * neither does a record of a payment that the rules do not know yet.
 */
export function takesKeptRecords(
  rows: Map<string, Set<string>>,
  approved: Records[],
  candidates: Candidate[],
  money: ReadonlySet<string> = new Set()
): boolean {
  const own = new Set(keysOf(approved));
  const listed = new Set(candidates.flatMap((c) => keysOf(c.records)));
  for (const [table, ids] of rows)
    for (const id of ids) {
      const key = `${table}:${id}`;
      if (own.has(key)) continue;
      if (listed.has(key)) return true;
      if (table === 'shared.users' || table === 'claims.claims') return true;
      if (money.has(table)) return true;
    }
  return false;
}
