import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../utils/db';
import { leads } from '../../drizzle/schema/leads';
import { users } from '../../drizzle/schema/shared';
import { PAID_CLICKS } from '../../utils/paid-clicks';
import { partnerDef } from '../partner-attribution';
import { orderedCondition } from '../orders';
import {
  reminderStatuses,
  type ReminderStatus,
} from '../application-reminders';
import { reviewFollowUps, type ReviewFollowUp } from './review-follow-up';
import {
  GPR_ELIG_LEAD_TYPES,
  GPR_ELIG_REVIEW_STATUSES,
  isoDate,
  toAdminEligibilityLead,
  type AdminEligibilityLead,
  type GprEligLeadKind,
} from './gpr-eligibility';
import {
  lastCompletedStep,
  SIGNUP_DORMANT_DAYS,
  SIGNUP_STATUSES,
  type SignupState,
} from './signup-status';

/**
 * Eligibility leads in the staff admin (handover v1.2 ch. 03): search, date,
 * source and status filters and paging in the database, over every record of
 * the three tabs. Newest first.
 */

export const LEADS_PAGE_SIZE = 25;
export const LEADS_PAGE_SIZE_MAX = 100;

const KINDS = Object.keys(GPR_ELIG_LEAD_TYPES) as GprEligLeadKind[];

/** Status filter per tab. */
export const LEAD_STATUS_FILTERS: Record<GprEligLeadKind, readonly string[]> = {
  review: GPR_ELIG_REVIEW_STATUSES,
  reminder: ['waiting', 'sent', 'stopped'],
  signup: SIGNUP_STATUSES,
};

const blankToUndefined = (v: unknown) =>
  typeof v === 'string' && !v.trim() ? undefined : v;
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(blankToUndefined, schema.optional());

export const leadListQuerySchema = z
  .object({
    type: z.preprocess(
      blankToUndefined,
      z.enum(['review', 'reminder', 'signup']).default('review')
    ),
    /** One record: the link from a staff task. */
    id: optional(z.string().uuid()),
    search: optional(
      z
        .string()
        .trim()
        .transform((v) => v.slice(0, 100))
    ),
    /** Calendar days in Berlin on which the record came in, inclusive. */
    from: optional(isoDate),
    to: optional(isoDate),
    source: optional(z.string().max(2100)),
    status: optional(z.string()),
    page: z.preprocess(
      blankToUndefined,
      z.coerce.number().int().min(1).max(1_000_000).default(1)
    ),
    limit: z.preprocess(
      blankToUndefined,
      z.coerce
        .number()
        .int()
        .min(1)
        .max(LEADS_PAGE_SIZE_MAX)
        .default(LEADS_PAGE_SIZE)
    ),
  })
  .superRefine((q, ctx) => {
    if (q.from && q.to && q.from > q.to)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to'],
        message: 'The end date is before the start date',
      });
    if (q.status && !LEAD_STATUS_FILTERS[q.type].includes(q.status))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['status'],
        message: 'Unknown status',
      });
  });
export type LeadListQuery = z.infer<typeof leadListQuerySchema>;

// ------------------------------------------------------------------ source

/** Older records hold the full page address, newer ones the hostname. */
const referrerHost = sql.raw(
  `regexp_replace(regexp_replace(regexp_replace(lower("leads"."referrer"), '^[a-z]+://', ''), '[/?#:].*$', ''), '^www\\.', '')`
);

/** What the first visit was marked with; only `gclid` has a column too. */
const firstTouch = sql`(case
  when jsonb_typeof(${leads.attribution}->'touches') = 'array'
    and jsonb_array_length(${leads.attribution}->'touches') > 0
    then ${leads.attribution}->'touches'->0
  else ${leads.attribution} end)`;
const paidClick = sql.join(
  PAID_CLICKS.map(([mark, platform]) => {
    const value =
      mark === 'gclid'
        ? leads.gclid
        : sql`${firstTouch}->>${sql.raw(`'${mark}'`)}`;
    return sql`when btrim(${value}) <> '' then ${sql.raw(`'click:${platform}'`)}`;
  }),
  sql` `
);
const CLICK_LABELS: Record<string, string> = {
  google: 'Google ad click',
  microsoft: 'Microsoft ad click',
  facebook: 'Facebook ad click',
};

/**
 * One source per lead, the most reliable evidence first: credited partner,
 * campaign tag, ad click id, `via` tag, else the referring website.
 */
const sourceKey = sql<string>`case
  when ${leads.partner} <> '' then 'partner:' || ${leads.partner}
  when ${leads.utmSource} <> '' then 'utm:' || lower(${leads.utmSource})
  ${paidClick}
  when ${leads.fbclid} <> '' then 'click:facebook'
  when ${leads.via} <> '' then 'via:' || lower(${leads.via})
  when ${referrerHost} <> '' and ${referrerHost} !~ '(^|\\.)(germanypensionrefund\\.com|atlaes\\.de|companypension\\.de|localhost)$' then 'site:' || ${referrerHost}
  else 'none' end`;

export function sourceLabel(key: string): string {
  const at = key.indexOf(':');
  const value = key.slice(at + 1);
  switch (at < 0 ? key : key.slice(0, at)) {
    case 'partner':
      return `Partner: ${partnerDef(value)?.label ?? value}`;
    case 'utm':
      return `Campaign: ${value}`;
    case 'click':
      return CLICK_LABELS[value] ?? `Ad click: ${value}`;
    case 'via':
      return `Via: ${value}`;
    case 'site':
      return `Website: ${value}`;
    default:
      return 'None recorded';
  }
}

// ---------------------------------------------------------------- sign-ups

/**
 * The GPR claim a sign-up led to: one that is still alive before one
 * stopped before an order; one started after the sign-up before an older
 * one; an order before a draft; then the most recently used.
 *
 * `ordered` is the order boundary (services/orders.ts).
 */
const signupClaim = sql`lateral (
  select x.*, case
      when x.ordered then 'order_placed'
      when x.status = 'rejected' then 'ended'
      when x.last_customer_activity_at is null then 'registered'
      else 'started' end as phase
  from (
    select c.id, c.status, c.claim_type, c.completed_steps, c.first_name,
           c.last_name, c.law_firm_ref, c.created_at,
           c.last_customer_activity_at,
           c.order_flow,
           ${orderedCondition(sql.raw('c'))} as ordered
      from claims.claims c
     where c.user_id = ${users.id} and c.case_type = 'drv_refund'
  ) x
  order by (x.status = 'rejected' and not x.ordered),
           (x.created_at >= ${leads.createdAt}) desc,
           x.ordered desc,
           x.last_customer_activity_at desc nulls last,
           x.created_at desc, x.id
  limit 1
) s`;

/**
 * The account of a sign-up: the stored link, which survives a change of the
 * account's e-mail; the e-mail only while there is no link yet.
 */
const signupAccount = sql`${users.id} = coalesce(${leads.userId}, (
  select u.id from shared.users u where u.email = ${leads.email}))`;

const signupState = (now: Date) => sql<SignupState>`case
  when ${users.id} is null then 'no_account'
  when s.id is null then 'registered'
  when s.phase <> 'started' then s.phase
  when s.last_customer_activity_at <= ${new Date(
    now.getTime() - SIGNUP_DORMANT_DAYS * 24 * 3600 * 1000
  ).toISOString()}::timestamptz then 'dormant'
  else 'in_progress' end`;

const statusOf = (kind: GprEligLeadKind, now: Date): SQL<string> => {
  if (kind === 'review') return sql<string>`coalesce(${leads.status}, 'open')`;
  if (kind === 'reminder')
    return sql<string>`case when ${leads.reminderSentAt} is not null then 'sent' when ${leads.reminderStoppedAt} is not null then 'stopped' else 'waiting' end`;
  return signupState(now);
};

export interface SignupInfo {
  state: SignupState;
  /** Last client activity: on the claim, else the claim or account start. */
  lastActivityAt: string | null;
  lastStep: { key: string; label: string } | null;
  claimId: string | null;
  /** The firm's file number, when the claim has one. */
  claimRef: string | null;
  claimName: string | null;
  /** The account's address today, when it differs from the sign-up's. */
  accountEmail: string | null;
  /** The two reminders for an application without an order. */
  reminders: ReminderStatus | null;
}

export interface EligibilityLeadListItem extends AdminEligibilityLead {
  source: { key: string; label: string };
  /** Sign-ups only. */
  signup: SignupInfo | null;
  /** Free reviews only: the staff task of the enquiry, and who replied. */
  followUp: ReviewFollowUp | null;
}

export interface EligibilityLeadList {
  leads: EligibilityLeadListItem[];
  total: number;
  page: number;
  limit: number;
  /** Matches per tab for the same search, dates and source. */
  tabCounts: Record<GprEligLeadKind, number>;
  /**
   * Matches per status in this tab, before the status filter. Records, but
   * for `order_placed`: orders (claims), each counted once, however many
   * sign-ups the person has.
   */
  statusCounts: Record<string, number>;
}

// ------------------------------------------------------------------- query

type Filters = Pick<LeadListQuery, 'id' | 'search' | 'from' | 'to' | 'source'>;

function whereFor(kind: GprEligLeadKind, q: Filters): SQL {
  const parts: SQL[] = [eq(leads.type, GPR_ELIG_LEAD_TYPES[kind])];
  if (q.id) parts.push(eq(leads.id, q.id));
  if (q.from)
    parts.push(
      sql`${leads.createdAt} >= (${q.from}::date)::timestamp at time zone 'Europe/Berlin'`
    );
  if (q.to)
    parts.push(
      sql`${leads.createdAt} < (${q.to}::date + 1)::timestamp at time zone 'Europe/Berlin'`
    );
  if (q.source) parts.push(sql`${sourceKey} = ${q.source}`);
  // Every word has to match, in any order ("sharma priya"). A claim ID is
  // matched from its start only: a few letters would hit most IDs.
  const haystack =
    kind === 'signup'
      ? sql`concat_ws(' ', ${leads.email}, ${users.email}, s.first_name, s.last_name, s.law_firm_ref)`
      : sql`concat_ws(' ', ${leads.email}, ${leads.firstName}, ${leads.lastName})`;
  for (const word of (q.search ?? '').split(/\s+/).filter(Boolean)) {
    const pattern = `${word.replace(/[\\%_]/g, '\\$&')}%`;
    const text = sql`${haystack} ilike ${`%${pattern}`}`;
    parts.push(
      kind === 'signup' && word.length >= 6
        ? sql`(${text} or s.id::text ilike ${pattern})`
        : text
    );
  }
  return and(...parts) as SQL;
}

async function statusCountsFor(
  kind: GprEligLeadKind,
  q: Filters,
  now: Date
): Promise<{ records: Record<string, number>; orders: number }> {
  const base = db
    .select({
      status: statusOf(kind, now),
      n: sql<number>`count(*)::int`,
      claims:
        kind === 'signup'
          ? sql<number>`count(distinct s.id)::int`
          : sql<number>`0`,
    })
    .from(leads);
  const joined =
    kind === 'signup'
      ? base.leftJoin(users, signupAccount).leftJoin(signupClaim, sql`true`)
      : base;
  const rows: { status: string; n: number; claims: number }[] = await joined
    .where(whereFor(kind, q))
    .groupBy(sql`1`);
  return {
    records: Object.fromEntries(rows.map((r) => [r.status, Number(r.n)])),
    orders: Number(rows.find((r) => r.status === 'order_placed')?.claims ?? 0),
  };
}

const sum = (counts: Record<string, number>) =>
  Object.values(counts).reduce((a, b) => a + b, 0);

const isoOf = (v: string | Date | null) =>
  v ? new Date(v).toISOString() : null;

export async function listEligibilityLeads(
  q: LeadListQuery,
  now: Date = new Date()
): Promise<EligibilityLeadList> {
  const perKind = await Promise.all(
    KINDS.map((k) => statusCountsFor(k, q, now))
  );
  const tabCounts = Object.fromEntries(
    KINDS.map((k, i) => [k, sum(perKind[i].records)])
  ) as Record<GprEligLeadKind, number>;
  const { records, orders } = perKind[KINDS.indexOf(q.type)];
  const statusCounts = orders ? { ...records, order_placed: orders } : records;
  // Pages hold records, so the total is records also under "Order placed".
  const total = q.status ? (records[q.status] ?? 0) : tabCounts[q.type];
  // A page past the end (records moved to another status) shows the last one.
  const page = Math.min(q.page, Math.max(1, Math.ceil(total / q.limit)));

  const where = and(
    whereFor(q.type, q),
    q.status ? sql`${statusOf(q.type, now)} = ${q.status}` : undefined
  );
  const order = [desc(leads.createdAt), desc(leads.id)];
  const offset = (page - 1) * q.limit;

  let items: EligibilityLeadListItem[];
  if (q.type === 'signup') {
    const rows = await db
      .select({
        lead: leads,
        source: sourceKey,
        state: signupState(now),
        lastActivityAt: sql<
          string | Date | null
        >`coalesce(s.last_customer_activity_at, s.created_at, ${users.createdAt})`,
        claimId: sql<string | null>`s.id`,
        claimType: sql<string | null>`s.claim_type`,
        orderFlow: sql<string | null>`s.order_flow`,
        completedSteps: sql<string | null>`s.completed_steps::text`,
        claimRef: sql<string | null>`s.law_firm_ref`,
        claimName: sql<
          string | null
        >`nullif(concat_ws(' ', s.first_name, s.last_name), '')`,
        accountEmail: sql<
          string | null
        >`nullif(${users.email}, ${leads.email})`,
      })
      .from(leads)
      .leftJoin(users, signupAccount)
      .leftJoin(signupClaim, sql`true`)
      .where(where)
      .orderBy(...order)
      .limit(q.limit)
      .offset(offset);
    const reminders = await reminderStatuses(
      rows.flatMap((r: (typeof rows)[number]) => (r.claimId ? [r.claimId] : []))
    );
    items = rows.map((r: (typeof rows)[number]) => ({
      ...toAdminEligibilityLead(r.lead),
      source: { key: r.source, label: sourceLabel(r.source) },
      signup: {
        state: r.state,
        lastActivityAt: isoOf(r.lastActivityAt),
        lastStep: lastCompletedStep(
          r.claimType,
          r.completedSteps ? JSON.parse(r.completedSteps) : null,
          r.orderFlow
        ),
        claimId: r.claimId,
        claimRef: r.claimRef,
        claimName: r.claimName,
        accountEmail: r.accountEmail,
        reminders: reminders.get(r.claimId ?? '') ?? null,
      },
      followUp: null,
    }));
  } else {
    const rows = await db
      .select({ lead: leads, source: sourceKey })
      .from(leads)
      .where(where)
      .orderBy(...order)
      .limit(q.limit)
      .offset(offset);
    const followUps =
      q.type === 'review'
        ? await reviewFollowUps(rows.map((r: (typeof rows)[number]) => r.lead))
        : null;
    items = rows.map((r: (typeof rows)[number]) => ({
      ...toAdminEligibilityLead(r.lead),
      source: { key: r.source, label: sourceLabel(r.source) },
      signup: null,
      followUp: followUps?.get(r.lead.id) ?? null,
    }));
  }

  return { leads: items, total, page, limit: q.limit, tabCounts, statusCounts };
}

/** The sources that occur in one tab, most frequent first. */
export async function listEligibilityLeadSources(
  kind: GprEligLeadKind
): Promise<{ key: string; label: string; count: number }[]> {
  const rows = await db
    .select({ key: sourceKey, n: sql<number>`count(*)::int` })
    .from(leads)
    .where(eq(leads.type, GPR_ELIG_LEAD_TYPES[kind]))
    .groupBy(sql`1`)
    .orderBy(sql`2 desc`, sql`1`);
  return rows.map((r: (typeof rows)[number]) => ({
    key: r.key,
    label: sourceLabel(r.key),
    count: Number(r.n),
  }));
}
