/**
 * The staff task for possible duplicates (handover v1.2 ch. 07): case
 * managers find them under Funds received and settle the clear ones, a
 * disputed one is a manager's, so each has to reach them on Home. One task per
 * case, whatever the number of credits; a credit without a clear case has
 * one of its own. Always worked out from the queue as it is now, so it can
 * run after every upload and decision, and any number of times: booking one
 * of two equal credits can make the other the question.
 */

import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, isBavCashout } from '../../drizzle/schema/claims';
import {
  statementImports,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { similarCredits } from './duplicates';

export const duplicateKey = (id: string) => `possible_duplicate:${id}`;

interface Duplicate {
  /** The case, or the credit when it has no clear case. */
  id: string;
  claimId: string | null;
  since: Date;
  credits: number;
  /** One of them is marked as disputed (./dispute.ts). */
  disputed: boolean;
}

const DISPUTED_TITLE = 'Decide on a disputed duplicate payment';

/** Possible duplicates in the queue, by case. */
export async function openDuplicates(tx: Executor = db): Promise<Duplicate[]> {
  // As in StatementImportService.listReconciliation.
  const lines = await tx
    .select({
      id: statementLines.id,
      suggested: statementLines.suggestedClaimIds,
      disputedAt: statementLines.duplicateDisputedAt,
      createdAt: statementLines.createdAt,
    })
    .from(statementLines)
    .innerJoin(
      statementImports,
      eq(statementImports.id, statementLines.importId)
    )
    .where(
      or(
        eq(statementLines.status, 'unmatched'),
        and(
          eq(statementLines.status, 'invalid'),
          isNotNull(statementImports.fileRows)
        )
      )
    )
    .orderBy(statementLines.createdAt, statementLines.lineNo);
  const similar = await similarCredits(
    lines.map((l: { id: string }) => l.id),
    tx
  );
  const disputed = lines.filter(
    (l: { id: string; disputedAt: Date | null }) =>
      !!l.disputedAt || similar.has(l.id)
  );
  const ids = [
    ...new Set(
      disputed.flatMap((l: { suggested: string[] | null }) => l.suggested ?? [])
    ),
  ] as string[];
  const claims = ids.length
    ? await tx.select().from(claimsTable).where(inArray(claimsTable.id, ids))
    : [];
  const found = new Map<string, Duplicate>();
  for (const l of disputed) {
    const cases = claims.filter((c: { id: string }) =>
      l.suggested?.includes(c.id)
    );
    // CompanyPension credits are booked as before.
    if (!l.disputedAt && cases.length && cases.every(isBavCashout)) continue;
    const claimId = cases.length === 1 ? cases[0].id : null;
    const id = claimId ?? l.id;
    const known = found.get(id);
    if (known) {
      known.credits += 1;
      known.disputed ||= !!l.disputedAt;
    } else
      found.set(id, {
        id,
        claimId,
        since: l.createdAt ?? new Date(),
        credits: 1,
        disputed: !!l.disputedAt,
      });
  }
  return [...found.values()];
}

/** Opens the missing tasks and closes those that are decided. */
export function syncDuplicateTasks(
  actorId: string | null,
  exec: Executor = db
): Promise<void> {
  return guarded(exec, 'possible duplicates', {}, async (tx) => {
    // One at a time: the later run sees what the earlier one decided.
    await (tx as typeof db).execute(
      sql`select pg_advisory_xact_lock(hashtextextended('possible-duplicate-tasks', 0))`
    );
    const now = await openDuplicates(tx);
    const tasks: { key: string | null; title: string }[] = await tx
      .select({ key: staffTasks.dedupeKey, title: staffTasks.title })
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.status, 'open'),
          eq(staffTasks.sourceType, 'possible_duplicate')
        )
      );
    const keys = tasks.flatMap((t) => t.key ?? []);
    const decided = keys.filter(
      (key) => !now.some((d) => duplicateKey(d.id) === key)
    );
    if (decided.length)
      await closeForSource(
        tx,
        { dedupeKeys: decided },
        { actorId, reason: 'Decided under Funds received' }
      );
    for (const d of now) {
      const open = tasks.find((t) => t.key === duplicateKey(d.id));
      // An open one changes only when a dispute begins or ends.
      if (open && (open.title === DISPUTED_TITLE) === d.disputed) continue;
      await openForSource(tx, {
        type: 'possible_duplicate',
        dedupeKey: duplicateKey(d.id),
        source: { type: 'possible_duplicate', id: d.id },
        claimId: d.claimId,
        title: d.disputed ? DISPUTED_TITLE : undefined,
        detail: d.disputed
          ? 'A credit may be the same payment as another one, and staff marked it as disputed. Only a manager can decide, under Funds received, with the evidence and a reason.'
          : 'A credit has the same amount or reference as another one within 14 days. Decide under Funds received whether these are two payments.',
        receivedAt: d.since,
        rule: 'possible_duplicate',
        reopenReason: 'Another possible duplicate',
      });
    }
  });
}
