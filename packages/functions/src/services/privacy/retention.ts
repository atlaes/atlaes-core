/**
 * Retention rules, part (a): trial runs and their approval (handover v1.2
 * ch. 03 "Batch review").
 *
 * NOTHING IS DELETED OR CHANGED HERE. A trial run reads the client data in
 * a READ ONLY transaction and lists what the rules would affect. Approving
 * it records a decision; no code acts on it. Written are only the tables
 * shared.retention_*, the staff task of a run and the audit log
 * (utils/retention-rules.test.ts checks this file).
 *
 * The deletion itself is in retention-delete.ts: off by default, started by
 * a manager only, and it checks every item again right before it goes.
 */

import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { leads } from '../../drizzle/schema/leads';
import {
  retentionBatchItems,
  retentionBatches,
  retentionClosures,
  retentionHolds,
  type RetentionBatchItemRow,
  type RetentionBatchRow,
  type RetentionClosureRow,
  type RetentionHoldRow,
} from '../../drizzle/schema/privacy';
import { auditLogs, users } from '../../drizzle/schema/shared';
import {
  RETENTION_CLASSES,
  RETENTION_CLASS_KEYS,
  type RetentionClass,
} from '../../utils/privacy-periods';
import {
  CLOSURE_PROBLEMS,
  cadencesDue,
  classesOf,
  closureProblem,
  evaluate,
  periodKey,
  recheckItem,
  type Cadence,
  type ClosureKind,
  type HoldKind,
  type Item,
  type Periods,
  type SubjectType,
} from '../../utils/retention-rules';
import type { OpenMatter } from '../../utils/open-matters';
import type { TaskViewer } from '../../utils/staff-tasks';
import { taskDueDate } from '../../utils/staff-tasks';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  type Executor,
} from '../staff-tasks/store';
import { closureFacts } from './closure-proof';
import { givenUpOf, type GivenUpView } from './given-up';
import { openMatters } from './open-matters';
import { deletedByBatch } from './deletion-log';
import { PrivacyPeriodsService } from './periods';
import { loadCandidates, type Reader } from './retention-candidates';
import {
  earlierOf,
  setAsideBefore,
  waitForDeletion,
  type EarlierSetAside,
} from './retention-delete';

const PAGE = 50;
const CHUNK = 500;
const taskKey = (batchId: string) => `retention_batch:${batchId}`;
const conflict = (message: string, code: string) =>
  new StaffTaskError(message, 409, code);
const invalid = (message: string) => new StaffTaskError(message, 400);

export interface BatchView {
  id: string;
  cadence: Cadence;
  periodKey: string;
  trigger: 'automatic' | 'manual';
  status: 'prepared' | 'approved' | 'dismissed';
  asOf: IsoDate;
  preparedAt: string;
  preparedBy: TaskPerson | null;
  decidedAt: string | null;
  decidedBy: TaskPerson | null;
  decisionNote: string | null;
  recheckedAt: string | null;
  /** Items deleted for good (retention-delete.ts), and those in part. */
  deleted: number;
  deletedPartly: number;
  /**
   * The eligible items that were set aside before, all of them: what the
   * approval has to name. Only when one run is read, not in the list.
   */
  setAsideBefore?: ItemView[];
  /** All eligible items: what the approval has to name. As above. */
  eligibleIds?: string[];
  classes: {
    class: RetentionClass;
    label: string;
    amount: number;
    unit: string;
    /** Confirmed now; the approval needs it. */
    confirmed: boolean;
    /** The number was changed after this run was prepared. */
    changed: boolean;
    /** Items, and the records in them. */
    eligible: number;
    eligibleRecords: number;
    excluded: number;
    setAside: number;
    approved: number;
    /** Approved items the last check would skip. */
    skipped: number;
    /**
     * Of `eligible`: a manager set a record of it aside in a run decided
     * before this one. Like the list `setAsideBefore` above.
     */
    setAsideBefore?: number;
  }[];
}

interface SetAsideView {
  reason: string;
  at: string;
  by: TaskPerson | null;
}

export interface ItemView {
  id: string;
  class: RetentionClass;
  subject: { type: SubjectType; id: string; name: string | null };
  clockBasis: string;
  clockOn: IsoDate | null;
  keepUntil: IsoDate | null;
  records: { table: string; count: number }[];
  state: 'eligible' | 'excluded' | 'set_aside' | 'approved';
  reasons: string[];
  setAside: SetAsideView | null;
  /**
   * The last time in a run decided before this one was prepared. Only in
   * the list of a run, not in the answer to one change.
   */
  setAsideBefore?: SetAsideView | null;
  recheck: { ok: boolean; reasons: string[] } | null;
}

/** Reads everything in one state; PostgreSQL refuses any write in here. */
export function readOnly<T>(run: (tx: Reader) => Promise<T>): Promise<T> {
  return db.transaction((tx: any) => run(tx), {
    accessMode: 'read only',
    isolationLevel: 'repeatable read',
  });
}

async function evaluateNow(
  cadences: Cadence[],
  asOf: IsoDate
): Promise<{ items: Map<Cadence, Item[]>; periods: Periods }> {
  return readOnly(async (tx) => {
    const periods = await PrivacyPeriodsService.retention(tx);
    const candidates = await loadCandidates(tx);
    return {
      periods,
      items: new Map(
        cadences.map((c) => [c, evaluate(candidates, periods, c, asOf)])
      ),
    };
  });
}

const audit = (
  tx: Executor,
  actor: TaskViewer | null,
  action: string,
  resource: string,
  resourceId: string,
  details: Record<string, unknown> = {}
) =>
  tx.insert(auditLogs).values({
    userId: actor?.id ?? null,
    action,
    resource,
    resourceId,
    details,
  });

async function lockBatch(tx: Executor, id: string): Promise<RetentionBatchRow> {
  const [row] = await tx
    .select()
    .from(retentionBatches)
    .where(eq(retentionBatches.id, id))
    .for('update');
  if (!row) throw new StaffTaskError('Trial run not found', 404);
  return row;
}

const mustBePrepared = (b: RetentionBatchRow) => {
  if (b.status !== 'prepared')
    throw conflict('This trial run was already decided.', 'decided');
};

/** Exactly these, none more and none less. */
const sameIds = (seen: Set<string>, now: { id: string }[]) =>
  seen.size === now.length && now.every((i) => seen.has(i.id));

export class RetentionService {
  // ------------------------------------------------------------ trial runs

  /** Null: the automatic run of this quarter or year exists already. */
  static async prepare(
    cadence: Cadence,
    actor: TaskViewer | null,
    asOf: IsoDate = todayBerlin()
  ): Promise<string | null> {
    const { items: found, periods } = await evaluateNow([cadence], asOf);
    const items = found.get(cadence) ?? [];
    return db.transaction(async (tx: any) => {
      const [batch]: RetentionBatchRow[] = await tx
        .insert(retentionBatches)
        .values({
          cadence,
          periodKey: periodKey(cadence, asOf),
          trigger: actor ? 'manual' : 'automatic',
          asOf,
          rules: Object.fromEntries(
            classesOf(cadence, periods).map((c) => [c, periods[c]])
          ),
          preparedBy: actor?.id ?? null,
        })
        .onConflictDoNothing()
        .returning();
      if (!batch) return null;
      for (let i = 0; i < items.length; i += CHUNK)
        await tx.insert(retentionBatchItems).values(
          items.slice(i, i + CHUNK).map((item) => ({
            batchId: batch.id,
            itemKey: item.key,
            class: item.class,
            subjectType: item.subjectType,
            subjectId: item.subjectId,
            clockBasis: item.clockBasis,
            clockOn: item.clockOn,
            keepUntil: item.keepUntil,
            records: item.records,
            state: item.state,
            reasons: item.exclusions,
          }))
        );
      // Someone who prepares a run looks at it now; the daily job asks.
      if (!actor && items.length) await this.askForReview(tx, batch);
      await audit(
        tx,
        actor,
        'retention_trial_run_prepared',
        'retention_batch',
        batch.id,
        { cadence, asOf, items: items.length }
      );
      return batch.id;
    });
  }

  private static async askForReview(
    tx: Executor,
    batch: RetentionBatchRow
  ): Promise<void> {
    const { owners, closures } = await OpsSettingsService.forStaffTasks(tx);
    await insertTask(tx, {
      claimId: null,
      type: 'retention_review',
      title: `Check the retention trial run ${batch.periodKey}`,
      detail: 'Nothing is deleted. The run lists what the rules would affect.',
      ownerId: await eligibleOwner(
        tx,
        'retention_review',
        owners.retention_review
      ),
      dueDate: taskDueDate('retention_review', batch.asOf, closures),
      source: { type: 'retention_batch', id: batch.id },
      dedupeKey: taskKey(batch.id),
      createdBy: null,
      rule: 'retention_trial_run',
    });
  }

  /**
   * Daily job: the run of the quarter, in January also the one of the year,
   * each once. Off until a manager turns it on in Settings.
   */
  static async runDaily(
    today: IsoDate = todayBerlin()
  ): Promise<{ on: boolean; prepared: number }> {
    if (!(await OpsSettingsService.retentionTrialRuns()).automatic)
      return { on: false, prepared: 0 };
    let prepared = 0;
    for (const cadence of cadencesDue(today)) {
      const [done] = await db
        .select({ id: retentionBatches.id })
        .from(retentionBatches)
        .where(
          and(
            eq(retentionBatches.trigger, 'automatic'),
            eq(retentionBatches.cadence, cadence),
            eq(retentionBatches.periodKey, periodKey(cadence, today))
          )
        )
        .limit(1);
      if (!done && (await this.prepare(cadence, null, today))) prepared += 1;
    }
    return { on: true, prepared };
  }

  static async list(): Promise<BatchView[]> {
    const rows: RetentionBatchRow[] = await db
      .select()
      .from(retentionBatches)
      .orderBy(desc(retentionBatches.preparedAt), asc(retentionBatches.id))
      .limit(100);
    return this.batchViews(rows);
  }

  static async batch(id: string): Promise<BatchView> {
    const rows: RetentionBatchRow[] = await db
      .select()
      .from(retentionBatches)
      .where(eq(retentionBatches.id, id));
    if (!rows.length) throw new StaffTaskError('Trial run not found', 404);
    const [view] = await this.batchViews(rows);
    const again = await this.askedAgain(db, rows[0]);
    const eligible: { id: string }[] = await db
      .select({ id: retentionBatchItems.id })
      .from(retentionBatchItems)
      .where(
        and(
          eq(retentionBatchItems.batchId, id),
          eq(retentionBatchItems.state, 'eligible')
        )
      );
    const items: RetentionBatchItemRow[] = [];
    for (let i = 0; i < again.length; i += CHUNK)
      items.push(
        ...(await db
          .select()
          .from(retentionBatchItems)
          .where(
            inArray(
              retentionBatchItems.id,
              again.slice(i, i + CHUNK).map((a) => a.id)
            )
          ))
      );
    items.sort((a, b) => a.itemKey.localeCompare(b.itemKey));
    return {
      ...view,
      eligibleIds: eligible.map((e) => e.id),
      setAsideBefore: await this.itemViews(
        items,
        new Map(again.map((i) => [i.id, i.earlier]))
      ),
      classes: view.classes.map((c) => ({
        ...c,
        setAsideBefore: again.filter((i) => i.class === c.class).length,
      })),
    };
  }

  /** Items still eligible with a record that was set aside before. */
  private static async askedAgain(
    exec: Pick<Executor, 'select'>,
    batch: RetentionBatchRow
  ): Promise<{ id: string; class: string; earlier: EarlierSetAside }[]> {
    const before = await setAsideBefore(exec, batch);
    if (!before.size) return [];
    const rows: Pick<RetentionBatchItemRow, 'id' | 'class' | 'records'>[] =
      await exec
        .select({
          id: retentionBatchItems.id,
          class: retentionBatchItems.class,
          records: retentionBatchItems.records,
        })
        .from(retentionBatchItems)
        .where(
          and(
            eq(retentionBatchItems.batchId, batch.id),
            eq(retentionBatchItems.state, 'eligible')
          )
        );
    return rows.flatMap((r) => {
      const earlier = earlierOf(r.records, before);
      return earlier ? [{ id: r.id, class: r.class, earlier }] : [];
    });
  }

  private static async batchViews(
    rows: RetentionBatchRow[]
  ): Promise<BatchView[]> {
    if (!rows.length) return [];
    const periods = await PrivacyPeriodsService.retention();
    const counts = await db
      .select({
        batchId: retentionBatchItems.batchId,
        class: retentionBatchItems.class,
        state: retentionBatchItems.state,
        items: sql<number>`count(*)::int`,
        records: sql<number>`coalesce(sum((select sum(jsonb_array_length(r->'ids')) from jsonb_array_elements(${retentionBatchItems.records}) r)), 0)::int`,
        skipped: sql<number>`(count(*) filter (where ${retentionBatchItems.recheck}->>'ok' = 'false'))::int`,
      })
      .from(retentionBatchItems)
      .where(
        inArray(
          retentionBatchItems.batchId,
          rows.map((r) => r.id)
        )
      )
      .groupBy(
        retentionBatchItems.batchId,
        retentionBatchItems.class,
        retentionBatchItems.state
      );
    const who = await people(rows.flatMap((r) => [r.preparedBy, r.decidedBy]));
    const deleted = await deletedByBatch(rows.map((r) => r.id));
    const person = (id: string | null) => (id && who.get(id)) || null;
    return rows.map((r) => ({
      id: r.id,
      cadence: r.cadence as Cadence,
      periodKey: r.periodKey,
      trigger: r.trigger as BatchView['trigger'],
      status: r.status as BatchView['status'],
      asOf: r.asOf,
      preparedAt: r.preparedAt.toISOString(),
      preparedBy: person(r.preparedBy),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decidedBy: person(r.decidedBy),
      decisionNote: r.decisionNote,
      recheckedAt: r.recheckedAt?.toISOString() ?? null,
      deleted: deleted.get(r.id)?.deleted ?? 0,
      deletedPartly: deleted.get(r.id)?.partly ?? 0,
      classes: RETENTION_CLASS_KEYS.filter((c) => r.rules[c]).map((c) => {
        const of = (state: string) =>
          counts.find(
            (n: (typeof counts)[number]) =>
              n.batchId === r.id && n.class === c && n.state === state
          );
        return {
          class: c,
          label: RETENTION_CLASSES[c].label,
          amount: r.rules[c].amount,
          unit: r.rules[c].unit,
          confirmed: periods[c].confirmed,
          changed: periods[c].amount !== r.rules[c].amount,
          eligible: of('eligible')?.items ?? 0,
          eligibleRecords: of('eligible')?.records ?? 0,
          excluded: of('excluded')?.items ?? 0,
          setAside: of('set_aside')?.items ?? 0,
          approved: of('approved')?.items ?? 0,
          skipped: of('approved')?.skipped ?? 0,
        };
      }),
    }));
  }

  static async items(
    batchId: string,
    filter: { class?: string; state?: string; page?: number }
  ): Promise<{
    items: ItemView[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, filter.page ?? 1);
    const [batch]: RetentionBatchRow[] = await db
      .select()
      .from(retentionBatches)
      .where(eq(retentionBatches.id, batchId));
    const again =
      batch && filter.state === 'set_aside_before'
        ? (await this.askedAgain(db, batch)).map((i) => i.id)
        : null;
    const where = and(
      eq(retentionBatchItems.batchId, batchId),
      filter.class ? eq(retentionBatchItems.class, filter.class) : undefined,
      again
        ? again.length
          ? inArray(retentionBatchItems.id, again)
          : sql`false`
        : filter.state
          ? eq(retentionBatchItems.state, filter.state)
          : undefined
    );
    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(retentionBatchItems)
      .where(where);
    const rows: RetentionBatchItemRow[] = await db
      .select()
      .from(retentionBatchItems)
      .where(where)
      .orderBy(
        asc(retentionBatchItems.keepUntil),
        asc(retentionBatchItems.itemKey)
      )
      .limit(PAGE)
      .offset((page - 1) * PAGE);
    const before = batch
      ? await setAsideBefore(
          db,
          batch,
          rows.flatMap((r) => r.records)
        )
      : new Map<string, EarlierSetAside>();
    return {
      items: await this.itemViews(
        rows,
        new Map(rows.map((r) => [r.id, earlierOf(r.records, before)]))
      ),
      total,
      page,
      limit: PAGE,
    };
  }

  private static async itemViews(
    rows: RetentionBatchItemRow[],
    earlier?: Map<string, EarlierSetAside | null>
  ): Promise<ItemView[]> {
    const names = await subjectNames(
      rows.map((r) => ({
        type: r.subjectType as SubjectType,
        id: r.subjectId,
      }))
    );
    const who = await people(
      rows.flatMap((r) => [r.setAsideBy, earlier?.get(r.id)?.by ?? null])
    );
    const view = (s: {
      reason: string | null;
      at: Date | null;
      by: string | null;
    }): SetAsideView | null =>
      s.at && {
        reason: s.reason ?? '',
        at: s.at.toISOString(),
        by: (s.by && who.get(s.by)) || null,
      };
    return rows.map((r) => ({
      id: r.id,
      class: r.class as RetentionClass,
      subject: {
        type: r.subjectType as SubjectType,
        id: r.subjectId,
        name: names.get(r.subjectId) ?? null,
      },
      clockBasis: r.clockBasis,
      clockOn: r.clockOn,
      keepUntil: r.keepUntil,
      records: r.records.map((x) => ({ table: x.table, count: x.ids.length })),
      state: r.state as ItemView['state'],
      reasons: r.reasons,
      // On an approved item these columns hold the earlier time, see approve.
      setAside:
        r.state === 'set_aside'
          ? view({
              reason: r.setAsideReason,
              at: r.setAsideAt,
              by: r.setAsideBy,
            })
          : null,
      ...(earlier && {
        setAsideBefore: earlier.get(r.id) ? view(earlier.get(r.id)!) : null,
      }),
      recheck: r.recheck,
    }));
  }

  /** `reason` null: put the item back. */
  static async setAside(
    itemId: string,
    reason: string | null,
    actor: TaskViewer
  ): Promise<ItemView> {
    const text = reason?.trim() || null;
    if (reason !== null && !text)
      throw invalid('Say why this item is set aside');
    await db.transaction(async (tx: any) => {
      await waitForDeletion(tx);
      const [found] = await tx
        .select({ batchId: retentionBatchItems.batchId })
        .from(retentionBatchItems)
        .where(eq(retentionBatchItems.id, itemId));
      if (!found) throw new StaffTaskError('Item not found', 404);
      mustBePrepared(await lockBatch(tx, found.batchId));
      const changed = await tx
        .update(retentionBatchItems)
        .set(
          text
            ? {
                state: 'set_aside',
                setAsideReason: text,
                setAsideBy: actor.id,
                setAsideAt: new Date(),
              }
            : {
                state: 'eligible',
                setAsideReason: null,
                setAsideBy: null,
                setAsideAt: null,
              }
        )
        .where(
          and(
            eq(retentionBatchItems.id, itemId),
            eq(retentionBatchItems.state, text ? 'eligible' : 'set_aside')
          )
        )
        .returning({ id: retentionBatchItems.id });
      if (!changed.length)
        throw conflict(
          'This item changed in the meantime. Reload the page.',
          'item_changed'
        );
      await audit(
        tx,
        actor,
        text ? 'retention_item_set_aside' : 'retention_item_put_back',
        'retention_batch',
        found.batchId,
        { itemId, reason: text }
      );
    });
    const rows = await db
      .select()
      .from(retentionBatchItems)
      .where(eq(retentionBatchItems.id, itemId));
    return (await this.itemViews(rows))[0];
  }

  /**
   * Records that a manager approved the items still eligible in this run.
   * `expected`: the ids of all eligible items
   * the manager saw. Nothing is deleted.
   *
   * Items with a record that was set aside before need their own
   * confirmation: `setAsideBefore` are the ids of exactly those the manager
   * saw and confirmed. Without it they stay as they are, out of the
   * deletion, and the rest of the run is approved.
   */
  static async approve(
    id: string,
    input: {
      expected: string[];
      setAsideBefore?: string[] | null;
      note?: string | null;
    },
    actor: TaskViewer
  ): Promise<BatchView> {
    await db.transaction(async (tx: any) => {
      const batch = await lockBatch(tx, id);
      mustBePrepared(batch);
      const eligible: { id: string; class: RetentionClass }[] = await tx
        .select({
          id: retentionBatchItems.id,
          class: retentionBatchItems.class,
        })
        .from(retentionBatchItems)
        .where(
          and(
            eq(retentionBatchItems.batchId, id),
            eq(retentionBatchItems.state, 'eligible')
          )
        );
      if (!eligible.length)
        throw conflict('There is nothing to approve in this run.', 'empty');
      if (!sameIds(new Set(input.expected), eligible))
        throw conflict(
          'The list of items in this run changed. Load it again.',
          'items_changed'
        );
      const again = await this.askedAgain(tx, batch);
      const confirmed = new Set(input.setAsideBefore ?? []);
      if (confirmed.size && !sameIds(confirmed, again))
        throw conflict(
          'The list of items that were set aside before changed. Load it again.',
          'items_changed'
        );
      const leftOut = new Set(
        again.flatMap((i) => (confirmed.has(i.id) ? [] : [i.id]))
      );
      const going = eligible.filter((e) => !leftOut.has(e.id));
      if (!going.length)
        throw conflict(
          'Every item of this run was set aside before. Confirm them separately, or do not use this run.',
          'set_aside_before'
        );
      const periods = await PrivacyPeriodsService.retention(tx);
      const classes = [...new Set(going.map((e) => e.class))];
      const label = (cs: RetentionClass[]) =>
        cs.map((c) => `“${RETENTION_CLASSES[c].label}”`).join(', ');
      const changed = classes.filter(
        (c) => periods[c].amount !== batch.rules[c]?.amount
      );
      if (changed.length)
        throw conflict(
          `The period changed since this run was prepared: ${label(changed)}. Prepare a new trial run.`,
          'period_changed'
        );
      const open = classes.filter((c) => !periods[c].confirmed);
      if (open.length)
        throw conflict(
          `Not confirmed yet: ${label(open)}. Confirm the period first, or set these items aside.`,
          'period_not_confirmed'
        );
      const ids = going.map((e) => e.id);
      for (let i = 0; i < ids.length; i += CHUNK)
        await tx
          .update(retentionBatchItems)
          .set({ state: 'approved' })
          .where(inArray(retentionBatchItems.id, ids.slice(i, i + CHUNK)));
      // The earlier reason on an approved item is the separate confirmation;
      // the deletion looks for it.
      if (confirmed.size)
        for (const { id: itemId, earlier } of again)
          await tx
            .update(retentionBatchItems)
            .set({
              setAsideReason: earlier.reason,
              setAsideBy: earlier.by,
              setAsideAt: earlier.at,
            })
            .where(eq(retentionBatchItems.id, itemId));
      await this.decide(tx, batch, 'approved', input.note, actor, {
        items: going.length,
        setAsideBefore: { confirmed: [...confirmed], leftOut: [...leftOut] },
      });
    });
    return this.batch(id);
  }

  static async dismiss(
    id: string,
    reason: string,
    actor: TaskViewer
  ): Promise<BatchView> {
    if (!reason.trim()) throw invalid('Say why this run is not used');
    await db.transaction(async (tx: any) => {
      const batch = await lockBatch(tx, id);
      mustBePrepared(batch);
      await this.decide(tx, batch, 'dismissed', reason, actor, {});
    });
    return this.batch(id);
  }

  private static async decide(
    tx: Executor,
    batch: RetentionBatchRow,
    status: 'approved' | 'dismissed',
    note: string | null | undefined,
    actor: TaskViewer,
    details: Record<string, unknown>
  ): Promise<void> {
    await tx
      .update(retentionBatches)
      .set({
        status,
        decidedBy: actor.id,
        // The clock that `prepared_at` has: the deletion compares the two.
        decidedAt: sql`clock_timestamp()`,
        decisionNote: note?.trim() || null,
      })
      .where(eq(retentionBatches.id, batch.id));
    await closeForSource(
      tx,
      { dedupeKeys: [taskKey(batch.id)] },
      { actorId: actor.id, reason: `Trial run ${status}` }
    );
    await audit(
      tx,
      actor,
      `retention_trial_run_${status}`,
      'retention_batch',
      batch.id,
      details
    );
  }

  /**
   * Checks the approved items of a run again, today. Items that became
   * protected or are no longer due would be skipped; items due since then
   * are not added. Only the result is saved. The deletion does its own,
   * stricter check per item (retention-delete.ts).
   */
  static async recheck(
    id: string,
    actor: TaskViewer | null,
    asOf: IsoDate = todayBerlin()
  ): Promise<BatchView> {
    const before = await db
      .select()
      .from(retentionBatches)
      .where(eq(retentionBatches.id, id));
    if (!before.length) throw new StaffTaskError('Trial run not found', 404);
    if (before[0].status !== 'approved')
      throw conflict('Only an approved run can be checked again.', 'state');
    // A changed period can move a class to the other rhythm.
    const { items, periods } = await evaluateNow(['quarterly', 'annual'], asOf);
    const now = new Map(
      [...items.values()].flat().map((i): [string, Item] => [i.key, i])
    );
    await db.transaction(async (tx: any) => {
      await lockBatch(tx, id);
      const rows: RetentionBatchItemRow[] = await tx
        .select()
        .from(retentionBatchItems)
        .where(
          and(
            eq(retentionBatchItems.batchId, id),
            eq(retentionBatchItems.state, 'approved')
          )
        );
      let skipped = 0;
      for (const row of rows) {
        const recheck = periods[row.class as RetentionClass].confirmed
          ? recheckItem(
              { key: row.itemKey, records: row.records },
              now.get(row.itemKey)
            )
          : { ok: false, reasons: ['period_not_confirmed'] };
        if (!recheck.ok) skipped += 1;
        await tx
          .update(retentionBatchItems)
          .set({ recheck })
          .where(eq(retentionBatchItems.id, row.id));
      }
      await tx
        .update(retentionBatches)
        .set({ recheckedAt: new Date() })
        .where(eq(retentionBatches.id, id));
      await audit(
        tx,
        actor,
        'retention_trial_run_rechecked',
        'retention_batch',
        id,
        { approved: rows.length, skipped }
      );
    });
    return this.batch(id);
  }

  // ----------------------------------------------------- closures and holds

  /**
   * Only for a claim that ended, and only what the claim itself shows. A
   * further entry replaces the date; earlier ones stay in the list.
   */
  static async recordClosure(
    claimId: string,
    input: { kind: ClosureKind; closedOn: IsoDate; evidence: string },
    actor: TaskViewer
  ): Promise<ClaimRetentionView> {
    if (!isIsoDate(input.closedOn)) throw invalid('Date: use YYYY-MM-DD');
    if (input.closedOn > todayBerlin())
      throw invalid('The end of the contract cannot be in the future');
    const evidence = input.evidence.trim();
    if (!evidence) throw invalid('Say what shows that the contract ended');
    await db.transaction(async (tx: any) => {
      await mustBeGprClaim(tx, claimId);
      const facts = (await closureFacts(tx, [claimId])).get(claimId)!;
      const problem = closureProblem(input, facts);
      if (problem) throw conflict(CLOSURE_PROBLEMS[problem], problem);
      const [row] = await tx
        .insert(retentionClosures)
        .values({
          claimId,
          kind: input.kind,
          closedOn: input.closedOn,
          evidence,
          recordedBy: actor.id,
        })
        .returning();
      await audit(tx, actor, 'retention_closure_recorded', 'claim', claimId, {
        closureId: row.id,
        kind: input.kind,
        closedOn: input.closedOn,
      });
    });
    return this.ofClaim(claimId);
  }

  /**
   * Takes back an entry made by mistake; it stays in the list. No earlier
   * entry counts again: without a new one no end is recorded.
   */
  static async withdrawClosure(
    closureId: string,
    reason: string,
    actor: TaskViewer
  ): Promise<ClaimRetentionView> {
    const text = reason.trim();
    if (!text) throw invalid('Say why this entry is withdrawn');
    const claimId: string = await db.transaction(async (tx: any) => {
      const [row] = await tx
        .update(retentionClosures)
        .set({
          withdrawnAt: new Date(),
          withdrawnBy: actor.id,
          withdrawReason: text,
        })
        .where(
          and(
            eq(retentionClosures.id, closureId),
            isNull(retentionClosures.withdrawnAt)
          )
        )
        .returning();
      if (!row)
        throw new StaffTaskError('Entry not found or already withdrawn', 404);
      await audit(
        tx,
        actor,
        'retention_closure_withdrawn',
        'claim',
        row.claimId,
        { closureId, kind: row.kind, closedOn: row.closedOn, reason: text }
      );
      return row.claimId;
    });
    return this.ofClaim(claimId);
  }

  static async placeHold(
    input: {
      subject: { type: SubjectType; id: string };
      class?: RetentionClass | null;
      kind: HoldKind;
      reason: string;
    },
    actor: TaskViewer
  ): Promise<HoldView> {
    const reason = input.reason.trim();
    if (!reason) throw invalid('Say why these records are kept');
    const { type, id } = input.subject;
    const row: RetentionHoldRow = await db.transaction(async (tx: any) => {
      const table =
        type === 'claim' ? claimsTable : type === 'user' ? users : leads;
      const [found] = await tx
        .select({ id: table.id })
        .from(table)
        .where(eq(table.id, id));
      if (!found) throw new StaffTaskError('Record not found', 404);
      const [saved] = await tx
        .insert(retentionHolds)
        .values({
          claimId: type === 'claim' ? id : null,
          userId: type === 'user' ? id : null,
          leadId: type === 'lead' ? id : null,
          class: input.class ?? null,
          kind: input.kind,
          reason,
          placedBy: actor.id,
        })
        .returning();
      await audit(tx, actor, 'retention_hold_placed', type, id, {
        holdId: saved.id,
        kind: input.kind,
        class: input.class ?? null,
      });
      return saved;
    });
    return (await holdViews([row]))[0];
  }

  static async releaseHold(
    holdId: string,
    reason: string,
    actor: TaskViewer
  ): Promise<HoldView> {
    const text = reason.trim();
    if (!text) throw invalid('Say why the hold ends');
    const row: RetentionHoldRow = await db.transaction(async (tx: any) => {
      const [saved] = await tx
        .update(retentionHolds)
        .set({
          releasedAt: new Date(),
          releasedBy: actor.id,
          releaseReason: text,
        })
        .where(
          and(eq(retentionHolds.id, holdId), isNull(retentionHolds.releasedAt))
        )
        .returning();
      if (!saved)
        throw new StaffTaskError('Hold not found or already ended', 404);
      await audit(
        tx,
        actor,
        'retention_hold_released',
        'retention_hold',
        holdId
      );
      return saved;
    });
    return (await holdViews([row]))[0];
  }

  static async holds(): Promise<HoldView[]> {
    return holdViews(
      await db
        .select()
        .from(retentionHolds)
        .where(isNull(retentionHolds.releasedAt))
        .orderBy(desc(retentionHolds.placedAt), asc(retentionHolds.id))
        .limit(200)
    );
  }

  static async ofClaim(claimId: string): Promise<ClaimRetentionView> {
    const closures: RetentionClosureRow[] = await db
      .select()
      .from(retentionClosures)
      .where(eq(retentionClosures.claimId, claimId))
      .orderBy(desc(retentionClosures.createdAt), asc(retentionClosures.id));
    const holds: RetentionHoldRow[] = await db
      .select()
      .from(retentionHolds)
      .where(eq(retentionHolds.claimId, claimId))
      .orderBy(desc(retentionHolds.placedAt), asc(retentionHolds.id));
    const who = await people(
      closures.flatMap((c) => [c.recordedBy, c.withdrawnBy])
    );
    const facts = (await closureFacts(db, [claimId])).get(claimId);
    const newest = closures[0];
    const problem =
      facts && newest && !newest.withdrawnAt
        ? closureProblem(newest, facts)
        : null;
    return {
      problem: problem && CLOSURE_PROBLEMS[problem],
      open: (await openMatters(db, claimId)).get(claimId) ?? [],
      givenUp: await givenUpOf(claimId),
      closures: closures.map((c) => ({
        id: c.id,
        kind: c.kind as ClosureKind,
        closedOn: c.closedOn,
        evidence: c.evidence,
        by: (c.recordedBy && who.get(c.recordedBy)) || null,
        at: c.createdAt.toISOString(),
        withdrawn: c.withdrawnAt
          ? {
              at: c.withdrawnAt.toISOString(),
              by: (c.withdrawnBy && who.get(c.withdrawnBy)) || null,
              reason: c.withdrawReason ?? '',
            }
          : null,
      })),
      holds: await holdViews(holds),
    };
  }
}

export interface HoldView {
  id: string;
  subject: { type: SubjectType; id: string; name: string | null };
  class: RetentionClass | null;
  kind: HoldKind;
  reason: string;
  placedAt: string;
  placedBy: TaskPerson | null;
  released: { at: string; by: TaskPerson | null; reason: string } | null;
}

export interface ClaimRetentionView {
  /** Why the newest entry does not count; null: it does, or there is none. */
  problem: string | null;
  /** What is still open and protects the claim (utils/open-matters.ts). */
  open: OpenMatter[];
  /** Second applications recorded as given up; newest first. */
  givenUp: GivenUpView[];
  /** Newest first; only the first one can count, unless it is withdrawn. */
  closures: {
    id: string;
    kind: ClosureKind;
    closedOn: IsoDate;
    evidence: string;
    by: TaskPerson | null;
    at: string;
    withdrawn: { at: string; by: TaskPerson | null; reason: string } | null;
  }[];
  holds: HoldView[];
}

async function mustBeGprClaim(tx: Executor, claimId: string): Promise<void> {
  const [claim] = await tx
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!claim) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw new StaffTaskError('This is for GPR claims only', 400, 'not_gpr');
}

/** Read from the records while they exist; never saved with a run. */
async function subjectNames(
  subjects: { type: SubjectType; id: string }[]
): Promise<Map<string, string>> {
  const ids = (type: SubjectType) => [
    ...new Set(subjects.filter((s) => s.type === type).map((s) => s.id)),
  ];
  const names = new Map<string, string>();
  if (ids('claim').length)
    for (const r of await db
      .select({
        id: claimsTable.id,
        first: claimsTable.firstName,
        last: claimsTable.lastName,
      })
      .from(claimsTable)
      .where(inArray(claimsTable.id, ids('claim'))))
      names.set(
        r.id,
        [r.first, r.last].filter(Boolean).join(' ') || r.id.slice(0, 8)
      );
  if (ids('user').length)
    for (const r of await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, ids('user'))))
      names.set(r.id, r.email);
  if (ids('lead').length)
    for (const r of await db
      .select({ id: leads.id, email: leads.email })
      .from(leads)
      .where(inArray(leads.id, ids('lead'))))
      names.set(r.id, r.email);
  return names;
}

async function holdViews(rows: RetentionHoldRow[]): Promise<HoldView[]> {
  const subject = (r: RetentionHoldRow): { type: SubjectType; id: string } =>
    r.claimId
      ? { type: 'claim', id: r.claimId }
      : r.userId
        ? { type: 'user', id: r.userId }
        : { type: 'lead', id: r.leadId! };
  const names = await subjectNames(rows.map(subject));
  const who = await people(rows.flatMap((r) => [r.placedBy, r.releasedBy]));
  const person = (id: string | null) => (id && who.get(id)) || null;
  return rows.map((r) => {
    const s = subject(r);
    return {
      id: r.id,
      subject: { ...s, name: names.get(s.id) ?? null },
      class: r.class as RetentionClass | null,
      kind: r.kind as HoldKind,
      reason: r.reason,
      placedAt: r.placedAt.toISOString(),
      placedBy: person(r.placedBy),
      released: r.releasedAt
        ? {
            at: r.releasedAt.toISOString(),
            by: person(r.releasedBy),
            reason: r.releaseReason ?? '',
          }
        : null,
    };
  });
}
