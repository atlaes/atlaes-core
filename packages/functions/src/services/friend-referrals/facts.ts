/**
 * What the records say about a referred person: how much was refunded, who
 * else introduced them and whether it could be the referrer. Reads only.
 * The partner tables belong to services/partners.ts; nothing is written or
 * decided there.
 */
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { friendReferrals } from '../../drizzle/schema/friend-referrals';
import { leads } from '../../drizzle/schema/leads';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import {
  partnerIntroductions,
  profiles,
  users,
} from '../../drizzle/schema/shared';
import {
  MIN_REFUND_CENTS,
  awardedCents,
  beforeOrder,
  maybeSamePerson,
  orderUnclear,
  sharesAccount,
  toCents,
  validIntroductions,
  type HoldReason,
} from '../../utils/friend-referral-rules';
import { endedState } from '../claim-ended';
import { isDirectDrvRefund } from '../drv-pack/route';
import type { Executor } from '../staff-tasks/store';

type ClaimRow = typeof claimsTable.$inferSelect;

/** The GPR claims of a person, the oldest first, with how each one ended. */
export async function gprClaimsOf(tx: Executor, userId: string) {
  const rows: { claim: ClaimRow; ended: string | null }[] = await tx
    .select({ claim: claimsTable, ended: sql<string | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.userId, userId))
    .orderBy(asc(claimsTable.createdAt), asc(claimsTable.id));
  return rows.filter((r) => resolveCaseType(r.claim) === 'drv_refund');
}
export type GprClaim = Awaited<ReturnType<typeof gprClaimsOf>>[number];

/** When they became a client; a mandate from before the platform counts. */
export function firstOrderAt(claims: GprClaim[]): Date | null {
  const days = claims.flatMap(({ claim: c }) => {
    const at = c.submittedAt ?? (c.payoutOnly ? c.createdAt : null);
    return at ? [at.getTime()] : [];
  });
  return days.length ? new Date(Math.min(...days)) : null;
}

/** The refund of a claim that is over; null while it is not. */
export async function finishedRefundCents(
  tx: Executor,
  { claim, ended }: GprClaim
): Promise<number | null> {
  if (ended && ended !== 'completed') return null;
  if (isDirectDrvRefund(claim)) {
    if (ended !== 'completed') return null;
    return awardedCents(
      await tx
        .select({
          refundAmountEur: payoutDecisions.refundAmountEur,
          awardBasis: payoutDecisions.awardBasis,
          priorAwardEur: payoutDecisions.priorAwardEur,
        })
        .from(payoutDecisions)
        .where(
          and(
            eq(payoutDecisions.claimId, claim.id),
            isNotNull(payoutDecisions.publishedAt)
          )
        )
        .orderBy(asc(payoutDecisions.receivedAt), asc(payoutDecisions.id))
    );
  }
  const live = await tx
    .select({
      amount: payoutReleases.amountReceivedEur,
      completedAt: payoutReleases.completedAt,
      receiptStatus: payoutReleases.receiptStatus,
      stoppedAt: payoutReleases.assignmentStoppedAt,
    })
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claim.id),
        ne(payoutReleases.status, 'cancelled')
      )
    );
  if (!live.length) return null;
  // Not received, or the money may belong to somebody else.
  if (
    live.some(
      (r: { receiptStatus: string | null; stoppedAt: Date | null }) =>
        r.receiptStatus === 'not_received' || !!r.stoppedAt
    )
  )
    return null;
  const [cameBack] = await tx
    .select({ id: payoutReturns.id })
    .from(payoutReturns)
    .where(
      and(eq(payoutReturns.claimId, claim.id), isNull(payoutReturns.closedAt))
    )
    .limit(1);
  if (cameBack) return null;
  if (
    ended !== 'completed' &&
    live.some((r: { completedAt: Date | null }) => !r.completedAt)
  )
    return null;
  return live.reduce(
    (sum: number, r: { amount: string }) => sum + toCents(r.amount),
    0
  );
}

export interface PartnerSource {
  partner: string;
  /** Null: the records hold no date. */
  at: Date | null;
  dayOnly: boolean;
}

const dateOf = (v: unknown): Date | null => {
  const d = typeof v === 'string' && v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

type Stored = {
  touches?: { at?: string }[];
  resolution?: { partner?: string | null; touchIndex?: number | null };
  introduction?: { introducedAt?: string };
  staff?: { partner?: string | null; introducedOn?: string | null }[];
} | null;

/** The date behind a stored partner credit, as far as one was recorded. */
function creditDate(
  partner: string,
  value: unknown
): Pick<PartnerSource, 'at' | 'dayOnly'> {
  const a = value as Stored;
  const staff = [...(a?.staff ?? [])]
    .reverse()
    .find((s) => s.partner === partner);
  if (staff) return { at: dateOf(staff.introducedOn), dayOnly: true };
  if (a?.resolution?.partner !== partner) return { at: null, dayOnly: false };
  const touch = a.touches?.[a.resolution.touchIndex ?? -1];
  return {
    at: dateOf(a.introduction?.introducedAt) ?? dateOf(touch?.at),
    dayOnly: false,
  };
}

/** Every partner in the records of this person, each with the first date. */
export async function partnerSources(
  tx: Executor,
  userId: string
): Promise<PartnerSource[]> {
  const found: PartnerSource[] = [];
  const add = (partner: string | null, attribution: unknown) => {
    if (partner) found.push({ partner, ...creditDate(partner, attribution) });
  };
  const [account] = await tx
    .select({
      email: sql<string>`lower(${users.email})`,
      partner: users.partner,
      attribution: users.attribution,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!account) return [];
  add(account.partner, account.attribution);
  for (const c of await tx
    .select({
      partner: claimsTable.partner,
      attribution: claimsTable.attribution,
    })
    .from(claimsTable)
    .where(and(eq(claimsTable.userId, userId), isNotNull(claimsTable.partner))))
    add(c.partner, c.attribution);
  for (const l of await tx
    .select({ partner: leads.partner, at: leads.createdAt })
    .from(leads)
    .where(
      and(
        isNotNull(leads.partner),
        or(
          eq(leads.userId, userId),
          eq(sql`lower(${leads.email})`, account.email)
        )
      )
    ))
    found.push({ partner: l.partner as string, at: l.at, dayOnly: false });
  for (const i of await tx
    .select({
      partner: partnerIntroductions.partner,
      at: partnerIntroductions.introducedAt,
      source: partnerIntroductions.source,
    })
    .from(partnerIntroductions)
    .where(
      and(
        isNotNull(partnerIntroductions.partner),
        or(
          eq(partnerIntroductions.userId, userId),
          eq(sql`lower(${partnerIntroductions.email})`, account.email)
        )
      )
    ))
    found.push({
      partner: i.partner as string,
      at: i.at,
      dayOnly: i.source === 'staff',
    });
  const first = new Map<string, PartnerSource>();
  for (const s of found) {
    const known = first.get(s.partner);
    if (!known || (s.at && (!known.at || s.at < known.at)))
      first.set(s.partner, s);
  }
  return [...first.values()].sort(
    (a, b) =>
      (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity) ||
      a.partner.localeCompare(b.partner)
  );
}

/** Introductions of this account, also those not linked to it yet. */
export function introductionsOf(tx: Executor, userId: string) {
  return tx
    .select()
    .from(friendReferrals)
    .where(
      or(
        eq(friendReferrals.friendUserId, userId),
        and(
          sql`${friendReferrals.friendUserId} is null`,
          eq(
            friendReferrals.friendEmail,
            sql`(select lower(u.email) from ${users} u where u.id = ${userId})`
          )
        )
      )
    )
    .orderBy(asc(friendReferrals.introducedAt), asc(friendReferrals.id));
}

/** Of the claims and their payouts; compared only, never shown or logged. */
async function accountNumbers(tx: Executor, claims: GprClaim[]) {
  if (!claims.length) return [];
  const paid: { account: typeof payoutReleases.$inferSelect.account }[] =
    await tx
      .select({ account: payoutReleases.account })
      .from(payoutReleases)
      .where(
        and(
          inArray(
            payoutReleases.claimId,
            claims.map((c) => c.claim.id)
          ),
          isNotNull(payoutReleases.account)
        )
      );
  return [
    ...claims.flatMap(({ claim: c }) => [c.iban, c.accountNumber]),
    ...paid.flatMap((r) => [r.account?.iban, r.account?.accountNumber]),
  ];
}

/** Null: nothing is owed for this person (yet). */
export async function earnedReward(tx: Executor, friendUserId: string) {
  const claims = await gprClaimsOf(tx, friendUserId);
  const ordered = firstOrderAt(claims);
  const valid = validIntroductions(
    await introductionsOf(tx, friendUserId),
    friendUserId,
    ordered
  );
  if (!valid.length) return null;
  let best: { claimId: string; refundCents: number } | null = null;
  for (const c of claims) {
    // A mandate from before the platform is no new client.
    if (c.claim.payoutOnly) continue;
    const refundCents = await finishedRefundCents(tx, c);
    if (refundCents !== null && refundCents >= MIN_REFUND_CENTS && !best)
      best = { claimId: c.claim.id, refundCents };
  }
  const [first] = valid;
  const referrer = await gprClaimsOf(tx, first.referrerId);
  const holdReasons: HoldReason[] = [];
  if ((await partnerSources(tx, friendUserId)).length)
    holdReasons.push('partner');
  if (
    maybeSamePerson(
      referrer.map((c) => c.claim),
      claims.map((c) => c.claim)
    )
  )
    holdReasons.push('same_person');
  if (
    sharesAccount(
      await accountNumbers(tx, referrer),
      await accountNumbers(tx, claims)
    )
  )
    holdReasons.push('same_account');
  if (valid.length > 1) holdReasons.push('two_referrers');
  if (beforeOrder(first, ordered) === 'unclear') holdReasons.push('order_day');
  if (orderUnclear(valid)) holdReasons.push('order_unclear');
  if (valid.some((i) => i.conflictAt)) holdReasons.push('conflict');
  return { first, best, holdReasons };
}

/** Name and address for staff; the name on the claim comes first. */
export async function peopleOf(tx: Executor, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  const people = new Map<string, { name: string | null; email: string }>();
  if (!wanted.length) return people;
  const full = (r: { firstName: string | null; lastName: string | null }) =>
    [r.firstName, r.lastName].filter(Boolean).join(' ') || null;
  for (const u of await tx
    .select({
      id: users.id,
      email: users.email,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(inArray(users.id, wanted)))
    people.set(u.id, { email: u.email, name: full(u) });
  for (const c of await tx
    .select({
      userId: claimsTable.userId,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
    })
    .from(claimsTable)
    .where(inArray(claimsTable.userId, wanted))
    .orderBy(asc(claimsTable.createdAt))) {
    const known = people.get(c.userId);
    if (known && full(c)) known.name = full(c);
  }
  return people;
}
