/**
 * The update on a database as production has it: migrations up to the old
 * end, records under way of every kind, then the other migrations and the
 * first two days of the daily jobs. Nothing is lost, no client and no law
 * firm gets an e-mail, and the tasks that come are few and named here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  OLD_END,
  oldShapeDatabase,
  seedInFlight,
  type OldShape,
} from '../../test/old-shape';

const mails: { to: string[]; subject: string }[] = [];
vi.mock('@aws-sdk/client-ses', () => {
  class SendEmailCommand {
    constructor(readonly input: any) {}
  }
  class SendRawEmailCommand {
    constructor(readonly input: any) {}
  }
  class SESClient {
    async send({ input: i }: any) {
      const raw = i.RawMessage ? Buffer.from(i.RawMessage.Data).toString() : '';
      const header = (name: string) =>
        new RegExp(`^${name}: (.*)$`, 'm').exec(raw)?.[1]?.trim() ?? '?';
      mails.push({
        to: i.Destination?.ToAddresses ?? i.Destinations ?? [header('To')],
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

const JOBS = [
  'retention',
  'letter-reading',
  'leads',
  'client-updates',
  'payout-emails',
  'document-reminders',
  'inactive-orders',
  'application-reminders',
];

type Json = Record<string, unknown>;
/** Every row of every table, by table and id. */
type Copy = Map<string, Map<string, Json>>;

async function copyOf(old: OldShape): Promise<Copy> {
  const tables = await old.sql<{ name: string }[]>`
    select table_schema || '.' || table_name as name
    from information_schema.columns
    where table_schema in ('shared', 'gpr', 'claims') and column_name = 'id'
    order by 1`;
  const copy: Copy = new Map();
  for (const { name } of tables) {
    const rows = await old.sql.unsafe(
      `select id::text as id, to_jsonb(t) as row from ${name} t`
    );
    copy.set(name, new Map(rows.map((r) => [r.id, r.row])));
  }
  return copy;
}

/** "table.column" for each value that is another one now, or "table: gone". */
function changes(before: Copy, after: Copy): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  const note = (what: string, id: string) => (found[what] ??= []).push(id);
  for (const [table, rows] of before)
    for (const [id, row] of rows) {
      const now = after.get(table)?.get(id);
      if (!now) note(`${table}: gone`, id);
      else
        for (const [column, value] of Object.entries(row))
          if (JSON.stringify(now[column]) !== JSON.stringify(value))
            note(`${table}.${column}`, id);
    }
  return found;
}

const sizes = (copy: Copy) =>
  Object.fromEntries([...copy].map(([table, rows]) => [table, rows.size]));

describe(`records under way at migration ${OLD_END}`, () => {
  let old: OldShape;
  let s: Awaited<ReturnType<typeof seedInFlight>>;
  let before: Copy;
  let updated: Copy;
  const database = process.env.DATABASE_URL!;

  beforeAll(async () => {
    old = await oldShapeDatabase(database);
    s = await seedInFlight(old.sql);
    before = await copyOf(old);
    await old.update();
    updated = await copyOf(old);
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

  const nameOf = (id: unknown) =>
    Object.entries(s.ids).find(([, v]) => v === id)?.[0] ?? null;
  const tasks = async () =>
    (
      await old.sql`select claim_id, type, title from shared.staff_tasks
        where status = 'open' order by type, title`
    ).map((t) => [t.title, nameOf(t.claim_id)]);
  const runAll = async () => {
    for (const job of JOBS) {
      const { handler } = await import(`../../${job}-cron.handler.ts`);
      expect([job, (await handler({})).statusCode]).toEqual([job, 200]);
    }
  };

  it('the migrations keep every record and every value', () => {
    const line = [s.ids.lostLine];
    // Only the money shown as matched that was never booked (0063).
    expect(changes(before, updated)).toEqual({
      'claims.statement_imports.unmatched_count': [expect.any(String)],
      'claims.statement_lines.claim_id': line,
      'claims.statement_lines.resolution_note': line,
      'claims.statement_lines.status': line,
      'claims.statement_lines.suggested_claim_ids': line,
    });
  });

  it('the old tasks for clients became requests with the same link', async () => {
    const rows = await old.sql`
      select claim_id, state, text, import_note is not null as note,
        id::text = (select c.open_customer_task->>'id' from claims.claims c
          where c.id = claim_id) as same_link
      from claims.client_requests`;
    expect(
      Object.fromEntries(
        rows.map((r) => [nameOf(r.claim_id), [r.state, r.note, r.same_link]])
      )
    ).toEqual({
      requestOpen: ['open', false, true],
      requestReceived: ['received', false, true],
      requestUnreadable: ['open', true, false],
    });
  });

  it('the first run of the daily jobs: no flood, no e-mail outside', async () => {
    mails.length = 0;
    await runAll();
    expect((await tasks()).map((t) => t.join(': ')).sort()).toEqual([
      'Objection deadline not verified: decisionUnpublished1',
      'Objection deadline not verified: decisionUnpublished2',
      'Objection deadline not verified: payoutReviewDue',
      'Payout on a rejected/withdrawn claim: decide whether it goes on: payoutRejected',
      ...IN_RELEASE_TASK.map((name) => `Release to the law firm: ${name}`),
    ]);
    const outside = new Set([...s.clients, ...s.firmEmails]);
    expect(
      mails.filter((m) => m.to.some((to) => outside.has(to.toLowerCase())))
    ).toEqual([]);
    // One per objection deadline, and the daily one about the payout on a
    // rejected claim.
    expect(mails.map((m) => m.to[0]).sort()).toEqual([
      'ops@example.com',
      'owner@example.com',
      'owner@example.com',
      'owner@example.com',
    ]);
  }, 120_000);

  it('no case, payout, draft or request was changed by them', async () => {
    const after = await copyOf(old);
    // The plan "written reminder" on a case: set by the old daily job too.
    const planned = [
      'claims.claims.next_office_action',
      'claims.claims.updated_at',
    ];
    const touched = Object.keys(changes(updated, after)).filter(
      (c) =>
        !planned.includes(c) &&
        /^claims\.(claims|client_update_tasks|client_requests|payout_releases|payout_lines|payout_decisions|funds_receipts|invoices)\b/.test(
          c
        )
    );
    expect(touched).toEqual([]);
  });

  it('a second run adds nothing', async () => {
    const first = await tasks();
    const sent = mails.length;
    await runAll();
    expect(await tasks()).toEqual(first);
    expect(mails).toHaveLength(sent);
  }, 120_000);

  it('the check names what a person has to look at, and writes nothing', async () => {
    const { moveCheck } = await import('.');
    const copy = await copyOf(old);
    const check = await moveCheck();
    const now = await copyOf(old);
    expect(changes(copy, now)).toEqual({});
    expect(sizes(now)).toEqual(sizes(copy));

    expect(check.updatedAt).not.toBeNull();
    const line = (key: string) => check.lines.find((l) => l.key === key)!;
    const cases = (key: string) =>
      line(key)
        .items.map((i) => nameOf(i.claimId))
        .sort();
    expect(
      Object.fromEntries(
        check.lines
          .filter(
            (l) => l.items.every((i) => i.claimId) && l.key !== 'tasks_missing'
          )
          .map((l) => [l.key, cases(l.key)])
      )
    ).toEqual(EXPECTED_CASES);
    expect(line('money_unassigned').items[0].detail).toContain(
      'No booking is linked to this line'
    );
    expect(line('settings_unused').items.map((i) => i.name)).toEqual(
      expect.arrayContaining([
        'Working calendar: closed days',
        'old_feature_switch',
      ])
    );
    expect(line('settings_unused').count).toBe(2);
    expect(line('payout_accounts').count).toBe(2);
    expect(line('tasks_missing').count).toBeGreaterThan(0);
  }, 60_000);

  it('the check finds a request that was not taken over, and held funds', async () => {
    const { moveCheck } = await import('.');
    const { db } = await import('../../utils/db');
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`create table claims.kept_requests as
      select * from claims.client_requests where claim_id = ${s.ids.requestOpen}`);
    await db.execute(
      sql`delete from claims.client_requests where claim_id = ${s.ids.requestOpen}`
    );
    await db.execute(sql`update claims.payout_releases
      set matched_at = null, match_held_at = now(), match_held_reason = 'Differs'
      where id = ${s.ids['payoutNoInvoice1:release']}`);
    try {
      const { lines } = await moveCheck();
      const names = (key: string) =>
        lines
          .find((l) => l.key === key)!
          .items.map((i) => [nameOf(i.claimId), i.detail]);
      expect(names('requests_lost')).toEqual([['requestOpen', null]]);
      expect(names('payouts_held')).toEqual([['payoutNoInvoice1', 'Differs']]);
    } finally {
      await db.execute(
        sql`insert into claims.client_requests select * from claims.kept_requests`
      );
      await db.execute(sql`drop table claims.kept_requests`);
      await db.execute(sql`update claims.payout_releases
        set matched_at = now() - interval '20 days', match_held_at = null,
          match_held_reason = null
        where id = ${s.ids['payoutNoInvoice1:release']}`);
    }
  }, 60_000);

  it('the payout run writes to exactly the clients the check names, after a manager let it', async () => {
    const { moveCheck, nextMailRun, setOlderMails } = await import('.');
    const { PayoutEmailService } = await import('../payout-emails');
    const now = new Date();
    const next = nextMailRun(now);
    const list = async () => {
      const check = await moveCheck(now);
      const names = (key: string) =>
        check.lines
          .find((l) => l.key === key)!
          .items.map((i) => `${nameOf(i.claimId)}: ${i.detail}`)
          .sort();
      return {
        seen: check.mails.seen,
        held: names('payout_mails_held'),
        waiting: names('payout_mails_waiting'),
        due: names('payout_mails_due'),
      };
    };
    const runMails = async () => {
      const from = mails.length;
      await PayoutEmailService.runDaily(next);
      return mails
        .slice(from)
        .map((m) => m.to[0])
        .filter((to) => s.clients.includes(to));
    };
    const keys = () =>
      old.sql<{ key: string }[]>`select event_key as key
        from claims.payout_email_log where template <> 'mark'`.then((rows) =>
        rows.map((r) => r.key)
      );

    const first = await list();
    expect(first.held).toEqual([
      'payoutReviewDue: Reminder to check the decision',
      'payoutThanksDue: Question whether the money arrived, or thank-you',
    ]);
    expect(first.waiting).toEqual([
      'payoutNeverInvited: Invitation to check and sign; waits: the ATLAES account is missing',
      'payoutReminderDue: Reminder to sign; waits: the ATLAES account is missing',
    ]);
    expect(first.due).toEqual([]);

    // Entering the account writes to nobody on the next day.
    await old.sql`insert into shared.payout_accounts (key, holder, iban)
      values ('atlaes', 'Sample Holder', 'DE00 0000 0000 0000 0000 00')`;
    (await import('../payout-accounts')).clearPayoutAccountCache();
    expect(await runMails()).toEqual([]);
    const ready = await list();
    expect(ready.waiting).toEqual([]);
    expect(ready.held).toHaveLength(4);
    expect(ready.due).toEqual([]);

    // Not on a list that is no longer the one on the screen.
    const manager = { id: s.ids.staff };
    expect(await setOlderMails(true, first.seen, manager, now)).toBe(false);
    expect(await runMails()).toEqual([]);

    expect(await setOlderMails(true, ready.seen, manager, now)).toBe(true);
    const letGo = await list();
    expect(letGo.held).toEqual([]);
    expect(letGo.due).toEqual(ready.held);

    // With signing paused only what asks for no signature is left.
    const { OpsSettingsService } = await import('../ops-settings');
    await OpsSettingsService.set('payout_signing', { paused: true }, manager);
    const paused = await list();
    expect(paused.due).toEqual(first.held);
    expect(paused.waiting).toHaveLength(2);
    await OpsSettingsService.set('payout_signing', { paused: false }, manager);

    const preview = await PayoutEmailService.previewDaily(next);
    const before = await keys();
    const sent = await runMails();
    const added = (await keys()).filter((k) => !before.includes(k));
    expect(added.sort()).toEqual(preview.due.map((m) => m.key).sort());
    const emails = await old.sql<{ id: string; email: string }[]>`
      select c.id, u.email from claims.claims c
      join shared.users u on u.id = c.user_id`;
    expect(sent.sort()).toEqual(
      preview.due
        .map((m) => emails.find((e) => e.id === m.claimId)!.email)
        .sort()
    );
    expect(sent).toHaveLength(4);
    expect(await runMails()).toEqual([]);
    expect((await list()).due).toEqual([]);
  }, 60_000);

  it('a manager opens the older tasks; again opens none', async () => {
    const { moveCheck, openOlderTasks } = await import('.');
    const sent = mails.length;
    const copy = await copyOf(old);
    const [{ n: presses }] = await old.sql`select count(*)::int as n
      from shared.audit_logs where action = 'older_tasks_opened'`;
    expect(presses).toBe(0);
    const first = await openOlderTasks(s.ids.staff);
    expect(first.stillMissing).toBe(0);
    const titles = (await tasks()).map(([title]) => title);
    const count = (title: string) => titles.filter((t) => t === title).length;
    expect(count('Certification date of the A1002 is missing')).toBe(
      EXPECTED_CASES.a1002_date_missing.length - IN_RELEASE_TASK.length
    );
    expect(titles.filter((t) => /by hand/.test(t))).toHaveLength(
      EXPECTED_CASES.application_by_hand.length
    );
    expect(await openOlderTasks(s.ids.staff)).toEqual({
      opened: 0,
      stillMissing: 0,
    });
    expect(
      (await moveCheck()).lines.find((l) => l.key === 'tasks_missing')!.count
    ).toBe(0);
    expect(
      await old.sql`select user_id, details from shared.audit_logs
        where action = 'older_tasks_opened' order by created_at`
    ).toEqual([
      { user_id: s.ids.staff, details: first },
      { user_id: s.ids.staff, details: { opened: 0, stillMissing: 0 } },
    ]);
    // The daily run leaves them open.
    await runAll();
    expect((await tasks()).length).toBe(titles.length);
    expect(mails).toHaveLength(sent);
    expect(
      Object.keys(changes(copy, await copyOf(old))).filter((c) =>
        c.startsWith('claims.claims')
      )
    ).toEqual([]);
  }, 120_000);
});

describe('the new code on the database before its migrations', () => {
  it('no daily job does anything', async () => {
    const database = process.env.DATABASE_URL!;
    const old = await oldShapeDatabase(database);
    try {
      await seedInFlight(old.sql);
      const before = await copyOf(old);
      process.env.DATABASE_URL = old.url;
      vi.resetModules();
      mails.length = 0;
      for (const job of JOBS) {
        const { handler } = await import(`../../${job}-cron.handler.ts`);
        const res = await handler({});
        expect([job, res.statusCode]).toEqual([job, 503]);
      }
      expect(mails).toEqual([]);
      const after = await copyOf(old);
      expect(changes(before, after)).toEqual({});
      expect(sizes(after)).toEqual(sizes(before));
    } finally {
      const { closeDatabaseConnection } = await import('../../utils/db');
      await closeDatabaseConnection();
      process.env.DATABASE_URL = database;
      vi.resetModules();
      await old.drop();
    }
  }, 120_000);
});

/** The release task of these says that the A1002 date is missing. */
const IN_RELEASE_TASK = ['approvedNow1', 'approvedNow2', 'approvedNow3'];
const WITH_FIRM = [
  'australia',
  'downloaded1',
  'downloaded2',
  'downloaded3',
  'released1',
  'released2',
  'released3',
  'turkiyeDownloaded',
  'turkiyeReleased1',
  'turkiyeReleased2',
];
const EXPECTED_CASES: Record<string, string[]> = {
  update_drafts: ['updateEdited', 'updateUntouched'],
  update_drafts_incomplete: [],
  requests_open: ['requestOpen'],
  requests_unreadable: ['requestUnreadable'],
  requests_lost: [],
  uploads_waiting: ['requestReceived'],
  checks_waiting: [
    'requestReceived',
    'turkiyeWaiting1',
    'turkiyeWaiting2',
    'waitsForCheck',
  ],
  intake_unfinished: ['intakeSigned', 'intakeStarted'],
  with_firm: WITH_FIRM,
  a1002_date_missing: ['approvedForLater', ...IN_RELEASE_TASK, ...WITH_FIRM],
  application_by_hand: [
    'turkiyeReleased1',
    'turkiyeReleased2',
    'turkiyeWaiting1',
    'turkiyeWaiting2',
  ],
  // The firm of these records has no member from ATLAES.
  firm_payout_staff: [],
  payouts_invited: ['payoutInvited', 'payoutReminderDue', 'payoutReviewDue'],
  payouts_signed: ['payoutSigned'],
  payouts_without_invoice: ['payoutNoInvoice1', 'payoutNoInvoice2'],
  payouts_held: [],
  decisions_unpublished: ['decisionUnpublished1', 'decisionUnpublished2'],
  payout_mails_held: ['payoutReviewDue', 'payoutThanksDue'],
  payout_mails_waiting: ['payoutNeverInvited', 'payoutReminderDue'],
  payout_mails_due: [],
  payouts_ended: ['payoutRejected'],
};
