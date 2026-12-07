import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import { users } from '../drizzle/schema/shared';
import { leads } from '../drizzle/schema/leads';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';

/**
 * Referral partners (GPR_Creet_Page_NewPlatform_Brief 2026-12-02 § 3).
 *
 * A flow started on a partner page (`/creet`, `/refundsib`, `/phoebe`)
 * tags every record it creates with the partner: the eligibility leads
 * (reminder, free review, sign-up), the account and the claim. The tag is
 * set once and never overwritten, so it stays for the life of the account
 * and the case. Unknown values are dropped rather than stored.
 */
export const PARTNERS = ['creet', 'refundsib', 'phoebe'] as const;
export type Partner = (typeof PARTNERS)[number];

export function normalizePartner(value: unknown): Partner | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return (PARTNERS as readonly string[]).includes(v) ? (v as Partner) : null;
}

/** Optional request field: a known partner or null; never fails a request. */
export const partnerField = z
  .unknown()
  .optional()
  .transform((v) => normalizePartner(v));

/** Tag the account with `partner` unless it already has one. */
export async function adoptUserPartner(
  userId: string,
  partner: Partner | null
): Promise<void> {
  if (!partner) return;
  await db
    .update(users)
    .set({ partner })
    .where(and(eq(users.id, userId), isNull(users.partner)));
}

/**
 * The partner of the newest partner-tagged eligibility lead for this
 * e-mail: how an account created from a magic link (the sign-up lead was
 * stored at the link request) inherits the tag.
 */
export async function partnerFromLeads(email: string): Promise<Partner | null> {
  const [row] = await db
    .select({ partner: leads.partner })
    .from(leads)
    .where(
      and(eq(leads.email, email.trim().toLowerCase()), isNotNull(leads.partner))
    )
    .orderBy(desc(leads.createdAt))
    .limit(1);
  return normalizePartner(row?.partner);
}

// ------------------------------------------------------------------ report

export interface QuarterRange {
  /** `2026-Q4` */
  quarter: string;
  /** First instant of the quarter (UTC). */
  from: Date;
  /** First instant of the next quarter (UTC), exclusive. */
  to: Date;
}

/** `2026-Q4` → [2026-10-01, 2027-01-01). Null when malformed. */
export function parseQuarter(value: string): QuarterRange | null {
  const m = /^(\d{4})-Q([1-4])$/i.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const q = Number(m[2]);
  return {
    quarter: `${year}-Q${q}`,
    from: new Date(Date.UTC(year, (q - 1) * 3, 1)),
    to: new Date(Date.UTC(year, q * 3, 1)),
  };
}

export function currentQuarter(now = new Date()): string {
  return `${now.getUTCFullYear()}-Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
}

export interface PartnerQuarterRow {
  partner: Partner;
  quarter: string;
  /** Distinct people (e-mail) with a tagged lead or account created in the quarter. */
  referredPersons: number;
  /** Tagged claims submitted (agreement signed) in the quarter. */
  signedAgreements: number;
  /** Tagged claims submitted by the quarter's end and still open today. */
  pendingCases: number;
  /** Tagged claims whose refund reached escrow (funds recorded) in the quarter. */
  completedRefunds: number;
  /** Our fee on those refunds (payout release fee incl. VAT), EUR. */
  serviceFeeEur: number;
}

/**
 * Counts per partner for one quarter (brief § 3.5). Each figure is dated
 * by its own event: lead/account creation, claim submission, funds
 * recorded on the payout release (cancelled releases excluded).
 */
export async function partnerQuarterReport(
  range: QuarterRange
): Promise<PartnerQuarterRow[]> {
  const { from, to } = range;

  // Raw SQL takes ISO strings (postgres.js does not bind Date here).
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  const people = await db.execute(sql`
    select partner, count(distinct email)::int as n from (
      select ${leads.partner} as partner, lower(${leads.email}) as email
        from ${leads}
       where ${leads.partner} is not null
         and ${leads.createdAt} >= ${fromIso} and ${leads.createdAt} < ${toIso}
      union
      select ${users.partner} as partner, lower(${users.email}) as email
        from ${users}
       where ${users.partner} is not null
         and ${users.createdAt} >= ${fromIso} and ${users.createdAt} < ${toIso}
    ) p group by partner
  `);

  const signed = await db
    .select({ partner: claimsTable.partner, n: sql<number>`count(*)::int` })
    .from(claimsTable)
    .where(
      and(
        isNotNull(claimsTable.partner),
        gte(claimsTable.submittedAt, from),
        lt(claimsTable.submittedAt, to)
      )
    )
    .groupBy(claimsTable.partner);

  const pending = await db
    .select({ partner: claimsTable.partner, n: sql<number>`count(*)::int` })
    .from(claimsTable)
    .where(
      and(
        isNotNull(claimsTable.partner),
        lt(claimsTable.submittedAt, to),
        inArray(claimsTable.status, ['submitted', 'processing'])
      )
    )
    .groupBy(claimsTable.partner);

  const completed = await db
    .select({
      partner: claimsTable.partner,
      n: sql<number>`count(distinct ${payoutReleases.claimId})::int`,
      fee: sql<string>`coalesce(sum(${payoutReleases.feeEur}), 0)::text`,
    })
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(
      and(
        isNotNull(claimsTable.partner),
        ne(payoutReleases.status, 'cancelled'),
        gte(payoutReleases.fundsRecordedAt, from),
        lt(payoutReleases.fundsRecordedAt, to)
      )
    )
    .groupBy(claimsTable.partner);

  const peopleRows = (
    Array.isArray(people) ? people : ((people as any).rows ?? [])
  ) as Array<{ partner: string; n: number }>;
  const pick = <T extends { partner: string | null }>(rows: T[], p: string) =>
    rows.find((r) => r.partner === p);

  return PARTNERS.map((partner) => {
    const done = pick(completed, partner);
    return {
      partner,
      quarter: range.quarter,
      referredPersons: Number(pick(peopleRows, partner)?.n ?? 0),
      signedAgreements: Number(pick(signed, partner)?.n ?? 0),
      pendingCases: Number(pick(pending, partner)?.n ?? 0),
      completedRefunds: Number(done?.n ?? 0),
      serviceFeeEur: Math.round(Number(done?.fee ?? 0) * 100) / 100,
    };
  });
}
