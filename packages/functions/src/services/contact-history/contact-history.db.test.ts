/**
 * Contact history, permission and the seven days between optional e-mails
 * (launch handover ch. 10) against PostgreSQL. Nothing is mailed.
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { reviewOptOuts } from '../../drizzle/schema/after-payout';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
} from '../../drizzle/schema/client-requests';
import { leads } from '../../drizzle/schema/leads';
import {
  clientReminderSends,
  clientReminderStops,
} from '../../drizzle/schema/client-reminders';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';
import {
  optionalContactChoices,
  optionalEmails,
} from '../../drizzle/schema/optional-contact';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { privacyRequests } from '../../drizzle/schema/privacy';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import contactHistoryAdmin from '../../routes/contact-history-admin';
import reviewOptOut from '../../routes/review-opt-out';
import { reminderStatuses, stopReminders } from '../application-reminders';
import { ReviewInvitationService } from '../payout-emails/review-invitation';
import { reviewOptOutToken } from '../payout-emails/review-opt-out-link';
import { claimEmail, forgetEmail, openRequest } from '../client-requests/store';
import { contactHistoryOf } from './history';
import { recordSentMail } from './sent-mail';
import {
  optionalContactStop,
  optionalEmailBlock,
  optionalEmailsOf,
  optionalEmailsToTry,
  planOptionalEmail,
  sendOptionalEmail,
  type OptionalMail,
} from './optional-emails';
import { optionalOptOutToken } from './opt-out-link';
import {
  optionalPermission,
  optOutByLink,
  recordPermission,
} from './permission';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/contact-history', contactHistoryAdmin);
app.route('/api/review-opt-out', reviewOptOut);
const userIds: string[] = [];
const allow = { source: 'test', textVersion: 'test-1' };

async function claim(
  userId: string,
  over: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [c] = await db
    .insert(claimsTable)
    .values({
      firstName: 'Asha',
      lastName: 'Example',
      status: 'submitted',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      ...over,
      userId,
    })
    .returning();
  return c.id;
}
async function client(name: string) {
  const [u] = await db
    .insert(users)
    .values({ email: `ch-${name}-${tag}@example.com`, emailVerified: true })
    .returning();
  userIds.push(u.id);
  return { userId: u.id, email: u.email, claimId: await claim(u.id) };
}

const staff = { manager: '', caller: '' };
const bearer: Record<string, string> = {};
const call = (who: keyof typeof staff, path: string, body?: unknown) =>
  app.request(`/api/admin/contact-history${path}`, {
    method: body ? 'PUT' : 'GET',
    headers: {
      authorization: `Bearer ${bearer[who]}`,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
const followLink = (token: string) =>
  app.request('/api/review-opt-out', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });

const day = (d: number) => new Date(Date.UTC(2027, 0, d, 10));
const mail = (over: Partial<OptionalMail> = {}) => ({
  textVersion: 't1',
  recheck: async () => null,
  send: vi.fn(async () => true),
  ...over,
});
const plan = async (
  c: { userId: string; claimId: string },
  kind: 'company_pension' | 'income_tax' | 'referral',
  dueOn: string,
  now = day(8)
) =>
  (await planOptionalEmail(
    {
      userId: c.userId,
      claimId: c.claimId,
      kind,
      key: `${kind}:${c.claimId}`,
      dueOn,
    },
    now
  ))!;
const rowOf = async (id: string) =>
  (await db.select().from(optionalEmails).where(eq(optionalEmails.id, id)))[0];

beforeAll(async () => {
  for (const who of ['manager', 'caller'] as const) {
    const [u] = await db
      .insert(users)
      .values({
        email: `ch-${who}-${tag}@example.com`,
        role: 'admin',
        emailVerified: true,
      })
      .returning();
    userIds.push(u.id);
    staff[who] = u.id;
    await db.insert(staffRoles).values({ userId: u.id, role: who });
    bearer[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role: 'admin',
    }).accessToken;
  }
});
afterAll(async () => {
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

it('the migrations can run twice', async () => {
  for (const name of ['0135_optional_contact_choices', '0136_optional_emails'])
    for (const statement of readFileSync(
      fileURLToPath(
        new URL(`../../drizzle/migrations/${name}.sql`, import.meta.url)
      ),
      'utf8'
    ).split('--> statement-breakpoint'))
      await db.execute(sql.raw(statement));
});

it('without a permission nothing optional goes out', async () => {
  const c = await client('none');
  const row = await plan(c, 'company_pension', '2027-01-15');
  const m = mail();
  expect(await sendOptionalEmail(row.id, m, day(15))).toEqual({
    sent: false,
    block: 'not_given',
  });
  expect(m.send).not.toHaveBeenCalled();
  // A permission without the text the client read is no permission.
  await expect(
    db
      .insert(optionalContactChoices)
      .values({ userId: c.userId, choice: 'given', source: 'test' })
  ).rejects.toThrow();
});

it('the example of the handover, and each e-mail once', async () => {
  const c = await client('example');
  await recordPermission(c.userId, allow);
  const pension = await plan(c, 'company_pension', '2027-01-15');
  const tax = await plan(c, 'income_tax', '2027-01-17');
  const referral = await plan(c, 'referral', '2027-01-15');
  expect(await sendOptionalEmail(pension.id, mail(), day(14))).toEqual({
    sent: false,
    block: 'not_due',
  });

  // Two runs at the same moment send one e-mail.
  const m = mail();
  const both = await Promise.all([
    sendOptionalEmail(pension.id, m, day(15)),
    sendOptionalEmail(pension.id, m, day(15)),
  ]);
  expect(both.filter((r) => r.sent)).toHaveLength(1);
  expect(m.send).toHaveBeenCalledTimes(1);
  expect(m.send).toHaveBeenCalledWith(
    expect.objectContaining({
      email: c.email,
      optOutUrl: expect.stringContaining('/no-review-requests#o.'),
    })
  );
  const permission = await optionalPermission(c.userId);
  expect(await rowOf(pension.id)).toMatchObject({
    status: 'sent',
    textVersion: 't1',
    permissionId: permission.state === 'given' ? permission.id : 'none',
  });

  expect(await rowOf(tax.id)).toMatchObject({
    dueOn: '2027-01-17',
    plannedOn: '2027-01-22',
    movedReason: 'spacing',
  });
  expect(await rowOf(referral.id)).toMatchObject({ plannedOn: '2027-01-29' });
  expect(await optionalEmailBlock(tax.id, day(21))).toBe('not_due');
  expect((await sendOptionalEmail(tax.id, mail(), day(22))).sent).toBe(true);
  expect(await sendOptionalEmail(referral.id, mail(), day(28))).toEqual({
    sent: false,
    block: 'not_due',
  });
  expect((await sendOptionalEmail(referral.id, mail(), day(29))).sent).toBe(
    true
  );
  // Planned again after it went out: still the one e-mail.
  expect((await plan(c, 'referral', '2027-02-20')).status).toBe('sent');
});

it('two that are due at the same moment go seven days apart', async () => {
  const c = await client('pair');
  await recordPermission(c.userId, allow);
  const a = await plan(c, 'company_pension', '2027-01-15');
  const b = await plan(c, 'income_tax', '2027-01-15');
  const results = await Promise.all([
    sendOptionalEmail(b.id, mail(), day(15)),
    sendOptionalEmail(a.id, mail(), day(15)),
  ]);
  expect(results).toEqual([{ sent: false, block: 'not_due' }, { sent: true }]);
  expect((await rowOf(b.id)).plannedOn).toBe('2027-01-22');
});

it('failed is tried again, uncertain is not, and what no longer applies ends', async () => {
  const c = await client('failed');
  await recordPermission(c.userId, allow);
  const row = await plan(c, 'company_pension', '2027-01-15');
  const refused = mail({ send: async () => false });
  expect(await sendOptionalEmail(row.id, refused, day(15))).toEqual({
    sent: false,
    block: 'failed',
  });
  expect(await rowOf(row.id)).toMatchObject({ status: 'planned', attempts: 1 });
  const broken = mail({
    send: async () => {
      throw new Error('timeout');
    },
  });
  await sendOptionalEmail(row.id, broken, day(15));
  const again = mail();
  expect(await sendOptionalEmail(row.id, again, day(16))).toEqual({
    sent: false,
    block: 'already_sent',
  });
  expect(again.send).not.toHaveBeenCalled();
  // It may have gone out, so the next one keeps its distance.
  const tax = await plan(c, 'income_tax', '2027-01-16', day(16));
  expect(tax.plannedOn).toBe('2027-01-22');
  const gone = mail({ recheck: async () => ({ cancel: 'Has applied' }) });
  expect(await sendOptionalEmail(tax.id, gone, day(22))).toEqual({
    sent: false,
    block: 'not_relevant',
  });
  expect(await rowOf(tax.id)).toMatchObject({
    status: 'cancelled',
    cancelReason: 'Has applied',
  });
});

it('a hold on any claim of the client stops it', async () => {
  const c = await client('holds');
  await recordPermission(c.userId, allow);
  expect(await optionalContactStop(c.userId)).toBeNull();
  const other = await claim(c.userId, { contactPausedAt: new Date() });
  const change = (set: Partial<typeof claimsTable.$inferInsert>) =>
    db.update(claimsTable).set(set).where(eq(claimsTable.id, other));
  expect(await optionalContactStop(c.userId)).toBe('contact_paused');
  await change({ contactPausedAt: null, payoutHoldAt: new Date() });
  expect(await optionalContactStop(c.userId)).toBe('payment_problem');
  await change({ payoutHoldAt: null });
  const [release] = await db
    .insert(payoutReleases)
    .values({
      claimId: other,
      amountReceivedEur: '10000.00',
      valueDate: '2026-12-28',
      feeEur: '1178.50',
      feeCapped: false,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '1000.00',
      clientAmountEur: '8821.50',
      status: 'signed',
      receiptStatus: 'not_received',
    })
    .returning();
  expect(await optionalContactStop(c.userId)).toBe('payment_problem');
  await db
    .update(payoutReleases)
    .set({ receiptStatus: 'confirmed' })
    .where(eq(payoutReleases.id, release.id));
  expect(await optionalContactStop(c.userId)).toBeNull();

  const written = c.email.toUpperCase();
  await db.insert(privacyRequests).values({
    kind: 'consent_withdrawal',
    personEmail: written,
    receivedOn: '2027-01-04',
    receivedVia: 'email',
    responseDueOn: '2027-02-04',
  } as never);
  expect(await optionalContactStop(c.userId)).toBe('privacy');
  await db
    .delete(privacyRequests)
    .where(eq(privacyRequests.personEmail, written));
});

it('an opt-out from reviews or reminders counts here', async () => {
  const c = await client('others');
  await recordPermission(c.userId, allow);
  await ReviewInvitationService.setOptOut(
    c.claimId,
    { optedOut: true, note: 'By phone on Monday' },
    { id: staff.manager }
  );
  expect(await optionalPermission(c.userId)).toMatchObject({
    state: 'opted_out',
    from: 'review',
  });
  const d = await client('stopped');
  await recordPermission(d.userId, allow);
  const token = `${tag}${'0'.repeat(48)}`.slice(0, 48);
  await db
    .insert(clientReminderStops)
    .values({ userId: d.userId, stopToken: token });
  // The link was made, nobody used it.
  expect((await optionalPermission(d.userId)).state).toBe('given');
  await stopReminders(token);
  expect(await optionalContactStop(d.userId)).toBe('opted_out');
});

it('the link in an optional e-mail ends reviews and reminders too', async () => {
  const c = await client('link');
  await recordPermission(c.userId, allow);
  const stopped = async () =>
    (await reminderStatuses([c.claimId])).get(c.claimId)?.stoppedAt;
  expect(await ReviewInvitationService.refuses(c.claimId)).toBe(false);
  expect(await stopped()).toBeNull();
  const token = optionalOptOutToken(c.userId);
  expect((await followLink(`${token.slice(0, -4)}xxxx`)).status).toBe(400);
  // The signature of one purpose is worth nothing for the other.
  expect((await followLink(token.slice(2))).status).toBe(400);
  expect((await optionalPermission(c.userId)).state).toBe('given');
  expect((await followLink(token)).status).toBe(200);
  expect((await followLink(token)).status).toBe(200);
  expect(await optionalPermission(c.userId)).toMatchObject({
    state: 'opted_out',
    from: 'optional',
  });
  expect(
    await db
      .select()
      .from(optionalContactChoices)
      .where(eq(optionalContactChoices.userId, c.userId))
  ).toHaveLength(2);
  expect(await ReviewInvitationService.refuses(c.claimId)).toBe(true);
  expect(await stopped()).toBeTruthy();
  // Read from its one place: no second record of it.
  expect(
    await db
      .select()
      .from(reviewOptOuts)
      .where(eq(reviewOptOuts.userId, c.userId))
  ).toHaveLength(0);
});

it('one history over all claims, with what really went out only', async () => {
  const c = await client('history');
  const second = await claim(c.userId, { caseType: 'vbl_refund' });
  const stranger = await client('stranger');
  const update = (claimId: string, status: string) => ({
    claimId,
    kind: 'client_update_draft',
    templateKey: 'M1',
    trigger: 'scheduled',
    assignedTo: 'Team',
    dueDate: '2027-01-02',
    status,
    sentAt: status === 'sent' ? day(2) : null,
    sentSubject: status === 'sent' ? 'News on your refund' : null,
  });
  await db
    .insert(clientUpdateTasks)
    .values([
      update(c.claimId, 'sent'),
      update(c.claimId, 'open'),
      update(stranger.claimId, 'sent'),
    ]);
  await db.insert(payoutEmailLog).values(
    ['sent', 'sending', 'settled'].map((status) => ({
      claimId: second,
      template: 'E3',
      eventKey: `${status}:${second}`,
      templateVersion: 't',
      recipient: c.email,
      status,
      sentAt: day(4),
    }))
  );
  await db
    .insert(clientReminderSends)
    .values({ claimId: c.claimId, kind: 'application_first', sentAt: day(1) });
  await db.insert(clientContactLog).values({
    claimId: second,
    contactDate: '2027-01-03',
    channel: 'phone',
    type: 'office_reply',
    outcome: 'The office works on it',
  });
  const h = (await contactHistoryOf(c.userId))!;
  expect(h.entries.map((e) => [e.kind, e.code, e.claimId])).toEqual([
    ['payout', 'E3', second],
    ['office_contact', 'office_reply', second],
    ['client_update', 'M1', c.claimId],
    ['reminder', 'application_first', c.claimId],
  ]);
  expect(h.permission.state).toBe('not_given');
  expect(h.stop).toBe('not_given');

  // The same from either claim; not for the caller role.
  const res = await call('manager', `/claims/${second}`);
  expect(res.status).toBe(200);
  expect(((await res.json()) as any).history.entries).toHaveLength(4);
  expect((await call('caller', `/claims/${second}`)).status).toBe(403);
});

it('staff record an opt-out and take back a mistake, never a permission', async () => {
  const c = await client('staff');
  await recordPermission(c.userId, allow);
  const put = async (
    who: 'manager' | 'caller',
    optedOut: boolean,
    note: string
  ) =>
    (await call(who, `/claims/${c.claimId}/opt-out`, { optedOut, note }))
      .status;
  expect(await put('caller', true, 'By phone today')).toBe(403);
  expect(await put('manager', true, '')).toBe(400);
  expect(await put('manager', true, 'By phone today')).toBe(200);
  expect((await optionalPermission(c.userId)).state).toBe('opted_out');
  expect(await put('manager', false, 'It was another client')).toBe(200);
  expect((await optionalPermission(c.userId)).state).toBe('not_given');
  const rows = await db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(eq(auditLogs.resourceId, c.claimId));
  expect(rows.map((r) => r.action).sort()).toEqual([
    'optional_emails_cleared',
    'optional_emails_opted_out',
  ]);
});

it('one that is held every day does not stop the next one', async () => {
  const c = await client('held');
  await recordPermission(c.userId, allow);
  const pension = await plan(c, 'company_pension', '2027-01-15');
  const tax = await plan(c, 'income_tax', '2027-01-17');
  const held = mail({ recheck: async () => ({ hold: 'No answer yet' }) });
  const sent: number[] = [];
  for (let d = 15; d <= 30 && !sent.length; d++) {
    await sendOptionalEmail(pension.id, held, day(d));
    if ((await sendOptionalEmail(tax.id, mail(), day(d))).sent) sent.push(d);
  }
  expect(sent).toEqual([17]);
  // Now a real sending counts: the held one waits its seven days.
  expect(await sendOptionalEmail(pension.id, mail(), day(23))).toEqual({
    sent: false,
    block: 'not_due',
  });
  expect((await sendOptionalEmail(pension.id, mail(), day(24))).sent).toBe(
    true
  );
});

it('one that nobody ever tries does not stop the next one', async () => {
  const c = await client('untried');
  await recordPermission(c.userId, allow);
  await plan(c, 'company_pension', '2027-01-15');
  const tax = await plan(c, 'income_tax', '2027-01-17');
  expect(tax.plannedOn).toBe('2027-01-22');
  // The screen reads the day as it is now, not as it was saved.
  const shown = (await optionalEmailsOf(c.userId, day(16))).find(
    (r) => r.id === tax.id
  );
  expect(shown).toMatchObject({ plannedOn: '2027-01-17', movedReason: null });
  expect((await sendOptionalEmail(tax.id, mail(), day(17))).sent).toBe(true);
});

it('a daily run tries them in the order of the handover', async () => {
  const c = await client('order');
  await recordPermission(c.userId, allow);
  await plan(c, 'referral', '2027-01-10');
  await plan(c, 'income_tax', '2027-01-15');
  await plan(c, 'company_pension', '2027-01-15');
  const mine = async (d: number) =>
    (await optionalEmailsToTry(day(d)))
      .filter((r) => r.userId === c.userId)
      .map((r) => r.kind);
  expect(await mine(14)).toEqual(['referral']);
  expect(await mine(20)).toEqual(['company_pension', 'income_tax', 'referral']);
  const results = [];
  for (const r of await optionalEmailsToTry(day(20)))
    if (r.userId === c.userId)
      results.push((await sendOptionalEmail(r.id, mail(), day(20))).sent);
  expect(results).toEqual([true, false, false]);
});

const optOutPut = (claimId: string, optedOut: boolean) =>
  call('manager', `/claims/${claimId}/opt-out`, { optedOut, note: 'By phone' });

it('only the client undoes an opt-out made by the link', async () => {
  const c = await client('own-word');
  await recordPermission(c.userId, allow);
  // Staff wrote it down first; the link is still the client's own word.
  expect((await optOutPut(c.claimId, true)).status).toBe(200);
  expect((await contactHistoryOf(c.userId))!.permission.byStaff).toBe(true);
  expect((await followLink(optionalOptOutToken(c.userId))).status).toBe(200);
  expect((await contactHistoryOf(c.userId))!.permission.byStaff).toBe(false);
  expect((await optOutPut(c.claimId, false)).status).toBe(409);
  // A new entry of staff does not open the way either.
  expect((await optOutPut(c.claimId, true)).status).toBe(200);
  expect((await optOutPut(c.claimId, false)).status).toBe(409);
  expect((await optionalPermission(c.userId)).state).toBe('opted_out');
  expect(await ReviewInvitationService.refuses(c.claimId)).toBe(true);
  await recordPermission(c.userId, allow);
  expect((await optionalPermission(c.userId)).state).toBe('given');
});

it('the same for the review link', async () => {
  const c = await client('review-link');
  await recordPermission(c.userId, allow);
  const byStaff = (optedOut: boolean) =>
    ReviewInvitationService.setOptOut(
      c.claimId,
      { optedOut, note: 'By phone' },
      { id: staff.manager }
    );
  await byStaff(true);
  expect((await followLink(reviewOptOutToken(c.claimId))).status).toBe(200);
  await byStaff(true);
  await expect(byStaff(false)).rejects.toMatchObject({ status: 409 });
  expect(await optionalPermission(c.userId)).toMatchObject({
    state: 'opted_out',
    from: 'review',
  });
});

it('taking back a review opt-out brings no older permission back', async () => {
  const c = await client('ask-again');
  const review = (optedOut: boolean) =>
    ReviewInvitationService.setOptOut(
      c.claimId,
      { optedOut, note: 'By phone' },
      { id: staff.manager }
    );
  await recordPermission(c.userId, allow);
  await review(true);
  await review(false);
  expect(await optionalPermission(c.userId)).toEqual({ state: 'not_given' });
  expect(await ReviewInvitationService.refuses(c.claimId)).toBe(false);
  expect(
    (await contactHistoryOf(c.userId))!.entries.map((e) => e.code)
  ).toContain('optional_ask_again');
  // A permission from after the opt-out is the newer word and stays.
  await review(true);
  await recordPermission(c.userId, allow);
  await review(false);
  expect((await optionalPermission(c.userId)).state).toBe('given');
});

it('the order counts, also within one millisecond', async () => {
  const c = await client('same-moment');
  const review = (optedOut: boolean) =>
    ReviewInvitationService.setOptOut(
      c.claimId,
      { optedOut, note: 'By phone' },
      { id: staff.manager }
    );
  const state = async () => (await optionalPermission(c.userId)).state;
  // Every entry below is made at the very moment of this opt-out.
  await review(true);
  const [{ at }] = await db
    .select({ at: reviewOptOuts.createdAt })
    .from(reviewOptOuts)
    .where(eq(reviewOptOuts.userId, c.userId));
  vi.useFakeTimers({ toFake: ['Date'], now: at });
  try {
    await recordPermission(c.userId, allow);
    expect(await state()).toBe('given');
    await review(false);
    expect(await state()).toBe('given');
    for (let i = 0; i < 5; i++) {
      await optOutByLink(optionalOptOutToken(c.userId));
      expect(await state()).toBe('opted_out');
      await recordPermission(c.userId, allow);
      expect(await state()).toBe('given');
    }
  } finally {
    vi.useRealTimers();
  }
});

it('lists requests, a stopped claim and a withdrawal', async () => {
  const c = await client('asked');
  const bav = await claim(c.userId, {
    caseType: 'vbl_refund',
    status: 'draft',
  });
  const ask = async (claimId: string, text: string) =>
    (
      await db.transaction((tx: any) =>
        openRequest(
          tx,
          { claimId, kind: 'correction', title: 'Passport', text },
          { actorId: staff.manager, byClient: false } as never
        )
      )
    ).request.id;
  await ask(c.claimId, 'Please send page 2');
  // Without an account the client knows of it by e-mail only.
  await claimEmail([await ask(bav, 'Please send the contract')]);
  const failed = await ask(bav, 'This e-mail failed');
  await claimEmail([failed]);
  await forgetEmail([failed]);
  await recordSentMail(c.claimId, 'correction_request_emailed');
  await recordSentMail(bav, 'claim_stopped_emailed');
  await db.insert(contractWithdrawals).values({
    claimId: bav,
    userId: c.userId,
    policyVersion: 'test',
    declarationText: 'test',
  });
  const { entries } = (await contactHistoryOf(c.userId))!;
  const row = (e: (typeof entries)[number]) =>
    [e.direction, e.kind, e.code, e.text].join(' | ');
  expect(entries.map(row).sort()).toEqual([
    'in | ended | contract_withdrawal | ',
    'out | message | claim_stopped_emailed | ',
    'out | request | correction_request_emailed | ',
    'out | request | request_opened | Passport: Please send page 2',
    'out | request | request_opened | Passport: Please send the contract',
  ]);
  expect(
    await db
      .select({ id: clientRequestEvents.id })
      .from(clientRequestEvents)
      .innerJoin(
        clientRequests,
        eq(clientRequests.id, clientRequestEvents.requestId)
      )
      .where(inArray(clientRequests.claimId, [c.claimId, bav]))
  ).toHaveLength(3);
});

it('a website request of another account stays with that account', async () => {
  const [a, b] = [await client('lead-a'), await client('lead-b')];
  const lead = (userId: string | null, email: string) => ({
    type: 'gpr_guide',
    email,
    userId,
    deliveryEmailSentAt: day(5),
  });
  await db
    .insert(leads)
    .values([
      lead(b.userId, a.email),
      lead(null, a.email.toUpperCase()),
      lead(a.userId, `other-${a.email}`),
    ] as never);
  const guides = async (userId: string) =>
    (await contactHistoryOf(userId))!.entries.filter((e) => e.kind === 'guide');
  expect(await guides(a.userId)).toHaveLength(2);
  expect(await guides(b.userId)).toHaveLength(1);
  await db.delete(leads).where(sql`${leads.email} ilike ${`%${a.email}`}`);
});
