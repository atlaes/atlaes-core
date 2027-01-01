/**
 * The hold on payout e-mails after the update (payout-emails/older.ts), on a
 * database as production has it: it ends for a payout as soon as a person or
 * the money does something on it, and nothing that is still right is lost.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  oldShapeDatabase,
  seedInFlight,
  type OldShape,
} from '../../test/old-shape';

const mailService = vi.hoisted(() => ({ down: false }));
const mails: { to: string; subject: string }[] = [];
vi.mock('@aws-sdk/client-ses', () => {
  class SendEmailCommand {
    constructor(readonly input: any) {}
  }
  class SendRawEmailCommand {
    constructor(readonly input: any) {}
  }
  class SESClient {
    async send({ input: i }: any) {
      if (mailService.down) throw new Error('The mail service is down');
      const raw = i.RawMessage ? Buffer.from(i.RawMessage.Data).toString() : '';
      const header = (name: string) =>
        new RegExp(`^${name}: (.*)$`, 'm').exec(raw)?.[1]?.trim() ?? '?';
      mails.push({
        to: (i.Destination?.ToAddresses ?? i.Destinations ?? [header('To')])[0],
        subject: i.Message?.Subject?.Data ?? header('Subject'),
      });
      return { MessageId: 'x' };
    }
  }
  return { SESClient, SendEmailCommand, SendRawEmailCommand };
});
vi.mock('../../utils/sst-links', () => ({
  isLinked: (name: string) => name === 'AtlaesEmail',
  linkedBucketName: () => undefined,
}));

const DAY = 86_400_000;
const on = (days: number) => new Date(Date.now() + days * DAY);
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('payouts from before the update', () => {
  let old: OldShape;
  let s: Awaited<ReturnType<typeof seedInFlight>>;
  const database = process.env.DATABASE_URL!;

  beforeAll(async () => {
    old = await oldShapeDatabase(database);
    s = await seedInFlight(old.sql);
    await secondAward(s.ids.payoutThanksDue);
    await old.update();
    await old.sql`insert into shared.payout_accounts (key, holder, iban)
      values ('atlaes', 'Sample Holder', 'DE00 0000 0000 0000 0000 00')`;
    process.env.DATABASE_URL = old.url;
    process.env.OPS_ALERT_EMAIL ||= 'ops@example.com';
    process.env.OPS_NOTIFICATION_EMAIL = 'ops@example.com';
    vi.resetModules();
  }, 120_000);

  afterAll(async () => {
    const { closeDatabaseConnection } = await import('../../utils/db');
    await closeDatabaseConnection();
    process.env.DATABASE_URL = database;
    vi.resetModules();
    await old.drop();
  });

  /** A further award with a difference, still waiting: 0066 holds it. */
  let second: { decision: string; release: string };
  const secondAward = async (claimId: string) => {
    const [decision] = await old.sql<{ id: string }[]>`
      insert into claims.payout_decisions (claim_id, received_at,
        client_review_by, decision_date, refund_amount_eur, award_basis, prior_award_eur,
        published_at, source, objection_deadline, review_outcome,
        reviewed_at, created_at)
      values (${claimId}, ${iso(on(-9))}, ${iso(on(-5))}, ${iso(on(-10))}, '800.00',
        'additional', '5000.00', ${on(-9)}, 'admin', ${iso(on(60))},
        'confirmed', ${on(-8)}, ${on(-9)}) returning id`;
    const [release] = await old.sql<{ id: string }[]>`
      insert into claims.payout_releases (claim_id, amount_received_eur,
        value_date, funds_recorded_at, fee_eur, law_firm_fee_eur,
        atlaes_share_eur, client_amount_eur, status, created_at, updated_at)
      values (${claimId}, '700.00', ${iso(on(-7))}, ${on(-7)}, '68.25',
        '24.99', '43.26', '631.75', 'open', ${on(-7)}, ${on(-7)})
      returning id`;
    second = { decision: decision.id, release: release.id };
  };

  const service = async () =>
    (await import('../payout-emails')).PayoutEmailService;
  const isHeld = async (claimId: string) =>
    !!(await (await import('../payout-emails/older')).olderPayout(claimId))
      ?.onHold;
  /** Events of the e-mails to clients that one run adds to the log. */
  const sentBy = async (claimId: string, now: Date, daily: boolean) => {
    const keys = async () =>
      (
        await old.sql<{ key: string }[]>`select event_key as key
          from claims.payout_email_log
          where claim_id = ${claimId} and template <> 'mark'`
      ).map((r) => r.key);
    const before = await keys();
    const n = mails.length;
    await (await service()).run(claimId, now, daily);
    const added = (await keys()).filter((k) => !before.includes(k));
    expect(mails.slice(n).filter((m) => s.clients.includes(m.to))).toHaveLength(
      added.length
    );
    return added;
  };
  const nameOf = (id: string) =>
    Object.entries(s.ids).find(([, v]) => v === id)?.[0];
  const preview = async (now: Date) => {
    const p = await (await service()).previewDaily(now);
    const names = (list: { claimId: string; template: string }[]) =>
      list.map((m) => `${nameOf(m.claimId)}: ${m.template}`).sort();
    return { held: names(p.held), due: names(p.due) };
  };

  it('the difference that migration 0066 holds does not end the hold of the older payout', async () => {
    const id = s.ids.payoutThanksDue;
    const [row] = await old.sql`select match_held_at, match_held_by,
      match_held_reason from claims.payout_releases
      where id = ${second.release}`;
    expect(row.match_held_at).toBeInstanceOf(Date);
    expect(row.match_held_by).toBeNull();
    expect(row.match_held_reason).toContain('800.00');
    expect(await isHeld(id)).toBe(true);
    const now = await preview(on(0));
    expect(now.held.join()).toContain('payoutThanksDue: ');
    expect(now.due).toEqual([]);
    expect(await sentBy(id, on(0), true)).toEqual([]);

    // Held by a person since the update: that is an action.
    await old.sql`update claims.payout_releases set match_held_by = ${s.ids.staff}
      where id = ${second.release}`;
    expect(await isHeld(id)).toBe(false);

    await old.sql`delete from claims.payout_releases where id = ${second.release}`;
    await old.sql`delete from claims.payout_decisions where id = ${second.decision}`;
  }, 60_000);

  it('a stop by the daily comparison with the old process does not end the hold, one by a person does', async () => {
    const id = s.ids.payoutNoInvoice1;
    const release = s.ids['payoutNoInvoice1:release'];
    const { WrongAssignmentService } =
      await import('../payout-flow/wrong-assignment');
    const stop = (actor: { id: string } | null) =>
      WrongAssignmentService.stop(
        id,
        release,
        { kind: 'old_process', reason: 'Sample' },
        actor as any
      );
    expect(await isHeld(id)).toBe(true);
    expect(await stop(null)).toEqual({ stopped: true });
    expect(await isHeld(id)).toBe(true);

    await old.sql`update claims.payout_releases set held_at = null,
      assignment_stopped_at = null, assignment_stop_kind = null,
      assignment_stop_reason = null where id = ${release}`;
    expect(await stop({ id: s.ids.staff })).toEqual({ stopped: true });
    expect(await isHeld(id)).toBe(false);
  }, 60_000);

  it('every recorded action of a person or movement of money ends the hold', async () => {
    const id = s.ids.payoutReviewDue;
    const release = s.ids['payoutReviewDue:release'];
    const columns: Record<string, string[]> = {
      payout_decisions: [
        'published_at',
        'reviewed_at',
        'corrected_at',
        'deadline_verified_at',
        'review_due_verified_at',
      ],
      payout_releases: [
        'funds_recorded_at',
        'matched_at',
        'account_confirmed_at',
        'review_cleared_at',
        'invited_at',
        'signed_at',
        'held_at',
        'reopened_at',
        'provider_listed_at',
        'priority_requested_at',
        'delay_set_at',
        'onward_recorded_at',
        'receipt_status_at',
      ],
      funds_receipts: ['created_at'],
    };
    expect(await isHeld(id)).toBe(true);
    for (const [table, names] of Object.entries(columns))
      for (const column of names) {
        const [row] = await old.sql.unsafe(
          `select ${column} as was from claims.${table} where claim_id = $1`,
          [id]
        );
        const set = (at: Date | null) =>
          old.sql.unsafe(
            `update claims.${table} set ${column} = $1 where claim_id = $2`,
            [at, id]
          );
        await set(new Date());
        expect([table, column, await isHeld(id)]).toEqual([
          table,
          column,
          false,
        ]);
        await set(row.was);
        expect(await isHeld(id)).toBe(true);
      }
    // Rows of their own.
    for (const query of [
      `insert into claims.payout_release_holds (claim_id, release_id, kind, reason)
        values ($1, $2, 'bank_change', 'Sample')`,
      `insert into claims.summitfx_setups (claim_id, release_id, instruction_version)
        values ($1, $2, 1)`,
      `insert into claims.summitfx_questions (claim_id, release_id, instruction_version, message)
        values ($1, $2, 1, 'Sample')`,
      `insert into claims.summitfx_bookings (claim_id, release_id, instruction_version, booked_on, total_eur)
        values ($1, $2, 1, current_date, 1)`,
    ]) {
      await old.sql.unsafe(query, [id, release]);
      expect([query, await isHeld(id)]).toEqual([query, false]);
      const table = /into (\S+)/.exec(query)![1];
      await old.sql.unsafe(`delete from ${table} where claim_id = $1`, [id]);
    }
    // A view of the law firm creates the transfers of a signed payout and
    // notes the funds as released: nobody did anything on the payout.
    await old.sql`update claims.funds_receipts set released_at = now()
      where claim_id = ${id}`;
    await old.sql`update claims.payout_lines set created_at = now()
      where claim_id = ${id}`;
    expect(await isHeld(id)).toBe(true);
    // What the jobs write does not.
    await old.sql`update claims.payout_releases set updated_at = now(),
      completed_at = null where claim_id = ${id}`;
    expect(await isHeld(id)).toBe(true);
  }, 60_000);

  it('signed before, paid after: the client is asked whether the money arrived', async () => {
    const id = s.ids.payoutSigned;
    const release = s.ids['payoutSigned:release'];
    expect(await isHeld(id)).toBe(true);
    const day = iso(on(1));
    // Only the transfer, without any other action on the platform.
    await old.sql`update claims.payout_lines set status = 'paid',
      paid_on = ${day}, paid_at = ${on(1)} where payout_release_id = ${release}`;
    expect(await isHeld(id)).toBe(false);
    await old.sql`update claims.payout_releases set onward_transfer_date = ${day},
      onward_recorded_at = ${on(1)}, onward_amount = '290000.00',
      onward_currency = 'PHP', expected_arrival_date = ${iso(on(4))}
      where id = ${release}`;
    await old.sql`insert into claims.payout_email_log (claim_id, release_id,
        template, event_key, template_version, recipient, status, sent_at)
      values (${id}, ${release}, 'E4S', ${`E4:${release}`}, '1',
        'client@example.com', 'sent', ${on(1)})`;
    expect(await sentBy(id, on(15), true)).toEqual([`E5:${release}`]);
  }, 60_000);

  it('CompanyPension, paid on a Saturday: the client hears of it on Monday', async () => {
    const id = s.ids.payoutThanksDue;
    const release = s.ids['payoutThanksDue:release'];
    await old.sql`update claims.claims set case_type = 'bav_cashout',
      pension_type = 'private' where id = ${id}`;
    await old.sql`update claims.payout_releases set route = 'A',
      onward_amount = null, onward_currency = null, onward_transfer_date = null,
      onward_recorded_at = null, receipt_status = null, receipt_status_at = null
      where id = ${release}`;
    await old.sql`update claims.payout_lines set status = 'planned', route =
      case when kind = 'client' then 'A' end, paid_on = null, paid_by = null,
      paid_at = null where payout_release_id = ${release}`;
    await old.sql`delete from claims.payout_email_log
      where event_key = ${`E4:${release}`}`;
    expect(await isHeld(id)).toBe(true);

    const saturday = on(1);
    while (saturday.getUTCDay() !== 6)
      saturday.setUTCDate(saturday.getUTCDate() + 1);
    saturday.setUTCHours(10, 0, 0, 0);
    const monday = new Date(saturday.getTime() + 2 * DAY);
    monday.setUTCHours(7);
    await old.sql`update claims.payout_lines set status = 'paid',
      paid_on = ${iso(saturday)}, paid_at = ${saturday}
      where payout_release_id = ${release}`;
    expect(await sentBy(id, new Date(+saturday + DAY), true)).toEqual([]);
    expect(await sentBy(id, monday, true)).toEqual([`E4:${release}`]);
  }, 60_000);

  it('an e-mail that failed after an action is tried again by the daily run', async () => {
    const id = s.ids.payoutReminderDue;
    const release = s.ids['payoutReminderDue:release'];
    expect(await sentBy(id, on(0), true)).toEqual([]);
    mailService.down = true;
    try {
      expect(await sentBy(id, on(0), false)).toEqual([]);
    } finally {
      mailService.down = false;
    }
    expect(await sentBy(id, on(1), true)).toEqual([`E2:${release}:7`]);
    // The note of the action is not an e-mail.
    expect(
      (await (await service()).log(id)).filter((m) => m.template === 'mark')
    ).toEqual([]);
  }, 60_000);

  it('after a long hold the client still gets the reminder to sign, once', async () => {
    const id = s.ids.payoutInvited;
    const release = s.ids['payoutInvited:release'];
    const { OpsSettingsService } = await import('../ops-settings');
    const manager = { id: s.ids.staff };
    for (const days of [5, 15, 40, 90])
      expect((await preview(on(days))).held).toContain('payoutInvited: E2R');
    expect(await sentBy(id, on(40), true)).toEqual([]);
    const [task] = await old.sql`select detail from claims.payout_tasks
      where claim_id = ${id} and kind = 'no_signature'`;
    expect(task.detail).toContain('are on hold');

    await OpsSettingsService.set('older_payout_mails', { send: true }, manager);
    try {
      expect((await preview(on(41))).due).toContain('payoutInvited: E2R');
      expect(await sentBy(id, on(41), true)).toEqual([`E2:${release}:14`]);
      expect(await sentBy(id, on(42), true)).toEqual([]);
    } finally {
      await OpsSettingsService.set(
        'older_payout_mails',
        { send: false },
        manager
      );
    }
  }, 60_000);

  it('without the moment of the update nothing goes out by itself, and the run says so', async () => {
    const id = s.ids.payoutReminderDue;
    expect(await isHeld(id)).toBe(false);
    await old.sql`update shared.scheduled_runs set job = 'kept'
      where job = '_recording_began'`;
    try {
      for (const name of [
        'payoutReminderDue',
        'payoutSigned',
        'payoutNeverInvited',
      ])
        expect([name, await isHeld(s.ids[name])]).toEqual([name, true]);
      expect((await preview(on(0))).due).toEqual([]);
      const { moveCheck } = await import('.');
      expect((await moveCheck()).updatedAt).toBeNull();

      const n = mails.length;
      const { handler } = await import('../../payout-emails-cron.handler');
      const res = (await handler({})) as { statusCode: number; body: string };
      expect(res.statusCode).toBe(200);
      // Old matches without an invoice: an invoice would invite the client.
      expect(JSON.parse(res.body).invoices.found).toBe(0);
      expect(mails.slice(n).filter((m) => s.clients.includes(m.to))).toEqual(
        []
      );
      const [run] =
        await old.sql`select status, error from shared.scheduled_runs
        where job = 'payout_emails' order by started_at desc limit 1`;
      expect(run.status).toBe('failed');
      expect(run.error).toContain('the moment of the update is not recorded');

      // An action of a person still sends its e-mail.
      const invited = s.ids['payoutNeverInvited:release'];
      expect(await sentBy(s.ids.payoutNeverInvited, on(0), false)).toEqual([
        `E1:${invited}`,
      ]);
    } finally {
      await old.sql`update shared.scheduled_runs set job = '_recording_began'
        where job = 'kept'`;
    }
  }, 60_000);
});
