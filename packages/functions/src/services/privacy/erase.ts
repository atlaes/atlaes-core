/**
 * Removes records together with everything that belongs to them. The tables
 * and references are read from the PostgreSQL catalog, so that a table added
 * later is covered too; a reference nobody classified stops the deletion.
 *
 * Works inside the caller's transaction and decides nothing about periods,
 * holds or approvals: only services/privacy/retention-delete.ts and
 * services/privacy/test-data.ts call it, after their own checks. Both read
 * the global switch first.
 */

import { sql, type SQL } from 'drizzle-orm';

/** A Drizzle transaction. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Tx = any;
/** table → ids */
export type RowSet = Map<string, Set<string>>;

export interface Reference {
  parent: string;
  child: string;
  column: string;
  onDelete: 'cascade' | 'set null' | 'none';
  required: boolean;
}

/**
 * References that may be empty. `with_parent`: the row is about the parent
 * and goes with it. `keep`: it stays and loses the reference. `refuse`: the
 * parent cannot go while the row is there.
 */
type Rule = 'with_parent' | 'keep' | 'refuse';
const RULES: Record<string, Rule> = {
  // Claims
  'claims.law_firm_letters.claim_id': 'with_parent',
  // The case a letter was handed in for, see `refusing` below.
  'claims.law_firm_letters.known_claim_id': 'refuse',
  'claims.statement_lines.claim_id': 'refuse',
  'claims.small_refund_settlements.claim_id': 'keep',
  'claims.optional_emails.claim_id': 'keep',
  'shared.privacy_requests.claim_id': 'keep',
  'shared.service_events.claim_id': 'with_parent',
  'shared.service_events.origin_claim_id': 'keep',
  // Accounts
  'claims.client_form_deliveries.user_id': 'keep',
  'claims.contact_takeovers.user_id': 'keep',
  'gpr.leads.user_id': 'keep',
  'shared.audit_logs.user_id': 'with_parent',
  'shared.partner_introductions.user_id': 'keep',
  'shared.privacy_requests.user_id': 'keep',
  'shared.service_events.user_id': 'with_parent',
  // Applications, calculations, enquiries
  'claims.claims.application_id': 'keep',
  'gpr.calculation_logs.application_id': 'with_parent',
  'gpr.calculation_logs.session_id': 'with_parent',
  'shared.privacy_requests.lead_id': 'keep',
  'vbl.calculation_logs.application_id': 'with_parent',
};
/** Here an unclassified reference would leave data about a person behind. */
const ABOUT_A_PERSON = new Set([
  'claims.claims',
  'gpr.applications',
  'gpr.leads',
  'gpr.pending_sessions',
  'vbl.applications',
]);

/** Never deleted here, whatever refers to what. */
const NEVER = new Set([
  'shared.law_firms',
  'shared.law_firm_members',
  'shared.staff_roles',
  'claims.statement_imports',
  'claims.paper_original_guides',
]);

/** Null: a reference that has to be classified first. */
export function ruleFor(r: Reference): Rule | null {
  if (r.onDelete === 'cascade' || r.required) return 'with_parent';
  const rule = RULES[`${r.child}.${r.column}`];
  if (rule) return rule;
  // Other references to an account name who did something.
  if (r.parent === 'shared.users')
    return /(^|_)(user|client|customer)_id$/.test(r.column) ? null : 'keep';
  return ABOUT_A_PERSON.has(r.parent) ? null : 'keep';
}

interface Catalog {
  references: Reference[];
  /** Column of the primary key; null when it has several. */
  key: Map<string, string | null>;
  /** Columns with the storage key of a file. */
  files: Map<string, string[]>;
}

const rowsOf = <T>(result: unknown) => result as T[];

export async function readCatalog(tx: Tx): Promise<Catalog> {
  const references = rowsOf<{
    parent: string;
    child: string;
    column: string;
    type: string;
    required: boolean;
  }>(
    await tx.execute(sql`
      select pn.nspname || '.' || p.relname as parent,
             cn.nspname || '.' || c.relname as child,
             a.attname as "column", k.confdeltype::text as type,
             a.attnotnull as required
      from pg_constraint k
      join pg_class p on p.oid = k.confrelid
      join pg_namespace pn on pn.oid = p.relnamespace
      join pg_class c on c.oid = k.conrelid
      join pg_namespace cn on cn.oid = c.relnamespace
      join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
      where k.contype = 'f' and pn.nspname in ('shared', 'gpr', 'claims', 'vbl')
      order by 1, 2, 3`)
  );
  const keys = rowsOf<{ t: string; columns: string[] }>(
    await tx.execute(sql`
      select n.nspname || '.' || c.relname as t,
             array_agg(a.attname::text) as columns
      from pg_constraint k
      join pg_class c on c.oid = k.conrelid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum = any(k.conkey)
      where k.contype = 'p' and n.nspname in ('shared', 'gpr', 'claims', 'vbl')
      group by 1`)
  );
  const files = rowsOf<{ t: string; columns: string[] }>(
    await tx.execute(sql`
      select table_schema || '.' || table_name as t,
             array_agg(column_name::text order by column_name) as columns
      from information_schema.columns
      where table_schema in ('shared', 'gpr', 'claims', 'vbl')
        and column_name like '%s3\_key'
      group by 1`)
  );
  return {
    references: references.map((r) => ({
      parent: r.parent,
      child: r.child,
      column: r.column,
      required: r.required,
      onDelete:
        r.type === 'c' ? 'cascade' : r.type === 'n' ? 'set null' : 'none',
    })),
    key: new Map(
      keys.map((k) => [k.t, k.columns.length === 1 ? k.columns[0] : null])
    ),
    files: new Map(files.map((f) => [f.t, f.columns])),
  };
}

const name = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`Unexpected name ${s}`);
  return `"${s}"`;
};
const table = (t: string) => sql.raw(t.split('.').map(name).join('.'));
const column = (c: string) => sql.raw(name(c));
const list = (values: string[]): SQL =>
  sql`(${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `
  )})`;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CHUNK = 500;
const chunks = (values: Iterable<string>): string[][] => {
  const all = [...values];
  return Array.from({ length: Math.ceil(all.length / CHUNK) }, (_, i) =>
    all.slice(i * CHUNK, (i + 1) * CHUNK)
  );
};

export interface ErasePlan {
  rows: RowSet;
  /** Rows of tables without an id; they go with their parent. */
  extra: Record<string, number>;
  /** Files of these rows, whether or not another row uses them. */
  fileKeys: Set<string>;
  /** Why it cannot be done; `table.column` names, no personal data. */
  refusals: string[];
  catalog: Catalog;
}

export const has = (rows: RowSet, t: string, id: string) =>
  !!rows.get(t)?.has(id);
export const countsOf = (plan: ErasePlan): Record<string, number> =>
  Object.fromEntries(
    [
      ...[...plan.rows].map(([t, ids]) => [t, ids.size] as [string, number]),
      ...Object.entries(plan.extra),
    ]
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => a.localeCompare(b))
  );

/**
 * Everything that goes with these records. `lock`: nobody can change them
 * or add to them until the transaction ends.
 */
export async function planErase(
  tx: Tx,
  roots: { table: string; ids: string[] }[],
  opts: {
    lock: boolean;
    /** Also files, signatures and applications that nothing else uses. */
    unusedParents?: boolean;
  }
): Promise<ErasePlan> {
  const catalog = await readCatalog(tx);
  const rows: RowSet = new Map();
  const extra: Record<string, number> = {};
  const fileKeys = new Set<string>();
  const refusals = new Set<string>();
  const lock = sql.raw(opts.lock ? ' for update' : '');
  let queue: { table: string; id: string }[] = [];

  /** Reads the rows that exist, notes their files and queues them. */
  const include = async (
    t: string,
    where: (ids: string[]) => SQL,
    ids: string[]
  ) => {
    const pk = catalog.key.get(t);
    const files = catalog.files.get(t) ?? [];
    for (const part of chunks(ids)) {
      if (!pk) {
        const found = rowsOf<{ n: number }>(
          await tx.execute(
            sql`select 1 as n from ${table(t)} where ${where(part)}${lock}`
          )
        );
        extra[t] = (extra[t] ?? 0) + found.length;
        continue;
      }
      const cols = [
        sql`${column(pk)}::text as "__id"`,
        ...files.map((f) => column(f)),
      ];
      const found = rowsOf<Record<string, string | null>>(
        await tx.execute(
          sql`select ${sql.join(cols, sql`, `)} from ${table(t)} where ${where(part)}${lock}`
        )
      );
      const known = rows.get(t) ?? new Set<string>();
      if (found.length) rows.set(t, known);
      for (const r of found) {
        const id = r.__id!;
        if (known.has(id)) continue;
        known.add(id);
        queue.push({ table: t, id });
        for (const f of files) if (r[f]) fileKeys.add(r[f]!);
      }
      if (found.length && NEVER.has(t)) refusals.add(`never:${t}`);
    }
  };
  const byId = (t: string) => {
    const pk = catalog.key.get(t);
    if (!pk) throw new Error(`No single key: ${t}`);
    return (ids: string[]) => sql`${column(pk)} in ${list(ids)}`;
  };
  const checks: { r: Reference; ids: string[]; rule: Rule | null }[] = [];

  const spread = async () => {
    while (queue.length) {
      const now = new Map<string, string[]>();
      for (const q of queue)
        now.set(q.table, [...(now.get(q.table) ?? []), q.id]);
      queue = [];
      for (const [t, ids] of now) {
        for (const r of catalog.references.filter((x) => x.parent === t)) {
          const rule = ruleFor(r);
          if (rule === 'with_parent')
            await include(
              r.child,
              (part) => sql`${column(r.column)} in ${list(part)}`,
              ids
            );
          else if (rule !== 'keep') checks.push({ r, ids, rule });
        }
        // Named by id without a reference: staff tasks and the history.
        const uuids = ids.filter((id) => UUID.test(id));
        if (t === 'shared.audit_logs' || !uuids.length) continue;
        await include(
          'shared.staff_tasks',
          (part) => sql`source_id in ${list(part)}`,
          uuids
        );
        await include(
          'shared.audit_logs',
          (part) => sql`resource_id in ${list(part)}`,
          uuids
        );
      }
    }
  };

  for (const root of roots)
    await include(root.table, byId(root.table), [...new Set(root.ids)]);
  await spread();
  if (opts.unusedParents)
    for (;;) {
      const found = await unusedParents(tx, catalog, rows);
      if (!found.length) break;
      for (const f of found) await include(f.table, byId(f.table), f.ids);
      await spread();
    }

  for (const { r, ids, rule } of checks) {
    const mine = rows.get(r.child);
    for (const part of chunks(ids)) {
      const pk = catalog.key.get(r.child);
      const found = rowsOf<{ id: string }>(
        await tx.execute(
          sql`select ${pk ? sql`${column(pk)}::text` : sql`''`} as id from ${table(r.child)}
              where ${column(r.column)} in ${list(part)} ${
                // Filed with another case: only the reference goes.
                r.child === 'claims.law_firm_letters'
                  ? sql`and claim_id is null`
                  : sql``
              }`
        )
      );
      if (found.some((f) => !mine?.has(f.id)))
        refusals.add(
          `${rule ? 'kept' : 'unclassified'}:${r.child}.${r.column}`
        );
    }
  }
  return { rows, extra, fileKeys, refusals: [...refusals].sort(), catalog };
}

const UNUSED = ['shared.documents', 'shared.signatures', 'gpr.applications'];

/** Files the rows of the plan point at and no other row does. */
async function unusedParents(tx: Tx, catalog: Catalog, rows: RowSet) {
  const out: { table: string; ids: string[] }[] = [];
  for (const parent of UNUSED) {
    const refs = catalog.references.filter((r) => r.parent === parent);
    const found = new Set<string>();
    for (const r of refs) {
      const pk = catalog.key.get(r.child);
      if (!pk) continue;
      for (const part of chunks(rows.get(r.child) ?? []))
        for (const x of rowsOf<{ id: string }>(
          await tx.execute(
            sql`select distinct ${column(r.column)}::text as id from ${table(r.child)}
                where ${column(pk)} in ${list(part)} and ${column(r.column)} is not null`
          )
        ))
          if (!has(rows, parent, x.id)) found.add(x.id);
    }
    if (!found.size) continue;
    for (const r of refs) {
      const pk = catalog.key.get(r.child);
      for (const part of chunks(found))
        for (const x of rowsOf<{ id: string; row: string }>(
          await tx.execute(
            sql`select ${column(r.column)}::text as id, ${pk ? sql`${column(pk)}::text` : sql`''`} as row
                from ${table(r.child)} where ${column(r.column)} in ${list(part)}`
          )
        ))
          if (!has(rows, r.child, x.row)) found.delete(x.id);
      if (!found.size) break;
    }
    if (found.size) out.push({ table: parent, ids: [...found] });
  }
  return out;
}

/** Children before parents. */
function order(plan: ErasePlan): string[] {
  const left = new Set(
    [...plan.rows].filter(([, ids]) => ids.size).map(([t]) => t)
  );
  const refs = plan.catalog.references.filter(
    (r) => r.onDelete !== 'set null' && r.child !== r.parent
  );
  const out: string[] = [];
  while (left.size) {
    const next = [...left].filter(
      (t) => !refs.some((r) => r.parent === t && left.has(r.child))
    );
    if (!next.length)
      throw new Error(`Circular references: ${[...left].sort().join(', ')}`);
    for (const t of next.sort()) {
      out.push(t);
      left.delete(t);
    }
  }
  return out;
}

/**
 * Deletes the rows of the plan. Returns the files no remaining row uses;
 * the caller writes them down in the same transaction and deletes them
 * after it. Throws, and with it undoes everything, when anything differs
 * from the plan.
 */
export async function erase(tx: Tx, plan: ErasePlan): Promise<string[]> {
  if (plan.refusals.length)
    throw new Error(`Refused: ${plan.refusals.join(', ')}`);
  const sequence = order(plan);
  for (const r of plan.catalog.references) {
    if (r.onDelete !== 'none' || r.required || ruleFor(r) !== 'keep') continue;
    for (const part of chunks(plan.rows.get(r.parent) ?? []))
      await tx.execute(
        // Without its application the claim must not change its product
        // (resolveCaseType in drizzle/schema/claims.ts).
        r.child === 'claims.claims' && r.column === 'application_id'
          ? sql`update claims.claims set application_id = null,
                  case_type = case when case_type is null and pension_type is distinct from 'private'
                    then 'drv_refund' else case_type end
                where application_id in ${list(part)}`
          : sql`update ${table(r.child)} set ${column(r.column)} = null
                where ${column(r.column)} in ${list(part)}`
      );
  }
  for (const t of sequence) {
    const pk = column(plan.catalog.key.get(t)!);
    let deleted = 0;
    for (const part of chunks(plan.rows.get(t)!))
      deleted += rowsOf(
        await tx.execute(
          sql`delete from ${table(t)} where ${pk} in ${list(part)} returning 1`
        )
      ).length;
    if (deleted !== plan.rows.get(t)!.size)
      throw new Error(`Rows changed in the meantime: ${t}`);
  }
  const files = new Set(plan.fileKeys);
  for (const [t, columns] of plan.catalog.files)
    for (const c of columns)
      for (const part of chunks(files))
        for (const r of rowsOf<{ key: string }>(
          await tx.execute(
            sql`select ${column(c)} as key from ${table(t)} where ${column(c)} in ${list(part)}`
          )
        ))
          files.delete(r.key);
  return [...files].sort();
}
