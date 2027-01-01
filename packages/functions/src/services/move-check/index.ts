/**
 * "After the update": what was under way when production got the big update,
 * per kind of record, with the cases a person has to look at. For a manager,
 * once, after the deploy.
 *
 * Nor does the daily run write to clients about payouts from before it
 * (services/payout-emails/older.ts): the check lists whom it would
 * write to, by the run's own plan, and `setOlderMails` lets it.
 *
 * `moveCheck` only reads. The daily jobs do not raise work from before the
 * update by themselves (services/update-start.ts); `openOlderTasks` does it
 * when a manager asks. It opens staff tasks and writes to nobody.
 */
import { createHash } from 'crypto';
import { sql, type SQL } from 'drizzle-orm';
import { auditLogs } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import { SCHEDULED_JOBS } from '../../utils/scheduled-jobs';
import { withoutA1002Date, watchReleases } from '../a1002-watch';
import { formsToPrepare, syncManualTasks } from '../manual-application/state';
import {
  OpsSettingsService,
  unusedSettings,
  type Actor,
} from '../ops-settings';
import { PayoutAccountsService } from '../payout-accounts';
import { PayoutEmailService, type DailyPreview } from '../payout-emails';
import { staffWithPayoutRight } from '../firm-payout-staff';
import { StaffTaskSources } from '../staff-tasks/sources';
import { testClaimIds } from '../test-claims';
import { updateStart } from '../update-start';

export type MoveKind =
  | 'updates'
  | 'requests'
  | 'intake'
  | 'law_firm'
  | 'payouts'
  | 'settings'
  | 'tasks';

export interface MoveItem {
  /** Null: not about one case. */
  claimId: string | null;
  name: string;
  detail: string | null;
}

export interface MoveLine {
  key: string;
  kind: MoveKind;
  /** A person has to do something about each of them. */
  action: boolean;
  count: number;
  /** The first ones, oldest first. */
  items: MoveItem[];
}

export interface MoveCheck {
  /** When the update arrived; null: not recorded, all payouts are held. */
  updatedAt: string | null;
  lines: MoveLine[];
  /** Payout e-mails to clients about payouts from before the update. */
  mails: {
    /** A manager let them go. */
    sending: boolean;
    /** The run that `payout_mails_due` is about. */
    nextRun: string;
    /** Stands for the list as it is now (`setOlderMails`). */
    seen: string;
  };
}

export const MAX_ITEMS = 200;

/** The payout e-mails to clients (payout-emails/templates.ts). */
const MAIL_NAMES: Record<string, string> = {
  E1R: 'Invitation to check and sign',
  E1A: 'Invitation to check and sign',
  E1C: 'Invitation to sign',
  E1B: 'Request to check the decision',
  E2G: 'Reminder to sign',
  E2R: 'Reminder to sign',
  E2A: 'Reminder to check and sign',
  E2C: 'Reminder to sign',
  E2B: 'Reminder to check the decision',
  EM: 'Request for the decision',
  E3: 'Signature received',
  E3R: 'Signature received',
  ED: 'Update on a delay',
  E4A: 'Payment sent',
  E4B: 'Payment sent',
  E4R: 'Payment sent',
  E4S: 'Payment sent',
  EP: 'Proof of payment',
  E5: 'Question whether the money arrived, or thank-you',
  E5R: 'Request for a review',
};

type Row = { claim_id: string | null; name: string; detail: string | null };

const claimant = sql.raw(
  `coalesce(nullif(concat_ws(' ', c.first_name, c.last_name), ''), 'Claim ' || left(c.id::text, 8))`
);
const stopped = sql.raw(`(c.status = 'rejected'
  or exists (select 1 from claims.contract_withdrawals w
    where w.claim_id = c.id and (w.not_effective_at is null
      or c.submission_hold = 'withdrawal_received')))`);
const ended = sql.raw(`(c.status in ('rejected', 'completed')
  or exists (select 1 from claims.contract_withdrawals w
    where w.claim_id = c.id and (w.not_effective_at is null
      or c.submission_hold = 'withdrawal_received')))`);
const gpr = sql.raw(`(c.case_type = 'drv_refund' or (c.case_type is null
  and c.application_id is not null and c.pension_type is distinct from 'private'))`);
const day = (column: string) => sql.raw(`to_char(${column}, 'DD Mon YYYY')`);

const alsoEnded = sql`case when ${stopped}
  then ', but the claim is rejected or withdrawn' else '' end`;

/** `from` names claims.claims as c. */
const cases = (detail: SQL, from: SQL, order: SQL): SQL => sql`
  select c.id as claim_id, ${claimant} as name, ${detail} as detail
  ${from} order by ${order}, c.id`;

/** One query per line; all but `settings` lines are about a claim. */
const QUERIES: [string, MoveKind, boolean, SQL][] = [
  [
    'update_drafts',
    'updates',
    false,
    cases(
      sql`'Due ' || ${day('t.due_date')}`,
      sql`from claims.client_update_tasks t join claims.claims c on c.id = t.claim_id
        where t.kind = 'client_update_draft' and t.status = 'open'
          and coalesce(jsonb_array_length(t.unresolved_placeholders), 0) = 0
          and not ${ended}`,
      sql`t.due_date`
    ),
  ],
  [
    'update_drafts_incomplete',
    'updates',
    true,
    cases(
      sql`case when t.status = 'sending'
        then 'Sending was interrupted: check whether the client got it'
        else 'Details are missing in the text' end`,
      sql`from claims.client_update_tasks t join claims.claims c on c.id = t.claim_id
        where t.kind = 'client_update_draft' and not ${ended}
          and ((t.status = 'sending' and t.updated_at < now() - interval '1 hour')
            or (t.status = 'open' and jsonb_array_length(t.unresolved_placeholders) > 0))`,
      sql`t.due_date`
    ),
  ],
  [
    'requests_open',
    'requests',
    false,
    cases(
      sql`coalesce('Client''s date: ' || ${day('r.due_date')}, 'No date for the client')`,
      sql`from claims.client_requests r join claims.claims c on c.id = r.claim_id
        where r.state = 'open' and r.import_note is null and not ${ended}`,
      sql`r.created_at`
    ),
  ],
  [
    'requests_unreadable',
    'requests',
    true,
    cases(
      sql`r.import_note`,
      sql`from claims.client_requests r join claims.claims c on c.id = r.claim_id
        where r.state <> 'closed' and r.import_note is not null and not ${ended}`,
      sql`r.created_at`
    ),
  ],
  [
    'requests_lost',
    'requests',
    true,
    cases(
      sql`null::text`,
      sql`from claims.claims c where c.open_customer_task is not null
        and not exists (select 1 from claims.client_requests r where r.claim_id = c.id)
        and not ${ended}`,
      sql`c.updated_at`
    ),
  ],
  [
    'uploads_waiting',
    'requests',
    false,
    cases(
      sql`'Received ' || ${day('r.received_at')}`,
      sql`from claims.client_requests r join claims.claims c on c.id = r.claim_id
        where r.state = 'received' and not ${ended}`,
      sql`r.received_at`
    ),
  ],
  [
    'checks_waiting',
    'requests',
    false,
    cases(
      sql`'Since ' || ${day('c.review_status_at')}`,
      sql`from claims.claims c where c.review_status = 'pending' and not ${ended}`,
      sql`c.review_status_at`
    ),
  ],
  [
    'intake_unfinished',
    'intake',
    false,
    cases(
      sql`case when c.signature_id is null then 'Not signed yet' else 'Signed, not ordered yet' end`,
      sql`from claims.claims c where ${gpr} and c.status = 'draft'
        and c.submitted_at is null and c.order_flow is null and not ${ended}`,
      sql`c.created_at`
    ),
  ],
  [
    'with_firm',
    'law_firm',
    false,
    cases(
      sql`case when c.law_firm_downloaded_at is null then 'Not downloaded yet'
        else 'Downloaded ' || ${day('c.law_firm_downloaded_at')} end`,
      sql`from claims.claims c where ${gpr} and c.law_firm_released_at is not null
        and c.law_firm_submitted_at is null and c.law_firm_stopped_at is null
        and not ${ended}`,
      sql`c.law_firm_released_at`
    ),
  ],
  [
    'payouts_invited',
    'payouts',
    false,
    cases(
      sql`'Invited ' || ${day('p.invited_at')} || ${alsoEnded}`,
      sql`from claims.payout_releases p join claims.claims c on c.id = p.claim_id
        where p.status = 'open' and p.invited_at is not null`,
      sql`p.invited_at`
    ),
  ],
  [
    'payouts_signed',
    'payouts',
    false,
    cases(
      sql`'Signed ' || ${day('p.signed_at')} || ${alsoEnded}`,
      sql`from claims.payout_releases p join claims.claims c on c.id = p.claim_id
        where p.status = 'signed' and exists (select 1 from claims.payout_lines l
          where l.payout_release_id = p.id and l.paid_on is null)`,
      sql`p.signed_at`
    ),
  ],
  [
    'payouts_without_invoice',
    'payouts',
    true,
    cases(
      sql`'Matched ' || ${day('p.matched_at')}`,
      sql`from claims.payout_releases p join claims.claims c on c.id = p.claim_id
        join claims.funds_receipts f on f.payout_release_id = p.id
        where p.status = 'open' and p.matched_at is not null
          and p.assignment_stopped_at is null and f.atlaes_share > 0
          and p.invoice_number is null
          and not exists (select 1 from claims.invoices i
            where i.funds_receipt_id = f.id and i.kind = 'invoice'
              and i.status not in ('cancelled', 'pending'))`,
      sql`p.matched_at`
    ),
  ],
  [
    'payouts_held',
    'payouts',
    true,
    cases(
      sql`p.match_held_reason`,
      sql`from claims.payout_releases p join claims.claims c on c.id = p.claim_id
        where p.status = 'open' and p.match_held_at is not null and p.matched_at is null`,
      sql`p.match_held_at`
    ),
  ],
  [
    'decisions_unpublished',
    'payouts',
    true,
    cases(
      sql`'Received ' || ${day('d.received_at')}`,
      sql`from claims.payout_decisions d join claims.claims c on c.id = d.claim_id
        where d.published_at is null and d.source = 'admin' and not ${ended}`,
      sql`d.received_at`
    ),
  ],
  [
    'money_unassigned',
    'payouts',
    true,
    sql`select null::uuid as claim_id,
        concat_ws(', ', 'EUR ' || l.amount, ${day('l.value_date')}) as name,
        l.resolution_note as detail
      from claims.statement_lines l where l.status = 'unmatched'
      order by l.value_date, l.id`,
  ],
];

/** Names for ids found by the services, in the order of the submission. */
async function named(ids: string[], detail: string | null): Promise<Row[]> {
  if (!ids.length) return [];
  return (await db.execute(
    cases(
      sql`${detail}::text`,
      sql`from claims.claims c where c.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `
      )})`,
      sql`c.submitted_at`
    )
  )) as unknown as Row[];
}

/** The next daily run of the payout e-mails. */
export function nextMailRun(now: Date): Date {
  const [h, m] = SCHEDULED_JOBS.payout_emails.dailyAtUtc.split(':').map(Number);
  const run = new Date(now);
  run.setUTCHours(h, m, 0, 0);
  if (run <= now) run.setUTCDate(run.getUTCDate() + 1);
  return run;
}

const listed = (p: DailyPreview): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        p.held.map((m) => m.key).sort(),
        p.waiting
          .filter((m) => m.held)
          .map((m) => m.key)
          .sort(),
      ])
    )
    .digest('hex');

/** By e-mail, with the client's name. */
async function toClients(
  mails: { claimId: string; template: string; waitsFor?: string[] }[]
): Promise<Row[]> {
  const names = new Map(
    (await named([...new Set(mails.map((m) => m.claimId))], null)).map((r) => [
      r.claim_id,
      r.name,
    ])
  );
  return mails.map((m) => ({
    claim_id: m.claimId,
    name: names.get(m.claimId) ?? m.claimId,
    detail: [
      MAIL_NAMES[m.template] ?? m.template,
      ...(m.waitsFor?.length ? [`waits: ${m.waitsFor.join(', ')}`] : []),
    ].join('; '),
  }));
}

/** Changes nothing. */
export async function moveCheck(now: Date = new Date()): Promise<MoveCheck> {
  const tests = await testClaimIds();
  const lines: MoveLine[] = [];
  const add = (
    key: string,
    kind: MoveKind,
    action: boolean,
    rows: Row[],
    count?: number,
    /** The run writes to test clients as well. */
    withTests = false
  ) => {
    const real = rows.filter(
      (r) => withTests || !r.claim_id || !tests.has(r.claim_id)
    );
    lines.push({
      key,
      kind,
      action,
      count: count ?? real.length,
      items: real.slice(0, MAX_ITEMS).map((r) => ({
        claimId: r.claim_id,
        name: r.name,
        detail: r.detail,
      })),
    });
  };

  for (const [key, kind, action, query] of QUERIES)
    add(key, kind, action, (await db.execute(query)) as unknown as Row[]);
  add(
    'a1002_date_missing',
    'law_firm',
    true,
    await named(await withoutA1002Date(), null)
  );
  add(
    'application_by_hand',
    'law_firm',
    true,
    await named(await formsToPrepare(), null)
  );
  add(
    'firm_payout_staff',
    'law_firm',
    true,
    (await staffWithPayoutRight()).map((m) => ({
      claim_id: null,
      name: m.email,
      detail: m.firm,
    }))
  );
  const nextRun = nextMailRun(now);
  const preview = await PayoutEmailService.previewDaily(nextRun);
  add(
    'payout_mails_held',
    'payouts',
    true,
    await toClients(preview.held),
    undefined,
    true
  );
  add(
    'payout_mails_waiting',
    'payouts',
    true,
    await toClients(preview.waiting),
    undefined,
    true
  );
  add(
    'payout_mails_due',
    'payouts',
    false,
    await toClients(preview.due),
    undefined,
    true
  );
  add(
    'payouts_ended',
    'payouts',
    true,
    (
      await named(
        preview.ended.map((e) => e.claimId),
        null
      )
    ).map((r) => ({
      ...r,
      detail:
        preview.ended.find((e) => e.claimId === r.claim_id)?.detail ?? null,
    }))
  );
  const accounts = await PayoutAccountsService.list();
  add(
    'payout_accounts',
    'payouts',
    true,
    accounts
      .filter((a) => !a.account || !a.account.holderVerifiedAt)
      .map((a) => ({
        claim_id: null,
        name: a.label,
        detail: a.account
          ? 'Nobody confirmed the account holder'
          : 'No account is saved',
      }))
  );
  add(
    'settings_unused',
    'settings',
    true,
    (await unusedSettings()).map((s) => ({
      claim_id: null,
      name: s.label,
      detail:
        s.problem === 'unread'
          ? 'The saved value cannot be read: the platform uses its default'
          : 'This version has no such setting: nothing uses it',
    }))
  );
  const waiting = await StaffTaskSources.missing();
  add('tasks_missing', 'tasks', true, [], waiting.length);
  return {
    updatedAt: (await updateStart())?.toISOString() ?? null,
    lines,
    mails: {
      sending: (await OpsSettingsService.olderPayoutMails()).send,
      nextRun: nextRun.toISOString(),
      seen: listed(preview),
    },
  };
}

/**
 * Lets the daily run write to clients about payouts from before the update,
 * or stops it again. Sends nothing itself. False: the list is no longer the
 * one the manager saw.
 */
export async function setOlderMails(
  send: boolean,
  seen: string | null,
  actor: Actor,
  now: Date = new Date()
): Promise<boolean> {
  if (
    send &&
    seen !== listed(await PayoutEmailService.previewDaily(nextMailRun(now)))
  )
    return false;
  await OpsSettingsService.set('older_payout_mails', { send }, actor);
  return true;
}

/**
 * Staff tasks for the work from before the update. Safe to repeat. E-mails
 * nobody and changes no case.
 */
export async function openOlderTasks(
  actorId: string
): Promise<{ opened: number; stillMissing: number }> {
  const open = async () => {
    const [row] = (await db.execute(
      sql`select count(*)::int as n from shared.staff_tasks where status = 'open'`
    )) as unknown as { n: number }[];
    return row.n;
  };
  const before = await open();
  const { stillMissing } = await StaffTaskSources.backfill(false, actorId);
  await syncManualTasks({ older: true });
  await watchReleases(new Date(), { older: true });
  const result = {
    opened: Math.max(0, (await open()) - before),
    stillMissing: Object.values(stillMissing).reduce((a, b) => a + b, 0),
  };
  await db.insert(auditLogs).values({
    userId: actorId,
    action: 'older_tasks_opened',
    resource: 'staff_task',
    details: result,
  });
  return result;
}
