import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  auditLogs,
  employers,
  profiles,
  users,
} from '../drizzle/schema/shared';
import { employerSchemeEvidence } from '../drizzle/schema/employer-evidence';
import {
  cleanNames,
  type EmployerKind,
  type EmployerScheme,
  type EvidenceStatus,
} from '../utils/employers';
import {
  clearEmployerCache,
  indexEmployers,
  matchEmployers,
} from './employer-directory';
import {
  countActions,
  planEmployerImport,
  type ImportCounts,
  type ImportRow,
} from './employer-import';

/**
 * Staff side of the employer directory (Admin → Employers): entries, their
 * scheme evidence and the import. Claims keep the client's own text and
 * never point here, so nothing below changes a claim.
 */
export class EmployerError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
    this.name = 'EmployerError';
  }
}

type Row = typeof employers.$inferSelect;
type EvidenceRow = typeof employerSchemeEvidence.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface EmployerInput {
  name: string;
  city: string | null;
  aliases: string[];
  kind: EmployerKind | null;
  isActive: boolean;
}

export interface EmployerFilter {
  q?: string;
  /** 'none': no type recorded. */
  kind?: EmployerKind | 'none';
  shown?: 'active' | 'hidden' | 'all';
  /** With or without evidence that still stands. */
  evidence?: 'yes' | 'no';
  page?: number;
  limit?: number;
}

const view = (e: Row) => ({
  id: e.id,
  name: e.name,
  city: e.cityHint,
  aliases: e.aliases,
  kind: e.kind as EmployerKind | null,
  isActive: e.isActive,
  staffEdited: !!e.staffEditedAt,
  updatedAt: e.updatedAt.toISOString(),
});

const personName = (p: {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
}) => [p.firstName, p.lastName].filter(Boolean).join(' ') || p.email || null;

/** Names of staff by account id. */
async function staffNames(
  ids: (string | null)[],
  executor: Pick<typeof db, 'select'>
): Promise<Map<string, string | null>> {
  const wanted = Array.from(new Set(ids.filter((id): id is string => !!id)));
  if (!wanted.length) return new Map();
  const rows = await executor
    .select({
      id: users.id,
      email: users.email,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, personName(r)]));
}

const evidenceView = (e: EvidenceRow, names: Map<string, string | null>) => ({
  id: e.id,
  scheme: e.scheme,
  schemeName: e.schemeName,
  status: e.status,
  source: e.source,
  verifiedOn: e.verifiedOn,
  note: e.note,
  createdAt: e.createdAt.toISOString(),
  recordedBy: names.get(e.recordedBy ?? '') ?? null,
  withdrawnBy: names.get(e.withdrawnBy ?? '') ?? null,
  withdrawnAt: e.withdrawnAt?.toISOString() ?? null,
  withdrawnReason: e.withdrawnReason,
});

const audited = (e: Row) => ({
  name: e.name,
  city: e.cityHint,
  aliases: e.aliases,
  kind: e.kind,
  isActive: e.isActive,
});

const audit = (
  tx: Tx,
  actorId: string,
  action: string,
  employerId: string | null,
  details: object
) =>
  tx.insert(auditLogs).values({
    userId: actorId,
    action,
    resource: 'employer',
    resourceId: employerId,
    details,
  });

/** Changes to names go one after the other, an import included. */
const lock = (tx: Tx) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('shared.employers'))`);

async function nameFree(tx: Tx, name: string, exceptId?: string) {
  const [taken] = await tx
    .select({ name: employers.name, isActive: employers.isActive })
    .from(employers)
    .where(
      and(
        sql`lower(${employers.name}) = lower(${name})`,
        exceptId ? ne(employers.id, exceptId) : undefined
      )
    )
    .limit(1);
  if (taken)
    throw new EmployerError(
      `"${taken.name}" is already in the directory${taken.isActive ? '' : ' (hidden)'}. If it is another company, add its legal form or city to the name.`,
      409
    );
}

function values(input: EmployerInput) {
  const name = input.name.trim().replace(/\s+/g, ' ');
  return {
    name,
    cityHint: input.city?.trim() || null,
    aliases: cleanNames(input.aliases).filter(
      (a) => a.toLowerCase() !== name.toLowerCase()
    ),
    kind: input.kind,
    isActive: input.isActive,
  };
}

export class EmployerAdminService {
  static async list(filter: EmployerFilter) {
    const shown = filter.shown ?? 'active';
    const limit = filter.limit ?? 50;
    const rows = await db.select().from(employers);
    const standing = await db
      .select({
        employerId: employerSchemeEvidence.employerId,
        scheme: employerSchemeEvidence.scheme,
        status: employerSchemeEvidence.status,
      })
      .from(employerSchemeEvidence)
      .where(isNull(employerSchemeEvidence.withdrawnAt))
      .orderBy(asc(employerSchemeEvidence.createdAt));
    const evidence = new Map<
      string,
      Omit<(typeof standing)[0], 'employerId'>[]
    >();
    for (const { employerId, ...e } of standing)
      evidence.set(employerId, [...(evidence.get(employerId) ?? []), e]);

    const index = indexEmployers(
      rows.filter(
        (e) =>
          (shown === 'all' || e.isActive === (shown === 'active')) &&
          (!filter.kind || (e.kind ?? 'none') === filter.kind) &&
          (!filter.evidence ||
            evidence.has(e.id) === (filter.evidence === 'yes'))
      )
    );
    const found = filter.q?.trim() ? matchEmployers(index, filter.q) : index;
    const page = Math.max(1, filter.page ?? 1);
    return {
      employers: found.slice((page - 1) * limit, page * limit).map((e) => ({
        ...view(e),
        evidence: evidence.get(e.id) ?? [],
      })),
      total: found.length,
      page,
      limit,
    };
  }

  static async get(id: string) {
    const [row] = await db.select().from(employers).where(eq(employers.id, id));
    if (!row) throw new EmployerError('Employer not found', 404);
    const evidence = await db
      .select()
      .from(employerSchemeEvidence)
      .where(eq(employerSchemeEvidence.employerId, id))
      .orderBy(desc(employerSchemeEvidence.createdAt));
    const names = await staffNames(
      evidence.flatMap((e) => [e.recordedBy, e.withdrawnBy]),
      db
    );
    const history = await db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        details: auditLogs.details,
        at: auditLogs.createdAt,
        email: users.email,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.userId))
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(
        and(eq(auditLogs.resource, 'employer'), eq(auditLogs.resourceId, id))
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(50);
    return {
      ...view(row),
      importedAs: row.seedName,
      evidence: evidence.map((e) => evidenceView(e, names)),
      history: history.map((h) => ({
        id: h.id,
        action: h.action,
        details: h.details,
        at: h.at?.toISOString() ?? null,
        by: personName(h),
      })),
    };
  }

  static async create(input: EmployerInput, actorId: string) {
    const row = await db.transaction(async (tx) => {
      await lock(tx);
      const set = values(input);
      await nameFree(tx, set.name);
      const [created] = await tx
        .insert(employers)
        .values({ ...set, staffEditedAt: new Date() })
        .returning();
      await audit(tx, actorId, 'employer_added', created.id, {
        after: audited(created),
      });
      return created;
    });
    clearEmployerCache();
    return view(row);
  }

  /** `updatedAt` is the version the person saw; a newer one is not lost. */
  static async update(
    id: string,
    input: EmployerInput & { updatedAt: string },
    actorId: string
  ) {
    const row = await db.transaction(async (tx) => {
      await lock(tx);
      const [before] = await tx
        .select()
        .from(employers)
        .where(eq(employers.id, id))
        .for('update');
      if (!before) throw new EmployerError('Employer not found', 404);
      if (before.updatedAt.toISOString() !== input.updatedAt)
        throw new EmployerError(
          'Someone else changed this employer in the meantime. Open it again to see the change.',
          409
        );
      const set = values(input);
      if (
        JSON.stringify(audited({ ...before, ...set })) ===
        JSON.stringify(audited(before))
      )
        return before;
      await nameFree(tx, set.name, id);
      const now = new Date();
      const [after] = await tx
        .update(employers)
        .set({ ...set, staffEditedAt: now, updatedAt: now })
        .where(eq(employers.id, id))
        .returning();
      await audit(tx, actorId, 'employer_changed', id, {
        before: audited(before),
        after: audited(after),
      });
      return after;
    });
    clearEmployerCache();
    return view(row);
  }

  static async addEvidence(
    employerId: string,
    input: {
      scheme: EmployerScheme;
      schemeName: string | null;
      status: EvidenceStatus;
      source: string;
      verifiedOn: string;
      note: string | null;
    },
    actorId: string
  ) {
    return db.transaction(async (tx) => {
      const [employer] = await tx
        .select({ id: employers.id })
        .from(employers)
        .where(eq(employers.id, employerId));
      if (!employer) throw new EmployerError('Employer not found', 404);
      const [row] = await tx
        .insert(employerSchemeEvidence)
        .values({ ...input, employerId, recordedBy: actorId })
        .returning();
      await audit(tx, actorId, 'employer_evidence_added', employerId, {
        evidenceId: row.id,
        ...input,
      });
      return evidenceView(
        row,
        await staffNames([row.recordedBy, row.withdrawnBy], tx)
      );
    });
  }

  /** Evidence that turned out wrong or ended: kept, but no longer counts. */
  static async withdrawEvidence(id: string, reason: string, actorId: string) {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .update(employerSchemeEvidence)
        .set({
          withdrawnAt: new Date(),
          withdrawnBy: actorId,
          withdrawnReason: reason,
        })
        .where(
          and(
            eq(employerSchemeEvidence.id, id),
            isNull(employerSchemeEvidence.withdrawnAt)
          )
        )
        .returning();
      if (!row)
        throw new EmployerError(
          'This evidence was already withdrawn or does not exist',
          409
        );
      await audit(tx, actorId, 'employer_evidence_withdrawn', row.employerId, {
        evidenceId: id,
        scheme: row.scheme,
        reason,
      });
      return evidenceView(
        row,
        await staffNames([row.recordedBy, row.withdrawnBy], tx)
      );
    });
  }

  /** Works out every row again when it is applied, so a retry adds nothing. */
  static async importCsv(
    csv: string,
    dryRun: boolean,
    actorId: string
  ): Promise<{ dryRun: boolean; counts: ImportCounts; rows: ImportRow[] }> {
    const plan = async (executor: Pick<typeof db, 'select'>) =>
      planEmployerImport(csv, await executor.select().from(employers));
    if (dryRun) {
      const rows = await plan(db);
      return { dryRun, counts: countActions(rows), rows };
    }
    const rows = await db.transaction(async (tx) => {
      await lock(tx);
      const planned = await plan(tx);
      const now = new Date();
      const entry = (r: ImportRow) => ({
        name: r.name,
        cityHint: r.city,
        aliases: r.aliases,
        seedId: r.seedId,
        seedName: r.name,
      });
      const added = planned.filter((r) => r.action === 'new');
      const changed = planned.filter((r) => r.action === 'updated');
      const adopted = planned.filter(
        (r) => r.adoptsSeedId && r.action !== 'updated'
      );
      const before = new Map(
        (changed.length
          ? await tx
              .select()
              .from(employers)
              .where(
                inArray(
                  employers.id,
                  changed.map((r) => r.employerId!)
                )
              )
          : []
        ).map((e) => [e.id, e])
      );
      const logs: (typeof auditLogs.$inferInsert)[] = [];
      const log = (action: string, id: string | null, details: object) =>
        logs.push({
          userId: actorId,
          action,
          resource: 'employer',
          resourceId: id,
          details,
        });
      // Changes first and in order: a new row may use a name they free.
      for (const r of changed) {
        const [after] = await tx
          .update(employers)
          .set({ ...entry(r), updatedAt: now })
          .where(eq(employers.id, r.employerId!))
          .returning();
        log('employer_import_changed', after.id, {
          before: audited(before.get(after.id)!),
          after: audited(after),
        });
      }
      for (const r of adopted)
        await tx
          .update(employers)
          .set({ seedId: r.seedId })
          .where(eq(employers.id, r.employerId!));
      for (let i = 0; i < added.length; i += 500) {
        const created = await tx
          .insert(employers)
          .values(added.slice(i, i + 500).map(entry))
          .returning();
        for (const e of created)
          log('employer_import_added', e.id, { after: audited(e) });
      }
      log('employers_imported', null, { counts: countActions(planned) });
      for (let i = 0; i < logs.length; i += 500)
        await tx.insert(auditLogs).values(logs.slice(i, i + 500));
      return planned;
    });
    clearEmployerCache();
    return { dryRun, counts: countActions(rows), rows };
  }
}
