/**
 * Delay mails and direct filing of German pension refunds (launch task 61)
 * against PostgreSQL; the mail function is a spy.
 *   pnpm vitest run src/services/law-firm-delay-mails.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { env } from '../utils/env';
import { AuthService } from '../utils/auth';
import { auditLogs, users } from '../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import admin from '../routes/admin';
import { ClientUpdatesService } from './client-updates';
import * as email from './email';
import { OpsSettingsService } from './ops-settings';
import { DEFAULT_LAW_FIRM_ID, LawFirmService } from './law-firm';

const app = new Hono();
app.route('/api/admin', admin);
const tag = Math.random().toString(36).slice(2, 8);
const mail = vi
  .spyOn(email, 'sendOpsLawFirmActivityEmail')
  .mockResolvedValue(true);
const opsAddress = env.OPS_NOTIFICATION_EMAIL;
const claimIds: string[] = [];
let userId = '';
let adminId = '';
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

async function makeClaim(
  lastName: string,
  over: Partial<typeof claimsTable.$inferInsert>
) {
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      status: 'submitted',
      caseType: 'drv_refund',
      firstName: 'Test',
      lastName: `${lastName}${tag}`,
      ...over,
    })
    .returning();
  claimIds.push(c.id);
  return c.id as string;
}
const atFirm = {
  handlingRoute: 'law_firm',
  lawFirmId: DEFAULT_LAW_FIRM_ID,
  lawFirmReleasedAt: daysAgo(20),
  lawFirmDownloadedAt: daysAgo(18),
} as const;
const mailed = () => JSON.stringify(mail.mock.calls);

const route = (claimId: string, handlingRoute: string) =>
  app.request(`/api/admin/claims/${claimId}/routing`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${
        AuthService.generateTokens({
          userId: adminId,
          email: `delay-admin-${tag}@example.com`,
          emailVerified: true,
          role: 'admin',
        }).accessToken
      }`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ handlingRoute }),
  });

beforeAll(async () => {
  (env as { OPS_NOTIFICATION_EMAIL?: string }).OPS_NOTIFICATION_EMAIL =
    'ops@example.com';
  const mk = async (name: string, role: string) =>
    (
      await db
        .insert(users)
        .values({
          email: `delay-${name}-${tag}@example.com`,
          emailVerified: true,
          role,
        })
        .returning()
    )[0].id;
  userId = await mk('client', 'user');
  adminId = await mk('admin', 'admin');
});

afterAll(async () => {
  (env as { OPS_NOTIFICATION_EMAIL?: string }).OPS_NOTIFICATION_EMAIL =
    opsAddress;
  mail.mockRestore();
  await db
    .delete(claimWorkflowStates)
    .where(inArray(claimWorkflowStates.claimId, claimIds));
  await db.delete(auditLogs).where(eq(auditLogs.userId, adminId));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(users).where(inArray(users.id, [userId, adminId]));
});

describe('delay mails', () => {
  it('no download mail for GPR; CompanyPension keeps its own', async () => {
    await makeClaim('Gprdelay', atFirm);
    await makeClaim('Bavdelay', { ...atFirm, caseType: 'bav_cashout' });
    mail.mockClear();
    await LawFirmService.warnOverdueSubmissions();
    expect(mailed()).not.toContain(`Gprdelay${tag}`);
    expect(mailed()).toContain(`Bavdelay${tag}`);
  });

  it('the daily mail leaves out unposted GPR cases, not the other warnings', async () => {
    const late = await makeClaim('Lateupdate', {
      ...atFirm,
      fundsReceivedAt: daysAgo(15),
    } as never);
    mail.mockClear();
    const { warnings } = await ClientUpdatesService.runDaily();
    const kinds = warnings.filter((w) => w.claimId === late).map((w) => w.kind);
    // Still on the claim itself.
    expect(kinds).toContain('posting_date_unconfirmed');
    const lines = mail.mock.calls.flatMap((c) => c[0].detailLines ?? []);
    const about = (name: string) =>
      lines.filter((l) => l.includes(`${name}${tag}`));
    expect(about('Lateupdate').join()).not.toMatch(/posting date unconfirmed/);
    expect(about('Gprdelay')).toEqual([]);
    expect(about('Bavdelay').join()).toMatch(/posting date unconfirmed/);
    // The subject counts what the mail lists.
    const [call] = mail.mock.calls.filter((c) =>
      c[0].subject.startsWith('Client updates:')
    );
    expect(call[0].subject).toContain(`${call[0].detailLines!.length} warning`);
  });
});

it('the posting limit of the settings is for GPR only', async () => {
  const gpr = await makeClaim('Limit', atFirm);
  const bav = await makeClaim('Limit', { ...atFirm, caseType: 'bav_cashout' });
  const spy = vi
    .spyOn(OpsSettingsService, 'lawFirmMonitor')
    .mockResolvedValue({ postingDays: 60, lettersDays: 7, statementsDays: 7 });
  const late = (await ClientUpdatesService.listWarnings())
    .filter((w) => w.kind === 'posting_date_unconfirmed')
    .map((w) => w.claimId);
  spy.mockRestore();
  expect(late).toContain(bav);
  expect(late).not.toContain(gpr);
});

describe('direct filing', () => {
  it('cannot be chosen for a German pension refund', async () => {
    const id = await makeClaim('Route', { handlingRoute: 'law_firm' });
    const res = await route(id, 'direct');
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/through the law firm/);
    const byDefault = await makeClaim('Default', { handlingRoute: null });
    expect((await route(byDefault, 'direct')).status).toBe(409);
  });

  it('a claim on that route already can go to the law firm', async () => {
    const id = await makeClaim('Already', { handlingRoute: 'direct' });
    expect((await route(id, 'direct')).status).toBe(200);
    expect((await route(id, 'law_firm')).status).toBe(200);
  });

  it('stays for the other services', async () => {
    const id = await makeClaim('Kvbw', {
      caseType: 'vbl_refund',
      handlingRoute: 'law_firm',
    });
    expect((await route(id, 'direct')).status).toBe(200);
  });
});
