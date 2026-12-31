/**
 * Law firm overview against PostgreSQL, with a firm of its own.
 *   pnpm vitest run src/services/law-firm-monitor.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../utils/db';
import {
  auditLogs,
  documents,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { claimFilings } from '../drizzle/schema/claim-filings';
import { claimRefilings } from '../drizzle/schema/claim-refilings';
import { claimCorrespondence, claimsTable } from '../drizzle/schema/claims';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { claimCase } from './client-updates/case-columns';
import {
  statementImports,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { AuthService } from '../utils/auth';
import lawFirmMonitorAdmin from '../routes/law-firm-monitor-admin';
import staffHomeAdmin from '../routes/staff-home-admin';
import { LawFirmService } from './law-firm';
import {
  LawFirmMonitorService,
  firmExceptions,
  type MonitorList,
} from './law-firm-monitor';
import * as email from './email';
import * as s3 from '../utils/s3';
import { OpsSettingsService } from './ops-settings';

const app = new Hono();
app.route('/api/admin/law-firm-monitor', lawFirmMonitorAdmin);
app.route('/api/admin/staff-home', staffHomeAdmin);
const tag = Math.random().toString(36).slice(2, 8);
// Monday, 21 December 2026, in Berlin.
const now = new Date('2026-12-21T09:00:00Z');
const at = (day: string, time = '09:00') => new Date(`${day}T${time}:00Z`);
const claimIds: string[] = [];
const ids: Record<string, string> = {};
let firmId = '';

const count = async (list: MonitorList) => {
  const r = await LawFirmMonitorService.records(list, now);
  return r.cases.length + r.uploads.length;
};
const overview = async (when = now) =>
  (await LawFirmMonitorService.overview(when))!;

async function claims(
  n: number,
  released: Date,
  over: Partial<typeof claimsTable.$inferInsert> = {}
) {
  const rows = await db
    .insert(claimsTable)
    .values(
      Array.from({ length: n }, () => ({
        userId: ids.client,
        caseType: 'drv_refund',
        status: 'submitted',
        handlingRoute: 'law_firm',
        firstName: 'Test',
        lastName: `Monitor${tag}`,
        lawFirmId: firmId,
        lawFirmReleasedAt: released,
        ...over,
      }))
    )
    .returning({ id: claimsTable.id });
  claimIds.push(...rows.map((r: { id: string }) => r.id));
}

async function letter(day: Date, over: object = {}) {
  await db.insert(lawFirmLetters).values({
    lawFirmId: firmId,
    uploadedBy: ids.member,
    fileName: 'letter.pdf',
    fileType: 'application/pdf',
    fileSize: 10,
    s3Key: 'x',
    fileSha256: Math.random().toString(16).slice(2).padEnd(64, '0'),
    status: 'matched',
    letterType: 'other',
    matchReason: 'vsnr_name',
    ocrStatus: 'done',
    createdAt: day,
    ...over,
  } as typeof lawFirmLetters.$inferInsert);
}

async function statement(
  day: Date,
  lines: { hash: string; valueDate: string | null; status?: string }[],
  uploadedBy = ids.member
) {
  const [row] = await db
    .insert(statementImports)
    .values({
      lawFirmId: firmId,
      uploadedBy,
      fileName: 'kontoeingaenge.csv',
      fileKind: 'csv',
      columnMap: {},
      lineCount: lines.length,
      createdAt: day,
    })
    .returning();
  if (lines.length)
    await db.insert(statementLines).values(
      lines.map((l, i) => ({
        importId: row.id,
        lawFirmId: firmId,
        lineNo: i + 1,
        valueDate: l.valueDate,
        amount: '100.00',
        status: l.status ?? 'unmatched',
        dedupeHash: `${tag}-${l.hash}`,
      }))
    );
}

beforeAll(async () => {
  for (const [name, role] of [
    ['client', 'user'],
    ['member', 'law_firm'],
    ['manager', 'admin'],
    ['case_manager', 'admin'],
    ['caller', 'admin'],
  ]) {
    const [u] = await db
      .insert(users)
      .values({
        email: `monitor-${name}-${tag}@example.com`,
        emailVerified: true,
        role,
      })
      .returning();
    ids[name] = u.id;
    if (role === 'admin')
      await db
        .insert(staffRoles)
        .values({ userId: u.id, role: name as 'manager' });
  }
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Monitor ${tag}` })
    .returning();
  firmId = firm.id;
  vi.spyOn(LawFirmService, 'getDefaultFirm').mockResolvedValue({
    id: firmId,
    name: firm.name,
  } as never);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(lawFirmLetters).where(eq(lawFirmLetters.lawFirmId, firmId));
  await db
    .delete(statementImports)
    .where(eq(statementImports.lawFirmId, firmId));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(auditLogs).where(eq(auditLogs.userId, ids.member));
  await db.delete(documents).where(eq(documents.userId, ids.member));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db
    .delete(staffRoles)
    .where(inArray(staffRoles.userId, Object.values(ids)));
  await db.delete(users).where(inArray(users.id, Object.values(ids)));
});

const call = (who: string, path: string, at = 'law-firm-monitor') =>
  app.request(`/api/admin/${at}${path}`, {
    headers: {
      Authorization: `Bearer ${
        AuthService.generateTokens({
          userId: ids[who],
          email: `monitor-${who}-${tag}@example.com`,
          emailVerified: true,
          role: 'admin',
        }).accessToken
      }`,
    },
  });

describe('applications at the law firm', () => {
  it('32 released this month, 27 posted, 7 waiting, 3 for a week', async () => {
    await claims(27, at('2026-12-02'), {
      lawFirmSubmittedAt: at('2026-12-10', '12:00'),
    });
    // Monday to Monday: late today. Tuesday: not yet.
    await claims(1, at('2026-12-14'));
    await claims(4, at('2026-12-15'), {
      lawFirmDownloadedAt: at('2026-12-16'),
    });
    await claims(2, at('2026-11-20'));
    // None of these is in a figure.
    await claims(1, at('2026-11-20'), { status: 'rejected' });
    await claims(1, at('2026-12-01'), { caseType: 'bav_cashout' });
    await claims(1, at('2026-12-01'), { handlingRoute: 'direct' });

    expect((await overview()).counts).toEqual({
      released: 32,
      submitted: 27,
      awaiting: 7,
      overdue: 3,
      originals: 0,
    });
  });

  it('every figure opens exactly its records', async () => {
    const { counts } = await overview();
    for (const list of [
      'released',
      'submitted',
      'awaiting',
      'overdue',
      'originals',
    ] as const)
      expect(await count(list), list).toBe(counts[list]);
    const { cases } = await LawFirmMonitorService.records('awaiting', now);
    // Longest waiting first, with the three dates apart.
    expect(cases.map((c) => c.releasedOn)).toEqual([
      '2026-11-20',
      '2026-11-20',
      '2026-12-14',
      ...Array(4).fill('2026-12-15'),
    ]);
    expect(cases[6]).toMatchObject({
      downloadedOn: '2026-12-16',
      postedOn: null,
      days: 6,
      overdue: false,
    });
  });

  it('the month and the days are those of Berlin', async () => {
    // 23:30 UTC on 30 November is 1 December in Berlin.
    await claims(1, at('2026-11-30', '23:30'), {
      lawFirmSubmittedAt: at('2026-12-05', '12:00'),
    });
    expect((await overview()).counts).toMatchObject({
      released: 33,
      submitted: 28,
    });
  });
});

describe('second applications', () => {
  it('count like the first one until they are posted', async () => {
    const before = (await overview()).counts;
    const own: string[] = [];
    const refiling = async (over: object) => {
      // Posted once, long ago.
      await claims(1, at('2026-02-02'), {
        lawFirmSubmittedAt: at('2026-02-10', '12:00'),
      });
      const claimId = claimIds.at(-1)!;
      own.push(claimId);
      const [r] = await db
        .insert(drvRejections)
        .values({ claimId, state: 'recorded' })
        .returning();
      await db
        .insert(claimRefilings)
        .values({ claimId, rejectionId: r.id, ...over });
      return claimId;
    };
    await refiling({ state: 'preparing' });
    expect((await overview()).counts).toEqual(before);
    const late = await refiling({
      state: 'released',
      releasedAt: at('2026-12-14'),
      downloadedAt: at('2026-12-15'),
    });
    await refiling({ state: 'released', releasedAt: at('2026-12-15') });
    expect((await overview()).counts).toEqual({
      released: before.released + 2,
      submitted: before.submitted,
      awaiting: before.awaiting + 2,
      overdue: before.overdue + 1,
      originals: before.originals,
    });
    const { cases } = await LawFirmMonitorService.records('overdue', now);
    expect(cases.find((c) => c.claimId === late)).toMatchObject({
      secondApplication: true,
      releasedOn: '2026-12-14',
      downloadedOn: '2026-12-15',
      postedOn: null,
      days: 7,
    });

    const [f] = await db
      .insert(claimFilings)
      .values({ claimId: late, number: 2, filedOn: '2026-12-20' })
      .returning();
    await db
      .update(claimRefilings)
      .set({ state: 'filed', filingId: f.id })
      .where(eq(claimRefilings.claimId, late));
    expect((await overview()).counts).toEqual({
      released: before.released + 2,
      submitted: before.submitted + 1,
      awaiting: before.awaiting + 1,
      overdue: before.overdue,
      originals: before.originals,
    });
    await db.delete(claimsTable).where(inArray(claimsTable.id, own));
    expect((await overview()).counts).toEqual(before);
  });
});

describe('uploads of the law firm', () => {
  it('has no age before the first upload, and that is no warning', async () => {
    const o = await overview();
    expect(o.letters).toEqual({ lastOn: null, days: null, late: false });
    expect(o.statements).toMatchObject({ late: false, coveredThrough: null });
  });

  it('letters: the last real upload of the firm, late from day 7', async () => {
    await letter(at('2026-12-14'));
    await letter(at('2026-12-20'), { status: 'dismissed' });
    await letter(at('2026-12-20'), { uploadedBy: ids.manager });
    expect((await overview()).letters).toEqual({
      lastOn: '2026-12-14',
      days: 7,
      late: true,
    });
    expect((await overview(at('2026-12-20'))).letters.late).toBe(false);
    expect(await count('letters')).toBe(1);
  });

  it('letters: an earlier upload on the page of a GPR case counts too', async () => {
    vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
    vi.spyOn(email, 'sendOpsLawFirmActivityEmail').mockResolvedValue(true);
    await claims(1, at('2026-12-02'), {
      lawFirmSubmittedAt: at('2026-12-10', '12:00'),
    });
    const gpr = claimIds.at(-1)!;
    await claims(1, at('2026-12-02'), { caseType: 'bav_cashout' });
    const bav = claimIds.at(-1)!;
    const upload = async (claimId: string, name: string, day: Date) => {
      const item = await LawFirmService.addCorrespondence(
        firmId,
        claimId,
        ids.member,
        new File(['x'], name, { type: 'application/pdf' }),
        {}
      );
      await db
        .update(claimCorrespondence)
        .set({ createdAt: day })
        .where(eq(claimCorrespondence.id, item.id));
      return item.id;
    };
    // CompanyPension letters are no DRV correspondence.
    await upload(bav, 'provider.pdf', at('2026-12-21', '07:00'));
    expect((await overview()).letters.lastOn).toBe('2026-12-14');

    // The case page takes no DRV letters any more; the old ones are kept.
    await expect(upload(gpr, 'bescheid.pdf', at('2026-12-19'))).rejects.toThrow(
      'Posteingang'
    );
    const id = await upload(bav, 'bescheid.pdf', at('2026-12-19'));
    await db
      .update(claimCorrespondence)
      .set({ claimId: gpr })
      .where(eq(claimCorrespondence.id, id));
    expect((await overview()).letters).toEqual({
      lastOn: '2026-12-19',
      days: 2,
      late: false,
    });
    const { uploads } = await LawFirmMonitorService.records('letters', now);
    expect(uploads.map((u) => u.fileName)).toEqual([
      'bescheid.pdf',
      'letter.pdf',
    ]);
    expect(uploads[0].claimId).toBe(gpr);

    // What the return channel files to the case is not counted twice, and
    // staff do not reset the clock.
    const set = (over: object) =>
      db
        .update(claimCorrespondence)
        .set(over)
        .where(eq(claimCorrespondence.id, id));
    await set({ source: 'return_channel' });
    expect(await count('letters')).toBe(1);
    await set({ source: 'portal_upload', uploadedBy: ids.manager });
    expect(await count('letters')).toBe(1);
  });

  it('a case stopped after the download is shown as on hold until it is posted', async () => {
    await claims(1, at('2026-12-18'), {
      lawFirmDownloadedAt: at('2026-12-18', '10:00'),
      lawFirmStoppedAt: at('2026-12-19'),
    });
    const id = claimIds.at(-1)!;
    const shown = async (list: MonitorList) =>
      (await LawFirmMonitorService.records(list, now)).cases.find(
        (c) => c.claimId === id
      );
    expect((await shown('awaiting'))?.onHold).toBe(true);
    await db
      .update(claimsTable)
      .set({ lawFirmSubmittedAt: at('2026-12-20') })
      .where(eq(claimsTable.id, id));
    expect((await shown('released'))?.onHold).toBe(false);
  });

  it('statements: a repeated file does not count, an old one moves no coverage', async () => {
    await statement(at('2026-12-10'), [{ hash: 'a', valueDate: '2026-12-09' }]);
    await statement(at('2026-12-18'), [
      { hash: 'a', valueDate: '2026-12-09', status: 'duplicate' },
    ]);
    await statement(at('2026-12-18'), []);
    await statement(
      at('2026-12-19'),
      [{ hash: 'staff', valueDate: '2026-12-18' }],
      ids.manager
    );
    expect((await overview()).statements).toEqual({
      lastOn: '2026-12-10',
      days: 11,
      late: true,
      coveredThrough: '2026-12-09',
    });

    // An older statement sent today: a new upload, but no newer coverage.
    await statement(at('2026-12-21', '08:00'), [
      { hash: 'old', valueDate: '2026-10-30' },
      { hash: 'typo', valueDate: '2027-01-30' },
    ]);
    expect((await overview()).statements).toEqual({
      lastOn: '2026-12-21',
      days: 0,
      late: false,
      coveredThrough: '2026-12-09',
    });
    expect(await count('statements')).toBe(2);
  });

  it('three thresholds that do not move each other', async () => {
    const spy = vi
      .spyOn(OpsSettingsService, 'lawFirmMonitor')
      .mockResolvedValue({
        postingDays: 30,
        lettersDays: 8,
        statementsDays: 1,
      });
    const o = await overview(at('2026-12-21', '20:00'));
    expect(o.counts.awaiting).toBe(7);
    expect(o.counts.overdue).toBe(2);
    expect(o.letters.late).toBe(false);
    spy.mockRestore();
  });
});

describe('the intervention list of the managers', () => {
  const age = (days: number | null, late: boolean) => ({
    lastOn: null,
    days,
    late,
  });

  it('has a line for each figure past its limit, and only for those', () => {
    expect(
      firmExceptions({
        counts: { overdue: 0 },
        letters: age(6, false),
        statements: age(null, false),
      })
    ).toEqual([]);
    expect(
      firmExceptions({
        counts: { overdue: 3 },
        letters: age(7, true),
        statements: age(11, true),
      })
    ).toEqual([
      { reason: 'firm_posting', list: 'overdue', count: 3, days: null },
      { reason: 'firm_letters', list: 'letters', count: null, days: 7 },
      { reason: 'firm_statements', list: 'statements', count: null, days: 11 },
    ]);
  });

  it('is sent with the tasks, without a task of its own', async () => {
    const { overdue } = (await overview(new Date())).counts;
    const res = await call('manager', '/interventions', 'staff-home');
    expect(res.status).toBe(200);
    const { firm, tasks } = await res.json();
    expect(overdue).toBeGreaterThan(0);
    expect(firm).toMatchObject({ failed: false, postingDays: 7 });
    expect(firm.lines[0]).toEqual({
      reason: 'firm_posting',
      list: 'overdue',
      count: overdue,
      days: null,
    });
    expect(tasks.some((t: any) => claimIds.includes(t.claimId))).toBe(false);
  });

  it('keeps its tasks when the figures cannot be read', async () => {
    const spy = vi
      .spyOn(LawFirmMonitorService, 'overview')
      .mockRejectedValue(new Error('down'));
    const res = await call('manager', '/interventions', 'staff-home');
    spy.mockRestore();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.firm).toMatchObject({ failed: true, lines: [] });
    expect(Array.isArray(body.tasks)).toBe(true);
  });
});

it('with ?posted=any a posting date of staff counts, as in the list', async () => {
  await claims(1, at('2026-12-03'));
  const id = claimIds.at(-1)!;
  await db
    .update(claimCase)
    .set({ submissionDate: '2026-12-05' })
    .where(eq(claimCase.id, id));
  const awaiting = async (query: string) => {
    const { overview: o } = await (await call('manager', query)).json();
    const list = await call('manager', `/awaiting${query}`);
    const { cases } = await list.json();
    expect(cases).toHaveLength(o.counts.awaiting);
    return cases.some((c: any) => c.claimId === id);
  };
  expect(await awaiting('')).toBe(true);
  expect(await awaiting('?posted=any')).toBe(false);
});

describe('another month', () => {
  it('moves the first two figures and their lists only', async () => {
    const [nov, dec] = await Promise.all(
      ['2026-11', '2026-12'].map((m) => LawFirmMonitorService.overview(now, m))
    );
    expect(dec!.counts).toEqual((await overview()).counts);
    expect(nov!.counts.released).not.toBe(dec!.counts.released);
    expect(nov!.counts).toMatchObject({
      awaiting: dec!.counts.awaiting,
      overdue: dec!.counts.overdue,
    });
    const res = await call('manager', '/released?month=2026-11');
    const { cases } = await res.json();
    expect(cases).toHaveLength(nov!.counts.released);
    for (const c of cases) expect(c.releasedOn).toMatch(/^2026-11-/);
    // A month to come is no month: this one.
    const wrong = await (
      await call('manager', '/released?month=2099-01')
    ).json();
    const plain = await (await call('manager', '/released')).json();
    expect(wrong.cases).toEqual(plain.cases);
  });
});

describe('access', () => {
  it('is for managers', async () => {
    expect((await call('manager', '')).status).toBe(200);
    expect((await call('manager', '/overdue')).status).toBe(200);
    expect((await call('manager', '/nonsense')).status).toBe(404);
    for (const who of ['case_manager', 'caller'])
      for (const path of ['', '/overdue'])
        expect((await call(who, path)).status, who).toBe(403);
  });
});
