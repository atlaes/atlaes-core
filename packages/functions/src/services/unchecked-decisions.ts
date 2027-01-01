/**
 * A newer refund decision that nobody has checked yet. While one waits, the
 * published decision may be out of date, so a payment is not matched to it
 * automatically: no invoice and no invitation until a person published or
 * rejected the newer one, or a manager matched by hand with a reason. After a
 * rejection the daily check invites; the rejection itself sends nothing.
 *
 * GPR only; CompanyPension is matched as before. The callers leave out
 * payouts that do not wait for a match (`readinessGated`).
 */
import { sql, type SQL } from 'drizzle-orm';
import { db } from '../utils/db';
import { UPLOAD_REJECTED } from '../drizzle/schema/payout';

/** What the manager's reason is asked for. */
export const UNCHECKED_REASON = 'A newer decision waits for its check.';

/** What staff read on the payout that waits. */
export const UNCHECKED_NOTE = `${UNCHECKED_REASON} Verify and publish it, or reject it: the payment is compared again then. Until that is done only a manager can match the older decision to these funds, with a reason.`;

/**
 * Newer: recorded after the published one, or dated later, or nobody can
 * tell because one of them has no date. An upload that
 * staff closed in the letter queue as a copy is no decision of its own.
 */
const newerUnchecked = (claim: SQL) => sql`
  from claims.payout_decisions d
  join claims.claims c on c.id = d.claim_id
  join lateral (
    select p.created_at, p.decision_date
    from claims.payout_decisions p
    where p.claim_id = d.claim_id and p.published_at is not null
    -- As in payout-flow/decision-order.ts.
    order by coalesce(p.decision_date,
      (p.created_at at time zone 'Europe/Berlin')::date) desc,
      p.created_at desc limit 1
  ) latest on true
  where ${claim}
    and coalesce(c.case_type, case
      when c.pension_type = 'private' then 'bav_cashout'
      when c.application_id is not null then 'drv_refund'
      else 'vbl_refund' end) = 'drv_refund'
    and d.published_at is null
    and d.source <> ${UPLOAD_REJECTED}
    and (d.created_at > latest.created_at
      or d.decision_date > latest.decision_date
      or d.decision_date is null or latest.decision_date is null)
    and not (d.source = 'client_upload' and exists (
      select 1 from claims.law_firm_letters l
      where l.claim_id = d.claim_id
        and l.next_step_status = 'done'
        and to_jsonb(l)->>'source_id' = d.id::text
    ))`;

/** For the update that matches: nothing slips in between. */
export const noNewerUnchecked = (claimId: string): SQL =>
  sql`not exists (select 1 ${newerUnchecked(sql`d.claim_id = ${claimId}::uuid`)})`;

export interface UncheckedDecision {
  id: string;
  recordedAt: Date;
}

/** The newest one of each case that has one. */
export async function newerUncheckedOf(
  claimIds: string[],
  exec: Pick<typeof db, 'execute'> = db
): Promise<Map<string, UncheckedDecision>> {
  if (!claimIds.length) return new Map();
  const ids = sql.join(
    claimIds.map((id) => sql`${id}::uuid`),
    sql`, `
  );
  const found = await exec.execute(sql`
    select distinct on (d.claim_id)
      d.claim_id as claim, d.id,
      (extract(epoch from d.created_at) * 1000)::float8 as ms
    ${newerUnchecked(sql`d.claim_id in (${ids})`)}
    order by d.claim_id, d.created_at desc`);
  const rows = ((found as any).rows ?? found) as {
    claim: string;
    id: string;
    ms: number;
  }[];
  return new Map(
    rows.map((r) => [
      r.claim,
      { id: r.id, recordedAt: new Date(Math.ceil(Number(r.ms))) },
    ])
  );
}

export const newerUncheckedDecision = async (
  claimId: string
): Promise<UncheckedDecision | null> =>
  (await newerUncheckedOf([claimId])).get(claimId) ?? null;

/**
 * It arrived after this payout was matched: the client is not invited on
 * the older decision. A match made while it waited is a manager's choice.
 */
export const arrivedAfterMatch = (
  unchecked: UncheckedDecision | null | undefined,
  matchedAt: Date | null
): boolean => !!unchecked && !!matchedAt && unchecked.recordedAt > matchedAt;
