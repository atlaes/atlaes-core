/**
 * Finds what is still open on a claim (utils/open-matters.ts has the list
 * and the words). Payments and payout checks are in closure-proof.ts, holds
 * and privacy requests in retention-candidates.ts. Only reads.
 */

import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import type { OpenMatter } from '../../utils/open-matters';
import type { db } from '../../utils/db';

type Reader = Pick<typeof db, 'select'>;

const claim = sql`"claims"."id"`;
const today = sql`(now() at time zone 'Europe/Berlin')::date`;

/**
 * A manager recorded that the second application was given up, after the
 * last work on it (given-up.ts). Going on with it protects the claim again.
 */
const givenUpAfter = (changed: SQL) => sql`exists (
  select 1 from shared.retention_given_up g
  where g.claim_id = ${claim} and g.withdrawn_at is null
    and g.created_at >= ${changed})`;

/** Not decided, not paid, or it may have to be paid back. */
const rewardOpen = sql`((x.status <> 'declined' and x.settled_on is null)
      or x.recovery = 'open')`;

/** One condition on `claims.claims` per entry. */
const OPEN: Record<Exclude<OpenMatter, 'staff_task_open'>, SQL> = {
  // As hasPendingObjection (services/objections/state.ts), and those that
  // are still being prepared.
  objection_open: sql`exists (
    select 1 from claims.drv_rejections r
    left join claims.drv_objections o on o.rejection_id = r.id
    where r.claim_id = ${claim} and r.state <> 'dismissed'
      and (o.state in ('preparing', 'pending')
        or (r.disposition = 'objection_submitted'
          and o.state is distinct from 'resolved')))`,
  rejection_open: sql`exists (
    select 1 from claims.drv_rejections r
    where r.claim_id = ${claim} and (r.state = 'possible'
      or (r.state = 'recorded'
        and (coalesce(r.disposition, 'under_review') = 'under_review'
          or r.objection_deadline >= ${today}))))`,
  // Planned, prepared, or filed and without a later decision; until it is
  // given up. With the law firm it always counts: the firm may still post it.
  refiling_open: sql`exists (
    select 1 from claims.claim_refilings f
    where f.claim_id = ${claim}
      and (f.state = 'released' or not ${givenUpAfter(sql`f.updated_at`)})
      and (f.state <> 'filed'
      or ("claims"."status" is distinct from 'completed' and not exists (
        select 1 from claims.drv_rejections later
        where later.claim_id = f.claim_id and later.state = 'recorded'
          and later.id <> f.rejection_id
          and later.created_at > f.created_at))))
    or exists (
    select 1 from claims.drv_rejections r
    where r.claim_id = ${claim} and r.state = 'recorded'
      and r.next_action = 'schedule_resubmission'
      and not ${givenUpAfter(sql`r.updated_at`)}
      and not exists (select 1 from claims.claim_refilings f
        where f.rejection_id = r.id)
      and not exists (select 1 from claims.drv_rejections later
        where later.claim_id = r.claim_id and later.state = 'recorded'
          and later.created_at > r.created_at))`,
  return_open: sql`exists (
    select 1 from claims.payout_returns x
    where x.claim_id = ${claim} and x.closed_at is null)
    or exists (
    select 1 from claims.payout_transfer_reports x
    where x.claim_id = ${claim} and x.resolved_at is null)`,
  release_hold: sql`exists (
    select 1 from claims.payout_release_holds x
    where x.claim_id = ${claim} and x.lifted_at is null)`,
  correction_hold: sql`exists (
    select 1 from claims.correction_holds x
    where x.claim_id = ${claim} and x.ended_at is null)`,
  // The newest decision counts. One to complain ends with a new decision,
  // or when the pension office decided after it was sent.
  complaint_open: sql`exists (
    select 1 from claims.office_complaints x
    where x.claim_id = ${claim} and x.status <> 'withdrawn'
      and x.decision = 'file'
      and not exists (select 1 from claims.office_complaints newer
        where newer.claim_id = x.claim_id and newer.status <> 'withdrawn'
          and (newer.decided_at, newer.id) > (x.decided_at, x.id))
      and not (x.status = 'sent' and ("claims"."status" = 'completed'
        or exists (select 1 from claims.drv_rejections r
          where r.claim_id = x.claim_id and r.state = 'recorded'
            and r.decision_date >= x.sent_on))))`,
  // Ends when a manager records the end of the contract with its evidence.
  withdrawal_open: sql`exists (
    select 1 from claims.contract_withdrawals x
    where x.claim_id = ${claim} and x.not_effective_at is null)
    and coalesce((select c.kind <> 'withdrawal' or c.withdrawn_at is not null
      from shared.retention_closures c where c.claim_id = ${claim}
      order by c.created_at desc, c.id desc limit 1), true)`,
  // 'received': the client answered, nobody looked at it yet.
  client_request_open: sql`exists (
    select 1 from claims.client_requests x
    where x.claim_id = ${claim} and x.state in ('open', 'received'))`,
  letter_action_open: sql`exists (
    select 1 from claims.letter_actions x
    where x.claim_id = ${claim} and x.status = 'open')`,
  internal_review_open: sql`exists (
    select 1 from shared.internal_reviews x
    where x.claim_id = ${claim} and x.state = 'open')`,
  // 'sending': under way, or it goes back to open.
  client_update_open: sql`exists (
    select 1 from claims.client_update_tasks x
    where x.claim_id = ${claim} and x.status in ('open', 'sending'))`,
  signature_waiting: sql`exists (
    select 1 from claims.document_authorisations x
    where x.claim_id = ${claim} and x.state = 'waiting')`,
  // Handed in for the claim, or the claim is only one of several it may
  // belong to.
  letter_unmatched: sql`exists (
    select 1 from claims.law_firm_letters x
    where x.status = 'needs_review' and (x.claim_id = ${claim}
      or x.known_claim_id = ${claim}
      or x.candidate_claim_ids ? ${claim}::text))`,
  // Also ended, while the client says the decision is not right.
  clarification_open: sql`exists (
    select 1 from claims.clarifications x
    where x.claim_id = ${claim} and (x.state <> 'ended'
      or (x.discrepancy_at is not null and x.discrepancy_settled_at is null)))`,
  // Where it stands is the state of its request.
  child_raising_open: sql`exists (
    select 1 from claims.child_raising_questionnaires q
    join claims.client_requests x on x.id = q.request_id
    where q.claim_id = ${claim} and x.state <> 'closed'
      and (x.state <> 'accepted' or exists (
        select 1 from claims.child_raising_forms f
        where f.questionnaire_id = q.id and f.state = 'waiting')))`,
  service_check_open: sql`exists (
    select 1 from claims.service_checks x
    where x.claim_id = ${claim} and x.closed_at is null)`,
  inactive_review_open: sql`exists (
    select 1 from claims.inactive_order_reviews x
    where x.claim_id = ${claim} and x.state = 'open')`,
  friend_reward_open: sql`exists (
    select 1 from shared.friend_rewards x
    where x.claim_id = ${claim} and ${rewardOpen})`,
  partner_hold_open: sql`exists (
    select 1 from claims.partner_holds x
    where x.claim_id = ${claim} and x.resolved_at is null)`,
};

/**
 * By the id of the claim; staff tasks also by an account or an enquiry, and
 * a reward also by the account of the person who gets it.
 */
export async function openMatters(
  tx: Reader,
  /** Of this claim only. */
  claimId?: string
): Promise<Map<string, OpenMatter[]>> {
  const found = new Map<string, OpenMatter[]>();
  const add = (id: string | null, matter: OpenMatter) => {
    if (id && !found.get(id)?.includes(matter))
      found.set(id, [...(found.get(id) ?? []), matter]);
  };
  for (const [matter, open] of Object.entries(OPEN))
    for (const { id } of await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(claimId ? and(eq(claimsTable.id, claimId), open) : open))
      add(id, matter as OpenMatter);
  if (!claimId)
    for (const { id } of await tx
      .select({ id: users.id })
      .from(users)
      .where(
        sql`exists (select 1 from shared.friend_rewards x
          where x.referrer_id = "shared"."users"."id" and ${rewardOpen})`
      ))
      add(id, 'friend_reward_open');
  for (const t of await tx
    .select({ claimId: staffTasks.claimId, sourceId: staffTasks.sourceId })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        claimId
          ? or(
              eq(staffTasks.claimId, claimId),
              eq(staffTasks.sourceId, claimId)
            )
          : undefined
      )
    )) {
    add(t.claimId, 'staff_task_open');
    add(t.sourceId, 'staff_task_open');
  }
  return found;
}
