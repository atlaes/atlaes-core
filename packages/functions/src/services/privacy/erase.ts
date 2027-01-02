/**
 * Removes records together with everything that belongs to them. The tables
 * and references are read from the PostgreSQL catalog, so that a table added
 * later is covered too; a reference nobody classified stops the deletion.
 *
 * Works inside the caller's transaction and decides nothing about periods,
 * holds or approvals: only services/privacy/retention-delete.ts and
 * services/privacy/test-data.ts call it, after their own checks. Both read
 * their switch first.
 *
 * A file, a signature or an application that another claim still uses is
 * left out of the deletion and stays (`shared`). When a row of another claim
 * would have to go along, nothing is deleted.
 *
 * A new table: see "every reference that may be empty is classified" and
 * "every list of ids is known" in retention-delete.db.test.ts.
 */

import { sql, type SQL } from 'drizzle-orm';
import { MONEY_TABLES } from '../../utils/test-data-rules';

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
  // The check was asked from another claim and goes with that one.
  'claims.service_checks.linked_claim_id': 'keep',
  // Evidence of a payment, listed with its own year under the friend's
  // claim. Until it is gone the person who got it stays as well.
  'shared.friend_rewards.claim_id': 'with_parent',
  'shared.privacy_requests.claim_id': 'keep',
  'shared.service_events.claim_id': 'with_parent',
  'shared.service_events.origin_claim_id': 'keep',
  // Accounts
  'claims.client_form_deliveries.user_id': 'keep',
  'claims.contact_takeovers.user_id': 'keep',
  'gpr.lead_sources.first_lead_id': 'keep',
  'gpr.lead_sources.user_id': 'keep',
  'gpr.leads.user_id': 'keep',
  'shared.audit_logs.user_id': 'with_parent',
  'shared.friend_rewards.friend_user_id': 'with_parent',
  'shared.friend_rewards.referrer_id': 'refuse',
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

/** Ids of documents in a list instead of a reference: `table` `column`. */
const DOCUMENT_LISTS: [string, string][] = [
  ['claims.claim_refilings', 'document_ids'],
  ['claims.payout_customer_inputs', 'document_ids'],
];
/** Other lists of ids: nothing is deleted because of them. */
const OTHER_LISTS = [
  'claims.law_firm_letters.candidate_claim_ids',
  'claims.office_complaints.contact_ids',
  'claims.office_complaints.letter_ids',
  'claims.statement_lines.suggested_claim_ids',
];
export const ID_LISTS = [
  ...DOCUMENT_LISTS.map((l) => l.join('.')),
  ...OTHER_LISTS,
].sort();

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

/** Not the way from a row to its claim: these belong to a person. */
const NOT_VIA = new Set([
  'shared.users',
  'shared.documents',
  'shared.signatures',
  'shared.law_firms',
  'shared.law_firm_members',
  'gpr.applications',
  'claims.statement_imports',
]);

/** The references from a table up to the claim; null: it has no claim. */
export function wayToClaim(
  references: Reference[],
  start: string
): Reference[] | null {
  const seen = new Set([start]);
  let ways: Reference[][] = [[]];
  while (ways.length) {
    const next: Reference[][] = [];
    for (const way of ways) {
      const at = way.at(-1)?.parent ?? start;
      if (at === 'claims.claims') return way;
      const up = references
        .filter((r) => r.child === at && !NOT_VIA.has(r.parent))
        // Its own claim before another one it names, then a sure one.
        .sort(
          (a, b) =>
            Number(b.column === 'claim_id') - Number(a.column === 'claim_id') ||
            Number(b.required) - Number(a.required) ||
            a.column.localeCompare(b.column)
        );
      for (const r of up)
        if (!seen.has(r.parent)) {
          seen.add(r.parent);
          next.push([...way, r]);
        }
    }
    // The claim itself first, if one of them reached it.
    ways = next.sort(
      (a, b) =>
        Number(b.at(-1)!.parent === 'claims.claims') -
        Number(a.at(-1)!.parent === 'claims.claims')
    );
  }
  return null;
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
  /** `table:id` of what stays because another claim uses it. */
  shared: string[];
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

interface PlanOptions {
  lock: boolean;
  /** The claims this is about; what any other claim uses stays. */
  claims: string[];
  /** Also files, signatures and applications that nothing else uses. */
  unusedParents?: boolean;
}

/**
 * Everything that goes with these records. `lock`: nobody can change them
 * or add to them until the transaction ends.
 */
export async function planErase(
  tx: Tx,
  roots: { table: string; ids: string[] }[],
  opts: PlanOptions
): Promise<ErasePlan> {
  const catalog = await readCatalog(tx);
  const shared = new Set<string>();
  for (;;) {
    const plan = await collect(
      tx,
      catalog,
      roots.map((r) => ({
        ...r,
        ids: r.ids.filter((id) => !shared.has(`${r.table}:${id}`)),
      })),
      opts
    );
    const used = await usedByOthers(tx, catalog, plan.rows, opts.claims);
    const fresh = used.filter((u) => !shared.has(u));
    // Tried without it, and it would go all the same (with the account).
    if (fresh.length < used.length) plan.refusals.push('shared');
    if (!fresh.length || plan.refusals.includes('shared')) {
      for (const t of await rowsOfOthers(tx, catalog, plan.rows, opts.claims))
        plan.refusals.push(`other_claim:${t}`);
      return { ...plan, shared: [...shared].sort() };
    }
    for (const u of fresh) shared.add(u);
  }
}

/** The claim of the rows of `t`, as a query part; null: they have none. */
function ownerOf(catalog: Catalog, t: string) {
  const way = wayToClaim(catalog.references, t);
  if (!way) return null;
  if (!way.length) return { from: sql`${table(t)} t0`, owner: sql`t0.id` };
  const joins = way.slice(0, -1).map(
    (r, i) =>
      sql` left join ${table(r.parent)} ${sql.raw(`t${i + 1}`)}
        on ${sql.raw(`t${i + 1}`)}.${column(catalog.key.get(r.parent) ?? 'id')} = ${sql.raw(`t${i}`)}.${column(r.column)}`
  );
  return {
    from: sql`${table(t)} t0${sql.join(joins, sql``)}`,
    owner: sql`${sql.raw(`t${way.length - 1}`)}.${column(way.at(-1)!.column)}`,
  };
}
const foreign = (owner: SQL, claims: string[]) =>
  claims.length
    ? sql`(${owner} is null or ${owner}::text not in ${list(claims)})`
    : sql`true`;

/** Files, signatures and applications in the plan that another claim uses. */
const usedByOthers = async (
  tx: Tx,
  catalog: Catalog,
  rows: RowSet,
  claims: string[]
): Promise<string[]> =>
  [...(await usersOf(tx, catalog, rows, claims)).keys()].sort();

/** `table:id` → the claims that use it, but for `claims`. */
export async function usersOf(
  tx: Tx,
  catalog: Catalog,
  rows: RowSet,
  claims: string[]
): Promise<Map<string, Set<string>>> {
  const used = new Map<string, Set<string>>();
  for (const parent of UNUSED)
    for (const part of chunks(rows.get(parent) ?? [])) {
      const note = (found: unknown) => {
        for (const r of rowsOf<{ id: string; claim: string | null }>(found)) {
          const key = `${parent}:${r.id}`;
          const by = used.get(key) ?? new Set<string>();
          used.set(key, r.claim ? by.add(r.claim) : by);
        }
      };
      for (const r of catalog.references.filter((x) => x.parent === parent)) {
        const o = ownerOf(catalog, r.child);
        if (o)
          note(
            await tx.execute(
              sql`select distinct t0.${column(r.column)}::text as id,
                    ${o.owner}::text as claim from ${o.from}
                  where t0.${column(r.column)} in ${list(part)}
                    and ${foreign(o.owner, claims)}`
            )
          );
      }
      if (parent !== 'shared.documents') continue;
      for (const [t, c] of DOCUMENT_LISTS) {
        const o = ownerOf(catalog, t)!;
        note(
          await tx.execute(
            sql`select distinct v.id, ${o.owner}::text as claim from ${o.from}
                join (values ${sql.join(
                  part.map((id) => sql`(${id}::text)`),
                  sql`, `
                )}) v(id) on t0.${column(c)}::text like '%' || v.id || '%'
                where ${foreign(o.owner, claims)}`
          )
        );
      }
    }
  return used;
}

/** Tables of which a row in the plan belongs to another claim. */
async function rowsOfOthers(
  tx: Tx,
  catalog: Catalog,
  rows: RowSet,
  claims: string[]
): Promise<string[]> {
  const out: string[] = [];
  for (const [t, ids] of rows) {
    const o = ownerOf(catalog, t);
    if (!o) continue;
    const pk = column(catalog.key.get(t)!);
    for (const part of chunks(ids)) {
      const found = await tx.execute(
        sql`select 1 from ${o.from} where t0.${pk} in ${list(part)}
              and ${o.owner} is not null and ${foreign(o.owner, claims)} limit 1`
      );
      if (rowsOf(found).length) {
        out.push(t);
        break;
      }
    }
  }
  return out.sort();
}

async function collect(
  tx: Tx,
  catalog: Catalog,
  roots: { table: string; ids: string[] }[],
  opts: PlanOptions
): Promise<Omit<ErasePlan, 'shared'>> {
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
          (part) =>
            // A task of another claim that names this one stays.
            sql`source_id in ${list(part)} and (claim_id is null${
              opts.claims.length
                ? sql` or claim_id::text in ${list(opts.claims)}`
                : sql``
            })`,
          uuids
        );
        await include(
          'shared.audit_logs',
          (part) => sql`resource_id in ${list(part)}`,
          uuids
        );
        // Filed under the account, with the evidence for this claim.
        if (t === 'claims.claims')
          await include(
            'shared.audit_logs',
            (part) =>
              sql`action = 'partner_attribution_corrected'
                  and details->>'claimId' in ${list(part)}`,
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
      const found = await unusedParents(tx, catalog, rows, opts.claims);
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

/** Kept with whoever still uses them. */
export const UNUSED = [
  'shared.documents',
  'shared.signatures',
  'gpr.applications',
];

/** Files the rows of the plan point at and no other row does. */
async function unusedParents(
  tx: Tx,
  catalog: Catalog,
  rows: RowSet,
  claims: string[]
) {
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
    // Named in a list of another claim.
    for (const u of await usedByOthers(
      tx,
      catalog,
      new Map([[parent, found]]),
      claims
    ))
      found.delete(u.slice(parent.length + 1));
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
  // Named in a text, not by a reference.
  for (const part of chunks(plan.rows.get('gpr.leads') ?? []))
    await tx.execute(
      sql`update claims.refund_milestones set reference = null
          where reference in ${list(part.map((id) => `lead:${id}`))}`
    );
  const owners = new Set<string>();
  for (const part of chunks(plan.rows.get('claims.claims') ?? []))
    for (const { id } of rowsOf<{ id: string }>(
      await tx.execute(
        sql`select distinct user_id::text as id from claims.claims
            where id in ${list(part)} and user_id is not null`
      )
    ))
      owners.add(id);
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
  // Corrections of the partner, kept on the account: those of which no
  // claim is left.
  for (const part of chunks(owners))
    await tx.execute(
      sql`update shared.users u set attribution = jsonb_set(u.attribution, '{staff}',
            coalesce((select jsonb_agg(e.entry order by e.n)
              from jsonb_array_elements(u.attribution->'staff')
                with ordinality e(entry, n)
              where jsonb_typeof(e.entry->'claimIds') is distinct from 'array'
                or exists (select 1 from claims.claims c
                  where e.entry->'claimIds' ? c.id::text)), '[]'::jsonb))
          where u.id in ${list(part)}
            and jsonb_typeof(u.attribution->'staff') = 'array'`
    );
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

/**
 * The content of everything in the plan, as hashes: two plans with the same
 * ones are the same to the letter. Without the history: opening a claim can
 * add a line to it.
 */
export async function contentOf(tx: Tx, plan: ErasePlan): Promise<string[]> {
  const out = Object.entries(plan.extra).map(([t, n]) => `${t}:${n}`);
  for (const [t, ids] of plan.rows) {
    if (t === 'shared.audit_logs') continue;
    for (const part of chunks(ids))
      for (const { h } of rowsOf<{ h: string }>(
        await tx.execute(
          sql`select md5(x::text) as h from ${table(t)} x
              where ${column(plan.catalog.key.get(t)!)} in ${list(part)}`
        )
      ))
        out.push(`${t}:${h}`);
  }
  return [...out, ...plan.fileKeys].sort();
}

/**
 * Tables with a record of a payment: a release and all that hangs on it, so
 * that one added later counts too.
 */
export function moneyTables({ references }: Catalog): Set<string> {
  const out = new Set([...MONEY_TABLES, 'claims.invoices']);
  for (const r of references)
    if (r.parent === 'claims.payout_releases' && ruleFor(r) === 'with_parent')
      out.add(r.child);
  return out;
}
