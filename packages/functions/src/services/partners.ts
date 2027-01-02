import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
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

import {
  isWebsiteOnly,
  knownPartnerId,
  resolveAttribution,
  touchesOf,
  type AttributionResolution,
  type AttributionTouch,
} from './partner-attribution';
import type { ConflictWinner } from '../drizzle/schema/partners';
import {
  friendIntroductionOfClaim,
  type FriendOnRecord,
} from './friend-referrals/on-record';
import { holdsOf } from './partner-holds';
import { refreshPartnerRegister } from './partner-register-store';
import {
  correctIntroduction,
  dayTime,
  introductionView,
  type IntroductionView,
} from './refund-introductions';
import { milestonesView, type MilestoneView } from './refund-milestones';
import { linkLeadSources } from './lead-sources';

/**
 * Referral partners: storage side of services/partner-attribution.ts
 * (the register and the rules).
 *
 * Every lead, account and claim stores the credited partner, its placement
 * and `attribution` = { touches, resolution }: the visits the site saw and
 * how the partner was decided. An account takes the credit of its first
 * partner-credited record and keeps it (first valid introduction); a claim
 * takes the account's. Each refund then keeps one introduction
 * (./refund-introductions.ts): an earlier documented one or a staff
 * correction (setPartnerByStaff) changes it, and both are logged.
 */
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
  /** When the enquiry with this credit reached us (ISO). */
  recordedAt?: string;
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
    // The website alone gives way to a link or tag until the first order.
    const website = and(
      sql`${users.attribution}->'resolution'->>'matchedBy' = 'referrer_domain'`,
      sql`${users.attribution}->'staff' is null`,
      notExists(
        db
          .select({ id: claimsTable.id })
          .from(claimsTable)
          .where(
            and(
              eq(claimsTable.userId, users.id),
              isNotNull(claimsTable.submittedAt)
            )
          )
      )
    );
    await db
      .update(users)
      .set({
        partner: credit.partner,
        placement: credit.placement,
        attribution: credit.attribution,
      })
      .where(
        and(
          eq(users.id, userId),
          isWebsiteOnly(credit.attribution.resolution.matchedBy)
            ? isNull(users.partner)
            : or(isNull(users.partner), website)
        )
      );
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
 * rows). One known from the website alone only if there is no other.
 * How an account created later inherits the introduction.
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
    .orderBy(
      sql`coalesce(${leads.attribution}->'resolution'->>'matchedBy', '') = 'referrer_domain'`,
      asc(leads.createdAt)
    )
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
    .orderBy(
      sql`coalesce(${partnerIntroductions.attribution}->'resolution'->>'matchedBy', '') = 'referrer_domain'`,
      asc(partnerIntroductions.introducedAt)
    )
    .limit(1);

  const leadAt = lead?.at ? new Date(lead.at).getTime() : Infinity;
  const introAt = intro?.at ? new Date(intro.at).getTime() : Infinity;
  const website = (r?: { attribution: unknown }) =>
    isWebsiteOnly(
      (r?.attribution as StoredAttribution | null)?.resolution?.matchedBy
    );
  const row =
    lead && intro && website(lead) !== website(intro)
      ? website(lead)
        ? intro
        : lead
      : introAt < leadAt
        ? intro
        : lead;
  const partner = normalizePartner(row?.partner);
  if (!row || !partner) return null;
  const stored = row.attribution as StoredAttribution | null;
  const recorded =
    row === lead && row.at
      ? { recordedAt: new Date(row.at).toISOString() }
      : {};
  return {
    partner,
    placement: row.placement ?? null,
    attribution: stored?.resolution
      ? { ...stored, ...recorded }
      : {
          ...recorded,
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
    await refreshPartnerRegister();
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
    await linkLeadSources(userId, [email]);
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
  /** Disputed introduction, newest first (services/partner-holds.ts). */
  conflicts: ConflictView[];
  /** Whether a friend introduced the client, and where that stands. */
  friend: Pick<FriendOnRecord, 'state' | 'blocksPartner' | 'settledOn'> | null;
  /** The one introduction of this refund (refund-introductions.ts). */
  introduction: IntroductionView;
  milestones: MilestoneView[];
}

export interface ConflictView {
  reasons: string[];
  openedAt: Date;
  resolvedAt: Date | null;
  /** Managers only. */
  resolution: string | null;
  counts: ConflictWinner | null;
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
      createdAt: claimsTable.createdAt,
      accountPartner: users.partner,
      accountPlacement: users.placement,
    })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!row) return null;
  const { createdAt, accountPartner, accountPlacement, ...view } = row;
  const [holds, friend, introduction, milestones] = await Promise.all([
    holdsOf(claimId),
    friendIntroductionOfClaim(claimId),
    introductionView(
      {
        id: claimId,
        partner: row.partner,
        placement: row.placement,
        attribution: row.claimAttribution,
        createdAt,
      },
      {
        partner: accountPartner,
        placement: accountPlacement,
        attribution: row.accountAttribution,
      }
    ),
    milestonesView(claimId),
  ]);
  return {
    ...view,
    introduction,
    milestones,
    friend: friend && {
      state: friend.state,
      blocksPartner: friend.blocksPartner,
      settledOn: friend.settledOn,
    },
    conflicts: holds.map((h) => ({
      reasons: h.reason.split('\n'),
      openedAt: h.openedAt,
      resolvedAt: h.resolvedAt,
      resolution: h.resolution,
      counts: h.counts,
    })),
  };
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
 * Staff record or correct the partner of a refund (a direct e-mail
 * introduction, a wrong automatic match): this claim and the person's other
 * own GPR claims. A widow's or widower's claim and the other services keep
 * theirs. The automatic result stays in the stored attribution, and the
 * change is audited with actor, reason and evidence.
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
      .for('update');
    const changed = await correctIntroduction(
      tx,
      claimId,
      current.userId,
      {
        partner: input.partner,
        placement: input.placement ?? null,
        introducedAt: input.introducedOn ? dayTime(input.introducedOn) : null,
        origin: 'staff',
        matchedBy: 'staff',
        reference: input.evidence ?? null,
      },
      { reason: input.reason, evidence: input.evidence ?? null, actorId }
    );
    const prior = (account?.attribution ?? {}) as Record<string, unknown>;
    const history = Array.isArray(prior.staff) ? prior.staff : [];
    await tx
      .update(users)
      .set({
        ...(changed.accountFollows
          ? { partner: input.partner, placement: input.placement ?? null }
          : {}),
        attribution: {
          ...prior,
          staff: [...history, { ...staff, ...changed }],
        },
      })
      .where(eq(users.id, current.userId));
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: PARTNER_CORRECTED_ACTION,
      resource: 'user',
      resourceId: current.userId,
      details: { claimId, ...staff, ...changed },
    });
  });
  return claimAttribution(claimId);
}
