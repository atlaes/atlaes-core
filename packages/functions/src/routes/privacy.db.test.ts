/**
 * Privacy requests (migration 0093) and retention trial runs (0094) against
 * PostgreSQL: who may do what, what is listed, and that no trial run, no
 * approval and no completed request changes a row of client data.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { randomUUID } from 'crypto';
import { SESClient } from '@aws-sdk/client-ses';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { logger } from '../utils/logger';
import {
  accountSignIns,
  privacyPeriods,
  privacyRequests,
  retentionBatchItems,
  retentionBatches,
  retentionClosures,
} from '../drizzle/schema/privacy';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
} from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { payoutLines, invoices } from '../drizzle/schema/payout-queue';
import { applications as gprApplications } from '../drizzle/schema/gpr';
import {
  payoutConfirmations,
  payoutReleases,
  payoutSummaries,
} from '../drizzle/schema/payout';
import { refundConfirmations } from '../drizzle/schema/after-payout';
import { scheduledRuns } from '../drizzle/schema/scheduled-runs';
import {
  auditLogs,
  documents,
  profiles,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { handler as retentionJob } from '../retention-cron.handler';
import { clearOpsSettingsCache } from '../services/ops-settings';
import {
  addDaysIso,
  addOneMonth,
  todayBerlin,
} from '../services/payout-flow/deadlines';
import { loadCandidates } from '../services/privacy/retention-candidates';
import { RetentionService, readOnly } from '../services/privacy/retention';
import { recordSignIn } from '../services/privacy/sign-ins';
import type { StaffRole } from '../utils/staff-roles';
import { requestTaskDue } from '../utils/privacy-requests';
import auth from './auth';
import privacyAdmin from './privacy-admin';
import staffTasksAdmin from './staff-tasks-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/privacy', privacyAdmin);
app.route('/api/admin/staff-tasks', staffTasksAdmin);
app.route('/api/auth', auth);

const WHO = {
  manager: 'manager',
  second_manager: 'manager',
  case_manager: 'case_manager',
  caller: 'caller',
  client: null,
} as const satisfies Record<string, StaffRole | null>;
type Who = keyof typeof WHO;
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const userIds: string[] = [];
const claimIds: string[] = [];
const leadIds: string[] = [];
const today = todayBerlin();
const old = new Date('2015-05-20T10:00:00Z');

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function makeUser(name: string, over = {}): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `privacy-${name}-${tag}@example.com`,
      emailVerified: true,
      role: 'user',
      createdAt: old,
      ...over,
    })
    .returning();
  userIds.push(u.id);
  return u.id;
}

async function makeClaim(
  over: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      status: 'submitted',
      submittedAt: old,
      createdAt: old,
      firstName: 'Mei',
      lastName: 'Tanaka',
      ...over,
    })
    .returning();
  claimIds.push(row.id);
  return row.id;
}

async function makeLead(
  email: string,
  over: Partial<typeof leads.$inferInsert> = {}
): Promise<string> {
  const [row] = await db
    .insert(leads)
    .values({
      type: 'gpr-elig-review',
      email: `${email}-${tag}@example.com`,
      status: 'replied',
      createdAt: old,
      repliedAt: old,
      ...over,
    })
    .returning();
  leadIds.push(row.id);
  return row.id;
}

async function upload(claimId: string, role: string): Promise<string> {
  const [doc] = await db
    .insert(documents)
    .values({
      userId: ids.client,
      fileName: `${role}.pdf`,
      fileType: 'application/pdf',
      fileSize: 4,
      s3Key: `test/${tag}/${randomUUID()}.pdf`,
    })
    .returning();
  await db
    .insert(claimDocuments)
    .values({ claimId, documentId: doc.id, documentRole: role });
  return doc.id;
}

const prepare = async (cadence: 'quarterly' | 'annual'): Promise<any> =>
  (await call('manager', 'POST', '/privacy/retention/batches', { cadence }))
    .body.batch;

/** The items of these records in a run. */
async function itemsOf(batchId: string, subjectIds: string[]) {
  const rows = await db
    .select()
    .from(retentionBatchItems)
    .where(
      and(
        eq(retentionBatchItems.batchId, batchId),
        inArray(retentionBatchItems.subjectId, subjectIds)
      )
    );
  return new Map(rows.map((r: any) => [r.itemKey, r])) as Map<string, any>;
}

/** Every table of the database but the ones a trial run may write. */
async function clientData(): Promise<Record<string, string>> {
  const tables = (await db.execute(
    sql`select table_schema s, table_name t from information_schema.tables where table_type = 'BASE TABLE' and table_schema in ('shared', 'gpr', 'claims', 'vbl', 'public') order by 1, 2`
  )) as unknown as { s: string; t: string }[];
  const out: Record<string, string> = {};
  for (const { s, t } of tables) {
    if (/^(retention_|staff_task|audit_logs$|scheduled_runs$)/.test(t))
      continue;
    const [row] = (await db.execute(
      sql.raw(
        `select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') h from "${s}"."${t}" x`
      )
    )) as unknown as { h: string }[];
    out[`${s}.${t}`] = row.h;
  }
  return out;
}

const confirm = async (key: string, amount: number) =>
  call('manager', 'PUT', `/privacy/periods/${key}`, {
    amount,
    confirm: true,
    note: 'Test',
  });

beforeAll(async () => {
  for (const who of Object.keys(WHO) as Who[]) {
    const staffRole: StaffRole | null = WHO[who];
    const role = staffRole ? 'admin' : 'user';
    ids[who] = await makeUser(who, { role });
    await db
      .insert(profiles)
      .values({ userId: ids[who], firstName: 'Privacy', lastName: who });
    if (staffRole)
      await db.insert(staffRoles).values({ userId: ids[who], role: staffRole });
    tokens[who] = AuthService.generateTokens({
      userId: ids[who],
      email: `privacy-${who}-${tag}@example.com`,
      emailVerified: true,
      role,
    }).accessToken;
  }
});

afterAll(async () => {
  const made = await db
    .select({ id: privacyRequests.id })
    .from(privacyRequests)
    .where(inArray(privacyRequests.createdBy, userIds));
  if (made.length) {
    const requestIds = made.map((r: any) => r.id);
    await db.delete(staffTasks).where(inArray(staffTasks.sourceId, requestIds));
    await db
      .delete(privacyRequests)
      .where(inArray(privacyRequests.id, requestIds));
  }
  await db
    .delete(staffTasks)
    .where(eq(staffTasks.sourceType, 'retention_batch'));
  await db.delete(retentionBatches);
  await db.delete(privacyPeriods);
  await db
    .delete(opsSettings)
    .where(
      inArray(opsSettings.key, ['staff_task_owners', 'retention_trial_runs'])
    );
  clearOpsSettingsCache();
  await db.delete(scheduledRuns).where(eq(scheduledRuns.job, 'retention'));
  if (claimIds.length) {
    for (const table of [payoutLines, invoices, payoutReleases])
      await db.delete(table).where(inArray(table.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  if (leadIds.length) await db.delete(leads).where(inArray(leads.id, leadIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db
    .delete(gprApplications)
    .where(inArray(gprApplications.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(profiles).where(inArray(profiles.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

let info: ReturnType<typeof vi.spyOn>;
let ses: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  info = vi.spyOn(logger, 'info');
  ses = vi.spyOn(SESClient.prototype, 'send').mockResolvedValue({} as never);
});
afterEach(() => {
  // No flow in this file sends anything.
  expect(ses).not.toHaveBeenCalled();
  expect(
    info.mock.calls.filter((c: unknown[]) => String(c[0]).startsWith('[Email]'))
  ).toEqual([]);
  vi.restoreAllMocks();
});

describe('privacy requests', () => {
  const create = (who: Who, body: object = {}) =>
    call(who, 'POST', '/privacy/requests', {
      kind: 'deletion',
      receivedOn: today,
      receivedVia: 'phone',
      ...body,
    });
  const act = (who: Who, id: string, path: string, body: object = {}) =>
    call(who, 'POST', `/privacy/requests/${id}/${path}`, body);
  const taskOf = async (id: string): Promise<any> =>
    (
      await db
        .select()
        .from(staffTasks)
        .where(eq(staffTasks.dedupeKey, `privacy_request:${id}`))
    )[0];

  it('a case manager records one from a closed claim, with its task', async () => {
    const claimId = await makeClaim({ status: 'completed' });
    await db.insert(opsSettings).values({
      key: 'staff_task_owners',
      value: { privacy_request: ids.manager },
    });
    clearOpsSettingsCache();
    const { status, body } = await create('case_manager', { claimId });
    expect(status).toBe(201);
    expect(body.request).toMatchObject({
      claimId,
      status: 'new',
      person: {
        name: 'Mei Tanaka',
        email: `privacy-client-${tag}@example.com`,
      },
      responseDueOn: addOneMonth(today),
      owner: { id: ids.manager },
      createdBy: { id: ids.case_manager },
      allowed: { manage: false },
    });
    expect(await taskOf(body.request.id)).toMatchObject({
      type: 'privacy_request',
      claimId,
      ownerId: ids.manager,
      hardDeadline: addOneMonth(today),
      dueDate: requestTaskDue(addOneMonth(today), today, new Set()),
      status: 'open',
    });
    const noted = await act('case_manager', body.request.id, 'notes', {
      note: 'They called again.',
    });
    expect(noted.status).toBe(200);
    expect(noted.body.request.events.at(-1)).toMatchObject({
      action: 'note',
      detail: 'They called again.',
      by: { id: ids.case_manager },
    });
    const listed = await call(
      'case_manager',
      'GET',
      `/privacy/requests/for-claim/${claimId}`
    );
    expect(listed.body.requests).toHaveLength(1);
  });

  it('for an enquiry, and for someone without an account', async () => {
    const leadId = await makeLead('asks', { firstName: 'Ana' });
    const lead = (await create('case_manager', { leadId })).body.request;
    expect(lead).toMatchObject({
      leadId,
      claimId: null,
      person: { name: 'Ana', email: `asks-${tag}@example.com` },
    });
    expect((await create('case_manager')).status).toBe(400);
    const unknown = await create('case_manager', { personName: 'Jo Doe' });
    expect(unknown.status).toBe(201);
    const id = unknown.body.request.id;
    // Seen again by who created it and by managers only.
    const get = (who: Who) => call(who, 'GET', `/privacy/requests/${id}`);
    expect((await get('case_manager')).status).toBe(200);
    expect((await get('manager')).status).toBe(200);
  });

  it('one form saved twice is one request', async () => {
    const body = { personName: 'Twice', requestId: randomUUID() };
    const first = await create('manager', body);
    const second = await create('manager', body);
    expect(second.body.request.id).toBe(first.body.request.id);
  });

  it('is closed to others: caller, clients, other products', async () => {
    const claimId = await makeClaim({ caseType: 'vbl_refund' });
    expect(await create('manager', { claimId })).toMatchObject({
      status: 400,
      body: { code: 'not_gpr' },
    });
    for (const who of ['caller', 'client'] as const)
      expect((await create(who, { personName: 'X' })).status).toBe(403);
    expect(
      (await create('manager', { personName: 'X', receivedOn: '2099-01-01' }))
        .status
    ).toBe(400);
  });

  it('a case manager has no general list and decides nothing', async () => {
    const { id } = (await create('case_manager', { personName: 'Y' })).body
      .request;
    expect(
      (await call('case_manager', 'GET', '/privacy/requests')).status
    ).toBe(403);
    for (const [path, body] of [
      ['identity', { status: 'confirmed', note: 'x' }],
      ['response-due', { responseDueOn: today, reason: 'x' }],
      ['authorise-deletion', { note: 'x' }],
      ['complete', { outcome: 'fulfilled' }],
      ['reopen', { reason: 'x' }],
    ] as const)
      expect((await act('case_manager', id, path, body)).status, path).toBe(
        403
      );
    expect(
      (
        await call('case_manager', 'PATCH', `/privacy/requests/${id}`, {
          actionTaken: 'x',
        })
      ).status
    ).toBe(403);
    expect(
      (await call('case_manager', 'GET', `/privacy/requests/${id}/records`))
        .status
    ).toBe(403);
  });

  it('from the identity check to the answer; nothing is deleted', async () => {
    const claimId = await makeClaim({ stripePaymentId: 'pi_test' });
    await upload(claimId, 'passport');
    const { id } = (await create('case_manager', { claimId })).body.request;
    const before = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));

    const early = await act('manager', id, 'authorise-deletion', { note: 'x' });
    expect(early).toMatchObject({
      status: 409,
      body: { code: 'identity_open' },
    });
    expect(
      (await act('manager', id, 'complete', { outcome: 'fulfilled' })).body
    ).toMatchObject({ code: 'incomplete' });
    expect(
      (await act('manager', id, 'identity', { status: 'confirmed' })).status
    ).toBe(400);
    await act('manager', id, 'identity', {
      status: 'confirmed',
      note: 'Date of birth and VSNR by phone',
    });
    await act('manager', id, 'authorise-deletion', {
      note: 'All but invoices',
    });
    // Without the check the authorisation falls away.
    const back = await act('manager', id, 'identity', { status: 'pending' });
    expect(back.body.request.deletionAuthorised).toBeNull();
    await act('manager', id, 'identity', { status: 'confirmed', note: 'x' });
    await act('manager', id, 'authorise-deletion', {
      note: 'All but invoices',
    });

    const moved = await act('second_manager', id, 'response-due', {
      responseDueOn: addDaysIso(today, 60),
      reason: 'Complex, the person was told',
    });
    expect(moved.body.request.responseDueOn).toBe(addDaysIso(today, 60));
    expect((await taskOf(id)).hardDeadline).toBe(addDaysIso(today, 60));

    const { records } = (
      await call('manager', 'GET', `/privacy/requests/${id}/records`)
    ).body;
    expect(records.claims.map((c: any) => c.id)).toContain(claimId);
    expect(records.counts.documents).toBeGreaterThan(0);
    expect(records.processors.map((p: any) => p.name)).toContain('Stripe');

    const patched = await call('manager', 'PATCH', `/privacy/requests/${id}`, {
      status: 'in_progress',
      actionTaken: 'Prepared the deletion',
      exceptions: 'Invoices, eight years',
      completionEvidence: 'Note of today',
      responseText: 'We told them what is kept.',
      responseSentOn: today,
      responseChannel: 'email',
    });
    expect(patched.body.request).toMatchObject({ status: 'in_progress' });
    const done = await act('manager', id, 'complete', {
      outcome: 'partly_fulfilled',
    });
    expect(done.body.request).toMatchObject({
      status: 'completed',
      outcome: 'partly_fulfilled',
    });
    expect((await taskOf(id)).status).toBe('done');
    expect(
      (await act('manager', id, 'complete', { outcome: 'refused' })).status
    ).toBe(409);

    expect(
      await db.select().from(claimsTable).where(eq(claimsTable.id, claimId))
    ).toEqual(before);
    expect(
      await db
        .select()
        .from(claimDocuments)
        .where(eq(claimDocuments.claimId, claimId))
    ).toHaveLength(1);

    const list = async (view: string) =>
      (
        await call('manager', 'GET', `/privacy/requests?view=${view}`)
      ).body.requests.map((r: any) => r.id);
    expect(await list('completed')).toContain(id);
    expect(await list('open')).not.toContain(id);
    // Still open for a note, and for a second look.
    expect((await act('case_manager', id, 'notes', { note: 'x' })).status).toBe(
      200
    );
    expect(
      (await act('manager', id, 'reopen', { reason: 'Asked again' })).body
        .request.status
    ).toBe('in_progress');
    expect((await taskOf(id)).status).toBe('open');
  });

  it('its task closes with the request only', async () => {
    const { id } = (await create('manager', { personName: 'Z' })).body.request;
    const task = await taskOf(id);
    const closed = await call(
      'manager',
      'POST',
      `/staff-tasks/${task.id}/close`,
      { note: 'x' }
    );
    expect(closed.status).toBe(409);
  });

  it('stays when the claim goes', async () => {
    const claimId = await makeClaim();
    const { id } = (await create('manager', { claimId })).body.request;
    await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
    const [row] = await db
      .select()
      .from(privacyRequests)
      .where(eq(privacyRequests.id, id));
    expect(row.claimId).toBeNull();
  });
});

describe('periods', () => {
  it('defaults are not confirmed; a new number has to be confirmed again', async () => {
    const list = async () =>
      (await call('manager', 'GET', '/privacy/periods')).body.periods;
    const of = async (key: string) =>
      (await list()).find((p: any) => p.key === key);
    expect(await list()).toHaveLength(9);
    expect((await list()).every((p: any) => !p.confirmed)).toBe(true);
    expect(await of('accounting')).toMatchObject({ amount: 8, unit: 'years' });
    expect(await of('request_response')).toMatchObject({
      amount: 1,
      unit: 'months',
    });

    const put = (body: object, who: Who = 'manager') =>
      call(who, 'PUT', '/privacy/periods/account_data', body);
    expect((await put({ amount: 3, confirm: true })).status).toBe(400);
    expect((await put({ amount: 0 })).status).toBe(400);
    expect((await put({ amount: 3 }, 'case_manager')).status).toBe(403);
    await put({ amount: 3, confirm: true, note: 'Lawyer, 4 January' });
    expect((await of('account_data')).confirmed).toMatchObject({
      by: { id: ids.manager },
      note: 'Lawyer, 4 January',
    });
    await put({ amount: 3 });
    expect((await of('account_data')).confirmed).not.toBeNull();
    await put({ amount: 4 });
    expect(await of('account_data')).toMatchObject({
      amount: 4,
      confirmed: null,
    });
    await put({ amount: 3 });
  });
});

describe('sign-ins', () => {
  const rowOf = async (userId: string): Promise<any> =>
    (
      await db
        .select()
        .from(accountSignIns)
        .where(eq(accountSignIns.userId, userId))
    )[0];

  it('a password sign-in and a refreshed session are recorded', async () => {
    const email = `privacy-signin-${tag}@example.com`;
    const userId = await makeUser('signin', {
      passwordHash: await AuthService.hashPassword('Test-Passw0rd!'),
    });
    const post = (path: string, body: object) =>
      app.request(`/api/auth/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const res = await post('login', { email, password: 'Test-Passw0rd!' });
    expect(res.status).toBe(200);
    expect((await rowOf(userId)).lastSignInAt).not.toBeNull();
    expect((await rowOf(userId)).lastSessionAt).toBeNull();
    const { tokens: t } = (await res.json()) as any;
    expect(
      (await post('refresh', { refreshToken: t.refreshToken })).status
    ).toBe(200);
    const { lastSessionAt } = await rowOf(userId);
    expect(lastSessionAt).not.toBeNull();
    // Once a day at most.
    await recordSignIn({ id: userId }, 'session');
    expect((await rowOf(userId)).lastSessionAt).toEqual(lastSessionAt);
  });

  it('staff are not recorded, and a problem never stops the sign-in', async () => {
    await recordSignIn({ id: ids.manager, role: 'admin' });
    expect(await rowOf(ids.manager)).toBeUndefined();
    vi.spyOn(logger, 'error').mockImplementation(() => logger);
    await expect(recordSignIn({ id: randomUUID() })).resolves.toBeUndefined();
  });
});

describe('trial runs', () => {
  // An open request protects everything of the person (its own test below).
  beforeAll(async () => {
    await db.delete(staffTasks).where(eq(staffTasks.type, 'privacy_request'));
    await db
      .delete(privacyRequests)
      .where(inArray(privacyRequests.createdBy, userIds));
  });

  it('changes nothing: prepare, set aside, approve, check again', async () => {
    const claimId = await makeClaim({ status: 'rejected' });
    await upload(claimId, 'passport');
    await upload(claimId, 'payslip');
    await db.insert(claimCorrespondence).values({
      claimId,
      direction: 'firm_to_atlaes',
      source: 'admin',
      receivedDate: '2015-06-01',
      createdAt: old,
    });
    await db.insert(invoices).values({
      claimId,
      provider: 'none',
      status: 'paid',
      voucherDate: '2015-07-01',
      grossAmount: '1.00',
      taxRatePercent: '19.00',
    } as any);
    await call(
      'manager',
      'POST',
      `/privacy/retention/claims/${claimId}/closures`,
      {
        kind: 'rejection_final',
        closedOn: '2015-08-01',
        evidence: 'The client gave up the objection',
      }
    );
    const leadId = await makeLead('nothing');
    const account = await makeUser('nothing-account');
    await makeLead('nothing-account', {
      email: `privacy-nothing-account-${tag}@example.com`,
    });
    await db
      .insert(accountSignIns)
      .values({ userId: account, lastSignInAt: old })
      .onConflictDoUpdate({
        target: accountSignIns.userId,
        set: { lastSignInAt: old },
      });
    for (const [key, amount] of [
      ['prospect_email', 12],
      ['account_uploads', 12],
      ['contract_identity', 12],
      ['account_data', 3],
      ['contract_case', 3],
      ['contract_correspondence', 6],
      ['accounting', 8],
    ] as const)
      await confirm(key, amount);

    const before = await clientData();
    expect(Object.keys(before)).toEqual(
      expect.arrayContaining([
        'shared.users',
        'shared.documents',
        'claims.claims',
        'claims.invoices',
        'gpr.leads',
      ])
    );
    for (const cadence of ['quarterly', 'annual'] as const) {
      const batch = await prepare(cadence);
      const mine = await itemsOf(batch.id, [claimId, leadId, account]);
      expect([...mine.keys()].sort()).toEqual(
        cadence === 'quarterly'
          ? [
              `contract_identity:claim:${claimId}`,
              `prospect_email:lead:${leadId}`,
            ]
          : [
              `account_data:user:${account}`,
              `accounting:claim:${claimId}:2015`,
              `contract_case:claim:${claimId}`,
              `contract_correspondence:claim:${claimId}`,
            ]
      );
      expect([...mine.values()].every((i) => i.state === 'eligible')).toBe(
        true
      );
      const [first] = mine.values();
      const aside = await call(
        'manager',
        'POST',
        `/privacy/retention/items/${first.id}/set-aside`,
        { reason: 'Keep for now' }
      );
      expect(aside.body.item.state).toBe('set_aside');
      const seen = (
        await call('manager', 'GET', `/privacy/retention/batches/${batch.id}`)
      ).body.batch;
      const expected = seen.classes.reduce(
        (n: number, c: any) => n + c.eligible,
        0
      );
      const approved = await call(
        'manager',
        'POST',
        `/privacy/retention/batches/${batch.id}/approve`,
        { expected }
      );
      expect(approved.body.batch).toMatchObject({ status: 'approved' });
      const checked = await call(
        'manager',
        'POST',
        `/privacy/retention/batches/${batch.id}/recheck`
      );
      expect(checked.body.batch.rechecked).toBeUndefined();
      expect(checked.body.batch.recheckedAt).not.toBeNull();
      expect((await itemsOf(batch.id, [claimId])).size).toBeGreaterThan(0);
    }
    expect(await clientData()).toEqual(before);
  });

  it('asks separately for what was set aside before', async () => {
    const url = '/privacy/retention';
    for (const key of [
      'prospect_email',
      'account_uploads',
      'contract_identity',
    ])
      await confirm(key, 12);
    const again = await makeLead('again');
    const plain = await makeLead('plain');
    const key = (id: string) => `prospect_email:lead:${id}`;
    const first = await prepare('quarterly');
    const item = (await itemsOf(first.id, [again])).get(key(again));
    await call('manager', 'POST', `${url}/items/${item.id}/set-aside`, {
      reason: 'Court case',
    });
    await call('manager', 'POST', `${url}/batches/${first.id}/dismiss`, {
      reason: 'Not used',
    });
    for (const confirmed of [false, true]) {
      const { id } = await prepare('quarterly');
      const sum = (classes: any[], k: string) =>
        classes.reduce((n, c) => n + c[k], 0);
      const { batch } = (await call('manager', 'GET', `${url}/batches/${id}`))
        .body;
      const seen = batch.classes;
      const before = batch.setAsideBefore.map((i: any) => i.id);
      expect(before).toHaveLength(sum(seen, 'setAsideBefore'));
      const list = (
        await call(
          'manager',
          'GET',
          `${url}/batches/${id}/items?state=set_aside_before`
        )
      ).body;
      expect(list.total).toBe(before.length);
      expect(
        list.items.find((i: any) => i.subject.id === again).setAsideBefore
      ).toMatchObject({ reason: 'Court case', by: { id: ids.manager } });
      const done = await call(
        'manager',
        'POST',
        `${url}/batches/${id}/approve`,
        {
          expected: sum(seen, 'eligible'),
          ...(confirmed && { setAsideBefore: before }),
        }
      );
      expect(done.body.batch.status).toBe('approved');
      const items = await itemsOf(id, [again, plain]);
      expect(items.get(key(plain)).state).toBe('approved');
      expect(items.get(key(again)).state).toBe(
        confirmed ? 'approved' : 'eligible'
      );
    }
  });

  it('PostgreSQL refuses a write while the rules are read', async () => {
    await expect(
      readOnly(async (tx) =>
        (tx as unknown as typeof db)
          .update(users)
          .set({ email: 'x@example.com' })
          .where(eq(users.id, ids.client))
      )
    ).rejects.toThrow(/read-only transaction/);
    await expect(
      readOnly(async (tx) =>
        (tx as unknown as typeof db)
          .delete(users)
          .where(eq(users.id, ids.client))
      )
    ).rejects.toThrow(/read-only transaction/);
  });

  it('is for managers only', async () => {
    for (const who of ['case_manager', 'caller', 'client'] as const) {
      expect((await call(who, 'GET', '/privacy/retention')).status).toBe(403);
      expect(
        (
          await call(who, 'POST', '/privacy/retention/batches', {
            cadence: 'annual',
          })
        ).status
      ).toBe(403);
      expect(
        (
          await call(who, 'POST', '/privacy/retention/holds', {
            subject: { type: 'user', id: ids.client },
            kind: 'tax',
            reason: 'x',
          })
        ).status
      ).toBe(403);
    }
  });

  it('enquiries: the last contact counts, open ones are left out', async () => {
    const recent = await makeLead('recent', { repliedAt: new Date() });
    const waiting = await makeLead('waiting', {
      type: 'gpr-elig-reminder',
      status: null,
      reminderOptIn: true,
    });
    const open = await makeLead('open', { status: 'open', repliedAt: null });
    const reminded = await makeLead('reminded', {
      type: 'gpr-elig-reminder',
      status: null,
      reminderOptIn: true,
      reminderSentAt: new Date(),
    });
    const other = await makeLead('vbl', { type: 'vbl-reminder' });
    const all = [recent, waiting, open, reminded, other];
    const items = await itemsOf((await prepare('quarterly')).id, all);
    const state = (id: string) => {
      const i = items.get(`prospect_email:lead:${id}`);
      return i && [i.state, ...i.reasons];
    };
    expect(state(recent)).toBeUndefined();
    expect(state(waiting)).toEqual(['excluded', 'reminder_waiting']);
    expect(state(open)).toEqual(['excluded', 'enquiry_open']);
    // A reminder we sent is not a contact from the person.
    expect(state(reminded)).toEqual(['eligible']);
    expect(state(other)).toBeUndefined();
  });

  it('accounts: contracts, unclear orders and unknown sign-ins', async () => {
    const gpr = async (name: string, signedIn: Date | null = old) => {
      const id = await makeUser(name);
      await makeLead(name, { email: `privacy-${name}-${tag}@example.com` });
      await db
        .insert(accountSignIns)
        .values({ userId: id, lastSignInAt: signedIn });
      return id;
    };
    const plain = await gpr('acc-plain');
    const unknown = await gpr('acc-unknown', null);
    const recent = await gpr('acc-recent', new Date());
    const signed = await gpr('acc-signed');
    await makeClaim({
      userId: signed,
      status: 'draft',
      submittedAt: null,
      signatureCompletedAt: old,
    });
    const ordered = await gpr('acc-ordered');
    await makeClaim({ userId: ordered });
    const both = await gpr('acc-both');
    await makeClaim({ userId: both, caseType: 'vbl_refund' });
    const all = [plain, unknown, recent, signed, ordered, both];
    const items = await itemsOf((await prepare('annual')).id, all);
    const state = (id: string) => {
      const i = items.get(`account_data:user:${id}`);
      return i && [i.state, ...i.reasons];
    };
    expect(state(plain)).toEqual(['eligible']);
    expect(state(unknown)).toEqual(['excluded', 'sign_in_unknown']);
    expect(state(recent)).toBeUndefined();
    expect(state(signed)).toEqual(['excluded', 'order_unclear']);
    expect(state(ordered)).toBeUndefined();
    expect(state(both)).toEqual(['excluded', 'other_product']);
  });

  it('contracts: only a recorded end or the last payment starts the clock', async () => {
    const running = await makeClaim();
    const rejected = await makeClaim({ status: 'rejected' });
    const paid = await makeClaim({ status: 'completed' });
    const release = async (claimId: string, status: string) =>
      (
        await db
          .insert(payoutReleases)
          .values({
            claimId,
            status,
            amountReceivedEur: '100.00',
            valueDate: '2016-01-05',
            feeEur: '10.00',
            lawFirmFeeEur: '1.00',
            atlaesShareEur: '9.00',
            clientAmountEur: '90.00',
          } as any)
          .returning()
      )[0].id;
    const line = async (
      claimId: string,
      id: string,
      part: number,
      paidOn: string | null
    ) =>
      db.insert(payoutLines).values({
        claimId,
        payoutReleaseId: id,
        kind: 'client',
        part,
        parts: 2,
        recipient: 'Mei Tanaka',
        amount: '45.00',
        account: 'test',
        transferMethod: 'SEPA',
        reference: 'test',
        status: paidOn ? 'paid' : 'open',
        paidOn,
      } as any);
    const signed = await release(paid, 'signed');
    await line(paid, signed, 1, '2016-02-01');
    await line(paid, signed, 2, '2016-03-01');
    const partly = await makeClaim({ status: 'completed' });
    const second = await release(partly, 'signed');
    await line(partly, second, 1, '2016-02-01');
    await line(partly, second, 2, null);
    const all = [running, rejected, paid, partly];
    for (const id of all) await upload(id, 'passport');
    const items = await itemsOf((await prepare('quarterly')).id, all);
    const of = (id: string) => items.get(`contract_identity:claim:${id}`);
    expect(of(running)).toBeUndefined();
    expect(of(rejected)).toMatchObject({
      state: 'excluded',
      reasons: ['closure_missing'],
      keepUntil: null,
    });
    // The last of several payments.
    expect(of(paid)).toMatchObject({
      state: 'eligible',
      clockBasis: 'last_payout',
      clockOn: '2016-03-01',
      keepUntil: '2017-03-01',
    });
    expect(of(partly)).toMatchObject({
      state: 'excluded',
      reasons: ['payment_open'],
    });
  });

  it('a later letter counts from its own year', async () => {
    const claimId = await makeClaim({ status: 'rejected' });
    await db.insert(retentionClosures).values({
      claimId,
      kind: 'rejection_final',
      closedOn: '2016-05-01',
      evidence: 'x',
    });
    for (const receivedDate of ['2016-04-01', '2018-02-01', today])
      await db.insert(claimCorrespondence).values({
        claimId,
        direction: 'firm_to_atlaes',
        source: 'admin',
        receivedDate,
      });
    const items = await itemsOf((await prepare('annual')).id, [claimId]);
    const key = `contract_correspondence:claim:${claimId}`;
    expect(items.get(key).keepUntil).toBe('2022-12-31');
    expect(items.get(`${key}:2018`).keepUntil).toBe('2024-12-31');
    expect(items.has(`${key}:${today.slice(0, 4)}`)).toBe(false);
  });

  it('a hold or an open request protects, also after the approval', async () => {
    const claimId = await makeClaim({ status: 'rejected' });
    await upload(claimId, 'passport');
    await upload(claimId, 'payslip');
    await db.insert(retentionClosures).values({
      claimId,
      kind: 'rejection_final',
      closedOn: '2016-05-01',
      evidence: 'x',
    });
    const key = `contract_identity:claim:${claimId}`;
    const place = async (cls: string | null) =>
      (
        await call('manager', 'POST', '/privacy/retention/holds', {
          subject: { type: 'claim', id: claimId },
          class: cls,
          kind: 'dispute',
          reason: 'Court case',
        })
      ).body.hold.id;
    const release = (id: string) =>
      call('manager', 'POST', `/privacy/retention/holds/${id}/release`, {
        reason: 'Over',
      });
    // For one class only: the others stay in the run.
    const narrow = await place('contract_case');
    const batch = await prepare('quarterly');
    expect((await itemsOf(batch.id, [claimId])).get(key).state).toBe(
      'eligible'
    );
    const annual = await prepare('annual');
    expect(
      (await itemsOf(annual.id, [claimId])).get(
        `contract_case:claim:${claimId}`
      )
    ).toMatchObject({ state: 'excluded', reasons: ['hold_dispute'] });

    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(retentionBatchItems)
      .where(
        and(
          eq(retentionBatchItems.batchId, batch.id),
          eq(retentionBatchItems.state, 'eligible')
        )
      );
    const url = `/privacy/retention/batches/${batch.id}`;
    const stale = await call('manager', 'POST', `${url}/approve`, {
      expected: n + 1,
    });
    expect(stale.body.code).toBe('items_changed');
    await call('manager', 'POST', `${url}/approve`, { expected: n });
    const recheck = async () => {
      await call('manager', 'POST', `${url}/recheck`);
      return (await itemsOf(batch.id, [claimId])).get(key).recheck;
    };
    expect(await recheck()).toEqual({ ok: true, reasons: [] });
    const wide = await place(null);
    expect(await recheck()).toEqual({ ok: false, reasons: ['hold_dispute'] });
    await release(wide);
    const asked = await call('case_manager', 'POST', '/privacy/requests', {
      kind: 'access',
      claimId,
      receivedOn: today,
      receivedVia: 'email',
    });
    // The request, and the staff task that comes with it.
    expect(await recheck()).toEqual({
      ok: false,
      reasons: ['staff_task_open', 'privacy_request'],
    });
    await db
      .delete(privacyRequests)
      .where(eq(privacyRequests.id, asked.body.request.id));
    // Nothing is added to what was approved.
    const late = await makeLead('late');
    await recheck();
    expect((await itemsOf(batch.id, [late])).size).toBe(0);
    await release(narrow);
  });

  it('no approval while a period is not confirmed or was changed', async () => {
    await makeLead('unconfirmed');
    await db.delete(privacyPeriods);
    const batch = await prepare('quarterly');
    const url = `/privacy/retention/batches/${batch.id}`;
    const approve = async () => {
      const b = (await call('manager', 'GET', url)).body.batch;
      const expected = b.classes.reduce(
        (n: number, c: any) => n + c.eligible,
        0
      );
      return call('manager', 'POST', `${url}/approve`, { expected });
    };
    expect(await approve()).toMatchObject({
      status: 409,
      body: { code: 'period_not_confirmed' },
    });
    for (const key of [
      'prospect_email',
      'account_uploads',
      'contract_identity',
    ])
      await confirm(key, 10);
    expect(await approve()).toMatchObject({
      status: 409,
      body: { code: 'period_changed' },
    });
    const dismissed = await call('manager', 'POST', `${url}/dismiss`, {
      reason: 'Periods changed',
    });
    expect(dismissed.body.batch.status).toBe('dismissed');
    expect((await approve()).body.code).toBe('decided');
    await db.delete(privacyPeriods);
  });

  it('the daily job is off by default, then runs once per period', async () => {
    await makeLead('job');
    const run = async () => JSON.parse((await retentionJob({})).body);
    expect(await run()).toMatchObject({ on: false, prepared: 0 });
    await call('manager', 'PUT', '/privacy/retention', { automatic: true });
    const january = '2027-01-15';
    expect(await RetentionService.runDaily(january)).toEqual({
      on: true,
      prepared: 2,
    });
    expect(await RetentionService.runDaily('2027-01-16')).toEqual({
      on: true,
      prepared: 0,
    });
    // At the same time: the second one finds the period taken.
    const twice = await Promise.all([
      RetentionService.prepare('quarterly', null, '2027-04-01'),
      RetentionService.prepare('quarterly', null, '2027-04-01'),
    ]);
    expect(twice.filter(Boolean)).toHaveLength(1);
    const [automatic] = await db
      .select()
      .from(retentionBatches)
      .where(
        and(
          eq(retentionBatches.trigger, 'automatic'),
          eq(retentionBatches.periodKey, '2027-Q1')
        )
      );
    const task = async () =>
      (
        await db
          .select()
          .from(staffTasks)
          .where(eq(staffTasks.dedupeKey, `retention_batch:${automatic.id}`))
      )[0];
    expect(await task()).toMatchObject({
      type: 'retention_review',
      status: 'open',
      claimId: null,
    });
    await call(
      'manager',
      'POST',
      `/privacy/retention/batches/${automatic.id}/dismiss`,
      { reason: 'Test' }
    );
    expect((await task()).status).toBe('done');
    await call('manager', 'PUT', '/privacy/retention', { automatic: false });
    expect(await run()).toMatchObject({ on: false, prepared: 0 });
  });

  it('each record kind is in the class the handover gives it', async () => {
    const [signature] = await db
      .insert(signatures)
      .values({ userId: ids.client, signatureData: 'x', createdAt: old })
      .returning();
    const [application] = await db
      .insert(gprApplications)
      .values({ userId: ids.client } as any)
      .returning();
    const claimId = await makeClaim({
      status: 'completed',
      signatureId: signature.id,
      applicationId: application.id,
    });
    const file: Record<string, string> = {};
    for (const role of [
      'passport',
      'certified_id_form',
      'deceased_passport',
      'payslip',
      'abmeldung',
      'drv_refund_decision',
      'zahlungserklaerung',
      'proof_of_payment',
      'onward_receipt',
      'summary',
      'letter',
    ])
      file[role] = await upload(claimId, role);
    // Files that hang on a record, not on the claim.
    for (const role of [
      'proof_of_payment',
      'onward_receipt',
      'summary',
      'letter',
    ])
      await db
        .delete(claimDocuments)
        .where(eq(claimDocuments.documentId, file[role]));
    const [release] = await db
      .insert(payoutReleases)
      .values({
        claimId,
        status: 'signed',
        amountReceivedEur: '100.00',
        valueDate: '2016-01-05',
        feeEur: '10.00',
        lawFirmFeeEur: '1.00',
        atlaesShareEur: '9.00',
        clientAmountEur: '90.00',
        signedAt: new Date('2016-02-01T10:00:00Z'),
        zeDocumentId: file.zahlungserklaerung,
        onwardReceiptDocumentId: file.onward_receipt,
      } as any)
      .returning();
    await db.insert(payoutConfirmations).values({
      releaseId: release.id,
      documentId: file.proof_of_payment,
      sha256: 'x',
      amount: '90.00',
      currency: 'EUR',
      reference: 'test',
      transferDate: '2017-01-03',
    });
    await db.insert(payoutSummaries).values({
      releaseId: release.id,
      version: 1,
      kind: 'payment',
      dispatchedOn: '2017-01-04',
      documentId: file.summary,
      fileName: 'summary.pdf',
    });
    await db.insert(refundConfirmations).values({
      claimId,
      releaseId: release.id,
      version: 1,
      templateVersion: 'test',
      status: 'ready',
      fileName: 'confirmation.pdf',
      createdAt: new Date('2017-01-20T09:00:00Z'),
    });
    await db.insert(payoutLines).values({
      claimId,
      payoutReleaseId: release.id,
      kind: 'client',
      part: 1,
      parts: 1,
      recipient: 'Mei Tanaka',
      amount: '90.00',
      account: 'test',
      transferMethod: 'SEPA',
      reference: 'test',
      status: 'paid',
      paidOn: '2016-03-01',
    } as any);
    const [bill] = await db
      .insert(invoices)
      .values({
        claimId,
        provider: 'none',
        status: 'paid',
        voucherDate: '2016-01-10',
        grossAmount: '1.00',
        taxRatePercent: '19.00',
      } as any)
      .returning();
    const [correspondence] = await db
      .insert(claimCorrespondence)
      .values({
        claimId,
        direction: 'firm_to_atlaes',
        source: 'admin',
        receivedDate: '2016-02-02',
        documentId: file.letter,
      })
      .returning();

    const mine = (await readOnly(loadCandidates)).filter(
      (c) => c.subjectId === claimId
    );
    const where = (table: string, id?: string) =>
      mine
        .filter((c) =>
          c.records.some(
            (r) => r.table === table && (!id || r.ids.includes(id))
          )
        )
        .map((c) => [c.class, c.part].filter(Boolean).join(':'));
    const doc = (role: string) => where('shared.documents', file[role]);

    // Invoices and payment evidence: 8 years, by their own year.
    expect(where('claims.invoices', bill.id)).toEqual(['accounting:2016']);
    expect(where('claims.payout_releases')).toEqual(['accounting:2016']);
    expect(where('claims.payout_lines')).toEqual(['accounting:2016']);
    expect(where('claims.payout_confirmations')).toEqual(['accounting:2017']);
    expect(where('claims.payout_summaries')).toEqual(['accounting:2017']);
    expect(where('claims.refund_confirmations')).toEqual(['accounting:2017']);
    expect(doc('zahlungserklaerung')).toEqual(['accounting:2016']);
    expect(doc('onward_receipt')).toEqual(['accounting:2016']);
    expect(doc('proof_of_payment')).toEqual(['accounting:2017']);
    expect(doc('summary')).toEqual(['accounting:2017']);
    // Contract and correspondence: 6 years.
    expect(where('claims.claims', claimId)).toEqual([
      'contract_correspondence',
    ]);
    // The mandate: signed with this signature, its file named on the claim.
    expect(where('shared.signatures', signature.id)).toEqual([
      'contract_correspondence',
    ]);
    expect(where('claims.claim_correspondence', correspondence.id)).toEqual([
      'contract_correspondence',
    ]);
    expect(doc('letter')).toEqual(['contract_correspondence']);
    // Application, decision and ordinary documents: 3 years.
    expect(where('gpr.applications', application.id)).toEqual([
      'contract_case',
    ]);
    for (const role of ['payslip', 'abmeldung', 'drv_refund_decision'])
      expect(doc(role), role).toEqual(['contract_case']);
    // Identity copies: 12 months.
    for (const role of ['passport', 'certified_id_form', 'deceased_passport'])
      expect(doc(role), role).toEqual(['contract_identity']);
    // No file row is left without its class.
    expect(
      mine.flatMap((c) =>
        c.records
          .filter((r) => r.table === 'claims.claim_documents')
          .flatMap((r) => r.ids)
      )
    ).toHaveLength(7);
    // Rows go with the claim and the release: these must not go first.
    const keeps = (part: string) =>
      mine
        .find((c) => c.class === 'accounting' && c.part === part)!
        .needs!.flatMap((r) => r.ids)
        .sort();
    expect(keeps('2016')).toEqual([claimId, release.id].sort());
    expect(keeps('2017')).toEqual([claimId, release.id].sort());
  });

  it('a file that is a letter and the decision is kept as a letter', async () => {
    const claimId = await makeClaim({ status: 'rejected' });
    const shared = await upload(claimId, 'drv_refund_decision');
    const plain = await upload(claimId, 'payslip');
    await db.insert(claimCorrespondence).values({
      claimId,
      direction: 'firm_to_atlaes',
      source: 'admin',
      receivedDate: '2015-06-01',
      documentId: shared,
    });
    await db.insert(retentionClosures).values({
      claimId,
      kind: 'rejection_final',
      closedOn: '2015-08-01',
      evidence: 'x',
    });
    // As in January 2019: three years are over, six are not.
    const files = async (asOf: string) => {
      const id = (await RetentionService.prepare(
        'annual',
        { id: ids.manager, role: 'manager' } as any,
        asOf
      ))!;
      return Object.fromEntries(
        [...(await itemsOf(id, [claimId]))].map(([key, i]) => [
          key.split(':')[0],
          i.records.find((r: any) => r.table === 'shared.documents')?.ids ?? [],
        ])
      );
    };
    expect(await files('2019-01-10')).toEqual({ contract_case: [plain] });
    expect(await files('2022-01-10')).toEqual({
      contract_case: [plain],
      contract_correspondence: [shared],
    });
  });

  it('an end counts only as far as the claim shows it, and can be withdrawn', async () => {
    const claimId = await makeClaim();
    await upload(claimId, 'passport');
    const url = `/privacy/retention/claims/${claimId}/closures`;
    const end = {
      kind: 'rejection_final',
      closedOn: '2016-05-01',
      evidence: 'Waiver',
    };
    const item = async () =>
      (await itemsOf((await prepare('quarterly')).id, [claimId])).get(
        `contract_identity:claim:${claimId}`
      );
    const setStatus = (status: string) =>
      db.update(claimsTable).set({ status }).where(eq(claimsTable.id, claimId));
    expect(await call('manager', 'POST', url, end)).toMatchObject({
      status: 409,
      body: { code: 'claim_running' },
    });
    // Also one that is in the table already starts no clock.
    await db.insert(retentionClosures).values({ claimId, ...end });
    expect(await item()).toBeUndefined();
    const { body: seen } = await call(
      'manager',
      'GET',
      `/privacy/retention/claims/${claimId}`
    );
    expect(seen.problem).toMatch('still running');

    // Completed: the end is the last payment, and there is none.
    await setStatus('completed');
    expect(await item()).toMatchObject({
      state: 'excluded',
      reasons: ['closure_unproven'],
    });
    expect(
      (await call('manager', 'POST', url, { ...end, kind: 'refund_paid' })).body
        .code
    ).toBe('needs_payment');

    await setStatus('rejected');
    expect(await item()).toMatchObject({
      state: 'eligible',
      clockOn: '2016-05-01',
    });
    const { body } = await call('manager', 'POST', url, {
      ...end,
      closedOn: '2016-06-01',
    });
    expect(body.problem).toBeNull();
    const withdraw = (who: Who, reason = 'Wrong claim') =>
      call(
        who,
        'POST',
        `/privacy/retention/closures/${body.closures[0].id}/withdraw`,
        { reason }
      );
    expect((await withdraw('case_manager')).status).toBe(403);
    expect((await withdraw('manager', ' ')).status).toBe(400);
    const done = await withdraw('manager');
    expect(done.body.closures[0]).toMatchObject({
      closedOn: '2016-06-01',
      withdrawn: { reason: 'Wrong claim', by: { id: ids.manager } },
    });
    expect((await withdraw('manager')).status).toBe(404);
    // The entry before it does not come back.
    expect(await item()).toMatchObject({
      state: 'excluded',
      reasons: ['closure_missing'],
    });
    const logged = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'retention_closure_withdrawn'),
          eq(auditLogs.resourceId, claimId)
        )
      );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      userId: ids.manager,
      details: { closedOn: '2016-06-01', reason: 'Wrong claim' },
    });
  });

  it('the end of a contract needs evidence and a GPR claim', async () => {
    const claimId = await makeClaim({ status: 'rejected' });
    const vbl = await makeClaim({ caseType: 'vbl_refund' });
    const record = (id: string, over: object = {}, who: Who = 'manager') =>
      call(who, 'POST', `/privacy/retention/claims/${id}/closures`, {
        kind: 'rejection_final',
        closedOn: '2026-05-01',
        evidence: 'Waiver of the objection',
        ...over,
      });
    expect((await record(claimId, { evidence: ' ' })).status).toBe(400);
    expect((await record(claimId, { closedOn: '2099-01-01' })).status).toBe(
      400
    );
    expect((await record(vbl)).body.code).toBe('not_gpr');
    expect((await record(claimId, {}, 'case_manager')).status).toBe(403);
    await record(claimId);
    const { closures } = (await record(claimId, { closedOn: '2026-06-01' }))
      .body;
    expect(closures.map((c: any) => c.closedOn)).toEqual([
      '2026-06-01',
      '2026-05-01',
    ]);
  });
});
