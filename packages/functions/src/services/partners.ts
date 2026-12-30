import {
  and,
  asc,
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
import { logger } from '../utils/logger';
import {
  auditLogs,
  partnerIntroductions,
  users,
} from '../drizzle/schema/shared';
import { leads } from '../drizzle/schema/leads';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';

import {
  PARTNER_IDS,
  knownPartnerId,
  resolveAttribution,
  touchesOf,
  type AttributionResolution,
  type AttributionTouch,
} from './partner-attribution';

/**
 * Referral partners: storage side of services/partner-attribution.ts
 * (the register and the rules).
 *
 * Every lead, account and claim stores the credited partner, its placement
 * and `attribution` = { touches, resolution }: the visits the site saw and
 * how the partner was decided. An account takes the credit of its first
 * partner-credited record and keeps it (first valid introduction); a claim
 * takes the account's. Only an audited staff correction changes it
 * (setPartnerByStaff).
 */
export const PARTNERS = PARTNER_IDS;
export type Partner = string;

export function normalizePartner(value: unknown): Partner | null {
  return knownPartnerId(value);
}

/** Optional request field: a known partner or null; never fails a request. */
export const partnerField = z
  .unknown()
  .optional()
  .transform((v) => normalizePartner(v));

/** A string request field clipped to `max`; bad input becomes null. */
const clipped = (max: number) =>
  z
    .unknown()
    .optional()
    .transform((v) =>
      typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
    );

/** One visit as apps/gpr/lib/attribution.ts records it. */
export const touchSchema = z
  .object({
    at: clipped(40),
    entryPath: clipped(200),
    landingPage: clipped(500),
    referrer: clipped(255),
    partner: clipped(40),
    placement: clipped(100),
    via: clipped(100),
    utmSource: clipped(255),
    utmMedium: clipped(255),
    utmCampaign: clipped(255),
    utmContent: clipped(255),
    utmTerm: clipped(255),
    utmId: clipped(255),
    gclid: clipped(255),
    gbraid: clipped(255),
    wbraid: clipped(255),
    msclkid: clipped(255),
    fbclid: clipped(255),
  })
  .strip();

/** Optional request field: the visits, oldest first; invalid → none. */
export const touchesField = z
  .array(z.unknown())
  .max(50)
  .optional()
  .transform((list) =>
    (list ?? [])
      .map((t) => touchSchema.safeParse(t))
      .filter((r) => r.success)
      .map((r) => r.data)
      .slice(-20)
  );

/** Extra click ids and entry data the flat lead columns do not hold. */
export const attributionExtraFields = {
  entryPath: clipped(200),
  utmId: clipped(255),
  gbraid: clipped(255),
  wbraid: clipped(255),
  msclkid: clipped(255),
  touches: touchesField,
};

export interface StoredAttribution {
  touches: AttributionTouch[];
  resolution: AttributionResolution;
  /** Set when the credit came from a partner introduction record. */
  introduction?: {
    id?: string;
    source: 'staff' | 'legacy_import';
    channel: string;
    reference?: string | null;
    sheet?: string;
    introducedAt: string;
  };
}

export interface PartnerCredit {
  partner: Partner | null;
  placement: string | null;
  attribution: StoredAttribution;
}

function dropEmpty<T extends object>(o: T): T {
  return Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== null && v !== undefined && v !== ''
    )
  ) as T;
}

/**
 * The credit for one incoming record: its `touches`, else the record's own
 * flat fields as one visit (widget leads, older clients). A widget's own
 * placement counts as evidence on that one visit only; with touches, each
 * visit carries its own placement (a partner widget's button).
 */
export function creditFor(
  record: Record<string, unknown> | null | undefined,
  widgetPlacement?: string | null
): PartnerCredit {
  const flat = !(
    Array.isArray(record?.touches) && (record?.touches as unknown[]).length
  );
  const touches = touchesOf(record).map((t) =>
    dropEmpty({
      ...t,
      placement: t.placement ?? (flat ? widgetPlacement : null) ?? null,
    })
  );
  // Keep only the fields a touch has (the flat record carries lead data).
  const clean = touches.map((t) => {
    const parsed = touchSchema.safeParse(t);
    return parsed.success ? dropEmpty(parsed.data) : {};
  }) as AttributionTouch[];
  const resolution = resolveAttribution(clean);
  return {
    partner: resolution.partner,
    placement: resolution.placement,
    attribution: { touches: clean, resolution },
  };
}

/**
 * Give the account its credit unless it has one: the partner, placement
 * and evidence. A credit without a partner only records the evidence on an
 * account that has none yet.
 */
export async function adoptUserPartner(
  userId: string,
  credit: PartnerCredit | null
): Promise<void> {
  if (!credit) return;
  if (credit.partner) {
    await db
      .update(users)
      .set({
        partner: credit.partner,
        placement: credit.placement,
        attribution: credit.attribution,
      })
      .where(and(eq(users.id, userId), isNull(users.partner)));
    return;
  }
  if (!credit.attribution.touches.length) return;
  await db
    .update(users)
    .set({ attribution: credit.attribution })
    .where(
      and(
        eq(users.id, userId),
        isNull(users.partner),
        isNull(users.attribution)
      )
    );
}

/**
 * The first valid introduction for this e-mail: the earliest of its
 * partner-credited leads (eligibility check, contact form, capture box)
 * and its partner introductions (staff records, imported Wix-era sheet
 * rows). How an account created later inherits the introduction.
 */
export async function partnerFromLeads(
  email: string
): Promise<PartnerCredit | null> {
  const address = email.trim().toLowerCase();
  const [lead] = await db
    .select({
      partner: leads.partner,
      placement: leads.placement,
      attribution: leads.attribution,
      at: leads.createdAt,
    })
    .from(leads)
    .where(and(eq(leads.email, address), isNotNull(leads.partner)))
    .orderBy(asc(leads.createdAt))
    .limit(1);
  const [intro] = await db
    .select({
      id: partnerIntroductions.id,
      partner: partnerIntroductions.partner,
      placement: partnerIntroductions.placement,
      attribution: partnerIntroductions.attribution,
      at: partnerIntroductions.introducedAt,
    })
    .from(partnerIntroductions)
    .where(
      and(
        eq(partnerIntroductions.email, address),
        isNotNull(partnerIntroductions.partner)
      )
    )
    .orderBy(asc(partnerIntroductions.introducedAt))
    .limit(1);

  const leadAt = lead?.at ? new Date(lead.at).getTime() : Infinity;
  const introAt = intro?.at ? new Date(intro.at).getTime() : Infinity;
  const row = introAt < leadAt ? intro : lead;
  const partner = normalizePartner(row?.partner);
  if (!row || !partner) return null;
  const stored = row.attribution as StoredAttribution | null;
  return {
    partner,
    placement: row.placement ?? null,
    attribution: stored?.resolution
      ? stored
      : {
          touches: [],
          resolution: {
            ...resolveAttribution([]),
            partner,
            placement: row.placement ?? null,
            matchedBy: 'landing_page',
          },
        },
  };
}

/**
 * Stores the account on the sign-ups and filing-date reminders made with
 * this e-mail (staff admin, Eligibility leads), so that they stay together
 * when the account's e-mail changes. A lead that has an account keeps it.
 */
export async function linkSignupsToAccount(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  executor: any,
  userId: string,
  email: string
): Promise<void> {
  await executor
    .update(leads)
    .set({ userId })
    .where(
      and(
        inArray(leads.type, ['gpr-elig-signup', 'gpr-elig-reminder']),
        eq(leads.email, email.trim().toLowerCase()),
        isNull(leads.userId)
      )
    );
}

/**
 * An account without a partner takes the credit of its first
 * partner-credited eligibility lead (same e-mail). The e-mail's
 * introductions and sign-ups are linked to the account. Never fails the
 * caller.
 */
export async function inheritPartnerFromLeads(
  userId: string,
  email: string
): Promise<void> {
  try {
    await adoptUserPartner(userId, await partnerFromLeads(email));
    // Link the e-mail's introductions to the account (for the admin view).
    await db
      .update(partnerIntroductions)
      .set({ userId, appliedAt: new Date() })
      .where(
        and(
          eq(partnerIntroductions.email, email.trim().toLowerCase()),
          isNull(partnerIntroductions.userId)
        )
      );
    await linkSignupsToAccount(db, userId, email);
  } catch (error) {
    logger.warn('Could not tag the account with its partner', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

// ---------------------------------------------------- staff corrections

export const PARTNER_CORRECTED_ACTION = 'partner_attribution_corrected';

export interface ClaimAttributionView {
  claimId: string;
  userId: string;
  partner: string | null;
  placement: string | null;
  /** The claim's stored attribution (visits + automatic resolution). */
  claimAttribution: unknown;
  /** The account's evidence, including any staff record. */
  accountAttribution: unknown;
}

export async function claimAttribution(
  claimId: string
): Promise<ClaimAttributionView | null> {
  const [row] = await db
    .select({
      claimId: claimsTable.id,
      userId: claimsTable.userId,
      partner: claimsTable.partner,
      placement: claimsTable.placement,
      claimAttribution: claimsTable.attribution,
      accountAttribution: users.attribution,
    })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  return row ?? null;
}

export const staffAttributionSchema = z.object({
  partner: z
    .string()
    .nullable()
    .refine((v) => v === null || normalizePartner(v) !== null, {
      message: 'Unknown partner',
    })
    .transform((v) => (v === null ? null : normalizePartner(v))),
  placement: z
    .string()
    .trim()
    .max(100)
    .nullable()
    .optional()
    .transform((v) => (v ? v.toLowerCase() : null)),
  reason: z.string().trim().min(3, 'Give a reason').max(500),
  evidence: z.string().trim().max(500).nullable().optional(),
  introducedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date as YYYY-MM-DD')
    .nullable()
    .optional(),
});
export type StaffAttribution = z.infer<typeof staffAttributionSchema>;

/**
 * Staff record or correct the partner of the person behind a claim (a
 * direct e-mail introduction, a wrong automatic match). The account and
 * all its claims change; the automatic result stays in the stored
 * attribution, and the change is audited with actor, reason and evidence.
 */
export async function setPartnerByStaff(
  claimId: string,
  input: StaffAttribution,
  actorId: string
): Promise<ClaimAttributionView | null> {
  const current = await claimAttribution(claimId);
  if (!current) return null;
  const at = new Date().toISOString();
  const staff = {
    partner: input.partner,
    placement: input.placement ?? null,
    reason: input.reason,
    evidence: input.evidence ?? null,
    introducedOn: input.introducedOn ?? null,
    actorId,
    at,
    previous: { partner: current.partner, placement: current.placement },
  };
  await db.transaction(async (tx) => {
    const [account] = await tx
      .select({ attribution: users.attribution })
      .from(users)
      .where(eq(users.id, current.userId))
      .limit(1);
    const prior = (account?.attribution ?? {}) as Record<string, unknown>;
    const history = Array.isArray(prior.staff) ? prior.staff : [];
    await tx
      .update(users)
      .set({
        partner: input.partner,
        placement: input.placement ?? null,
        attribution: { ...prior, staff: [...history, staff] },
      })
      .where(eq(users.id, current.userId));
    await tx
      .update(claimsTable)
      .set({ partner: input.partner, placement: input.placement ?? null })
      .where(eq(claimsTable.userId, current.userId));
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: PARTNER_CORRECTED_ACTION,
      resource: 'user',
      resourceId: current.userId,
      details: { claimId, ...staff },
    });
  });
  return claimAttribution(claimId);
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
