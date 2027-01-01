/**
 * Retention rules, part (b): deletes the approved items of a trial run,
 * rows and files together, and writes a log without personal data
 * (handover v1.2 ch. 03).
 *
 * Only a manager starts it; no job does. Every item has a transaction of
 * its own, in which everything is read again right before the deletion:
 * the switch, the approval, the period, the holds, open requests
 * and payments, and what would go with it. What does not pass is skipped
 * with a reason. An item is deleted once at most.
 */

import { and, asc, count, desc, eq, gte, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  retentionBatchItems,
  retentionBatches,
  type RetentionBatchItemRow,
  type RetentionBatchRow,
} from '../../drizzle/schema/privacy';
import {
  retentionDeletions,
  retentionFiles,
  type DeletionKind,
  type DeletionResult,
  type NoticeProof,
  type RetentionDeletionRow,
} from '../../drizzle/schema/retention-deletion';
import { auditLogs } from '../../drizzle/schema/shared';
import { logger } from '../../utils/logger';
import type { RetentionClass } from '../../utils/privacy-periods';
import {
  DELETE_ORDER,
  DELETE_PHRASE,
  deletionProblems,
  keysOf,
  strictItems,
  takesKeptRecords,
} from '../../utils/retention-delete-rules';
import type { Item, Records } from '../../utils/retention-rules';
import type { TaskViewer } from '../../utils/staff-tasks';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import { deletionIsOff, deletionOn } from './deletion-settings';
import {
  UNUSED,
  countsOf,
  erase,
  moneyTables,
  planErase,
  readCatalog,
  usersOf,
  type RowSet,
  type Tx,
} from './erase';
import {
  isPartly,
  keptRecords,
  saysKept,
  unconfirmedKept,
} from './deletion-log';
import { errorName, eraseWaitingFiles, filesWaiting } from './erase-files';
import { noticeProblem, noticeProof } from './notice-gate';
import { openMatters } from './open-matters';
import { PrivacyPeriodsService } from './periods';
import { loadCandidates } from './retention-candidates';

/** Each item reads all rules again; more would take too long for one call. */
export const ITEMS_PER_REQUEST = 10;

const idsIn = (records: Records[], table: string) =>
  records.find((r) => r.table === table)?.ids ?? [];
const uuids = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `
  );

/**
 * First step of setting an item aside: a deletion that is running ends
 * first, and the next one starts after this is saved and sees it.
 */
export async function waitForDeletion(tx: Tx): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('shared.retention_deletions'))`
  );
}

/** One deletion at a time, and nobody adds a hold or a request meanwhile. */
export async function lockRules(tx: Tx): Promise<void> {
  await tx.execute(sql`set local lock_timeout = '15s'`);
  await waitForDeletion(tx);
  await tx.execute(
    sql`lock table shared.retention_holds, shared.privacy_requests, shared.retention_closures, shared.retention_given_up, shared.privacy_periods in share mode`
  );
}

/** New rows that refer to these have to wait: a hold, a claim, an upload. */
async function lockSubject(tx: Tx, item: RetentionBatchItemRow): Promise<void> {
  const claims = [
    ...(item.subjectType === 'claim' ? [item.subjectId] : []),
    ...idsIn(item.records, 'claims.claims'),
  ];
  const users = [
    ...(item.subjectType === 'user' ? [item.subjectId] : []),
    ...idsIn(item.records, 'shared.users'),
  ];
  const leads = [
    ...(item.subjectType === 'lead' ? [item.subjectId] : []),
    ...idsIn(item.records, 'gpr.leads'),
  ];
  if (claims.length)
    for (const c of (await tx.execute(
      sql`select user_id::text as u from claims.claims where id in (${uuids(claims)}) for update`
    )) as { u: string }[])
      users.push(c.u);
  if (users.length) {
    await tx.execute(
      sql`select 1 from shared.users where id in (${uuids(users)}) order by id for update`
    );
    await tx.execute(
      sql`select 1 from shared.account_sign_ins where user_id in (${uuids(users)}) for update`
    );
  }
  if (leads.length)
    await tx.execute(
      sql`select 1 from gpr.leads where id in (${uuids(leads)}) order by id for update`
    );
}

/** Calculations somebody saved under the e-mail address that goes. */
async function savedCalculations(tx: Tx, records: Records[]) {
  const users = idsIn(records, 'shared.users');
  const leads = idsIn(records, 'gpr.leads');
  if (!users.length && !leads.length) return [];
  const none = sql`null::uuid`;
  const found = (await tx.execute(sql`
    select id::text as id from gpr.pending_sessions where lower(email) in (
      select lower(email) from shared.users where id in (${users.length ? uuids(users) : none})
      union select lower(email) from gpr.leads where id in (${leads.length ? uuids(leads) : none}))`)) as {
    id: string;
  }[];
  return found.map((f) => f.id);
}

/** The claims an item is about: the one, or all of the account. */
async function claimsOf(tx: Tx, item: RetentionBatchItemRow) {
  if (item.subjectType === 'claim') return [item.subjectId];
  if (item.subjectType !== 'user') return [];
  const rows = (await tx.execute(
    sql`select id::text as id from claims.claims where user_id = ${item.subjectId}::uuid`
  )) as { id: string }[];
  return rows.map((r) => r.id);
}

/**
 * What a manager set aside, as `table:id`: in this run, in a later run, and
 * in any run that was still open when this one was prepared, whatever was
 * decided about it since and in which order. It is never deleted: only a run
 * prepared after that decision asks about the record anew. Read after
 * lockRules: a manager who sets something aside takes the same lock
 * (waitForDeletion).
 */
async function setAsideSince(
  tx: Tx,
  batch: RetentionBatchRow
): Promise<Set<string>> {
  const rows: { records: Records[] }[] = await tx
    .select({ records: retentionBatchItems.records })
    .from(retentionBatchItems)
    .innerJoin(
      retentionBatches,
      eq(retentionBatches.id, retentionBatchItems.batchId)
    )
    .where(
      and(
        eq(retentionBatchItems.state, 'set_aside'),
        or(
          eq(retentionBatches.id, batch.id),
          eq(retentionBatches.status, 'prepared'),
          gte(retentionBatches.preparedAt, batch.preparedAt),
          gte(retentionBatches.decidedAt, batch.preparedAt)
        )
      )
    );
  return new Set(rows.flatMap((r) => keysOf(r.records)));
}

/** An item that lists one of these records. */
const sharesRecord = (records: Records[]) =>
  sql`exists (select 1
    from jsonb_array_elements(${retentionBatchItems.records}) r,
      jsonb_array_elements_text(r->'ids') i
    where (r->>'table') || ':' || i in (select
      jsonb_array_elements_text(${JSON.stringify(keysOf(records))}::text::jsonb)))`;

export interface EarlierSetAside {
  reason: string;
  at: Date;
  by: string | null;
  /** When the last run in which it was set aside was decided. */
  decidedAt: Date;
}

/**
 * What a manager set aside in a run that was decided before this one was
 * prepared, as `table:id`, with the last time. Together with setAsideSince
 * this covers every run. Such a record goes only when a manager confirmed
 * it separately (RetentionService.approve). `only`: nothing but what these
 * records share with it.
 */
export async function setAsideBefore(
  exec: Pick<Tx, 'select'>,
  batch: RetentionBatchRow,
  only?: Records[]
): Promise<Map<string, EarlierSetAside>> {
  const rows: {
    records: Records[];
    reason: string | null;
    at: Date | null;
    by: string | null;
    decidedAt: Date;
  }[] = await exec
    .select({
      records: retentionBatchItems.records,
      reason: retentionBatchItems.setAsideReason,
      at: retentionBatchItems.setAsideAt,
      by: retentionBatchItems.setAsideBy,
      decidedAt: retentionBatches.decidedAt,
    })
    .from(retentionBatchItems)
    .innerJoin(
      retentionBatches,
      eq(retentionBatches.id, retentionBatchItems.batchId)
    )
    .where(
      and(
        eq(retentionBatchItems.state, 'set_aside'),
        ne(retentionBatches.id, batch.id),
        ne(retentionBatches.status, 'prepared'),
        lt(retentionBatches.decidedAt, batch.preparedAt),
        only && sharesRecord(only)
      )
    );
  const found = new Map<string, EarlierSetAside>();
  for (const r of rows) {
    const at = r.at ?? r.decidedAt;
    for (const key of keysOf(r.records)) {
      const known = found.get(key);
      const decidedAt =
        known && known.decidedAt > r.decidedAt ? known.decidedAt : r.decidedAt;
      found.set(
        key,
        known && known.at >= at
          ? { ...known, decidedAt }
          : { reason: r.reason ?? '', at, by: r.by, decidedAt }
      );
    }
  }
  return found;
}

/** The last time a manager set a record of this item aside, if any. */
export const earlierOf = (
  records: Records[],
  before: Map<string, EarlierSetAside>
): EarlierSetAside | null =>
  keysOf(records)
    .flatMap((key) => before.get(key) ?? [])
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null;

/**
 * What an earlier item left behind only because this claim still used it,
 * or what an approved item of any run lists while this claim is the last
 * one that uses it. It goes with the approved item only when the rules list it under exactly
 * this item now (same class, same claim): what belongs to another class
 * waits for the approval of that one. What was set aside before needs the
 * separate confirmation: the item that left it behind had it, in a run
 * prepared after that decision. `stays`: what is due but has no approval or
 * confirmation, or was set aside since.
 */
async function leftBehind(
  tx: Tx,
  item: RetentionBatchItemRow,
  now: Item | undefined,
  setAside: Set<string>,
  before: Map<string, EarlierSetAside>
): Promise<{ records: Records[]; stays: RowSet }> {
  const stays: RowSet = new Map();
  const none = { records: [], stays };
  if (item.subjectType !== 'claim' || now?.state !== 'eligible') return none;
  const own = new Set(keysOf(item.records));
  const due = now.records
    .filter((r) => UNUSED.includes(r.table))
    .map((r) => ({
      table: r.table,
      ids: r.ids.filter((id) => !own.has(`${r.table}:${id}`)),
    }))
    .filter((r) => r.ids.length);
  if (!due.length) return none;
  const left: {
    records: Records[];
    confirmedAt: Date | null;
    preparedAt: Date;
  }[] = await tx
    .select({
      records: retentionBatchItems.records,
      confirmedAt: retentionBatchItems.setAsideAt,
      preparedAt: retentionBatches.preparedAt,
    })
    .from(retentionBatchItems)
    .innerJoin(
      retentionBatches,
      eq(retentionBatches.id, retentionBatchItems.batchId)
    )
    .leftJoin(
      retentionDeletions,
      eq(retentionDeletions.itemId, retentionBatchItems.id)
    )
    .where(
      and(
        eq(retentionBatches.status, 'approved'),
        eq(retentionBatchItems.state, 'approved'),
        sharesRecord(due),
        or(
          and(
            eq(retentionDeletions.result, 'deleted'),
            sql`${retentionDeletions.reasons} ? 'shared_kept'`
          ),
          eq(retentionBatchItems.class, item.class)
        )
      )
    );
  const records = due
    .map((r) => ({
      table: r.table,
      ids: r.ids.filter((id) => {
        const by = left.filter((d) => idsIn(d.records, r.table).includes(id));
        const key = `${r.table}:${id}`;
        const earlier = before.get(key);
        const may =
          !setAside.has(key) &&
          by.some(
            (d) =>
              !earlier || (d.confirmedAt && earlier.decidedAt < d.preparedAt)
          );
        if (!may) stays.set(r.table, (stays.get(r.table) ?? new Set()).add(id));
        return may;
      }),
    }))
    .filter((r) => r.ids.length);
  return { records, stays };
}

type Outcome =
  | { state: 'off' | 'not_approved' | 'already' }
  | { state: DeletionResult; logId: string; kept?: boolean };

async function writeLog(
  tx: Tx,
  item: RetentionBatchItemRow,
  actor: TaskViewer,
  entry: {
    result: DeletionResult;
    reasons?: string[];
    counts?: Record<string, number>;
    files?: number;
    notice?: NoticeProof | null;
  }
): Promise<string> {
  const now = new Date();
  const set = {
    result: entry.result,
    reasons: entry.reasons ?? [],
    counts: entry.counts ?? {},
    files: entry.files ?? 0,
    notice: entry.notice ?? null,
    actorId: actor.id,
    attemptedAt: now,
    deletedAt: entry.result === 'deleted' ? now : null,
  };
  const [row] = await tx
    .insert(retentionDeletions)
    .values({
      kind: 'retention',
      batchId: item.batchId,
      itemId: item.id,
      class: item.class,
      ...set,
    })
    .onConflictDoUpdate({
      target: retentionDeletions.itemId,
      set: { ...set, attempts: sql`${retentionDeletions.attempts} + 1` },
      // What is deleted stays deleted in the log.
      setWhere: sql`${retentionDeletions.result} <> 'deleted'`,
    })
    .returning({ id: retentionDeletions.id });
  return row?.id;
}

export async function deleteItem(
  itemId: string,
  actor: TaskViewer,
  asOf: IsoDate = todayBerlin()
): Promise<Outcome> {
  let item: RetentionBatchItemRow | undefined;
  try {
    return await db.transaction(async (tx: Tx): Promise<Outcome> => {
      if (!(await deletionOn(tx, 'retention'))) return { state: 'off' };
      await lockRules(tx);
      [item] = await tx
        .select()
        .from(retentionBatchItems)
        .where(eq(retentionBatchItems.id, itemId))
        .for('update');
      if (!item) return { state: 'not_approved' };
      const [batch]: RetentionBatchRow[] = await tx
        .select()
        .from(retentionBatches)
        .where(eq(retentionBatches.id, item.batchId))
        .for('share');
      if (batch?.status !== 'approved' || item.state !== 'approved')
        return { state: 'not_approved' };
      const [done] = await tx
        .select({ id: retentionDeletions.id })
        .from(retentionDeletions)
        .where(
          and(
            eq(retentionDeletions.itemId, itemId),
            eq(retentionDeletions.result, 'deleted')
          )
        );
      if (done) return { state: 'already' };

      await lockSubject(tx, item);
      const cls = item.class as RetentionClass;
      const candidates = await loadCandidates(tx);
      const periods = await PrivacyPeriodsService.retention(tx);
      const reasons = deletionProblems(
        { key: item.itemKey, class: cls, records: item.records },
        batch.rules[cls],
        periods,
        candidates,
        asOf
      );
      if (!reasons.length && cls === 'account_data') {
        const problem = await noticeProblem(tx, item, asOf);
        if (problem) reasons.push(problem);
      }
      const skip = async (why: string[]): Promise<Outcome> => ({
        state: 'skipped',
        logId: await writeLog(tx, item!, actor, {
          result: 'skipped',
          reasons: why,
        }),
      });
      if (reasons.length) return skip([...new Set(reasons)]);

      const claims = await claimsOf(tx, item);
      const setAside = await setAsideSince(tx, batch);
      const before = await setAsideBefore(tx, batch);
      // The approval keeps the earlier reason on an item that was confirmed
      // separately; that covers the records listed in it, nothing else.
      const confirmed = new Set(item.setAsideAt ? keysOf(item.records) : []);
      const left = await leftBehind(
        tx,
        item,
        strictItems(candidates, periods, asOf).get(item.itemKey),
        setAside,
        before
      );
      for (const key of keysOf(left.records)) confirmed.add(key);
      const records = [...item.records, ...left.records];
      const plan = await planErase(
        tx,
        [
          ...records,
          {
            table: 'gpr.pending_sessions',
            ids: await savedCalculations(tx, item.records),
          },
        ],
        { lock: true, claims }
      );
      if (
        takesKeptRecords(
          plan.rows,
          records,
          candidates,
          moneyTables(plan.catalog)
        )
      )
        return skip(['records_kept']);
      if (
        [...plan.rows].some(([table, ids]) =>
          [...ids].some((id) => setAside.has(`${table}:${id}`))
        )
      )
        return skip(['set_aside']);
      if (
        [...plan.rows].some(([table, ids]) =>
          [...ids].some((id) => {
            const key = `${table}:${id}`;
            return before.has(key) && !confirmed.has(key);
          })
        )
      )
        return skip(['set_aside_before']);
      if (plan.refusals.some((r) => r.startsWith('other_claim:')))
        return skip(['other_claim']);
      if (plan.refusals.length) {
        logger.error('Retention item not deleted', {
          itemId,
          refusals: plan.refusals,
        });
        return skip(['reference_kept']);
      }
      // Everything is locked now: did something open while it was read?
      const matters = await openMatters(tx);
      const opened = [item.subjectId, ...claims].flatMap(
        (id) => matters.get(id) ?? []
      );
      if (opened.length) return skip([...new Set(opened)]);
      // Read before it goes with the account.
      const notice =
        cls === 'account_data' ? await noticeProof(tx, item.id) : null;
      const files = await erase(tx, plan);
      // Noted with the item that lists the record: deletion-log.ts says what
      // became of it later.
      const own = new Set(keysOf(item.records));
      // This claim was the last one to use it, and no other entry says so.
      const users = left.stays.size
        ? await usersOf(tx, plan.catalog, left.stays, [])
        : new Map<string, Set<string>>();
      const kept = [
        ...(plan.shared.some((key) => own.has(key)) ? ['shared_kept'] : []),
        ...[...left.stays]
          .flatMap(([table, ids]) => [...ids].map((id) => `${table}:${id}`))
          .filter((key) => !users.has(key))
          .map(unconfirmedKept),
      ];
      const logId = await writeLog(tx, item, actor, {
        result: 'deleted',
        reasons: kept,
        counts: countsOf(plan),
        files: files.length,
        notice,
      });
      if (files.length)
        await tx
          .insert(retentionFiles)
          .values(files.map((objectKey) => ({ deletionId: logId, objectKey })));
      return { state: 'deleted', logId, kept: kept.length > 0 };
    });
  } catch (error) {
    // The transaction was undone: nothing of the item is gone.
    logger.error('Retention item failed', { itemId, error: errorName(error) });
    if (!item) throw error;
    return {
      state: 'failed',
      logId: await writeLog(db, item, actor, {
        result: 'failed',
        reasons: ['error'],
      }),
    };
  }
}

export interface DeletionView {
  /** Approved items, and what became of them. */
  approved: number;
  /** In full. */
  deleted: number;
  /** Something of it was kept, see `kept`. */
  partly: number;
  skipped: number;
  failed: number;
  open: number;
  filesWaiting: number;
  log: {
    itemId: string | null;
    class: string | null;
    result: DeletionResult | 'partly';
    reasons: string[];
    /**
     * Records of the item that are still there, and the claims that use
     * them. None uses them: they were not confirmed for deletion.
     */
    kept: { records: number; claims: string[] } | null;
    counts: Record<string, number>;
    files: number;
    /** Accounts: when and how the client was told. */
    notice: NoticeProof | null;
    attempts: number;
    at: string;
    by: TaskPerson | null;
  }[];
}

const rowsIn = (kept: Map<string, string[]>): RowSet => {
  const rows: RowSet = new Map();
  for (const key of [...kept.values()].flat()) {
    const [table, id] = key.split(':');
    rows.set(table, (rows.get(table) ?? new Set<string>()).add(id));
  }
  return rows;
};

export class RetentionDeleteService {
  static async view(batchId: string): Promise<DeletionView> {
    const [batch] = await db
      .select({ id: retentionBatches.id })
      .from(retentionBatches)
      .where(eq(retentionBatches.id, batchId));
    if (!batch) throw new StaffTaskError('Trial run not found', 404);
    const [{ approved }] = await db
      .select({ approved: count() })
      .from(retentionBatchItems)
      .where(
        and(
          eq(retentionBatchItems.batchId, batchId),
          eq(retentionBatchItems.state, 'approved')
        )
      );
    const rows: RetentionDeletionRow[] = await db
      .select()
      .from(retentionDeletions)
      .where(eq(retentionDeletions.batchId, batchId))
      .orderBy(
        desc(retentionDeletions.attemptedAt),
        asc(retentionDeletions.id)
      );
    const who = await people(rows.map((r) => r.actorId));
    const n = (result: DeletionResult) =>
      rows.filter((r) => r.result === result).length;
    const kept = await keptRecords(rows);
    const partly = rows.filter((r) => isPartly(r, kept)).length;
    const users = kept.size
      ? await usersOf(db, await readCatalog(db), rowsIn(kept), [])
      : new Map<string, Set<string>>();
    return {
      approved,
      deleted: n('deleted') - partly,
      partly,
      skipped: n('skipped'),
      failed: n('failed'),
      open: approved - rows.length,
      filesWaiting: await filesWaiting(
        'retention',
        rows.map((r) => r.id)
      ),
      log: rows.slice(0, 200).map((r) => ({
        itemId: r.itemId,
        class: r.class,
        result: isPartly(r, kept) ? 'partly' : r.result,
        // What was kept is said by `kept` while it is there.
        reasons: [
          ...r.reasons.filter((reason) => !saysKept(reason)),
          ...(!kept.has(r.id) && r.reasons.some(saysKept)
            ? ['shared_gone']
            : []),
        ],
        kept: kept.has(r.id)
          ? {
              records: kept.get(r.id)!.length,
              claims: [
                ...new Set(
                  kept.get(r.id)!.flatMap((key) => [...(users.get(key) ?? [])])
                ),
              ].sort(),
            }
          : null,
        counts: r.counts,
        files: r.files,
        notice: r.notice,
        attempts: r.attempts,
        at: r.attemptedAt.toISOString(),
        by: (r.actorId && who.get(r.actorId)) || null,
      })),
    };
  }

  /**
   * The next items of an approved run. `since`: start of this pass, from
   * the first answer; every item is tried once per pass.
   */
  static async run(
    batchId: string,
    input: { confirm: string; since?: string | null },
    actor: TaskViewer,
    asOf: IsoDate = todayBerlin()
  ): Promise<{ since: string; left: number; deletion: DeletionView }> {
    if (input.confirm.trim() !== DELETE_PHRASE)
      throw new StaffTaskError(`Type ${DELETE_PHRASE} to confirm`, 400);
    const on = await db.transaction((tx: Tx) => deletionOn(tx, 'retention'));
    if (!on) throw deletionIsOff('retention');
    const [batch] = await db
      .select()
      .from(retentionBatches)
      .where(eq(retentionBatches.id, batchId));
    if (!batch) throw new StaffTaskError('Trial run not found', 404);
    if (batch.status !== 'approved')
      throw new StaffTaskError(
        'Only an approved run can be deleted.',
        409,
        'state'
      );
    const since = input.since ? new Date(input.since) : new Date();
    const next = sql`${retentionBatchItems.batchId} = ${batchId}
      and ${retentionBatchItems.state} = 'approved'
      and not exists (select 1 from shared.retention_deletions d
        where d.item_id = ${retentionBatchItems.id}
          and (d.result = 'deleted' or d.attempted_at >= ${since.toISOString()}::timestamptz))`;
    const items: { id: string }[] = await db
      .select({ id: retentionBatchItems.id })
      .from(retentionBatchItems)
      .where(next)
      .orderBy(
        sql`array_position(array[${sql.join(
          DELETE_ORDER.map((c) => sql`${c}`),
          sql`, `
        )}]::text[], ${retentionBatchItems.class}::text)`,
        // The one with the claim itself after the claim's other letters.
        sql`${retentionBatchItems.records}::text like '%"claims.claims"%'`,
        asc(retentionBatchItems.itemKey)
      )
      .limit(ITEMS_PER_REQUEST);
    const gone: string[] = [];
    // `kept`: of the deleted ones, those that left something behind then.
    const tally = { deleted: 0, skipped: 0, failed: 0, kept: 0 };
    let off = false;
    for (const { id } of items) {
      const outcome = await deleteItem(id, actor, asOf);
      if (outcome.state === 'off') {
        off = true;
        break;
      }
      if ('logId' in outcome) {
        tally[outcome.state] += 1;
        if (outcome.kept) tally.kept += 1;
        if (outcome.state === 'deleted') gone.push(outcome.logId);
      }
    }
    const files = await eraseWaitingFiles('retention', gone);
    if (tally.deleted || tally.skipped || tally.failed)
      await db.insert(auditLogs).values({
        userId: actor.id,
        action: 'retention_items_deleted',
        resource: 'retention_batch',
        resourceId: batchId,
        details: { ...tally, files: files.deleted, filesFailed: files.failed },
      });
    if (off || files.off) throw deletionIsOff('retention');
    const [{ left }] = await db
      .select({ left: count() })
      .from(retentionBatchItems)
      .where(next);
    return {
      since: since.toISOString(),
      left,
      deletion: await this.view(batchId),
    };
  }

  /** Tries the files again that could not be deleted, of one kind. */
  static async retryFiles(
    kind: DeletionKind,
    confirm: string,
    actor: TaskViewer
  ): Promise<{ deleted: number; failed: number; filesWaiting: number }> {
    if (confirm.trim() !== DELETE_PHRASE)
      throw new StaffTaskError(`Type ${DELETE_PHRASE} to confirm`, 400);
    const { off, ...files } = await eraseWaitingFiles(kind);
    if (off) throw deletionIsOff(kind);
    if (files.deleted || files.failed)
      await db.insert(auditLogs).values({
        userId: actor.id,
        action: 'retention_files_retried',
        resource: 'retention_files',
        details: { kind, ...files },
      });
    return { ...files, filesWaiting: await filesWaiting(kind) };
  }
}
