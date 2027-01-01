/**
 * Payouts from before the update (services/update-start.ts). The daily run
 * writes to nobody because of a payout on which nothing has happened since,
 * until a manager lets these e-mails go under "After the update"
 * (services/move-check).
 *
 * Whatever a person or the money does on the payout after the update ends
 * this for good: the e-mails go out as always, also those the daily run
 * sends later or tries again. `lastMoment` knows the moments that are
 * recorded; `noteAction` keeps one for an action that leaves none.
 */
import { sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { sinceUpdate, updateStart } from '../update-start';
import { PAYOUT_TEMPLATE_VERSION } from './templates';

export interface OlderPayout {
  /** Day of the update; null: not recorded, so every payout counts. */
  since: IsoDate | null;
  /** The daily run does not write to the client. */
  onHold: boolean;
}

const actionKey = (claimId: string) => `ACT:${claimId}`;

/**
 * The last moment at which a person or the money did something on a payout
 * of this claim, its decision, its transfers or its instruction. Left out:
 * what the daily jobs set as well (`updated_at`, `completed_at`, e-mails,
 * invoices, payment summaries, alerts that ended by themselves), and two
 * groups of dates that are set without a person:
 * - `match_held_at` without `match_held_by`: migration 0066 writes it during
 *   the update. After an action the action itself has its moment.
 * - `created_at` of a transfer and `released_at` of the funds: a page view of
 *   the law firm creates the missing transfers of a signed payout. Only the
 *   further parts of a split are made by a person.
 * - `held_at` of a payout that the comparison with the old process stopped.
 *   If a person's entry led to the stop, `noteAction` has kept that.
 */
async function lastMoment(claimId: string): Promise<Date | null> {
  const ofRelease = sql`release_id in
    (select id from claims.payout_releases where claim_id = ${claimId})`;
  const [row] = (await db.execute(sql`
    select (extract(epoch from max(at)) * 1000)::float8 as ms from (
      select greatest(created_at, published_at, reviewed_at, corrected_at,
          deadline_verified_at, review_due_verified_at) as at
        from claims.payout_decisions where claim_id = ${claimId}
      union all
      select greatest(created_at, funds_recorded_at, matched_at,
          case when match_held_by is not null then match_held_at end,
          case when assignment_stop_kind is distinct from 'old_process'
            or held_at is distinct from assignment_stopped_at
            then held_at end,
          account_confirmed_at, review_cleared_at,
          invited_at, signed_at, reopened_at, provider_listed_at,
          priority_requested_at, delay_set_at, onward_recorded_at,
          receipt_status_at)
        from claims.payout_releases where claim_id = ${claimId}
      union all
      select greatest(case when part > 1 then created_at end, paid_at)
        from claims.payout_lines where claim_id = ${claimId}
      union all
      select created_at
        from claims.funds_receipts where claim_id = ${claimId}
      union all
      select greatest(created_at, submitted_at, resolved_at)
        from claims.payout_customer_inputs where claim_id = ${claimId}
      union all
      select greatest(created_at, published_at, withdrawn_at)
        from claims.payout_confirmations where ${ofRelease}
      union all
      select greatest(placed_at, reconciled_at, reopened_at, lifted_at)
        from claims.payout_release_holds where ${ofRelease}
      union all
      select greatest(reported_at, resolved_at)
        from claims.payout_transfer_reports where ${ofRelease}
      union all
      select greatest(recorded_at, checked_at, closed_at)
        from claims.payout_returns where ${ofRelease}
      union all
      select corrected_at
        from claims.assignment_corrections where claim_id = ${claimId}
      union all
      select set_up_at from claims.summitfx_setups where claim_id = ${claimId}
      union all
      select greatest(created_at, voided_at)
        from claims.summitfx_bookings where claim_id = ${claimId}
      union all
      select created_at
        from claims.summitfx_dispatches where claim_id = ${claimId}
      union all
      select greatest(asked_at, resolved_at)
        from claims.summitfx_questions where claim_id = ${claimId}
      union all
      -- Staff spoke to the client about the missing signature.
      select resolved_at from claims.payout_tasks
        where claim_id = ${claimId} and kind = 'no_signature'
          and resolved_by is not null
      union all
      select created_at
        from claims.payout_email_log where event_key = ${actionKey(claimId)}
    ) moments`)) as unknown as { ms: number | null }[];
  return row?.ms == null ? null : new Date(row.ms);
}

/**
 * Null: new work. Without the moment of the update nobody can tell, and
 * every payout counts as older: better an e-mail late than one nobody meant.
 */
export async function olderPayout(
  claimId: string
): Promise<OlderPayout | null> {
  const start = await updateStart();
  if (start) {
    const last = await lastMoment(claimId);
    if (last && sinceUpdate(start, last)) return null;
  }
  return {
    since: start && todayBerlin(start),
    onHold: !(await OpsSettingsService.olderPayoutMails()).send,
  };
}

/**
 * Somebody did something on this payout now. Kept because not every action
 * sets a date of its own, and an e-mail of the action that fails leaves no
 * trace: the daily run has to try it again. One row per claim, no e-mail.
 */
export async function noteAction(claimId: string): Promise<void> {
  await db
    .insert(payoutEmailLog)
    .values({
      claimId,
      template: 'mark',
      eventKey: actionKey(claimId),
      templateVersion: PAYOUT_TEMPLATE_VERSION,
      recipient: '',
      status: 'settled',
    })
    .onConflictDoNothing({ target: payoutEmailLog.eventKey });
}
