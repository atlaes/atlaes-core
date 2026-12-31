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
  retentionSettings,
} from '../../drizzle/schema/retention-deletion';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
} from '../../drizzle/schema/claims';
import { claimDocumentVersions } from '../../drizzle/schema/client-requests';
import { applications, pendingSessions } from '../../drizzle/schema/gpr';
import { leads } from '../../drizzle/schema/leads';
import { invoices } from '../../drizzle/schema/payout-queue';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  auditLogs,
  documents,
  profiles,
  users,
} from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import privacyAdmin from '../../routes/privacy-admin';
import { RETENTION_CLASS_KEYS } from '../../utils/privacy-periods';
import { HOLD_KINDS } from '../../utils/retention-rules';
import type { TaskViewer } from '../../utils/staff-tasks';
import { readCatalog, ruleFor } from './erase';
import { eraseWaitingFiles } from './erase-files';
import { PrivacyPeriodsService } from './periods';
import { RetentionService } from './retention';
import { deleteItem } from './retention-delete';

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
async function approved(subjectIds: string[], classes?: string[]) {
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
    let left = 0;
    for (const r of rows)
      if (
        subjectIds.includes(r.subjectId) &&
        (!classes || classes.includes(r.class))
      )
        left += 1;
      else await RetentionService.setAside(r.id, 'Not in this test', manager);
    if (!left) continue;
    await RetentionService.approve(id, { expected: left }, manager);
    ids.push(id);
  }
  return ids;
}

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
    on,
    reason: 'Test',
    confirm: 'TURN ON DELETION',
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
  for (const t of [invoices, payoutReleases])
    await db.delete(t).where(inArray(t.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(applications).where(inArray(applications.userId, userIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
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
    expect(await eraseWaitingFiles()).toEqual({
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
    const good = { on: true, reason: 'Agreed', confirm: 'TURN ON DELETION' };
    expect((await put(good, caseToken)).status).toBe(403);
    expect((await put({ ...good, confirm: 'yes' })).status).toBe(400);
    expect((await put({ ...good, reason: ' ' })).status).toBe(400);
    expect((await call('GET', '/deletion/settings')).body.live.on).toBe(false);
    expect((await put(good)).body.live).toMatchObject({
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

describe('an approved run', () => {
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
      call('POST', '/deletion/files/retry', { confirm: 'DELETE' });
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
