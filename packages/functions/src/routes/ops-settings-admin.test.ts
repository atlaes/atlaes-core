import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { users } from '../drizzle/schema/shared';
import integrationsAdmin from './integrations-admin';
import { AuthService } from '../utils/auth';
import {
  DEFAULT_PAYOUT_TIMERS,
  DEFAULT_POSTAL_AGENT,
  OpsSettingsService,
  clearOpsSettingsCache,
  postalAgentLines,
  refundConfirmationFrom,
} from '../services/ops-settings';
import { REFUND_CONFIRMATION_VERSION } from '../services/payout-flow/refund-confirmation-version';
import {
  EMPLOYER_EMAIL_VERSION,
  employerEmail,
} from '../utils/service-check-texts';

// Admin-managed ops settings against a real database (migration 0035).
//   pnpm vitest run src/routes/ops-settings-admin.test.ts
const TEST_DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';

let testClient: ReturnType<typeof postgres>;
let app: Hono;
const stamp = Date.now();
const userIds: string[] = [];

async function makeUser(role: string, tag: string) {
  const [user] = await drizzle(testClient)
    .insert(users)
    .values({
      email: `test-ops-settings-${tag}-${stamp}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(user.id);
  return AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role,
  }).accessToken;
}

const call = (
  method: string,
  path: string,
  token: string | null,
  body?: unknown
) =>
  app.request(`/api/admin/integrations${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe('admin ops settings', () => {
  let adminToken: string;
  let userToken: string;

  beforeAll(async () => {
    testClient = postgres(TEST_DATABASE_URL);
    app = new Hono();
    app.route('/api/admin/integrations', integrationsAdmin);
    adminToken = await makeUser('admin', 'admin');
    userToken = await makeUser('user', 'user');
    await testClient`DELETE FROM shared.ops_settings`;
    clearOpsSettingsCache();
  });

  afterAll(async () => {
    try {
      await testClient`DELETE FROM shared.ops_settings`;
      for (const id of userIds) {
        await testClient`DELETE FROM shared.audit_logs WHERE user_id = ${id}::uuid`;
        await testClient`DELETE FROM shared.users WHERE id = ${id}::uuid`;
      }
    } finally {
      await testClient.end();
      clearOpsSettingsCache();
    }
  });

  it('is admin-only', async () => {
    expect((await call('GET', '/ops-settings', null)).status).toBe(401);
    expect((await call('GET', '/ops-settings', userToken)).status).toBe(403);
    expect(
      (await call('PUT', '/ops-settings/postal_agent', userToken, {})).status
    ).toBe(403);
  });

  it('falls back to the owner-supplied postal agent', async () => {
    const body = await (await call('GET', '/ops-settings', adminToken)).json();
    expect(body.settings.map((s: { key: string }) => s.key)).toEqual([
      'postal_agent',
      'direct_dispatch_operator',
      'payout_timers',
      'payout_reviews',
      'eligibility_exclusions',
      'working_calendar',
      'refund_documents',
      'payout_signing',
      'payout_signer',
      'summitfx_stall',
      'summitfx_portal',
      'payout_completion',
      'identity_window',
      'application_reminders',
      'document_reminders',
      'review_invitation',
      'refund_confirmation',
      'staff_task_owners',
      'staff_task_targets',
      'client_more_time',
      'a1002_validity',
      'staff_overdue_alert',
      'law_firm_monitor',
      'retention_trial_runs',
      'office_call_rules',
      'objections',
      'statement_warning',
      'statement_import',
      'letter_translation',
      'paper_originals',
      'intake_checks',
      'refiling',
      'other_refunds',
      'friend_referrals',
      'inactive_orders',
      'survivor_packs',
      'older_payout_mails',
      'manual_application',
    ]);
    expect(body.settings[0]).toMatchObject({
      source: 'default',
      value: DEFAULT_POSTAL_AGENT,
    });
    expect(postalAgentLines(await OpsSettingsService.postalAgent())).toEqual([
      'Anna Kliem',
      'Kaskelstr. 46',
      '10317 Berlin',
    ]);
    expect(await OpsSettingsService.dispatchOperator()).toBeNull();
  });

  it('the hold on older payout e-mails is not changed here', async () => {
    for (const send of [true, false]) {
      const res = await call(
        'PUT',
        '/ops-settings/older_payout_mails',
        adminToken,
        { send }
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('After the update');
    }
    expect(await OpsSettingsService.olderPayoutMails()).toEqual({
      send: false,
    });
  });

  it('validates, saves and audits a change', async () => {
    const bad = await call('PUT', '/ops-settings/postal_agent', adminToken, {
      name: 'Anna Kliem',
      street: '',
      postalCode: '10317',
      city: 'Berlin',
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe('Enter the street');

    const res = await call('PUT', '/ops-settings/postal_agent', adminToken, {
      name: ' Anna  Kliem ',
      coLine: 'c/o Example GmbH',
      street: 'Kaskelstr. 46',
      postalCode: '10317',
      city: 'Berlin',
    });
    expect(res.status).toBe(200);
    expect((await res.json()).setting).toMatchObject({
      source: 'admin',
      value: { name: 'Anna Kliem', coLine: 'c/o Example GmbH' },
    });
    expect(postalAgentLines(await OpsSettingsService.postalAgent())).toEqual([
      'Anna Kliem',
      'c/o Example GmbH',
      'Kaskelstr. 46',
      '10317 Berlin',
    ]);

    await call('PUT', '/ops-settings/direct_dispatch_operator', adminToken, {
      name: 'ATLAES Ops',
    });
    expect(await OpsSettingsService.dispatchOperator()).toEqual({
      name: 'ATLAES Ops',
    });

    // Never paused or opened by an empty request.
    const url = '/ops-settings/payout_signing';
    expect((await call('PUT', url, adminToken, {})).status).toBe(400);
    expect((await call('PUT', url, userToken, { paused: true })).status).toBe(
      403
    );
    expect((await call('PUT', url, adminToken, { paused: true })).status).toBe(
      200
    );
    expect(await OpsSettingsService.signingPaused()).toBe(true);

    const audit =
      await testClient`SELECT details FROM shared.audit_logs WHERE action = 'ops_setting_updated' AND user_id = ANY(${userIds}::uuid[])`;
    expect(audit.length).toBe(3);
    expect(
      (await call('PUT', '/ops-settings/unknown', adminToken, {})).status
    ).toBe(404);
  });

  it('an edit of one service keeps the other and what it does not name', async () => {
    const saved = async (key: string) => {
      const res = await call('GET', '/ops-settings', adminToken);
      const { settings } = (await res.json()) as any;
      return settings.find((s: any) => s.key === key).value;
    };
    const timers = '/ops-settings/payout_timers';
    const put = async (path: string, body: unknown) =>
      (await call('PUT', path, adminToken, body)).status;
    expect(
      await put(timers, { bav: { missingFundsDays: 12, lateReviewDays: 9 } })
    ).toBe(200);
    expect(await put(timers, { gpr: { missingFundsDays: 15 } })).toBe(200);
    expect(await put(timers, { gpr: { followUpDays: 25 } })).toBe(200);
    expect(await saved('payout_timers')).toEqual({
      gpr: {
        ...DEFAULT_PAYOUT_TIMERS.gpr,
        missingFundsDays: 15,
        followUpDays: 25,
      },
      bav: {
        ...DEFAULT_PAYOUT_TIMERS.bav,
        missingFundsDays: 12,
        lateReviewDays: 9,
      },
    });

    const before = await saved('payout_timers');
    for (const bad of [{}, { value: before }, { gpr: null }, { gpr: 3 }])
      expect(await put(timers, bad)).toBe(400);
    expect(await put(timers, { gpr: { followUpDays: -1 } })).toBe(400);
    expect(await saved('payout_timers')).toEqual(before);

    // Two managers at the same moment, one per service.
    expect(
      await Promise.all([
        put(timers, { gpr: { reminderDays: [4, 8] } }),
        put(timers, { bav: { reminderDays: [5, 9] } }),
        put(timers, { gpr: { arrivalCheckWorkingDays: 4 } }),
        put(timers, { bav: { arrivalCheckWorkingDays: 5 } }),
      ])
    ).toEqual([200, 200, 200, 200]);
    expect(await saved('payout_timers')).toMatchObject({
      gpr: { reminderDays: [4, 8], arrivalCheckWorkingDays: 4 },
      bav: { reminderDays: [5, 9], arrivalCheckWorkingDays: 5 },
    });

    const reviews = '/ops-settings/payout_reviews';
    const link = { label: 'Reviews', url: 'https://example.com/review' };
    expect(await put(reviews, { bav: { links: [link] } })).toBe(200);
    expect(await put(reviews, { gpr: { links: [] } })).toBe(200);
    expect((await saved('payout_reviews')).bav.links).toEqual([link]);
  });

  it('the confirmation document needs the firm’s approval on record', async () => {
    const path = '/ops-settings/refund_confirmation';
    const put = async (body: unknown) => {
      const res = await call('PUT', path, adminToken, body);
      return { status: res.status, body: (await res.json()) as any };
    };
    const approval = {
      textVersion: REFUND_CONFIRMATION_VERSION,
      approvedOn: '2026-12-30',
      note: 'By e-mail, sample note',
    };
    const from = async () =>
      refundConfirmationFrom(await OpsSettingsService.refundConfirmation());
    // The date alone switches nothing on.
    expect((await put({ startsOn: '2027-01-01' })).status).toBe(200);
    expect(await from()).toBeNull();
    for (const bad of [
      { ...approval, note: '' },
      { ...approval, approvedOn: '' },
      { ...approval, approvedOn: '2099-01-01' },
      { ...approval, textVersion: 'confirmation-v0' },
    ])
      expect(
        (await put({ startsOn: '2027-01-01', approval: bad })).status
      ).toBe(400);
    const saved = await put({ startsOn: '2027-01-01', approval });
    expect(saved.status).toBe(200);
    expect(await from()).toBe('2027-01-01');
    const { approval: stored } =
      (await OpsSettingsService.refundConfirmation())!;
    expect(stored).toMatchObject({ ...approval, recordedBy: userIds[0] });
    // An approval of another text does not count.
    expect(
      refundConfirmationFrom({
        startsOn: '2027-01-01',
        approval: { ...approval, textVersion: 'confirmation-v0' },
      })
    ).toBeNull();
    // Another date keeps the record of the approval as it was made.
    await put({ startsOn: '2027-02-01', approval });
    expect((await OpsSettingsService.refundConfirmation()).approval).toEqual(
      stored
    );
    await put({ startsOn: null });
  });

  it('shows managers the German e-mail that an approval stands for', async () => {
    const res = await call('GET', '/ops-settings', adminToken);
    const { settings } = (await res.json()) as any;
    const found = settings.find((s: any) => s.key === 'other_refunds');
    expect(found.textVersion).toBe(EMPLOYER_EMAIL_VERSION);
    expect(found.emailText).toEqual(
      employerEmail({ name: '[Name]', employer: '[Arbeitgeber]' })
    );
  });
});
