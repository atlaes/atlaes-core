/**
 * Removes test claims and accounts that a manager selects one by one (task
 * 179). Shows first what would go, and deletes only after a typed
 * confirmation of exactly that, while its own switch is on (retention_
 * settings). What could be a real client is refused, whatever is typed
 * (TEST_DATA_BLOCKERS). No job calls it, and it contacts no outside service: Lexware,
 * the law firm, the letter service, the bank and Stripe keep what they have.
 */

import { createHash } from 'crypto';
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { applications, pendingSessions } from '../../drizzle/schema/gpr';
import { leads } from '../../drizzle/schema/leads';
import { childRaisingForms } from '../../drizzle/schema/child-raising';
import { clarificationForms } from '../../drizzle/schema/clarifications';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import { documentAuthorisations } from '../../drizzle/schema/document-authorisations';
import { friendReferrals } from '../../drizzle/schema/friend-referrals';
import {
  invoices,
  smallRefundSettlements,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { privacyRequests, retentionHolds } from '../../drizzle/schema/privacy';
import {
  retentionDeletions,
  retentionFiles,
  type RemovedSubject,
} from '../../drizzle/schema/retention-deletion';
import {
  auditLogs,
  lawFirmMembers,
  partnerIntroductions,
  profiles,
  users,
} from '../../drizzle/schema/shared';
import { claimPayoutColumns } from '../payout-queue/claim-columns';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import {
  MONEY_TABLES,
  TEST_DATA_MAX,
  TEST_DATA_PHRASE,
  isTestAddress,
} from '../../utils/test-data-rules';
import type { TaskViewer } from '../../utils/staff-tasks';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import { claimCase } from '../client-updates/case-columns';
import { deletionIsOff, deletionOn } from './deletion-settings';
import {
  contentOf,
  countsOf,
  erase,
  has,
  planErase,
  moneyTables,
  type ErasePlan,
  type Tx,
} from './erase';
import { eraseWaitingFiles, filesWaiting } from './erase-files';
import { lockRules } from './retention-delete';
import { withoutProof } from './test-address';

export interface Selection {
  claimIds: string[];
  /** With all their claims, enquiries and saved calculations. */
  userIds: string[];
}

export interface TestDataHit {
  userId: string;
  email: string;
  name: string | null;
  createdAt: string | null;
  claims: {
    id: string;
    status: string;
    createdAt: string | null;
    gpr: boolean;
  }[];
}

export interface TestDataPreview {
  claims: { id: string; name: string | null; status: string }[];
  accounts: { id: string; email: string; name: string | null }[];
  /** Rows per table. */
  counts: Record<string, number>;
  files: number;
  invoices: {
    number: string | null;
    amount: string;
    status: string;
    inLexware: boolean;
  }[];
  /** TEST_DATA_BLOCKERS codes; empty: it can be deleted. */
  blockers: string[];
  /** TEST_DATA_WARNINGS codes. */
  warnings: string[];
  /**
   * Of the content of everything that would go, not only of its ids: any
   * change after the list was made stops the deletion.
   */
  fingerprint: string;
}

const nameOf = (p: { firstName: string | null; lastName: string | null }) =>
  [p.firstName, p.lastName].filter(Boolean).join(' ') || null;
const iso = (d: Date | null) => d?.toISOString() ?? null;
/** `inArray` with nothing in it is an error in this version of Drizzle. */
const within = (column: any, ids: string[]) =>
  ids.length ? inArray(column, ids) : sql`false`;

const fingerprint = (parts: string[]): string =>
  createHash('sha256').update(parts.join('\n')).digest('hex');

function checkSelection(s: Selection): Selection {
  const claimIds = [...new Set(s.claimIds)];
  const userIds = [...new Set(s.userIds)];
  const n = claimIds.length + userIds.length;
  if (!n) throw new StaffTaskError('Select a claim or an account', 400);
  if (n > TEST_DATA_MAX)
    throw new StaffTaskError(`At most ${TEST_DATA_MAX} at a time`, 400);
  return { claimIds, userIds };
}

async function inspect(
  tx: Tx,
  selection: Selection,
  lock: boolean
): Promise<{
  plan: ErasePlan;
  preview: TestDataPreview;
  subjects: RemovedSubject[];
}> {
  const { claimIds, userIds } = selection;
  const accounts: { id: string; email: string; role: string | null }[] =
    await tx
      .select({ id: users.id, email: users.email, role: users.role })
      .from(users)
      .where(within(users.id, userIds));
  const selected: { id: string }[] = await tx
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(within(claimsTable.id, claimIds));
  if (accounts.length !== userIds.length || selected.length !== claimIds.length)
    throw new StaffTaskError(
      'A claim or an account does not exist any more. Search again.',
      404,
      'not_found'
    );
  const emails = accounts.map((a) => a.email.toLowerCase());
  const byEmail = async (table: any): Promise<string[]> =>
    (
      await tx
        .select({ id: table.id })
        .from(table)
        .where(within(sql`lower(${table.email})`, emails))
    ).map((r: { id: string }) => r.id);
  const ownLeads: { id: string }[] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(within(leads.userId, userIds));

  const ofAccounts: { id: string }[] = await tx
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(within(claimsTable.userId, userIds));
  const plan = await planErase(
    tx,
    [
      { table: 'shared.users', ids: userIds },
      { table: 'claims.claims', ids: claimIds },
      {
        table: 'gpr.leads',
        ids: [...ownLeads.map((l) => l.id), ...(await byEmail(leads))],
      },
      { table: 'gpr.pending_sessions', ids: await byEmail(pendingSessions) },
      {
        table: 'shared.partner_introductions',
        ids: await byEmail(partnerIntroductions),
      },
      {
        table: 'shared.friend_referrals',
        ids: (
          await tx
            .select({ id: friendReferrals.id })
            .from(friendReferrals)
            .where(within(friendReferrals.friendEmail, emails))
        ).map((r: { id: string }) => r.id),
      },
    ],
    {
      lock,
      unusedParents: true,
      claims: [...new Set([...claimIds, ...ofAccounts.map((c) => c.id)])],
    }
  );
  const ids = (t: string) => [...(plan.rows.get(t) ?? [])];
  const allClaims = ids('claims.claims');
  const allUsers = ids('shared.users');
  const claimRows = await tx
    .select()
    .from(claimsTable)
    .where(within(claimsTable.id, allClaims));
  const invoiceRows = await tx
    .select()
    .from(invoices)
    .where(within(invoices.id, ids('claims.invoices')));
  const names = await tx
    .select({
      userId: profiles.userId,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(profiles)
    .where(within(profiles.userId, userIds));
  const any = async (table: any, where: any) =>
    (
      await tx
        .select({ one: sql`1` })
        .from(table)
        .where(where)
        .limit(1)
    ).length > 0;

  const blockers: string[] = [];
  const block = (code: string, when: boolean) => {
    if (when && !blockers.includes(code)) blockers.push(code);
  };
  block(
    'payout',
    [...MONEY_TABLES, ...moneyTables(plan.catalog)].some(
      (t) => t !== 'claims.invoices' && ids(t).length > 0
    ) ||
      claimRows.some(
        (c: typeof claimsTable.$inferSelect) => !!c.bavPayoutRecordedAt
      ) ||
      (await any(
        claimPayoutColumns,
        and(
          within(claimPayoutColumns.id, allClaims),
          isNotNull(claimPayoutColumns.paidOutAt)
        )
      )) ||
      (await any(
        smallRefundSettlements,
        within(smallRefundSettlements.claimId, allClaims)
      ))
  );
  block(
    'bank_line',
    await any(statementLines, within(statementLines.claimId, allClaims))
  );
  block(
    'customer_payment',
    claimRows.some(
      (c: typeof claimsTable.$inferSelect) => !!(c.paidAt || c.stripePaymentId)
    ) ||
      (await any(
        applications,
        and(
          within(applications.id, ids('gpr.applications')),
          or(
            isNotNull(applications.paidAt),
            isNotNull(applications.stripePaymentId)
          )
        )
      ))
  );
  block(
    'invoice_paid',
    invoiceRows.some(
      (i: typeof invoices.$inferSelect) =>
        i.status === 'paid' || !!i.paidAt || !!i.paidOn
    )
  );
  // Once issued it is in Lexware, also when it was cancelled later.
  block(
    'invoice_issued',
    invoiceRows.some(
      (i: typeof invoices.$inferSelect) =>
        i.status !== 'pending' || !!i.providerId || !!i.invoiceNumber
    )
  );
  block(
    'signed',
    claimRows.some(
      (c: typeof claimsTable.$inferSelect) =>
        !!(c.signatureCompletedAt || c.signatureId)
    ) ||
      (await any(
        documentAuthorisations,
        and(
          within(documentAuthorisations.claimId, allClaims),
          isNotNull(documentAuthorisations.authorisedAt)
        )!
      )) ||
      (await any(
        clarificationForms,
        and(
          within(clarificationForms.id, ids('claims.clarification_forms')),
          isNotNull(clarificationForms.authorisedAt)
        )
      )) ||
      (await any(
        childRaisingForms,
        and(
          within(childRaisingForms.id, ids('claims.child_raising_forms')),
          isNotNull(childRaisingForms.authorisedAt)
        )
      ))
  );
  block(
    'firm_downloaded',
    claimRows.some(
      (c: typeof claimsTable.$inferSelect) => !!c.lawFirmDownloadedAt
    )
  );
  block(
    'posted',
    claimRows.some(
      (c: typeof claimsTable.$inferSelect) =>
        !!(c.lawFirmSubmittedAt || c.submissionDispatchedAt)
    ) ||
      (await any(
        claimCase,
        and(
          within(claimCase.id, allClaims),
          isNotNull(claimCase.submissionDate)
        )!
      )) ||
      (await any(claimFilings, within(claimFilings.claimId, allClaims)))
  );
  block(
    'staff',
    accounts.some((a) => (a.role ?? 'user') !== 'user') ||
      (await any(staffRoles, within(staffRoles.userId, allUsers))) ||
      (await any(lawFirmMembers, within(lawFirmMembers.userId, allUsers)))
  );
  block(
    'other_product',
    claimRows.some(
      (c: typeof claimsTable.$inferSelect) =>
        resolveCaseType(c) !== 'drv_refund'
    ) || [...plan.rows].some(([t, s]) => t.startsWith('vbl.') && s.size > 0)
  );
  const about = (t: typeof retentionHolds | typeof privacyRequests) =>
    or(
      within(t.claimId, allClaims),
      within(t.userId, allUsers),
      within(t.leadId, ids('gpr.leads'))
    );
  // On the account of a selected claim it counts as well.
  const owners = [
    ...new Set(claimRows.map((c: typeof claimsTable.$inferSelect) => c.userId)),
  ].filter(Boolean) as string[];
  const addresses = new Map<string, string>(
    (
      await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(within(users.id, [...new Set([...allUsers, ...owners])]))
    ).map((u: { id: string; email: string }) => [u.id, u.email])
  );
  block('not_test_address', ![...addresses.values()].every(isTestAddress));
  block('address_unproven', (await withoutProof(tx, addresses)).length > 0);
  block(
    'hold',
    await any(
      retentionHolds,
      and(
        or(about(retentionHolds), within(retentionHolds.userId, owners)),
        isNull(retentionHolds.releasedAt)
      )
    )
  );
  block(
    'privacy_request',
    await any(
      privacyRequests,
      and(
        or(
          about(privacyRequests),
          within(privacyRequests.userId, owners),
          within(sql`lower(${privacyRequests.personEmail})`, emails)
        ),
        ne(privacyRequests.status, 'completed')
      )
    )
  );
  block(
    'other_records',
    allUsers.some((id) => !userIds.includes(id)) ||
      claimRows.some(
        (c: typeof claimsTable.$inferSelect) =>
          !claimIds.includes(c.id) && !userIds.includes(c.userId)
      )
  );
  block('reference_kept', plan.refusals.length > 0);

  const warnings = [
    ...(claimRows.some(
      (c: typeof claimsTable.$inferSelect) => c.lawFirmReleasedAt
    )
      ? ['firm_released']
      : []),
  ];
  return {
    plan,
    subjects: [
      ...claimRows.map((c: typeof claimsTable.$inferSelect) => ({
        type: 'claim' as const,
        id: c.id,
        address: addresses.get(c.userId) ?? '',
      })),
      ...allUsers.map((id) => ({
        type: 'account' as const,
        id,
        address: addresses.get(id) ?? '',
      })),
    ],
    preview: {
      claims: claimRows.map((c: typeof claimsTable.$inferSelect) => ({
        id: c.id,
        name: nameOf(c),
        status: c.status ?? '',
      })),
      accounts: accounts.map((a) => ({
        id: a.id,
        email: a.email,
        name: nameOf(
          names.find((x: { userId: string }) => x.userId === a.id) ?? {
            firstName: null,
            lastName: null,
          }
        ),
      })),
      counts: countsOf(plan),
      files: plan.fileKeys.size,
      invoices: invoiceRows.map((i: typeof invoices.$inferSelect) => ({
        number: i.invoiceNumber,
        amount: i.grossAmount,
        status: i.status,
        inLexware: !!i.providerId,
      })),
      blockers,
      warnings,
      fingerprint: fingerprint([
        ...(await contentOf(tx, plan)),
        ...blockers,
        ...warnings,
      ]),
    },
  };
}

export class TestDataService {
  /** GPR clients by e-mail, name or claim number. Selects nothing. */
  static async search(q: string): Promise<TestDataHit[]> {
    const text = q.trim();
    if (text.length < 3)
      throw new StaffTaskError('Enter at least 3 characters', 400);
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
    const start = like.slice(1);
    const found = await db
      .select({
        id: users.id,
        email: users.email,
        createdAt: users.createdAt,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(
        and(
          sql`coalesce(${users.role}, 'user') = 'user'`,
          or(
            sql`${users.email} ilike ${like}`,
            sql`concat_ws(' ', ${profiles.firstName}, ${profiles.lastName}) ilike ${like}`,
            sql`exists (select 1 from claims.claims c where c.user_id = ${users.id}
              and (c.id::text ilike ${start} or concat_ws(' ', c.first_name, c.last_name) ilike ${like}))`
          )
        )
      )
      .orderBy(desc(users.createdAt), users.id)
      .limit(TEST_DATA_MAX);
    const own = await db
      .select()
      .from(claimsTable)
      .where(
        within(
          claimsTable.userId,
          found.map((f: { id: string }) => f.id)
        )
      )
      .orderBy(desc(claimsTable.createdAt));
    return found.map(
      (f: {
        id: string;
        email: string;
        createdAt: Date | null;
        firstName: string | null;
        lastName: string | null;
      }) => ({
        userId: f.id,
        email: f.email,
        name: nameOf(f),
        createdAt: iso(f.createdAt),
        claims: own
          .filter((c: typeof claimsTable.$inferSelect) => c.userId === f.id)
          .map((c: typeof claimsTable.$inferSelect) => ({
            id: c.id,
            status: c.status ?? '',
            createdAt: iso(c.createdAt),
            gpr: resolveCaseType(c) === 'drv_refund',
          })),
      })
    );
  }

  /** The dry run. Reads only; works while the switch is off. */
  static async preview(selection: Selection): Promise<TestDataPreview> {
    const s = checkSelection(selection);
    return db.transaction(
      async (tx: Tx) => (await inspect(tx, s, false)).preview,
      { accessMode: 'read only', isolationLevel: 'repeatable read' }
    );
  }

  static async remove(
    input: Selection & {
      fingerprint: string;
      confirm: string;
      /** Who agreed that this is test data. */
      reason: string;
    },
    actor: TaskViewer
  ): Promise<{ counts: Record<string, number>; filesWaiting: number }> {
    const s = checkSelection(input);
    if (input.confirm.trim() !== TEST_DATA_PHRASE)
      throw new StaffTaskError(`Type ${TEST_DATA_PHRASE} to confirm`, 400);
    const reason = input.reason.trim();
    if (!reason)
      throw new StaffTaskError('Say who agreed that this is test data', 400);
    const { logId, counts } = await db.transaction(async (tx: Tx) => {
      if (!(await deletionOn(tx, 'test_data')))
        throw deletionIsOff('test_data');
      await lockRules(tx);
      const { plan, preview, subjects } = await inspect(tx, s, true);
      if (preview.blockers.length)
        throw new StaffTaskError(
          'This cannot be deleted. Look at the reasons again.',
          409,
          'blocked'
        );
      if (preview.fingerprint !== input.fingerprint)
        throw new StaffTaskError(
          'Something changed since the list was made. Nothing was deleted. Look at it again.',
          409,
          'changed'
        );
      const files = await erase(tx, plan);
      const now = new Date();
      const [log] = await tx
        .insert(retentionDeletions)
        .values({
          kind: 'test_data',
          result: 'deleted',
          counts: preview.counts,
          files: files.length,
          subjects,
          actorId: actor.id,
          attemptedAt: now,
          deletedAt: now,
        })
        .returning({ id: retentionDeletions.id });
      if (files.length)
        await tx
          .insert(retentionFiles)
          .values(
            files.map((objectKey) => ({ deletionId: log.id, objectKey }))
          );
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'test_data_deleted',
        resource: 'retention_deletion',
        resourceId: log.id,
        details: {
          claims: preview.claims.length,
          accounts: preview.accounts.length,
          subjects,
          reason,
        },
      });
      return { logId: log.id as string, counts: preview.counts };
    });
    await eraseWaitingFiles('test_data', [logId]);
    return { counts, filesWaiting: await filesWaiting('test_data', [logId]) };
  }

  static async log(): Promise<
    {
      id: string;
      at: string;
      by: TaskPerson | null;
      counts: Record<string, number>;
      files: number;
      filesWaiting: number;
      subjects: RemovedSubject[];
    }[]
  > {
    const rows = await db
      .select()
      .from(retentionDeletions)
      .where(eq(retentionDeletions.kind, 'test_data'))
      .orderBy(desc(retentionDeletions.attemptedAt))
      .limit(20);
    const who = await people(
      rows.map((r: typeof retentionDeletions.$inferSelect) => r.actorId)
    );
    return Promise.all(
      rows.map(async (r: typeof retentionDeletions.$inferSelect) => ({
        id: r.id,
        at: r.attemptedAt.toISOString(),
        by: (r.actorId && who.get(r.actorId)) || null,
        counts: r.counts,
        files: r.files,
        filesWaiting: await filesWaiting('test_data', [r.id]),
        subjects: r.subjects,
      }))
    );
  }
}
