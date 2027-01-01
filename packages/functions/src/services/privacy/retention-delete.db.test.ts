/**
 * Deletion of approved retention items (migration 0160) against PostgreSQL:
 * the switch, each hold, the check right before each item, rows and files
 * together, the log, failures and repeated runs.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { eraseStoredFile } from '../../utils/s3-erase';
import {
  accountSignIns,
  privacyPeriods,
  privacyRequests,
  retentionBatchItems,
  retentionBatches,
  retentionClosures,
  retentionHolds,
} from '../../drizzle/schema/privacy';
import {
  retentionDeletions,
  retentionFiles,
  retentionGivenUp,
  retentionSettings,
} from '../../drizzle/schema/retention-deletion';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import {
  claimDocumentVersions,
  clientRequests,
} from '../../drizzle/schema/client-requests';
import { applications, pendingSessions } from '../../drizzle/schema/gpr';
import { leads } from '../../drizzle/schema/leads';
import { invoices } from '../../drizzle/schema/payout-queue';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
  payoutTransferReports,
} from '../../drizzle/schema/payout-holds';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { documentAuthorisations } from '../../drizzle/schema/document-authorisations';
import {
  childRaisingEvidence,
  childRaisingForms,
  childRaisingQuestionnaires,
} from '../../drizzle/schema/child-raising';
import {
  clarificationEvidence,
  clarificationForms,
  clarificationIntervals,
  clarifications,
} from '../../drizzle/schema/clarifications';
import {
  friendReferrals,
  friendRewards,
} from '../../drizzle/schema/friend-referrals';
import { inactiveOrderReviews } from '../../drizzle/schema/inactive-orders';
import { manualApplications } from '../../drizzle/schema/manual-applications';
import {
  partnerHolds,
  refundIntroductionChanges,
  refundIntroductions,
  refundMilestones,
} from '../../drizzle/schema/partners';
import {
  serviceCheckDocuments,
  serviceChecks,
} from '../../drizzle/schema/service-checks';
import {
  summitfxBookings,
  summitfxDispatches,
  summitfxSetups,
} from '../../drizzle/schema/summitfx';
import { claimRefilings } from '../../drizzle/schema/claim-refilings';
import { officeComplaints } from '../../drizzle/schema/complaints';
import { correctionHolds } from '../../drizzle/schema/correction-holds';
import { drvObjections } from '../../drizzle/schema/drv-objections';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { internalReviews } from '../../drizzle/schema/internal-reviews';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { letterActions } from '../../drizzle/schema/letter-actions';
import {
  auditLogs,
  documents,
  profiles,
  signatures,
  users,
} from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import privacyAdmin from '../../routes/privacy-admin';
import { RETENTION_CLASS_KEYS } from '../../utils/privacy-periods';
import { OPEN_MATTERS, type OpenMatter } from '../../utils/open-matters';
import { HOLD_KINDS } from '../../utils/retention-rules';
import type { TaskViewer } from '../../utils/staff-tasks';
import {
  ID_LISTS,
  moneyTables,
  planErase,
  readCatalog,
  ruleFor,
} from './erase';
import { eraseWaitingFiles } from './erase-files';
import { openMatters } from './open-matters';
import { PrivacyPeriodsService } from './periods';
import { RetentionService } from './retention';
import { RetentionDeleteService, deleteItem } from './retention-delete';

vi.mock('../../utils/s3-erase', () => ({ eraseStoredFile: vi.fn() }));
const eraseFile = vi.mocked(eraseStoredFile);

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/privacy', privacyAdmin);
const old = new Date('2001-05-20T10:00:00Z');
const userIds: string[] = [];
const claimIds: string[] = [];
let manager: TaskViewer;
let managerToken: string;
let caseToken: string;

async function call(
  method: string,
  path: string,
  body?: object,
  token = managerToken
) {
  const res = await app.request(`/api/admin/privacy${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

let n = 0;
async function makeUser(role = 'user'): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `erase-${++n}-${tag}@example.com`,
      emailVerified: true,
      role,
      createdAt: old,
    })
    .returning();
  userIds.push(u.id);
  await db
    .insert(profiles)
    .values(
      role === 'user'
        ? { userId: u.id, firstName: 'Mei', lastName: 'Tanaka' }
        : { userId: u.id, firstName: 'Staff', lastName: String(n) }
    );
  return u.id;
}

async function makeFile(userId: string, s3Key?: string) {
  const [doc] = await db
    .insert(documents)
    .values({
      userId,
      fileName: 'Tanaka passport.pdf',
      fileType: 'application/pdf',
      fileSize: 4,
      s3Key: s3Key ?? `test/${tag}/${randomUUID()}.pdf`,
    })
    .returning();
  return doc as { id: string; s3Key: string };
}

/** A contract that ended in 2001, with one record of every kind. */
async function makeContract() {
  const userId = await makeUser();
  const [application] = await db
    .insert(applications)
    .values({ userId } as never)
    .returning();
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId,
      applicationId: application.id,
      status: 'rejected',
      submittedAt: old,
      createdAt: old,
      firstName: 'Mei',
      lastName: 'Tanaka',
      submissionPackS3Key: `test/${tag}/${randomUUID()}-pack.pdf`,
    })
    .returning();
  claimIds.push(claim.id);
  const file = async (documentRole: string) => {
    const doc = await makeFile(userId);
    await db
      .insert(claimDocuments)
      .values({ claimId: claim.id, documentId: doc.id, documentRole });
    return doc;
  };
  const passport = await file('passport');
  const other = await file('insurance_history');
  const oldPassport = await makeFile(userId);
  await db.insert(claimDocumentVersions).values({
    claimId: claim.id,
    documentId: oldPassport.id,
    documentRole: 'passport',
    addedAt: old,
  });
  const letter = await makeFile(userId);
  await db.insert(claimCorrespondence).values({
    claimId: claim.id,
    documentId: letter.id,
    direction: 'firm_to_atlaes',
    source: 'admin',
    receivedDate: '2001-05-01',
  } as never);
  await db.insert(invoices).values({
    claimId: claim.id,
    provider: 'none',
    taxRatePercent: '19.00',
    status: 'issued',
    voucherDate: '2001-05-01',
    grossAmount: '10.00',
    pdfS3Key: `test/${tag}/${randomUUID()}-invoice.pdf`,
  } as never);
  await db.insert(retentionClosures).values({
    claimId: claim.id,
    kind: 'rejection_final',
    closedOn: '2001-06-01',
    evidence: 'Test',
  });
  await db.insert(auditLogs).values({
    userId: manager.id,
    action: 'claim_note',
    resource: 'claim',
    resourceId: claim.id,
    details: { name: 'Mei Tanaka' },
  });
  await db.insert(staffTasks).values({
    type: 'drv_letter',
    title: 'Letter of Mei Tanaka',
    sourceType: 'correspondence',
    sourceId: claim.id,
    dueDate: '2001-06-01',
    status: 'done',
  } as never);
  return {
    userId,
    claimId: claim.id as string,
    applicationId: application.id as string,
    passport,
    oldPassport,
    other,
    letter,
  };
}

/** Everything the database holds about these ids, as text. */
async function traces(ids: string[]): Promise<string[]> {
  const tables = (await db.execute(
    sql`select table_schema || '.' || table_name as t from information_schema.tables where table_type = 'BASE TABLE' and table_schema in ('shared', 'gpr', 'claims', 'vbl')`
  )) as unknown as { t: string }[];
  const out: string[] = [];
  for (const { t } of tables) {
    // The approved item names the records by id; that is its purpose.
    if (/retention_batch_items$|retention_files$/.test(t)) continue;
    const rows = (await db.execute(
      sql`select x::text as row from ${sql.raw(t)} x where ${sql.join(
        ids.map((id) => sql`x::text like ${`%${id}%`}`),
        sql` or `
      )}`
    )) as unknown as { row: string }[];
    out.push(...rows.map((r) => `${t}: ${r.row}`));
  }
  return out;
}

/** Runs for these subjects only, approved. */
async function approved(
  subjectIds: string[],
  classes?: string[] | ((r: { subjectId: string; class: string }) => boolean)
) {
  const ids: string[] = [];
  for (const cadence of ['quarterly', 'annual'] as const) {
    const id = (await RetentionService.prepare(cadence, manager))!;
    const rows = await db
      .select()
      .from(retentionBatchItems)
      .where(
        and(
          eq(retentionBatchItems.batchId, id),
          eq(retentionBatchItems.state, 'eligible')
        )
      );
    const left: string[] = [];
    for (const r of rows)
      if (
        subjectIds.includes(r.subjectId) &&
        (typeof classes === 'function'
          ? classes(r)
          : !classes || classes.includes(r.class))
      )
        left.push(r.id);
      else await RetentionService.setAside(r.id, 'Not in this test', manager);
    if (!left.length) continue;
    // An earlier test may have set aside what this one is about.
    await RetentionService.approve(
      id,
      { expected: left, setAsideBefore: await beforeIds(id) },
      manager
    );
    ids.push(id);
  }
  return ids;
}

/** The items of a run the approval has to name, as the screen gets them. */
const beforeIds = async (id: string): Promise<string[]> =>
  (await RetentionService.batch(id)).setAsideBefore!.map((i) => i.id);

const eligibleIds = async (id: string): Promise<string[]> =>
  (await RetentionService.batch(id)).eligibleIds!;

/** 2 months for the short ones, 2 years for the long ones: both rhythms. */
const confirmPeriods = async (amount: number) => {
  for (const key of RETENTION_CLASS_KEYS)
    await PrivacyPeriodsService.save(
      key,
      { amount, confirm: true, note: 'Test' },
      manager
    );
};

async function run(batchId: string) {
  let since: string | undefined;
  for (;;) {
    const { status, body } = await call(
      'POST',
      `/deletion/batches/${batchId}`,
      {
        confirm: 'DELETE',
        since,
      }
    );
    if (status !== 200) return { status, body };
    since = body.since;
    if (!body.left) return { status, body };
  }
}
const setLive = async (on: boolean) =>
  call('PUT', '/deletion/settings', {
    kind: 'retention',
    on,
    reason: 'Test',
    confirm: 'TURN ON DELETION',
  });
const setTestData = async (on: boolean) =>
  call('PUT', '/deletion/settings', {
    kind: 'test_data',
    on,
    reason: 'Test',
    confirm: 'TURN ON TEST DATA DELETION',
  });
const logOf = async (batchIds: string[]) =>
  db
    .select()
    .from(retentionDeletions)
    .where(inArray(retentionDeletions.batchId, batchIds));
const exists = async (table: any, id: string) =>
  (await db.select().from(table).where(eq(table.id, id))).length === 1;

beforeAll(async () => {
  const token = async (role: 'manager' | 'case_manager') => {
    const id = await makeUser('admin');
    await db.insert(staffRoles).values({ userId: id, role });
    return {
      id,
      token: AuthService.generateTokens({
        userId: id,
        email: 'x@example.com',
        emailVerified: true,
        role: 'admin',
      }).accessToken,
    };
  };
  const m = await token('manager');
  manager = { id: m.id, role: 'manager' };
  managerToken = m.token;
  caseToken = (await token('case_manager')).token;
});

beforeEach(async () => {
  eraseFile.mockReset().mockResolvedValue(undefined);
  await db.delete(retentionSettings);
  await confirmPeriods(2);
});

afterAll(async () => {
  await db.delete(retentionFiles);
  await db.delete(retentionDeletions);
  await db.delete(retentionSettings);
  await db.delete(retentionBatches);
  await db.delete(privacyPeriods);
  await db
    .delete(privacyRequests)
    .where(inArray(privacyRequests.createdBy, userIds));
  await db.delete(staffTasks).where(inArray(staffTasks.sourceId, claimIds));
  await db
    .delete(contractWithdrawals)
    .where(inArray(contractWithdrawals.userId, userIds));
  await db
    .delete(friendRewards)
    .where(inArray(friendRewards.claimId, claimIds));
  for (const t of [invoices, payoutReleases])
    await db.delete(t).where(inArray(t.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(applications).where(inArray(applications.userId, userIds));
  for (const t of [documents, signatures])
    await db.delete(t).where(inArray(t.userId, userIds));
  await db.delete(profiles).where(inArray(profiles.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

it('every reference that may be empty is classified', async () => {
  // New references to a claim, an account, an application or an enquiry
  // need an entry in RULES (erase.ts): does the row go with it or stay?
  const { references } = await readCatalog(db);
  expect(references.length).toBeGreaterThan(200);
  expect(
    references
      .filter((r) => ruleFor(r) === null)
      .map((r) => `${r.child}.${r.column} → ${r.parent}`)
  ).toEqual([]);
});

describe('the switch', () => {
  it('is off by default: nothing goes, whatever else is set', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId]);
    expect(batches).toHaveLength(2);
    const before = await traces([c.claimId, c.userId]);
    expect((await call('GET', '/deletion/settings')).body.live).toEqual({
      on: false,
      changed: null,
    });
    for (const turnOff of [false, true]) {
      // Without a row, and with a row that says off.
      if (turnOff) await setLive(false);
      for (const id of batches) {
        const { status, body } = await run(id);
        expect(status).toBe(409);
        expect(body.code).toBe('live_deletion_off');
        const items = await db
          .select()
          .from(retentionBatchItems)
          .where(eq(retentionBatchItems.batchId, id));
        for (const i of items)
          expect(await deleteItem(i.id, manager)).toEqual({ state: 'off' });
      }
      const file = await call('POST', '/deletion/files/retry', {
        kind: 'retention',
        confirm: 'DELETE',
      });
      // Nothing is waiting, so nothing is tried.
      expect(file.body).toMatchObject({ deleted: 0, failed: 0 });
    }
    expect(await traces([c.claimId, c.userId])).toEqual(before);
    expect(await logOf(batches)).toEqual([]);
    expect(eraseFile).not.toHaveBeenCalled();
  });

  it('files wait as well when it is turned off in between', async () => {
    const c = await makeContract();
    const [first] = await approved([c.claimId], ['contract_identity']);
    await setLive(true);
    eraseFile.mockRejectedValue(new Error('down'));
    await run(first);
    await setLive(false);
    eraseFile.mockReset().mockResolvedValue(undefined);
    expect(await eraseWaitingFiles('retention')).toEqual({
      deleted: 0,
      failed: 0,
      off: true,
    });
    expect(eraseFile).not.toHaveBeenCalled();
    await db.delete(retentionFiles);
  });

  it('is for managers, with a reason and the typed words', async () => {
    const put = (body: object, token?: string) =>
      call('PUT', '/deletion/settings', body, token);
    const good = {
      kind: 'retention',
      on: true,
      reason: 'Agreed',
      confirm: 'TURN ON DELETION',
    };
    expect((await put(good, caseToken)).status).toBe(403);
    expect((await put({ ...good, confirm: 'yes' })).status).toBe(400);
    expect((await put({ ...good, reason: ' ' })).status).toBe(400);
    expect((await call('GET', '/deletion/settings')).body.live.on).toBe(false);
    expect((await put(good)).body.changed).toMatchObject({
      on: true,
      changed: { reason: 'Agreed', by: { id: manager.id } },
    });
    const id = randomUUID();
    for (const [method, path] of [
      ['GET', '/deletion/settings'],
      ['GET', `/deletion/batches/${id}`],
      ['POST', `/deletion/batches/${id}`],
      ['POST', '/deletion/files/retry'],
    ])
      expect(
        (
          await call(
            method,
            path,
            method === 'GET' ? undefined : { confirm: 'DELETE' },
            caseToken
          )
        ).status
      ).toBe(403);
  });
});

it('every list of ids is known', async () => {
  // A list has no reference in the database: ID_LISTS (erase.ts) says
  // whether it holds documents that another claim may still use.
  const rows = (await db.execute(
    sql`select table_schema || '.' || table_name || '.' || column_name as c
        from information_schema.columns
        where table_schema in ('shared', 'gpr', 'claims', 'vbl')
          and column_name like '%\\_ids' order by 1`
  )) as unknown as { c: string }[];
  expect(rows.map((r) => r.c).sort()).toEqual(ID_LISTS);
});

describe('two switches', () => {
  it('neither turns the other on, and bad input turns nothing on', async () => {
    const both = async () => {
      const { live, testData } = (await call('GET', '/deletion/settings')).body;
      return [live.on, testData.on];
    };
    const put = (body: unknown) =>
      call('PUT', '/deletion/settings', body as object);
    const good = {
      kind: 'retention',
      on: true,
      reason: 'x',
      confirm: 'TURN ON DELETION',
    };
    for (const body of [
      { data: good },
      [good],
      {},
      { ...good, on: 'true' },
      { ...good, on: 1 },
      { ...good, kind: undefined },
      { ...good, kind: 'all' },
      // The words of the other switch.
      { ...good, kind: 'test_data' },
      { ...good, confirm: 'TURN ON TEST DATA DELETION' },
    ])
      expect((await put(body)).status).toBe(400);
    expect(await both()).toEqual([false, false]);
    await setTestData(true);
    expect(await both()).toEqual([false, true]);
    const c = await makeContract();
    const [batch] = await approved([c.claimId], ['contract_identity']);
    expect((await run(batch)).body.code).toBe('live_deletion_off');
    expect(await exists(documents, c.passport.id)).toBe(true);
    await setLive(true);
    await setTestData(false);
    expect(await both()).toEqual([true, false]);
  });

  it('files are tried again only under their own switch', async () => {
    const waiting = async (kind: 'retention' | 'test_data') => {
      const [d] = await db
        .insert(retentionDeletions)
        .values({ kind, result: 'deleted', files: 1, deletedAt: old } as never)
        .returning();
      await db.insert(retentionFiles).values({
        deletionId: d.id,
        objectKey: `test/${tag}/${kind}`,
      } as never);
    };
    await waiting('retention');
    await waiting('test_data');
    await setTestData(true);
    const retry = (kind: string, token?: string) =>
      call('POST', '/deletion/files/retry', { kind, confirm: 'DELETE' }, token);
    expect((await retry('retention')).body.code).toBe('live_deletion_off');
    expect((await retry('test_data', caseToken)).status).toBe(403);
    expect((await call('GET', '/deletion/settings')).body.filesWaiting).toEqual(
      { retention: 1, test_data: 1 }
    );
    expect((await retry('test_data')).body).toMatchObject({
      deleted: 1,
      filesWaiting: 0,
    });
    expect(eraseFile.mock.calls).toEqual([[`test/${tag}/test_data`]]);
    await db.delete(retentionFiles);
    await db.delete(retentionDeletions);
  });
});

/** Something open on a claim; `settle` ends it. */
const release = async (claimId: string) =>
  (
    await db
      .insert(payoutReleases)
      .values({
        claimId,
        status: 'paid',
        amountReceivedEur: '100.00',
        valueDate: '2001-01-05',
        feeEur: '10.00',
        lawFirmFeeEur: '1.00',
        atlaesShareEur: '9.00',
        clientAmountEur: '90.00',
        createdAt: old,
      } as never)
      .returning()
  )[0].id as string;
const rejection = async (claimId: string, set: object = {}) =>
  (
    await db
      .insert(drvRejections)
      .values({
        claimId,
        state: 'recorded',
        disposition: 'no_objection',
        decisionDate: '2001-05-01',
        ...set,
      } as never)
      .returning()
  )[0].id as string;
const add = (table: any, values: object) =>
  db.insert(table).values(values as never);
const change = (table: any, claimId: string, set: object) =>
  db
    .update(table)
    .set(set as never)
    .where(eq(table.claimId, claimId));
type Case = [
  OpenMatter,
  string,
  (id: string) => Promise<unknown>,
  (id: string) => Promise<unknown>,
];
const objection = (state: string): Case => [
  'objection_open',
  state,
  async (claimId) =>
    add(drvObjections, {
      rejectionId: await rejection(claimId, {
        disposition: 'objection_submitted',
      }),
      state,
    }),
  () =>
    db
      .update(drvObjections)
      .set({ state: 'resolved', outcome: 'rejected' } as never)
      .where(eq(drvObjections.state, state as never)),
];
const refiling = (state: string): Case => [
  'refiling_open',
  state,
  async (claimId) =>
    add(claimRefilings, {
      claimId,
      rejectionId: await rejection(claimId),
      state,
      createdAt: old,
    }),
  async (claimId) => {
    await change(claimRefilings, claimId, { state: 'filed' });
    await rejection(claimId);
  },
];
const unmatched = (label: string, names: (id: string) => object): Case => {
  const letterId = randomUUID();
  return [
    'letter_unmatched',
    label,
    (claimId) =>
      add(lawFirmLetters, {
        id: letterId,
        fileName: 'letter.pdf',
        fileType: 'application/pdf',
        fileSize: 1,
        fileSha256: letterId.replace(/-/g, '').repeat(2),
        s3Key: `test/${tag}/${letterId}.pdf`,
        status: 'needs_review',
        ocrStatus: 'done',
        matchReason: 'ambiguous',
        createdAt: old,
        ...names(claimId),
      }),
    () => db.delete(lawFirmLetters).where(eq(lawFirmLetters.id, letterId)),
  ];
};
const questionnaire = async (claimId: string, state: string) => {
  const [request] = await db
    .insert(clientRequests)
    .values({
      claimId,
      kind: 'other',
      text: 'Test',
      button: 'Test',
      accepts: 'children',
      state,
    } as never)
    .returning();
  const [q] = await db
    .insert(childRaisingQuestionnaires)
    .values({ claimId, requestId: request.id, answers: {} } as never)
    .returning();
  return q.id as string;
};
const childForm = (questionnaireId: string, set: object) =>
  add(childRaisingForms, {
    questionnaireId,
    formKey: 'v0800',
    kind: 'v0800',
    version: 1,
    state: 'waiting',
    content: {},
    contentHash: 'x',
    ...set,
  });
const reward = async (claimId: string, set: object = {}) =>
  (
    await db
      .insert(friendRewards)
      .values({
        claimId,
        amountCents: 5000,
        minRefundCents: 800000,
        refundCents: 900000,
        status: 'approved',
        earnedAt: old,
        ...set,
      } as never)
      .returning()
  )[0].id as string;
const OPEN_CASES: Case[] = [
  [
    'clarification_open',
    'with the client',
    (claimId) => add(clarifications, { claimId, state: 'with_customer' }),
    (id) => change(clarifications, id, { state: 'ended' }),
  ],
  [
    'clarification_open',
    'the client says the decision is not right',
    (claimId) =>
      add(clarifications, { claimId, state: 'ended', discrepancyAt: old }),
    (id) => change(clarifications, id, { discrepancySettledAt: old }),
  ],
  [
    'child_raising_open',
    'with the client',
    (id) => questionnaire(id, 'open'),
    (id) => change(clientRequests, id, { state: 'accepted' }),
  ],
  [
    'child_raising_open',
    'a form waits for the signature',
    async (id) => childForm(await questionnaire(id, 'accepted'), {}),
    () => db.update(childRaisingForms).set({ state: 'authorised' } as never),
  ],
  [
    'service_check_open',
    '',
    async (claimId) => {
      const [c] = await db
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId));
      return add(serviceChecks, {
        claimId,
        userId: c.userId,
        requestedVia: 'staff',
      });
    },
    (id) => change(serviceChecks, id, { closedAt: old }),
  ],
  [
    'inactive_review_open',
    '',
    (claimId) =>
      add(inactiveOrderReviews, {
        claimId,
        owedSince: '2001-01-01',
        countedFrom: '2001-01-01',
        months: 24,
      }),
    (id) => change(inactiveOrderReviews, id, { state: 'decided' }),
  ],
  [
    'friend_reward_open',
    'not paid',
    (id) => reward(id),
    (id) => change(friendRewards, id, { settledOn: '2001-06-01' }),
  ],
  [
    'friend_reward_open',
    'may have to be paid back',
    (id) => reward(id, { settledOn: '2001-06-01', recovery: 'open' }),
    (id) => change(friendRewards, id, { recovery: 'keep' }),
  ],
  [
    'partner_hold_open',
    '',
    (claimId) =>
      add(partnerHolds, { claimId, reason: 'Test', source: 'staff' }),
    (id) => change(partnerHolds, id, { resolvedAt: old }),
  ],
  objection('preparing'),
  objection('pending'),
  [
    'rejection_open',
    'not confirmed',
    (id) => rejection(id, { state: 'possible' }),
    (id) => change(drvRejections, id, { state: 'dismissed' }),
  ],
  [
    'rejection_open',
    'not decided',
    (id) => rejection(id, { disposition: null }),
    (id) => change(drvRejections, id, { disposition: 'no_objection' }),
  ],
  [
    'rejection_open',
    'the deadline runs',
    (id) => rejection(id, { objectionDeadline: '2999-01-01' }),
    (id) => change(drvRejections, id, { objectionDeadline: '2001-06-01' }),
  ],
  refiling('preparing'),
  refiling('filed'),
  [
    'refiling_open',
    'planned',
    (id) => rejection(id, { nextAction: 'schedule_resubmission' }),
    (id) => change(drvRejections, id, { nextAction: 'explain_close' }),
  ],
  [
    'return_open',
    'returned payment',
    async (claimId) =>
      add(payoutReturns, {
        claimId,
        releaseId: await release(claimId),
        leg: 'line',
        instructionVersion: 1,
        sentEur: '90.00',
        source: 'staff',
        reason: 'Test',
      }),
    (id) => change(payoutReturns, id, { closedAt: old }),
  ],
  [
    'return_open',
    'reported transfer',
    async (claimId) =>
      add(payoutTransferReports, {
        claimId,
        releaseId: await release(claimId),
        lineId: randomUUID(),
        kind: 'transfer',
        part: 1,
        parts: 1,
        amount: '90.00',
        paidOn: '2001-01-06',
      }),
    (id) => change(payoutTransferReports, id, { resolvedAt: old }),
  ],
  [
    'release_hold',
    '',
    async (claimId) =>
      add(payoutReleaseHolds, {
        claimId,
        releaseId: await release(claimId),
        kind: 'other',
        reason: 'Test',
      }),
    (id) => change(payoutReleaseHolds, id, { liftedAt: old }),
  ],
  [
    'correction_hold',
    '',
    (claimId) =>
      add(correctionHolds, {
        claimId,
        reason: 'Test',
        filingState: 'released',
      }),
    (id) => change(correctionHolds, id, { endedAt: old, endKind: 'settled' }),
  ],
  [
    'complaint_open',
    'sent, no answer',
    (claimId) =>
      add(officeComplaints, {
        claimId,
        decision: 'file',
        status: 'sent',
        reason: 'Test',
        sentOn: '2001-05-02',
      }),
    (id) => rejection(id, { decisionDate: '2001-05-20' }),
  ],
  [
    'withdrawal_open',
    '',
    async (claimId) => {
      const [c] = await db
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId));
      return add(contractWithdrawals, {
        claimId,
        userId: c.userId,
        policyVersion: 'x',
        declarationText: 'x',
        receivedAt: old,
      });
    },
    (claimId) =>
      add(retentionClosures, {
        claimId,
        kind: 'withdrawal',
        closedOn: '2001-06-02',
        evidence: 'Test',
      }),
  ],
  ...(['open', 'received'] as const).map(
    (state): Case => [
      'client_request_open',
      state,
      (claimId) =>
        add(clientRequests, {
          claimId,
          kind: 'other',
          text: 'Test',
          button: 'Test',
          state,
        }),
      (id) => change(clientRequests, id, { state: 'closed' }),
    ]
  ),
  ...(['claimId', 'sourceId'] as const).map(
    (by): Case => [
      'staff_task_open',
      by,
      (id) =>
        add(staffTasks, {
          type: 'drv_letter',
          title: 'Test',
          sourceType: 'claim',
          sourceId: 'x',
          [by]: id,
          dueDate: '2001-06-01',
        }),
      (id) =>
        db
          .update(staffTasks)
          .set({ status: 'done' } as never)
          .where(eq(staffTasks[by], id)),
    ]
  ),
  [
    'letter_action_open',
    '',
    async (claimId) => {
      const [letter] = await db
        .insert(lawFirmLetters)
        .values({
          claimId,
          createdAt: old,
          fileName: 'letter.pdf',
          s3Key: `test/${tag}/${randomUUID()}.pdf`,
          fileSize: 1,
          fileType: 'application/pdf',
          fileSha256: randomUUID(),
          status: 'filed',
          ocrStatus: 'done',
          matchReason: 'manual',
        } as never)
        .returning();
      return add(letterActions, {
        claimId,
        letterId: letter.id,
        kind: 'other',
        title: 'Test',
      });
    },
    (id) => change(letterActions, id, { status: 'done' }),
  ],
  [
    'internal_review_open',
    '',
    (claimId) =>
      add(internalReviews, { claimId, state: 'open', question: 'Test' }),
    (id) => change(internalReviews, id, { state: 'recorded' }),
  ],
  ...(['open', 'sending'] as const).map(
    (status): Case => [
      'client_update_open',
      status,
      (claimId) =>
        add(clientUpdateTasks, {
          claimId,
          kind: 'milestone',
          trigger: 'day_30',
          assignedTo: manager.id,
          dueDate: '2001-06-01',
          status,
        }),
      (id) => change(clientUpdateTasks, id, { status: 'cancelled' }),
    ]
  ),
  [
    'signature_waiting',
    '',
    (claimId) =>
      add(documentAuthorisations, {
        claimId,
        paper: 'a1310',
        version: 1,
        state: 'waiting',
        source: 'online',
        details: {},
      }),
    (id) => change(documentAuthorisations, id, { state: 'superseded' }),
  ],
  unmatched('only a candidate', (id) => ({
    candidateClaimIds: [randomUUID(), id],
  })),
  unmatched('handed in for the claim', (id) => ({ knownClaimId: id })),
];

describe('something open protects a claim', () => {
  it('every entry of the list has a test', () => {
    expect([...new Set(OPEN_CASES.map((c) => c[0]))].sort()).toEqual(
      Object.keys(OPEN_MATTERS).sort()
    );
  });

  it.each(OPEN_CASES)('%s %s', async (matter, _, open, settle) => {
    const c = await makeContract();
    expect((await openMatters(db)).get(c.claimId)).toBeUndefined();
    // Opened after the approval: the run leaves everything.
    const batches = await approved([c.claimId]);
    expect(batches).toHaveLength(2);
    await setLive(true);
    await open(c.claimId);
    const before = await traces([c.claimId]);
    for (const id of batches) {
      const { deletion } = (await run(id)).body;
      expect(deletion).toMatchObject({ deleted: 0, failed: 0 });
      for (const l of deletion.log) expect(l.reasons).toContain(matter);
    }
    expect(await traces([c.claimId])).toEqual(before);
    // The next trial run leaves it out, with the reason for the screen.
    for (const cadence of ['quarterly', 'annual'] as const) {
      const id = await RetentionService.prepare(cadence, manager);
      const items = await db
        .select()
        .from(retentionBatchItems)
        .where(
          and(
            eq(retentionBatchItems.batchId, id!),
            eq(retentionBatchItems.subjectId, c.claimId)
          )
        );
      expect(items.length).toBeGreaterThan(0);
      for (const i of items) {
        expect(i.state).toBe('excluded');
        expect(i.reasons).toContain(matter);
      }
    }
    await settle(c.claimId);
    expect((await openMatters(db)).get(c.claimId)).toBeUndefined();
  });
});

describe('a second application that was given up', () => {
  const url = (id: string) => `/retention/claims/${id}`;
  const giveUp = (id: string, set: object = {}, token?: string) =>
    call(
      'POST',
      `${url(id)}/given-up`,
      { on: '2001-07-01', evidence: 'Letter of the client', ...set },
      token
    );
  const prepared = (claimId: string, set: object = {}) =>
    rejection(claimId).then((rejectionId) =>
      add(claimRefilings, { claimId, rejectionId, updatedAt: old, ...set })
    );

  it.each([
    ['filed', (id: string) => prepared(id, { state: 'filed' })],
    ['prepared', (id: string) => prepared(id)],
    [
      'planned',
      (id: string) => rejection(id, { nextAction: 'schedule_resubmission' }),
    ],
  ])('%s: protects until a manager records it', async (_, open) => {
    const c = await makeContract();
    await open(c.claimId);
    // The claim page says why.
    expect((await call('GET', url(c.claimId))).body).toMatchObject({
      open: ['refiling_open'],
      givenUp: [],
    });
    expect((await giveUp(c.claimId, {}, caseToken)).status).toBe(403);
    expect((await giveUp(c.claimId, { evidence: ' ' })).status).toBe(400);
    expect((await giveUp(c.claimId, { on: '2999-01-01' })).status).toBe(400);
    const saved = await giveUp(c.claimId);
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({
      open: [],
      givenUp: [{ on: '2001-07-01', evidence: 'Letter of the client' }],
    });
    expect((await openMatters(db)).get(c.claimId)).toBeUndefined();
    // Nothing is open any more: a second entry makes no sense.
    expect((await giveUp(c.claimId)).status).toBe(409);
    const id = saved.body.givenUp[0].id;
    const back = await call('POST', `/retention/given-up/${id}/withdraw`, {
      reason: 'Wrong claim',
    });
    expect(back.body).toMatchObject({
      open: ['refiling_open'],
      givenUp: [{ withdrawn: { reason: 'Wrong claim' } }],
    });
    await giveUp(c.claimId);
    const batches = await approved([c.claimId]);
    await setLive(true);
    for (const b of batches) await run(b);
    expect(await exists(claimsTable, c.claimId)).toBe(false);
  });

  it('work on it afterwards protects the claim again', async () => {
    const c = await makeContract();
    await prepared(c.claimId);
    await giveUp(c.claimId);
    await change(claimRefilings, c.claimId, {
      updatedAt: new Date(Date.now() + 1000),
    });
    expect((await openMatters(db)).get(c.claimId)).toEqual(['refiling_open']);
  });

  it('not while the law firm has the file', async () => {
    const c = await makeContract();
    await prepared(c.claimId, { state: 'released' });
    expect((await giveUp(c.claimId)).body.code).toBe('released');
    // Also not with an entry made before the release.
    await add(retentionGivenUp, {
      claimId: c.claimId,
      givenUpOn: '2001-07-01',
      evidence: 'Test',
    });
    expect((await openMatters(db)).get(c.claimId)).toEqual(['refiling_open']);
  });
});

describe('what another claim still uses', () => {
  /** A second claim of the same person, not finished. */
  async function second(c: Awaited<ReturnType<typeof makeContract>>, set = {}) {
    const [claim] = await db
      .insert(claimsTable)
      .values({
        userId: c.userId,
        caseType: 'drv_refund',
        status: 'submitted',
        firstName: 'Mei',
        lastName: 'Tanaka',
        iban: 'TEST-IBAN',
        ...set,
      } as never)
      .returning();
    claimIds.push(claim.id);
    return claim.id as string;
  }
  type Contract = Awaited<ReturnType<typeof makeContract>>;
  const SHARED: [
    string,
    any,
    (c: Contract, other: string) => Promise<string>,
  ][] = [
    [
      'a passport file',
      documents,
      async (c, claimId) => {
        await add(claimDocuments, {
          claimId,
          documentId: c.passport.id,
          documentRole: 'passport',
        });
        return c.passport.id;
      },
    ],
    [
      'an earlier version of a file',
      documents,
      async (c, claimId) => {
        await add(claimDocumentVersions, {
          claimId,
          documentId: c.other.id,
          documentRole: 'passport',
          addedAt: old,
        });
        return c.other.id;
      },
    ],
    [
      'the file of a letter',
      documents,
      async (c, claimId) => {
        await add(claimCorrespondence, {
          claimId,
          documentId: c.letter.id,
          direction: 'firm_to_atlaes',
          source: 'admin',
          receivedDate: '2026-05-01',
        });
        return c.letter.id;
      },
    ],
    [
      'a file in the list of a second application',
      documents,
      async (c, claimId) => {
        await add(claimRefilings, {
          claimId,
          rejectionId: await rejection(claimId),
          documentIds: [c.passport.id],
        });
        return c.passport.id;
      },
    ],
    [
      'the application',
      applications,
      async (c, claimId) => {
        await db
          .update(claimsTable)
          .set({ applicationId: c.applicationId })
          .where(eq(claimsTable.id, claimId));
        return c.applicationId;
      },
    ],
    [
      'the signature',
      signatures,
      async (c, claimId) => {
        const [s] = await db
          .insert(signatures)
          .values({
            userId: c.userId,
            signatureData: 'x',
            s3Key: `test/${tag}/${randomUUID()}.png`,
          } as never)
          .returning();
        await db
          .update(claimsTable)
          .set({ signatureId: s.id })
          .where(inArray(claimsTable.id, [c.claimId, claimId]));
        return s.id;
      },
    ],
  ];

  it.each(SHARED)('stays: %s', async (_, table, share) => {
    const c = await makeContract();
    const other = await second(c);
    const id = await share(c, other);
    const before = await db.execute(
      sql`select x::text as t from claims.claims x where id = ${other}`
    );
    const batches = await approved([c.claimId]);
    await setLive(true);
    for (const b of batches)
      expect((await run(b)).body.deletion).toMatchObject({
        skipped: 0,
        failed: 0,
      });
    expect(await exists(claimsTable, c.claimId)).toBe(false);
    const [kept] = await db.select().from(table).where(eq(table.id, id));
    expect(kept).toBeTruthy();
    expect(eraseFile.mock.calls.flat()).not.toContain(kept.s3Key ?? 'none');
    // The other claim to the letter, with its bank details.
    expect(
      await db.execute(
        sql`select x::text as t from claims.claims x where id = ${other}`
      )
    ).toEqual(before);
    expect((await logOf(batches)).flatMap((l) => l.reasons)).toContain(
      'shared_kept'
    );
  });

  it('goes with the last claim that used it', async () => {
    const c = await makeContract();
    const other = await second(c, {
      status: 'rejected',
      submittedAt: old,
      createdAt: old,
    });
    await add(claimDocuments, {
      claimId: other,
      documentId: c.passport.id,
      documentRole: 'passport',
    });
    await add(retentionClosures, {
      claimId: other,
      kind: 'rejection_final',
      closedOn: '2001-06-01',
      evidence: 'Test',
    });
    const batches = await approved([c.claimId, other]);
    await setLive(true);
    for (const b of batches) await run(b);
    for (const id of [c.claimId, other])
      expect(await exists(claimsTable, id)).toBe(false);
    expect(await exists(documents, c.passport.id)).toBe(false);
    expect(eraseFile.mock.calls.flat()).toContain(c.passport.s3Key);
  });

  describe('a passport of two claims, both set aside before', () => {
    async function two() {
      const c = await makeContract();
      const other = await second(c, {
        status: 'rejected',
        submittedAt: old,
        createdAt: old,
      });
      await add(claimDocuments, {
        claimId: other,
        documentId: c.passport.id,
        documentRole: 'passport',
      });
      await add(retentionClosures, {
        claimId: other,
        kind: 'rejection_final',
        closedOn: '2001-06-01',
        evidence: 'Test',
      });
      const claims = [c.claimId, other];
      const identity = async (batch: string) =>
        db
          .select()
          .from(retentionBatchItems)
          .where(
            and(
              eq(retentionBatchItems.batchId, batch),
              inArray(retentionBatchItems.subjectId, claims),
              eq(retentionBatchItems.class, 'contract_identity')
            )
          );
      const b = (await RetentionService.prepare('quarterly', manager))!;
      for (const i of await identity(b))
        await RetentionService.setAside(i.id, 'Court case', manager);
      await RetentionService.dismiss(b, 'Not used', manager);
      await setLive(true);
      return { c, other, claims, identity };
    }
    const entries = async (batches: string[]) =>
      (
        await Promise.all(batches.map((b) => RetentionDeleteService.view(b)))
      ).flatMap((v) => v.log);

    it('goes when both are confirmed', async () => {
      const { c, claims } = await two();
      const batches = await approved(claims);
      for (const b of batches) await run(b);
      for (const id of claims)
        expect(await exists(claimsTable, id)).toBe(false);
      expect(await exists(documents, c.passport.id)).toBe(false);
      expect(eraseFile.mock.calls.flat()).toContain(c.passport.s3Key);
      const log = await entries(batches);
      expect(new Set(log.map((l) => l.result))).toEqual(new Set(['deleted']));
      expect(log.every((l) => l.kept === null)).toBe(true);
    });

    it('stays when one is confirmed, and goes in a second run', async () => {
      const { c, other, identity } = await two();
      // The claim that lists the passport goes first.
      const first = await approved([c.claimId], ['contract_identity']);
      await run(first[0]);
      expect(await exists(documents, c.passport.id)).toBe(true);
      expect(eraseFile.mock.calls.flat()).not.toContain(c.passport.s3Key);
      const view = await RetentionDeleteService.view(first[0]);
      expect(view).toMatchObject({ approved: 1, deleted: 0, partly: 1 });
      expect(view.log[0]).toMatchObject({
        result: 'partly',
        reasons: [],
        kept: { records: 1, claims: [other] },
      });
      expect(await RetentionService.batch(first[0])).toMatchObject({
        deleted: 0,
        deletedPartly: 1,
      });

      const next = await approved([other], ['contract_identity']);
      expect(
        (await identity(next[0])).find(
          (i: { subjectId: string }) => i.subjectId === other
        )!.setAsideAt
      ).not.toBeNull();
      await run(next[0]);
      expect(await exists(documents, c.passport.id)).toBe(false);
      expect(eraseFile.mock.calls.flat()).toContain(c.passport.s3Key);
      expect(await entries([...first, ...next])).toMatchObject([
        { result: 'deleted', reasons: ['shared_gone'], kept: null },
        { result: 'deleted', reasons: [], kept: null },
      ]);
    });

    it('stays when its own confirmation is missing, and says so', async () => {
      const { c, claims, identity } = await two();
      const batches = await approved(claims, ['contract_identity']);
      const items = await identity(batches[0]);
      const lister = items.find((i: { records: unknown }) =>
        JSON.stringify(i.records).includes(c.passport.id)
      )!;
      const last = items.find((i: { id: string }) => i.id !== lister.id)!;
      expect((await deleteItem(lister.id, manager)).state).toBe('deleted');
      await db
        .update(retentionBatchItems)
        .set({ setAsideReason: null, setAsideBy: null, setAsideAt: null })
        .where(eq(retentionBatchItems.id, lister.id));
      expect((await deleteItem(last.id, manager)).state).toBe('deleted');
      expect(await exists(documents, c.passport.id)).toBe(true);
      const log = await entries(batches);
      expect(log.find((l) => l.itemId === lister.id)).toMatchObject({
        result: 'partly',
        kept: { records: 1, claims: [] },
      });
      expect(log.find((l) => l.itemId === last.id)).toMatchObject({
        result: 'partly',
        reasons: [],
        kept: { records: 1, claims: [] },
      });
      const stored = await logOf(batches);
      const code = `unconfirmed_kept:shared.documents:${c.passport.id}`;
      expect(stored.find((l) => l.itemId === last.id)!.reasons).toEqual([code]);

      // Deleted later, whatever the way: both items follow the facts.
      await db.delete(documents).where(eq(documents.id, c.passport.id));
      expect(await RetentionDeleteService.view(batches[0])).toMatchObject({
        deleted: 2,
        partly: 0,
      });
      expect(await RetentionService.batch(batches[0])).toMatchObject({
        deleted: 2,
        deletedPartly: 0,
      });
      for (const l of await entries(batches))
        expect(l).toMatchObject({
          result: 'deleted',
          reasons: ['shared_gone'],
          kept: null,
        });
      // The history stays in the log.
      expect(await logOf(batches)).toEqual(stored);
    });
  });

  describe('a passport that only a later run lists', () => {
    /** Run 1 without the passport, because of a hold; run 2 lists it. */
    async function runs() {
      const c = await makeContract();
      const other = await second(c, {
        status: 'rejected',
        submittedAt: old,
        createdAt: old,
      });
      await add(claimDocuments, {
        claimId: other,
        documentId: c.passport.id,
        documentRole: 'passport',
      });
      await add(retentionClosures, {
        claimId: other,
        kind: 'rejection_final',
        closedOn: '2001-06-01',
        evidence: 'Test',
      });
      const hold = await RetentionService.placeHold(
        {
          subject: { type: 'claim', id: other },
          kind: 'dispute',
          reason: 'Test',
        },
        manager
      );
      const only = ['contract_identity'];
      const [one] = await approved([c.claimId], only);
      await RetentionService.releaseHold(hold.id, 'Over', manager);
      const two = (await RetentionService.prepare('quarterly', manager))!;
      const items = async (batch: string) =>
        (
          await db
            .select()
            .from(retentionBatchItems)
            .where(
              and(
                eq(retentionBatchItems.batchId, batch),
                inArray(retentionBatchItems.subjectId, [c.claimId, other]),
                eq(retentionBatchItems.class, 'contract_identity')
              )
            )
        ).map((i: { records: unknown }) => ({
          ...i,
          lists: JSON.stringify(i.records).includes(c.passport.id),
        }));
      const of = (rows: any[], id: string) =>
        rows.find((i) => i.subjectId === id && i.state !== 'excluded');
      const first = of(await items(one), c.claimId);
      const a2 = of(await items(two), c.claimId);
      const b2 = of(await items(two), other);
      // The scenario: otherwise this proves nothing.
      expect([first.lists, a2.lists, b2.lists]).toEqual([false, true, false]);
      const approve = async () =>
        RetentionService.approve(
          two,
          {
            expected: await eligibleIds(two),
            setAsideBefore: await beforeIds(two),
          },
          manager
        );
      await setLive(true);
      return { c, two, first, a2, b2, approve };
    }

    it('goes with the last claim when the item that lists it is approved', async () => {
      const { c, two, first, b2, approve } = await runs();
      await approve();
      expect((await deleteItem(first.id, manager)).state).toBe('deleted');
      expect(await exists(documents, c.passport.id)).toBe(true);
      expect((await deleteItem(b2.id, manager)).state).toBe('deleted');
      expect(await exists(documents, c.passport.id)).toBe(false);
      const { log } = await RetentionDeleteService.view(two);
      expect(log.find((l) => l.itemId === b2.id)).toMatchObject({
        result: 'deleted',
        reasons: [],
        kept: null,
      });
    });

    it('stays when that item is not approved, and the last item says so', async () => {
      const { c, two, first, a2, b2, approve } = await runs();
      await approve();
      // As if it had been left out of the approval.
      await db
        .update(retentionBatchItems)
        .set({ state: 'eligible' })
        .where(eq(retentionBatchItems.id, a2.id));
      expect((await deleteItem(first.id, manager)).state).toBe('deleted');
      expect(await deleteItem(b2.id, manager)).toMatchObject({
        state: 'deleted',
        kept: true,
      });
      expect(await exists(documents, c.passport.id)).toBe(true);
      const view = await RetentionDeleteService.view(two);
      expect(view.log.find((l) => l.itemId === b2.id)).toMatchObject({
        result: 'partly',
        kept: { records: 1, claims: [] },
      });
    });
  });

  // Which claim the rules read first decides under which one a shared
  // record is listed.
  describe.each(['first', 'second'])('read last: the %s claim', (last) => {
    async function sharing() {
      const c = await makeContract();
      const [s] = await db
        .insert(signatures)
        .values({
          userId: c.userId,
          signatureData: 'x',
          s3Key: `test/${tag}/${randomUUID()}.png`,
        } as never)
        .returning();
      const other = await second(c, {
        status: 'rejected',
        submittedAt: old,
        createdAt: old,
        applicationId: c.applicationId,
        signatureId: s.id,
      });
      await add(retentionClosures, {
        claimId: other,
        kind: 'rejection_final',
        closedOn: '2001-06-01',
        evidence: 'Test',
      });
      await add(claimDocuments, {
        claimId: other,
        documentId: c.passport.id,
        documentRole: 'passport',
      });
      const touch = (id: string) =>
        db
          .update(claimsTable)
          .set({ signatureId: s.id })
          .where(eq(claimsTable.id, id));
      for (const id of last === 'first'
        ? [other, c.claimId]
        : [c.claimId, other])
        await touch(id);
      const left = async () => ({
        signature: await exists(signatures, s.id),
        application: await exists(applications, c.applicationId),
        passport: await exists(documents, c.passport.id),
      });
      return { c, other, s, left };
    }

    it.each([
      [['contract_identity']],
      [['accounting']],
      [['contract_case']],
      [['contract_identity', 'accounting']],
      [['accounting', 'contract_case']],
      [['contract_identity', 'accounting', 'contract_case']],
      [['contract_identity', 'contract_correspondence']],
      [['contract_correspondence']],
    ])(
      'what a manager set aside stays when only this is approved: %s',
      async (classes) => {
        const { c, other, s, left } = await sharing();
        await setLive(true);
        for (const b of await approved([other])) await run(b);
        expect(await exists(claimsTable, other)).toBe(false);
        expect(await left()).toEqual({
          signature: true,
          application: true,
          passport: true,
        });
        for (const b of await approved([c.claimId], classes)) await run(b);
        expect(await exists(claimsTable, c.claimId)).toBe(true);
        expect(await left()).toEqual({
          signature: true,
          application: !classes.includes('contract_case'),
          passport: !classes.includes('contract_identity'),
        });
        expect(eraseFile.mock.calls.flat()).not.toContain(s.s3Key);
      }
    );

    it('all approved: everything goes in one run', async () => {
      const { c, other, s, left } = await sharing();
      await setLive(true);
      for (const b of await approved([other])) await run(b);
      const batches = await approved([c.claimId]);
      for (const b of batches) await run(b);
      expect((await logOf(batches)).map((l) => l.result)).toEqual(
        (await logOf(batches)).map(() => 'deleted')
      );
      expect(await exists(claimsTable, c.claimId)).toBe(false);
      expect(await left()).toEqual({
        signature: false,
        application: false,
        passport: false,
      });
      expect(eraseFile.mock.calls.flat()).toContain(s.s3Key);
    });

    it('both in one run: what is set aside for one of them stays', async () => {
      const { c, other, s, left } = await sharing();
      const batches = await approved(
        [c.claimId, other],
        (r) => r.subjectId === other || r.class === 'contract_identity'
      );
      await setLive(true);
      // Again, as a manager would after the first round.
      for (const b of [...batches, ...batches]) await run(b);
      expect(await exists(claimsTable, c.claimId)).toBe(true);
      expect(await left()).toMatchObject({
        signature: true,
        application: true,
      });
      expect(eraseFile.mock.calls.flat()).not.toContain(s.s3Key);
    });
  });

  it('set aside in a later run: the older approval does not count', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId]);
    await approved([]);
    await setLive(true);
    const before = await traces([c.claimId]);
    for (const b of batches) await run(b);
    const log = await logOf(batches);
    expect(log.map((l) => l.result)).toEqual(log.map(() => 'skipped'));
    expect(log.flatMap((l) => l.reasons)).toContain('set_aside');
    expect(await traces([c.claimId])).toEqual(before);
  });

  describe('set aside in an older run that is still open', () => {
    /** Run 1 stays open, run 2 is approved. */
    async function twoRuns() {
      const c = await makeContract();
      const older = (await RetentionService.prepare('annual', manager))!;
      const quarterly = (await RetentionService.prepare('quarterly', manager))!;
      const items = await db
        .select()
        .from(retentionBatchItems)
        .where(
          and(
            inArray(retentionBatchItems.batchId, [older, quarterly]),
            eq(retentionBatchItems.subjectId, c.claimId)
          )
        );
      expect(items.length).toBeGreaterThan(1);
      const batches = await approved([c.claimId]);
      await setLive(true);
      return { c, items, batches };
    }
    const approvedItem = async (batches: string[], key: string) =>
      (
        await db
          .select()
          .from(retentionBatchItems)
          .where(
            and(
              inArray(retentionBatchItems.batchId, batches),
              eq(retentionBatchItems.itemKey, key)
            )
          )
      )[0].id;
    const later = () => new Promise((r) => setTimeout(r, 300));
    /** Holds the row until `go`; the work waits for it. */
    async function held(row: any) {
      let go = () => {};
      const wait = new Promise<void>((r) => (go = r));
      let locked = () => {};
      const ready = new Promise<void>((r) => (locked = r));
      const done = db.transaction(async (tx: any) => {
        await tx.execute(row);
        locked();
        await wait;
      });
      await ready;
      return async () => {
        go();
        await done;
      };
    }

    it('after the approval of the newer one: everything stays', async () => {
      const { c, items, batches } = await twoRuns();
      for (const i of items)
        await RetentionService.setAside(i.id, 'Keep this', manager);
      const before = await traces([c.claimId]);
      for (const b of batches) await run(b);
      const log = await logOf(batches);
      expect(log.map((l) => l.result)).toEqual(log.map(() => 'skipped'));
      expect(await traces([c.claimId])).toEqual(before);
      expect(eraseFile).not.toHaveBeenCalled();
    });

    it('still counts when that run is decided afterwards', async () => {
      const { c, items, batches } = await twoRuns();
      for (const i of items)
        await RetentionService.setAside(i.id, 'Keep this', manager);
      for (const b of new Set(items.map((i) => i.batchId)))
        await RetentionService.dismiss(b, 'Not used', manager);
      for (const b of batches) await run(b);
      expect(await exists(claimsTable, c.claimId)).toBe(true);
    });

    it('while the deletion is running: the deletion waits and sees it', async () => {
      const { c, items, batches } = await twoRuns();
      const item = items.find((i) => i.class === 'contract_identity')!;
      const release = await held(
        sql`select 1 from shared.retention_batches where id = ${item.batchId} for update`
      );
      const setting = RetentionService.setAside(item.id, 'Keep', manager);
      await later();
      const deleting = deleteItem(
        await approvedItem(batches, item.itemKey),
        manager
      );
      await later();
      await release();
      await setting;
      expect((await deleting).state).toBe('skipped');
      expect(await exists(documents, c.passport.id)).toBe(true);
    });

    it('a deletion that began first ends before it is saved', async () => {
      const { c, items, batches } = await twoRuns();
      const item = items.find((i) => i.class === 'contract_identity')!;
      const release = await held(
        sql`select 1 from claims.claims where id = ${c.claimId} for update`
      );
      const order: string[] = [];
      const deleting = deleteItem(
        await approvedItem(batches, item.itemKey),
        manager
      ).then((r) => order.push(r.state));
      await later();
      const setting = RetentionService.setAside(item.id, 'Keep', manager).then(
        () => order.push('set aside')
      );
      await later();
      expect(order).toEqual([]);
      await release();
      await Promise.all([deleting, setting]);
      expect(order).toEqual(['deleted', 'set aside']);
    });
  });

  /**
   * Run A is approved and deleted; run B, with the same record, has it set
   * aside. Every order of the steps, with B approved, dismissed or still
   * open at the end.
   */
  describe('two runs that share a record', () => {
    type Step = 'prepare A' | 'approve A' | 'prepare B' | 'set aside in B';
    type Decide = 'approve B' | 'dismiss B';
    const mixed = <T>(a: T[], b: T[]): T[][] =>
      !a.length || !b.length
        ? [[...a, ...b]]
        : [
            ...mixed(a.slice(1), b).map((r) => [a[0], ...r]),
            ...mixed(a, b.slice(1)).map((r) => [b[0], ...r]),
          ];
    const orders = ([[], ['approve B'], ['dismiss B']] as Decide[][]).flatMap(
      (decide) =>
        mixed<Step | Decide>(
          ['prepare A', 'approve A'],
          ['prepare B', 'set aside in B', ...decide]
        )
    );
    const eligible = async (batchId: string) =>
      db
        .select()
        .from(retentionBatchItems)
        .where(
          and(
            eq(retentionBatchItems.batchId, batchId),
            eq(retentionBatchItems.state, 'eligible')
          )
        );

    async function play(steps: readonly string[], confirm = false) {
      const c = await makeContract();
      // The rest of the run: never set aside.
      const rest = await makeContract();
      const runs: Record<string, { batch: string; item: string }> = {};
      const approve = async (id: string) =>
        RetentionService.approve(
          id,
          {
            expected: await eligibleIds(id),
            setAsideBefore: confirm ? await beforeIds(id) : undefined,
          },
          manager
        );
      for (const step of steps) {
        const name = step.slice(-1);
        if (step.startsWith('prepare')) {
          const batch = (await RetentionService.prepare('quarterly', manager))!;
          const item = (await eligible(batch)).find(
            (i: { subjectId: string; class: string }) =>
              i.subjectId === c.claimId && i.class === 'contract_identity'
          )!;
          runs[name] = { batch, item: item.id };
        } else if (step.startsWith('approve')) await approve(runs[name].batch);
        else if (step.startsWith('dismiss'))
          await RetentionService.dismiss(runs[name].batch, 'Not used', manager);
        else
          await RetentionService.setAside(
            runs[name].item,
            step.startsWith('put back') ? null : 'Keep this',
            manager
          );
      }
      await setLive(true);
      const { state } = await deleteItem(runs.A.item, manager);
      const [other] = await db
        .select({ id: retentionBatchItems.id })
        .from(retentionBatchItems)
        .where(
          and(
            eq(retentionBatchItems.batchId, runs.A.batch),
            eq(retentionBatchItems.subjectId, rest.claimId),
            eq(retentionBatchItems.class, 'contract_identity')
          )
        );
      await deleteItem(other.id, manager);
      const [log] = await db
        .select()
        .from(retentionDeletions)
        .where(eq(retentionDeletions.itemId, runs.A.item));
      return {
        state,
        reasons: log?.reasons ?? [],
        kept: await exists(documents, c.passport.id),
        rest: await exists(documents, rest.passport.id),
      };
    }

    it('covers every order', () => {
      expect(new Set(orders.map(String)).size).toBe(26);
    });

    it.each(orders.map((o) => [o.join(', '), o] as const))(
      '%s',
      async (_, steps) => {
        const decided = steps.findIndex((s) => /^(approve|dismiss) B/.test(s));
        // Only a run prepared after the decision asks about it anew, and
        // it has to be confirmed separately.
        const askedAgain = decided >= 0 && decided < steps.indexOf('prepare A');
        expect(await play(steps)).toEqual(
          askedAgain
            ? { state: 'not_approved', reasons: [], kept: true, rest: false }
            : {
                state: 'skipped',
                reasons: ['set_aside'],
                kept: true,
                rest: false,
              }
        );
        if (askedAgain)
          expect(await play(steps, true)).toEqual({
            state: 'deleted',
            reasons: [],
            kept: false,
            rest: false,
          });
      }
    );

    it('a swap of plain items after the page was loaded is refused', async () => {
      const x = await makeContract();
      const y = await makeContract();
      // Keeps the run from being empty.
      await makeContract();
      const id = (await RetentionService.prepare('quarterly', manager))!;
      const itemOf = async (claimId: string) =>
        (
          await db
            .select()
            .from(retentionBatchItems)
            .where(
              and(
                eq(retentionBatchItems.batchId, id),
                eq(retentionBatchItems.subjectId, claimId),
                eq(retentionBatchItems.class, 'contract_identity')
              )
            )
        )[0].id as string;
      const [itemX, itemY] = [await itemOf(x.claimId), await itemOf(y.claimId)];
      const setAside = (item: string, on: boolean) =>
        RetentionService.setAside(item, on ? 'Keep this' : null, manager);
      await setAside(itemY, true);
      const seen = await eligibleIds(id);
      expect(seen).toContain(itemX);
      expect(seen).not.toContain(itemY);
      const refused = async () =>
        expect(
          RetentionService.approve(id, { expected: seen }, manager)
        ).rejects.toMatchObject({
          status: 409,
          code: 'items_changed',
          message: expect.stringMatching('Load it again'),
        });
      // One more, then a swap, then one less.
      await setAside(itemY, false);
      await refused();
      await setAside(itemX, true);
      expect(await eligibleIds(id)).toHaveLength(seen.length);
      await refused();
      await setAside(itemY, true);
      await refused();
      await setLive(true);
      expect(await deleteItem(itemY, manager)).toEqual({
        state: 'not_approved',
      });
      expect(await exists(documents, y.passport.id)).toBe(true);

      await setAside(itemX, false);
      await RetentionService.approve(id, { expected: seen }, manager);
      expect((await deleteItem(itemX, manager)).state).toBe('deleted');
      expect(await deleteItem(itemY, manager)).toEqual({
        state: 'not_approved',
      });
    });

    describe('set aside in a run decided before this one', () => {
      async function askedAgain() {
        const c = await makeContract();
        const rest = await makeContract();
        const itemOf = async (batch: string, id: string) =>
          (await eligible(batch)).find(
            (i: { subjectId: string; class: string }) =>
              i.subjectId === id && i.class === 'contract_identity'
          )!;
        const b = (await RetentionService.prepare('quarterly', manager))!;
        await RetentionService.setAside(
          (await itemOf(b, c.claimId)).id,
          'Court case',
          manager
        );
        await RetentionService.dismiss(b, 'Not used', manager);
        const a = (await RetentionService.prepare('quarterly', manager))!;
        const expected = await eligibleIds(a);
        const again = await beforeIds(a);
        return {
          c,
          rest,
          a,
          expected,
          again,
          item: (await itemOf(a, c.claimId)).id as string,
          other: (await itemOf(a, rest.claimId)).id as string,
        };
      }
      const list = async (batch: string) => {
        const out = [];
        for (let page = 1; ; page += 1) {
          const r = await RetentionService.items(batch, {
            state: 'set_aside_before',
            page,
          });
          out.push(...r.items);
          if (out.length >= r.total) return out;
        }
      };

      it('is marked in the list and counted', async () => {
        const { a, item, other, again } = await askedAgain();
        const items = await list(a);
        expect(items.map((i) => i.id).sort()).toEqual([...again].sort());
        expect(items.find((i) => i.id === item)).toMatchObject({
          state: 'eligible',
          setAside: null,
          setAsideBefore: {
            reason: 'Court case',
            at: expect.any(String),
            by: { id: manager.id },
          },
        });
        expect(items.some((i) => i.id === other)).toBe(false);
      });

      it('without the confirmation it stays, the rest goes', async () => {
        const { c, rest, a, item, other, expected, again } = await askedAgain();
        const view = await RetentionService.approve(a, { expected }, manager);
        const sum = (key: 'approved' | 'eligible' | 'setAsideBefore') =>
          view.classes.reduce((n, k) => n + k[key]!, 0);
        expect(sum('approved')).toBe(expected.length - again.length);
        expect(sum('eligible')).toBe(again.length);
        expect(sum('setAsideBefore')).toBe(again.length);
        await setLive(true);
        expect(await deleteItem(item, manager)).toEqual({
          state: 'not_approved',
        });
        expect((await deleteItem(other, manager)).state).toBe('deleted');
        expect(await exists(documents, c.passport.id)).toBe(true);
        expect(await exists(documents, rest.passport.id)).toBe(false);
      });

      it('with the confirmation it goes', async () => {
        const { c, a, item, expected, again } = await askedAgain();
        await RetentionService.approve(
          a,
          { expected, setAsideBefore: again },
          manager
        );
        await setLive(true);
        expect((await deleteItem(item, manager)).state).toBe('deleted');
        expect(await exists(documents, c.passport.id)).toBe(false);
      });

      it('counts only for exactly the items that were seen', async () => {
        const x = await makeContract();
        const y = await makeContract();
        const itemOf = async (batch: string, id: string) =>
          (
            await db
              .select()
              .from(retentionBatchItems)
              .where(
                and(
                  eq(retentionBatchItems.batchId, batch),
                  eq(retentionBatchItems.subjectId, id),
                  eq(retentionBatchItems.class, 'contract_identity')
                )
              )
          )[0].id as string;
        const setAside = async (batch: string, id: string, on = true) =>
          RetentionService.setAside(
            await itemOf(batch, id),
            on ? 'Court case' : null,
            manager
          );
        const first = (await RetentionService.prepare('quarterly', manager))!;
        await setAside(first, x.claimId);
        await setAside(first, y.claimId);
        await RetentionService.dismiss(first, 'Not used', manager);

        const run2 = (await RetentionService.prepare('quarterly', manager))!;
        await setAside(run2, y.claimId);
        // One manager sees X; another one then changes the run.
        const seen = await beforeIds(run2);
        expect(seen).toContain(await itemOf(run2, x.claimId));
        expect(seen).not.toContain(await itemOf(run2, y.claimId));
        const approve = async (setAsideBefore: string[]) =>
          RetentionService.approve(
            run2,
            { expected: await eligibleIds(run2), setAsideBefore },
            manager
          );
        const refused = async () => {
          await expect(approve(seen)).rejects.toMatchObject({
            status: 409,
            code: 'items_changed',
            message: expect.stringMatching('Load it again'),
          });
          expect((await RetentionService.batch(run2)).status).toBe('prepared');
        };
        // Added.
        await setAside(run2, y.claimId, false);
        await refused();
        // Swapped: as many as before, but another one.
        await setAside(run2, x.claimId);
        expect(await beforeIds(run2)).toHaveLength(seen.length);
        await refused();
        // Removed.
        await setAside(run2, y.claimId);
        await refused();
        expect(await exists(documents, y.passport.id)).toBe(true);

        await setAside(run2, x.claimId, false);
        await approve(seen);
        const state = async (id: string) =>
          (
            await db
              .select()
              .from(retentionBatchItems)
              .where(eq(retentionBatchItems.id, id))
          )[0].state;
        expect(await state(await itemOf(run2, x.claimId))).toBe('approved');
        expect(await state(await itemOf(run2, y.claimId))).toBe('set_aside');
      });

      it('an approval from before this rule is no confirmation', async () => {
        const { c, a, item, expected, again } = await askedAgain();
        await RetentionService.approve(
          a,
          { expected, setAsideBefore: again },
          manager
        );
        await db
          .update(retentionBatchItems)
          .set({ setAsideReason: null, setAsideBy: null, setAsideAt: null })
          .where(eq(retentionBatchItems.id, item));
        await setLive(true);
        expect((await deleteItem(item, manager)).state).toBe('skipped');
        const [log] = await db
          .select()
          .from(retentionDeletions)
          .where(eq(retentionDeletions.itemId, item));
        expect(log.reasons).toEqual(['set_aside_before']);
        expect(await exists(documents, c.passport.id)).toBe(true);
      });
    });

    it('put back before the decision: it counts no longer', async () => {
      expect(
        await play([
          'prepare B',
          'prepare A',
          'set aside in B',
          'put back in B',
          'approve A',
          'approve B',
        ])
      ).toMatchObject({ state: 'deleted', kept: false });
    });
  });

  it('a staff task of another claim that names this one stays', async () => {
    const c = await makeContract();
    const other = await second(c);
    const [task] = await db
      .insert(staffTasks)
      .values({
        type: 'drv_letter',
        title: 'Other claim',
        claimId: other,
        sourceType: 'claim',
        sourceId: c.claimId,
        dueDate: '2001-06-01',
        status: 'done',
      } as never)
      .returning();
    const batches = await approved([c.claimId]);
    await setLive(true);
    for (const b of batches) await run(b);
    expect(await exists(claimsTable, c.claimId)).toBe(false);
    expect(await exists(staffTasks, task.id)).toBe(true);
    await db.delete(staffTasks).where(eq(staffTasks.id, task.id));
  });
});

describe('each record of a payment has its own years', () => {
  it('a return closed a year ago stays with its release of 2001', async () => {
    const c = await makeContract();
    const releaseId = await release(c.claimId);
    const recent = new Date(Date.now() - 365 * 86_400_000);
    const [ret] = await db
      .insert(payoutReturns)
      .values({
        claimId: c.claimId,
        releaseId,
        leg: 'line',
        instructionVersion: 1,
        sentEur: '90.00',
        source: 'staff',
        reason: 'Test',
        recordedAt: old,
        closedAt: recent,
      } as never)
      .returning();
    const batches = await approved([c.claimId]);
    await setLive(true);
    for (const b of batches) await run(b);
    expect(await exists(payoutReturns, ret.id)).toBe(true);
    expect(await exists(payoutReleases, releaseId)).toBe(true);
    expect(await exists(claimsTable, c.claimId)).toBe(true);
  });

  it('everything that hangs on a release counts as such a record', async () => {
    const catalog = await readCatalog(db);
    const money = moneyTables(catalog);
    for (const t of [
      'claims.payout_returns',
      'claims.payout_transfer_reports',
      'claims.payout_instructions',
      'claims.mandate_terms',
      'claims.payout_release_holds',
    ])
      expect(money.has(t)).toBe(true);
    // A new table on a release: list it with its date in
    // retention-candidates.ts, or every release with one is kept.
    const source = readFileSync(
      join(__dirname, 'retention-candidates.ts'),
      'utf8'
    );
    expect([...money].filter((t) => !source.includes(`'${t}'`))).toEqual([]);
  });
});

describe('what the lanes of wave 9 store', () => {
  /** A booking of the payment portal with what was sent under it. */
  async function portal(claimId: string, sentOn: string, at: Date) {
    const payout = {
      claimId,
      releaseId: await release(claimId),
      instructionVersion: 1,
    };
    await add(summitfxSetups, { ...payout, setUpAt: old });
    const [booking] = await db
      .insert(summitfxBookings)
      .values({
        ...payout,
        bookedOn: '2001-05-01',
        totalEur: '90.00',
        createdAt: old,
      } as never)
      .returning();
    await add(summitfxDispatches, {
      ...payout,
      bookingId: booking.id,
      amountEur: '90.00',
      amount: '90.00',
      currency: 'EUR',
      sentOn,
      createdAt: at,
    });
    return booking.id as string;
  }

  it('goes with an ended claim, its files too', async () => {
    const c = await makeContract();
    const { claimId, userId } = c;
    const referrer = await makeUser();
    const folder = (name: string) =>
      makeFile(userId, `claims/${claimId}/${name}/${randomUUID()}.pdf`);
    const files = {
      excerpt: await folder('clarification'),
      evidence: await folder('clarification'),
      shown: await folder('clarification'),
      // A page that was replaced: nothing points to it any more.
      replaced: await folder('clarification'),
      certificate: await folder('tasks'),
      form: await folder('child-raising'),
      check: await folder('other-refunds'),
      byHand: await folder('manual-application'),
    };
    const [k] = await db
      .insert(clarifications)
      .values({
        claimId,
        state: 'ended',
        excerptDocumentId: files.excerpt.id,
      } as never)
      .returning();
    const [interval] = await db
      .insert(clarificationIntervals)
      .values({
        clarificationId: k.id,
        position: 1,
        fromDate: '1999-01-01',
        toDate: '1999-02-01',
        explanation: 'Travelling',
      })
      .returning();
    await add(clarificationEvidence, {
      intervalId: interval.id,
      documentId: files.evidence.id,
    });
    await add(clarificationForms, {
      clarificationId: k.id,
      version: 1,
      edition: 'x',
      state: 'authorised',
      values: {},
      contentKey: 'x',
      shownDocumentId: files.shown.id,
    });
    const q = await questionnaire(claimId, 'accepted');
    const [signature] = await db
      .insert(signatures)
      .values({ userId, signatureData: 'x' } as never)
      .returning();
    const shownS3Key = `claims/${claimId}/child-raising/${randomUUID()}.pdf`;
    await childForm(q, {
      state: 'authorised',
      documentId: files.form.id,
      signatureId: signature.id,
      shownS3Key,
    });
    await add(childRaisingEvidence, {
      questionnaireId: q,
      childKey: 'a',
      kind: 'birth_certificate',
      documentId: files.certificate.id,
      byClient: true,
    });
    const [check] = await db
      .insert(serviceChecks)
      .values({
        claimId,
        userId,
        requestedVia: 'account',
        closedAt: old,
      } as never)
      .returning();
    await add(serviceCheckDocuments, {
      checkId: check.id,
      documentId: files.check.id,
      sha256: 'x'.repeat(64),
    });
    await add(manualApplications, {
      claimId,
      outcome: 'by_hand',
      reason: 'Test',
      route: 'direct',
      documentId: files.byHand.id,
      content: {},
    });
    await add(partnerHolds, {
      claimId,
      reason: 'Test',
      source: 'staff',
      resolvedAt: old,
    });
    await reward(claimId, {
      referrerId: referrer,
      friendUserId: userId,
      settledOn: '2001-06-01',
    });
    await portal(claimId, '2001-05-02', old);
    await db.insert(refundIntroductions).values({ claimId, origin: 'staff' });
    await add(refundIntroductionChanges, {
      claimId,
      previous: {},
      next: {},
      reason: 'Test',
    });
    await db
      .insert(refundMilestones)
      .values({ claimId, milestone: 'filed', reachedOn: '2001-01-02' });
    // The evidence of a correction is kept on the account.
    await db
      .update(users)
      .set({
        attribution: {
          touches: [],
          staff: [
            { reason: 'Of this claim', claimIds: [claimId] },
            { reason: 'Without a claim' },
          ],
        },
      } as never)
      .where(eq(users.id, userId));
    await add(auditLogs, {
      userId: manager.id,
      action: 'partner_attribution_corrected',
      resource: 'user',
      resourceId: userId,
      details: { claimId, evidence: 'Mei Tanaka wrote' },
    });

    const batches = await approved([claimId]);
    await setLive(true);
    for (const b of batches)
      expect((await run(b)).body.deletion).toMatchObject({
        skipped: 0,
        failed: 0,
      });
    // The reward went with its own year, so it does not hold the referrer.
    expect(await traces([claimId])).toEqual([]);
    for (const f of Object.values(files)) {
      expect(await exists(documents, f.id)).toBe(false);
      expect(eraseFile.mock.calls.flat()).toContain(f.s3Key);
    }
    expect(eraseFile.mock.calls.flat()).toContain(shownS3Key);
    expect(await exists(signatures, signature.id)).toBe(false);
    const [account] = await db.select().from(users).where(eq(users.id, userId));
    expect(account.attribution).toEqual({
      touches: [],
      staff: [{ reason: 'Without a claim' }],
    });
  });

  it('a check stays when only the claim it led to goes', async () => {
    const from = await makeContract();
    const c = await makeContract();
    const [check] = await db
      .insert(serviceChecks)
      .values({
        claimId: from.claimId,
        userId: from.userId,
        linkedClaimId: c.claimId,
        requestedVia: 'staff',
      } as never)
      .returning();
    const batches = await approved([c.claimId]);
    await setLive(true);
    for (const b of batches) await run(b);
    expect(await exists(claimsTable, c.claimId)).toBe(false);
    const [kept] = await db
      .select()
      .from(serviceChecks)
      .where(eq(serviceChecks.id, check.id));
    expect(kept).toMatchObject({ claimId: from.claimId, linkedClaimId: null });
  });

  it('a recent transfer or reward keeps the claim and the evidence', async () => {
    const recent = new Date(Date.now() - 365 * 86_400_000);
    const day = recent.toISOString().slice(0, 10);
    const sent = await makeContract();
    const bookingId = await portal(sent.claimId, day, recent);
    const paid = await makeContract();
    const rewardId = await reward(paid.claimId, { settledOn: day });
    const batches = await approved([sent.claimId, paid.claimId]);
    await setLive(true);
    for (const b of batches) await run(b);
    for (const id of [sent.claimId, paid.claimId])
      expect(await exists(claimsTable, id)).toBe(true);
    expect(await exists(summitfxBookings, bookingId)).toBe(true);
    expect(await exists(friendRewards, rewardId)).toBe(true);
  });

  it('who gets a reward is protected, then kept while the record is there', async () => {
    const friend = await makeContract();
    const userId = await makeUser();
    await db.insert(applications).values({ userId } as never);
    await makeFile(userId);
    await db
      .insert(accountSignIns)
      .values({ userId, lastSignInAt: old, recordedSince: old });
    const id = await reward(friend.claimId, { referrerId: userId });
    expect((await openMatters(db)).get(userId)).toEqual(['friend_reward_open']);
    await db
      .update(friendRewards)
      .set({ settledOn: '2001-06-01' })
      .where(eq(friendRewards.id, id));
    expect((await openMatters(db)).get(userId)).toBeUndefined();
    const refusals = await db.transaction(
      async (tx: any) =>
        (
          await planErase(tx, [{ table: 'shared.users', ids: [userId] }], {
            lock: false,
            claims: [],
          })
        ).refusals
    );
    expect(refusals).toEqual(['kept:shared.friend_rewards.referrer_id']);
  });

  it('a friend without an account goes with their enquiry', async () => {
    const referrerId = await makeUser();
    const email = `friend-${tag}@example.com`;
    const [lead] = await db
      .insert(leads)
      .values({
        email,
        type: 'eligibility',
        source: 'test',
        status: 'closed',
        createdAt: old,
      } as never)
      .returning();
    const [named] = await db
      .insert(friendReferrals)
      .values({
        referrerId,
        friendEmail: email,
        entry: 'staff',
        introducedAt: old,
      } as never)
      .returning();
    // The first step of a refund names the enquiry it began with.
    const c = await makeContract();
    await db.insert(refundMilestones).values({
      claimId: c.claimId,
      milestone: 'enquiry',
      reachedOn: '2001-01-02',
      reference: `lead:${lead.id}`,
    });
    const batches = await approved([lead.id]);
    await setLive(true);
    for (const b of batches) await run(b);
    const [step] = await db
      .select()
      .from(refundMilestones)
      .where(eq(refundMilestones.claimId, c.claimId));
    expect(step).toMatchObject({ reachedOn: '2001-01-02', reference: null });
    expect(await exists(leads, lead.id)).toBe(false);
    expect(await exists(friendReferrals, named.id)).toBe(false);
    expect(await exists(users, referrerId)).toBe(true);
  });
});

describe('an approved run', () => {
  it('deletes each item once when three calls come together', async () => {
    const c = await makeContract();
    const [batch] = await approved([c.claimId], ['contract_identity']);
    await setLive(true);
    const [item] = await db
      .select()
      .from(retentionBatchItems)
      .where(
        and(
          eq(retentionBatchItems.batchId, batch),
          eq(retentionBatchItems.state, 'approved')
        )
      );
    const all = await Promise.all(
      [1, 2, 3].map(() => deleteItem(item.id, manager))
    );
    expect(all.map((r) => r.state).sort()).toEqual([
      'already',
      'already',
      'deleted',
    ]);
    await eraseWaitingFiles('retention');
  });

  it('a file added after the approval stays', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId]);
    const added = await makeFile(c.userId);
    await add(claimDocuments, {
      claimId: c.claimId,
      documentId: added.id,
      documentRole: 'passport',
    });
    await setLive(true);
    for (const b of batches) await run(b);
    expect(await exists(documents, added.id)).toBe(true);
    expect(eraseFile.mock.calls.flat()).not.toContain(added.s3Key);
  });

  it('deletes rows and files, once, and logs no personal data', async () => {
    const c = await makeContract();
    const neighbour = await makeContract();
    // The same stored file is also used by somebody else's record.
    await db
      .update(documents)
      .set({ s3Key: neighbour.other.s3Key })
      .where(eq(documents.id, c.other.id));
    const untouched = await traces([neighbour.claimId]);
    const batches = await approved([c.claimId]);
    await setLive(true);
    const keys = [c.passport, c.oldPassport, c.letter].map((d) => d.s3Key);
    for (const id of batches) {
      const { status, body } = await run(id);
      expect(status).toBe(200);
      expect(body.deletion).toMatchObject({
        open: 0,
        skipped: 0,
        failed: 0,
        filesWaiting: 0,
      });
    }
    expect(
      await traces([
        c.claimId,
        c.applicationId,
        c.passport.id,
        c.oldPassport.id,
        c.other.id,
        c.letter.id,
      ])
    ).toEqual([]);
    const erased = eraseFile.mock.calls.map(([key]) => key);
    expect(erased).toEqual(expect.arrayContaining(keys));
    // With the pack on the claim and the invoice.
    expect(erased).toHaveLength(keys.length + 2);
    expect(erased).not.toContain(neighbour.other.s3Key);
    expect(await traces([neighbour.claimId])).toEqual(untouched);
    // The account has its own period, from the last sign-in.
    expect(await exists(users, c.userId)).toBe(true);

    const log = await logOf(batches);
    expect(log.map((l) => l.class).sort()).toEqual([
      'accounting',
      'contract_case',
      'contract_correspondence',
      'contract_identity',
    ]);
    const text = JSON.stringify(log);
    for (const secret of [
      'Tanaka',
      '@',
      'test/',
      c.claimId,
      c.userId,
      c.passport.id,
    ])
      expect(text).not.toContain(secret);
    const files = await db
      .select()
      .from(retentionFiles)
      .where(
        inArray(
          retentionFiles.deletionId,
          log.map((l) => l.id)
        )
      );
    expect(files).toHaveLength(erased.length);
    expect(files.every((f) => f.deletedAt && !f.objectKey)).toBe(true);

    // Again: nothing is deleted twice, nothing changes in the log.
    eraseFile.mockClear();
    for (const id of batches)
      expect((await run(id)).body.deletion.failed).toBe(0);
    for (const l of log)
      expect(await deleteItem(l.itemId!, manager)).toEqual({
        state: 'already',
      });
    expect(await logOf(batches)).toEqual(log);
    expect(eraseFile).not.toHaveBeenCalled();
    const list = (await call('GET', '/retention')).body.batches;
    expect(
      list
        .filter((b: any) => batches.includes(b.id))
        .reduce((s: number, b: any) => s + b.deleted, 0)
    ).toBe(4);
  });

  it('has to be approved, and needs the typed word', async () => {
    const c = await makeContract();
    await setLive(true);
    const id = (await RetentionService.prepare('quarterly', manager))!;
    expect((await run(id)).status).toBe(409);
    const [item] = await db
      .select()
      .from(retentionBatchItems)
      .where(
        and(
          eq(retentionBatchItems.batchId, id),
          eq(retentionBatchItems.subjectId, c.claimId)
        )
      );
    expect(await deleteItem(item.id, manager)).toEqual({
      state: 'not_approved',
    });
    const [ok] = await approved([c.claimId]);
    expect(
      (await call('POST', `/deletion/batches/${ok}`, { confirm: 'ok' })).status
    ).toBe(400);
    expect(await exists(documents, c.passport.id)).toBe(true);
  });

  it('a claim stays while something of it was set aside', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId], ['contract_correspondence']);
    await setLive(true);
    const { body } = await run(batches[0]);
    expect(body.deletion.log[0]).toMatchObject({
      result: 'skipped',
      reasons: ['records_kept'],
    });
    expect(await exists(claimsTable, c.claimId)).toBe(true);
    expect(await exists(documents, c.letter.id)).toBe(true);
  });

  it('the product of a claim does not change with its application', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId], ['contract_case']);
    await setLive(true);
    for (const id of batches) await run(id);
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, c.claimId));
    expect(claim).toMatchObject({
      applicationId: null,
      caseType: 'drv_refund',
    });
  });
});

describe('the check right before each item', () => {
  /** Approve, then change something, then run. */
  async function after(change: (c: any) => Promise<unknown>) {
    const c = await makeContract();
    const batches = await approved([c.claimId]);
    await setLive(true);
    await change(c);
    const before = await traces([c.claimId]);
    const reasons = new Set<string>();
    for (const id of batches) {
      const { body } = await run(id);
      expect(body.deletion).toMatchObject({ deleted: 0, failed: 0 });
      for (const l of body.deletion.log)
        for (const r of l.reasons) reasons.add(r);
    }
    expect(await traces([c.claimId])).toEqual(before);
    expect(eraseFile).not.toHaveBeenCalled();
    return [...reasons];
  }
  const claim = (c: any, set: object) =>
    db.update(claimsTable).set(set).where(eq(claimsTable.id, c.claimId));

  it.each(HOLD_KINDS)('a hold wins: %s', async (kind) => {
    expect(
      await after((c) =>
        RetentionService.placeHold(
          { subject: { type: 'claim', id: c.claimId }, kind, reason: 'Test' },
          manager
        )
      )
    ).toEqual([`hold_${kind}`]);
  });

  it('a hold on the account wins', async () => {
    expect(
      await after((c) =>
        RetentionService.placeHold(
          {
            subject: { type: 'user', id: c.userId },
            kind: 'legal',
            reason: 'Test',
          },
          manager
        )
      )
    ).toEqual(['hold_legal']);
  });

  it.each(['claimId', 'userId'])(
    'an open privacy request wins: %s',
    async (by) => {
      expect(
        await after((c) =>
          db.insert(privacyRequests).values({
            kind: 'access',
            [by]: c[by],
            receivedOn: '2026-01-01',
            receivedVia: 'phone',
            responseDueOn: '2026-02-01',
            createdBy: manager.id,
          } as never)
        )
      ).toEqual(['privacy_request']);
    }
  );

  it('an open payout wins', async () => {
    expect(
      await after((c) =>
        db.insert(payoutReleases).values({
          claimId: c.claimId,
          status: 'open',
          amountReceivedEur: '100.00',
          valueDate: '2001-01-05',
          feeEur: '10.00',
          lawFirmFeeEur: '1.00',
          atlaesShareEur: '9.00',
          clientAmountEur: '90.00',
          createdAt: old,
        } as never)
      )
    ).toContain('payment_open');
  });

  it('a payout hold and a stopped claim win', async () => {
    expect(await after((c) => claim(c, { payoutHoldAt: new Date() }))).toEqual([
      'payout_hold',
    ]);
    expect(await after((c) => claim(c, { submissionHold: true }))).toEqual([
      'submission_hold',
    ]);
  });

  it('a claim that runs again wins, for its invoices too', async () => {
    const reasons = await after((c) => claim(c, { status: 'submitted' }));
    expect(reasons.sort()).toEqual(['claim_open', 'no_longer_due']);
  });

  it('a period that is not confirmed or was changed wins', async () => {
    expect(await after(() => db.delete(privacyPeriods))).toEqual([
      'period_not_confirmed',
    ]);
    await confirmPeriods(2);
    expect(await after(() => confirmPeriods(3))).toEqual(['period_changed']);
  });

  it('the end of the contract taken back wins', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId], ['contract_identity']);
    await setLive(true);
    await db
      .update(retentionClosures)
      .set({ withdrawnAt: new Date() })
      .where(eq(retentionClosures.claimId, c.claimId));
    const { body } = await run(batches[0]);
    expect(body.deletion.log[0].reasons).toEqual(['closure_missing']);
    expect(await exists(documents, c.passport.id)).toBe(true);
  });

  it('a released hold lets the same approved item go later', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId], ['contract_identity']);
    await setLive(true);
    const hold = await RetentionService.placeHold(
      {
        subject: { type: 'claim', id: c.claimId },
        kind: 'tax',
        reason: 'Test',
      },
      manager
    );
    expect((await run(batches[0])).body.deletion.skipped).toBe(1);
    await RetentionService.releaseHold(hold.id, 'Done', manager);
    expect((await run(batches[0])).body.deletion).toMatchObject({
      skipped: 0,
      deleted: 1,
      log: [{ attempts: 2, reasons: [] }],
    });
    expect(await exists(documents, c.passport.id)).toBe(false);
    await db.delete(retentionHolds).where(eq(retentionHolds.id, hold.id));
  });
});

describe('failures', () => {
  it('a database error undoes the item, is reported and can be repeated', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId], ['contract_identity']);
    await setLive(true);
    const before = await traces([c.claimId]);
    await db.execute(
      sql`create function claims.no_delete() returns trigger language plpgsql as $$ begin raise exception 'secret Tanaka'; end $$`
    );
    await db.execute(
      sql`create trigger no_delete before delete on shared.documents for each row execute function claims.no_delete()`
    );
    try {
      const { status, body } = await run(batches[0]);
      expect(status).toBe(200);
      expect(body.deletion).toMatchObject({
        failed: 1,
        deleted: 0,
        filesWaiting: 0,
        log: [{ result: 'failed', reasons: ['error'], counts: {} }],
      });
      expect(JSON.stringify(body)).not.toContain('Tanaka');
    } finally {
      await db.execute(sql`drop trigger no_delete on shared.documents`);
      await db.execute(sql`drop function claims.no_delete()`);
    }
    expect(await traces([c.claimId])).toEqual(before);
    expect(eraseFile).not.toHaveBeenCalled();
    expect((await run(batches[0])).body.deletion).toMatchObject({
      failed: 0,
      deleted: 1,
      log: [{ attempts: 2 }],
    });
  });

  it('a file that could not be deleted stays on the list until it is', async () => {
    const c = await makeContract();
    const batches = await approved([c.claimId], ['contract_identity']);
    await setLive(true);
    eraseFile.mockImplementation(async (key) => {
      if (key === c.passport.s3Key) throw new Error(`No access to ${key}`);
    });
    expect((await run(batches[0])).body.deletion).toMatchObject({
      deleted: 1,
      filesWaiting: 1,
    });
    const [log] = await logOf(batches);
    const waiting = async () =>
      (
        await db
          .select()
          .from(retentionFiles)
          .where(eq(retentionFiles.deletionId, log.id))
      ).filter((f) => !f.deletedAt);
    expect(await waiting()).toMatchObject([
      { objectKey: c.passport.s3Key, attempts: 1, lastError: 'Error' },
    ]);
    eraseFile.mockReset().mockResolvedValue(undefined);
    const retry = () =>
      call('POST', '/deletion/files/retry', {
        kind: 'retention',
        confirm: 'DELETE',
      });
    expect((await retry()).body).toMatchObject({
      deleted: 1,
      failed: 0,
      filesWaiting: 0,
    });
    expect(await waiting()).toEqual([]);
    expect((await retry()).body.deleted).toBe(0);
    expect(eraseFile.mock.calls).toEqual([[c.passport.s3Key]]);
  });
});

describe('enquiries and accounts', () => {
  it('an enquiry goes with the calculations saved under its address', async () => {
    const email = `erase-lead-${tag}@example.com`;
    const make = async (address: string) => {
      const [lead] = await db
        .insert(leads)
        .values({
          type: 'gpr-elig-review',
          email: address,
          status: 'replied',
          createdAt: old,
          repliedAt: old,
        })
        .returning();
      return lead.id as string;
    };
    const mine = await make(email);
    const other = await make(`x${email}`);
    for (const e of [email.toUpperCase(), `x${email}`])
      await db.insert(pendingSessions).values({
        email: e,
        numberOfJobs: 1,
        jobs: [],
        calculationResult: {},
      } as never);
    const batches = await approved([mine]);
    await setLive(true);
    expect((await run(batches[0])).body.deletion.log[0]).toMatchObject({
      result: 'deleted',
      counts: { 'gpr.leads': 1, 'gpr.pending_sessions': 1 },
    });
    expect(await exists(leads, mine)).toBe(false);
    expect(await exists(leads, other)).toBe(true);
    const left = await db
      .select({ email: pendingSessions.email })
      .from(pendingSessions)
      .where(sql`${pendingSessions.email} ilike ${`%${email}`}`);
    expect(left).toEqual([{ email: `x${email}` }]);
    await db.delete(leads).where(eq(leads.id, other));
    await db
      .delete(pendingSessions)
      .where(eq(pendingSessions.email, `x${email}`));
  });

  it('an account never goes without a notice to the client', async () => {
    const userId = await makeUser();
    await db.insert(applications).values({ userId } as never);
    await makeFile(userId);
    await db
      .insert(accountSignIns)
      .values({ userId, lastSignInAt: old, recordedSince: old });
    const batches = await approved([userId]);
    await setLive(true);
    for (const id of batches) await run(id);
    const log = await logOf(batches);
    expect(
      Object.fromEntries(log.map((l) => [l.class, [l.result, l.reasons]]))
    ).toEqual({
      account_uploads: ['deleted', []],
      account_data: ['skipped', ['notice_missing']],
    });
    expect(await exists(users, userId)).toBe(true);
  });
});
