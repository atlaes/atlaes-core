/**
 * Law firm overview against PostgreSQL, with a firm of its own.
 *   pnpm vitest run src/services/law-firm-monitor.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../utils/db';
import { lawFirms, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { claimsTable } from '../drizzle/schema/claims';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import {
  statementImports,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { AuthService } from '../utils/auth';
import lawFirmMonitorAdmin from '../routes/law-firm-monitor-admin';
import { LawFirmService } from './law-firm';
import { LawFirmMonitorService, type MonitorList } from './law-firm-monitor';
import { OpsSettingsService } from './ops-settings';

const app = new Hono();
app.route('/api/admin/law-firm-monitor', lawFirmMonitorAdmin);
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
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db
    .delete(staffRoles)
    .where(inArray(staffRoles.userId, Object.values(ids)));
  await db.delete(users).where(inArray(users.id, Object.values(ids)));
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
    });
  });

  it('every figure opens exactly its records', async () => {
    const { counts } = await overview();
    for (const list of [
      'released',
      'submitted',
      'awaiting',
      'overdue',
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

describe('access', () => {
  const call = (who: string, path: string) =>
    app.request(`/api/admin/law-firm-monitor${path}`, {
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
  it('is for managers', async () => {
    expect((await call('manager', '')).status).toBe(200);
    expect((await call('manager', '/overdue')).status).toBe(200);
    expect((await call('manager', '/nonsense')).status).toBe(404);
    for (const who of ['case_manager', 'caller'])
      for (const path of ['', '/overdue'])
        expect((await call(who, path)).status, who).toBe(403);
  });
});
