/**
 * Lead sources (Johannes, 30 Dec 2026): for every lead and claim the first
 * visit, the last content page, what started the claim and the result of the
 * check, tied by ids to the account, the claim, its refund and its fee
 * (drizzle/schema/lead-sources.ts shows the way).
 *
 * The visits are those the site sends with the visitor's consent
 * (apps/gpr/lib/attribution.ts, claim-start.ts); a lead without consent gets
 * a row without them. A row is written once. Partner credit and commissions
 * are decided elsewhere (partner-attribution.ts) and read nothing from here.
 *
 * Nothing here may fail a form, a sign-in or a claim: problems are logged.
 */

import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CLAIM_START_KINDS,
  leadSources,
  type LeadOutcome,
  type LeadSource,
  type NewLeadSource,
} from '../drizzle/schema/lead-sources';
import { leads, type Lead } from '../drizzle/schema/leads';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { PAID_CLICKS } from '../utils/paid-clicks';
import { isPrivatePath, publicPath } from '../utils/public-paths';
import { emailsOfAccount } from './orders';
import { normaliseHost, touchesOf } from './partner-attribution';

// ------------------------------------------------------------------ input

/** A partner's short link (`/Simple_Germany`): not a page of the site. */
function entryRoute(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.trim().split('#')[0].split('?')[0];
  return /^\/[\w\-./]{1,199}$/.test(path) && !isPrivatePath(path) ? path : null;
}

/** A name, or a public page with an optional `#section`; never a sentence. */
function placementOf(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[\w\-./#:]{1,255}$/.test(value))
    return null;
  if (!value.includes('/')) return isPrivatePath(value) ? null : value;
  const [path, section] = value.split('#');
  const page = publicPath(path);
  if (!page) return null;
  return section && !isPrivatePath(section) ? `${page}#${section}` : page;
}

/** As long as the browser keeps a record after the last arrival. */
const WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * A time the browser sent, within the 90 days before the server received it:
 * an earlier one becomes the start of that window, a later one the moment of
 * receipt. So it is always a date the database takes. Null when it is none.
 */
function browserDate(value: unknown, received: Date): Date | null {
  if (typeof value !== 'string') return null;
  const t = Date.parse(value);
  if (Number.isNaN(t)) return null;
  const end = received.getTime();
  return new Date(Math.min(Math.max(t, end - WINDOW_MS), end));
}

/**
 * Optional request field: what started the claim, as the site's
 * lib/claim-start.ts reports it. Bad parts are dropped; it never fails a
 * request.
 */
export const claimStartField = z
  .unknown()
  .optional()
  .transform((v) => {
    if (!v || typeof v !== 'object') return null;
    const s = v as Record<string, unknown>;
    const lastContent = publicPath(s.lastContentPage);
    const start = {
      at: typeof s.at === 'string' ? s.at.slice(0, 40) : null,
      kind: CLAIM_START_KINDS.find((k) => k === s.kind) ?? null,
      placement: placementOf(s.placement),
      lastContentPage: lastContent?.startsWith('/check/') ? null : lastContent,
    };
    return start.kind || start.placement || start.lastContentPage
      ? start
      : null;
  });
export type ClaimStart = NonNullable<z.infer<typeof claimStartField>>;

// ------------------------------------------------------------------ rules

/** The result of the check behind a lead; null when it had none. */
export function outcomeOf(
  l: Pick<Lead, 'type' | 'result' | 'verdict' | 'blockReason' | 'canApplyFrom'>
): LeadOutcome | null {
  // The service does not take the case at all, so nothing is reviewed.
  if (l.blockReason === 'service-excluded') return 'ineligible';
  // Asked for the individual review the result offered.
  if (l.type === 'gpr-elig-review') return 'review';
  switch (l.result) {
    case 'PROCEED':
      return 'eligible';
    case 'PROCEED_FROM_DATE':
      return 'waiting';
    case 'NOT_NOW':
      return 'ineligible';
  }
  // The older refund widget.
  if (l.verdict === 'ok') return 'eligible';
  if (l.verdict === 'no') return 'ineligible';
  if (l.verdict === 'warn' && l.canApplyFrom?.trim()) return 'waiting';
  return null;
}

type FirstVisit = Pick<
  NewLeadSource,
  | 'firstSeenAt'
  | 'landingPage'
  | 'referrer'
  | 'utmSource'
  | 'utmMedium'
  | 'utmCampaign'
  | 'utmTerm'
  | 'utmContent'
  | 'utmId'
  | 'via'
  | 'entryPath'
  | 'widgetPlacement'
  | 'paidClick'
>;

/**
 * The first visit of an attribution record. Only a visit the site recorded
 * itself has a time; the fields of a form sent without consent have none and
 * are not copied here. `received`: when the server got the record.
 */
export function firstVisitOf(
  attribution: unknown,
  received = new Date()
): FirstVisit | null {
  const t = touchesOf(attribution)[0] as Record<string, unknown> | undefined;
  // Records stored before there was a list of visits have their own date.
  const firstSeenAt = browserDate(
    t?.at ?? (attribution as { capturedAt?: unknown } | null)?.capturedAt,
    received
  );
  if (!t || !firstSeenAt) return null;
  const text = (key: string, max = 255) => {
    const v = t[key];
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
  };
  return {
    firstSeenAt,
    landingPage: publicPath(t.landingPage),
    referrer: normaliseHost(text('referrer')) || null,
    utmSource: text('utmSource'),
    utmMedium: text('utmMedium'),
    utmCampaign: text('utmCampaign'),
    utmTerm: text('utmTerm'),
    utmContent: text('utmContent'),
    utmId: text('utmId'),
    via: text('via', 100),
    entryPath: entryRoute(t.entryPath),
    widgetPlacement: text('placement', 100),
    paidClick: PAID_CLICKS.find(([key]) => text(key))?.[0] ?? null,
  };
}

type Start = Pick<
  NewLeadSource,
  'lastContentPage' | 'startKind' | 'startPlacement' | 'startedAt'
>;

const startOf = (s: ClaimStart | null | undefined, now: Date): Start | null =>
  s
    ? {
        lastContentPage: s.lastContentPage,
        startKind: s.kind,
        startPlacement: s.placement,
        startedAt: browserDate(s.at, now),
      }
    : null;

// ---------------------------------------------------------------- storage

/** Right after a lead was stored. Once per lead. */
export async function recordLeadSource(
  lead: Lead,
  start: ClaimStart | null | undefined
): Promise<void> {
  try {
    await db
      .insert(leadSources)
      .values({
        leadId: lead.id,
        ...firstVisitOf(lead.attribution, lead.createdAt),
        ...startOf(start, lead.createdAt),
        outcome: outcomeOf(lead),
      })
      .onConflictDoNothing();
  } catch (error) {
    logger.error('Lead source not recorded', {
      leadId: lead.id,
      ...toErrorMeta(error),
    });
  }
}

const ofAddresses = (emails: string[]) =>
  inArray(sql`lower(${leads.email})`, emails);

/** The account behind the leads of these addresses. A known one stays. */
export async function linkLeadSources(
  userId: string,
  emails: string[]
): Promise<void> {
  const addresses = emails.map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!addresses.length) return;
  try {
    await db
      .update(leadSources)
      .set({ userId })
      .where(
        and(
          isNull(leadSources.userId),
          inArray(
            leadSources.leadId,
            db
              .select({ id: leads.id })
              .from(leads)
              .where(
                and(
                  ofAddresses(addresses),
                  // The address may have belonged to another account before.
                  or(isNull(leads.userId), eq(leads.userId, userId))
                )
              )
          )
        )
      );
  } catch (error) {
    logger.error('Lead sources not linked to the account', {
      userId,
      ...toErrorMeta(error),
    });
  }
}

/**
 * A claim the client just started on the site: the first visit of the person,
 * from their leads or from this browser; what started the claim; the latest
 * result. Copied, so that the claim keeps them when an old lead
 * is deleted.
 */
export async function recordClaimSource(
  claim: { id: string; userId: string },
  attribution: unknown,
  start: ClaimStart | null | undefined
): Promise<void> {
  try {
    const now = new Date();
    const emails = await emailsOfAccount(claim.userId);
    await linkLeadSources(claim.userId, emails);
    const known: { lead: Lead; source: LeadSource | null }[] = await db
      .select({ lead: leads, source: leadSources })
      .from(leads)
      .leftJoin(leadSources, eq(leadSources.leadId, leads.id))
      .where(
        and(
          // Another service's reminder.
          ne(leads.type, 'vbl-reminder'),
          or(
            eq(leadSources.userId, claim.userId),
            eq(leads.userId, claim.userId),
            // An address may have moved to this account from another one.
            and(
              isNull(leads.userId),
              isNull(leadSources.userId),
              emails.length ? ofAddresses(emails) : sql`false`
            )
          )
        )
      )
      .orderBy(asc(leads.createdAt), asc(leads.id));

    // The first visit: of the signed-in client's own browser by its time, of
    // a lead by the time the server received it. Anyone can send a lead with
    // this person's address, so the time in it decides nothing.
    const [first] = [
      ...known.map(({ lead }) => ({
        visit: firstVisitOf(lead.attribution, lead.createdAt),
        at: lead.createdAt,
      })),
      (() => {
        const visit = firstVisitOf(attribution, now);
        return { visit, at: visit?.firstSeenAt ?? now };
      })(),
    ]
      .filter((c) => c.visit)
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    // What started this claim: the client's own browser, else the newest
    // lead that knows it.
    const lastKnown = known
      .map(({ source }) => source)
      .filter(
        (s) => s && (s.startKind || s.startPlacement || s.lastContentPage)
      )
      .pop();
    const started: Start | null =
      startOf(start, now) ??
      (lastKnown
        ? {
            lastContentPage: lastKnown.lastContentPage,
            startKind: lastKnown.startKind,
            startPlacement: lastKnown.startPlacement,
            startedAt: lastKnown.startedAt,
          }
        : null);
    const outcome = known
      .map(({ lead }) => outcomeOf(lead))
      .filter((o) => !!o)
      .pop();

    await db
      .insert(leadSources)
      .values({
        claimId: claim.id,
        userId: claim.userId,
        firstLeadId: known[0]?.lead.id ?? null,
        ...first?.visit,
        ...started,
        outcome: outcome ?? null,
      })
      .onConflictDoNothing();
  } catch (error) {
    logger.error('Claim source not recorded', {
      claimId: claim.id,
      ...toErrorMeta(error),
    });
  }
}
