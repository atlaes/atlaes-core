import crypto from 'crypto';
import { and, desc, eq, ilike, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import {
  auditLogs,
  partnerIntroductions,
  users,
} from '../drizzle/schema/shared';
import type { IntroductionFacts } from '../drizzle/schema/partners';
import { parseCsv } from './statement-import/csv';
import {
  knownPartnerId,
  normaliseHost,
  resolveAttribution,
  type AttributionTouch,
} from './partner-attribution';
import type { StoredAttribution } from './partners';
import {
  previewForPerson,
  weighForPerson,
  type ClaimEffect,
  type IntroductionResult,
} from './refund-introductions';

/**
 * Partner introductions known apart from a visit to the site (Johannes,
 * 16 Dec 2026, "GPR partner attribution" § 3 and § 5.3):
 *
 * - Staff record an introduction by e-mail address: an All About Berlin
 *   e-mail (gets a shared reference AAB-E-001 …), an Afarly case ID, any
 *   other documented introduction. If an account with that address exists
 *   it is weighed now (./refund-introductions.ts); otherwise when the
 *   account is created (services/partners.ts partnerFromLeads: the earliest
 *   of leads and introductions wins).
 * - The Wix-era sheets (Leads, V0900, Wegzug; gpr-lead-endpoint-v7.3.gs)
 *   are imported from their CSV export. Each row is credited by the same
 *   rules as a site visit; rows with no partner evidence are not stored.
 *   A row's identity (sheet, e-mail, timestamps) is its legacy_id, so a
 *   re-import adds nothing. An import sends no e-mails and creates no
 *   payments. A credit taken from a legacy row carries a review note: the
 *   e-mail match must be confirmed before anything is settled.
 */

export const INTRODUCTION_RECORDED_ACTION = 'partner_introduction_recorded';
export const LEGACY_IMPORTED_ACTION = 'partner_legacy_imported';

export const STAFF_CHANNELS = ['email', 'partner_case', 'manual'] as const;
export const LEGACY_SHEETS = ['leads', 'v0900', 'wegzug'] as const;
export type LegacySheet = (typeof LEGACY_SHEETS)[number];

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.string().email().max(255));

export const staffIntroductionSchema = z.object({
  email: emailSchema,
  partner: z.string().transform((v, ctx) => {
    const id = knownPartnerId(v);
    if (!id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Unknown partner' });
      return z.NEVER;
    }
    return id;
  }),
  placement: z.string().trim().max(100).nullish(),
  channel: z.enum(STAFF_CHANNELS).default('email'),
  introducedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reference: z.string().trim().max(100).nullish(),
  evidence: z.string().trim().max(500).nullish(),
});
export type StaffIntroduction = z.infer<typeof staffIntroductionSchema>;

export type ApplyOutcome =
  | 'applied'
  | 'no_account'
  | 'already_credited'
  /** Earlier than the partner the account had, and documented. */
  | 'replaced'
  /** The client had ordered before this introduction. */
  | 'after_order'
  | 'conflict';

function introductionCredit(
  partner: string,
  placement: string | null,
  introduction: NonNullable<StoredAttribution['introduction']>,
  touches: AttributionTouch[] = [],
  review: string[] = []
): StoredAttribution {
  const base = touches.length
    ? resolveAttribution(touches)
    : resolveAttribution([]);
  return {
    touches,
    resolution: {
      ...base,
      partner,
      placement,
      matchedBy:
        touches.length && base.matchedBy ? base.matchedBy : 'introduction',
      review: [...base.review, ...review],
    },
    introduction,
  };
}

/**
 * Give an existing account and its refund the credit, or say why not
 * (rules: services/refund-introductions.ts). `introductionId` null: only
 * says what would happen.
 */
async function applyToAccount(
  email: string,
  partner: string,
  placement: string | null,
  attribution: StoredAttribution,
  introductionId: string | null,
  actorId: string
): Promise<{
  outcome: ApplyOutcome;
  userId: string | null;
  current?: string;
  claims: ClaimEffect[];
}> {
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (!user) return { outcome: 'no_account', userId: null, claims: [] };
  const intro = attribution.introduction!;
  const candidate: IntroductionFacts = {
    partner,
    placement,
    introducedAt: intro.introducedAt,
    origin: intro.source === 'staff' ? 'introduction' : 'import',
    matchedBy: attribution.resolution.matchedBy,
    reference: intro.reference ?? null,
  };
  const { result, current, claims } = introductionId
    ? await weighForPerson(
        user.id,
        introductionId,
        candidate,
        attribution,
        actorId
      )
    : await previewForPerson(user.id, candidate);
  return {
    outcome: outcomeOf(result, current === partner),
    userId: user.id,
    ...(current && current !== partner ? { current } : {}),
    claims,
  };
}

function outcomeOf(result: IntroductionResult, same: boolean): ApplyOutcome {
  if (same || result === 'same' || result === 'earlier_date')
    return 'already_credited';
  // An imported row that knows only the website never replaces a partner.
  return result === 'later' || result === 'website_only' ? 'conflict' : result;
}

/** Next All About Berlin e-mail reference: AAB-E-001, AAB-E-002 … */
async function nextAabReference(): Promise<string> {
  const rows = await db
    .select({ reference: partnerIntroductions.reference })
    .from(partnerIntroductions)
    .where(
      and(
        eq(partnerIntroductions.partner, 'allaboutberlin'),
        ilike(partnerIntroductions.reference, 'AAB-E-%')
      )
    );
  const max = rows.reduce((m, r) => {
    const n = Number(/^AAB-E-(\d+)$/i.exec(r.reference ?? '')?.[1]);
    return Number.isFinite(n) && n > m ? n : m;
  }, 0);
  return `AAB-E-${String(max + 1).padStart(3, '0')}`;
}

export interface RecordedIntroduction {
  id: string;
  reference: string | null;
  outcome: ApplyOutcome;
  /** The partner the account already has, on a conflict. */
  currentPartner?: string;
}

/** Staff record an introduction; audited. */
export async function recordIntroduction(
  input: StaffIntroduction,
  actorId: string
): Promise<RecordedIntroduction> {
  const reference =
    input.reference ||
    (input.partner === 'allaboutberlin' && input.channel === 'email'
      ? await nextAabReference()
      : null);
  const introducedAt = new Date(`${input.introducedOn}T12:00:00Z`);
  const placement = input.placement || null;
  const [row] = await db
    .insert(partnerIntroductions)
    .values({
      email: input.email,
      partner: input.partner,
      placement,
      channel: input.channel,
      source: 'staff',
      introducedAt,
      reference,
      evidence: input.evidence || null,
      createdBy: actorId,
    })
    .returning({ id: partnerIntroductions.id });

  const attribution = introductionCredit(input.partner, placement, {
    id: row.id,
    source: 'staff',
    channel: input.channel,
    reference,
    introducedAt: introducedAt.toISOString(),
  });
  await db
    .update(partnerIntroductions)
    .set({ attribution })
    .where(eq(partnerIntroductions.id, row.id));
  const applied = await applyToAccount(
    input.email,
    input.partner,
    placement,
    attribution,
    row.id,
    actorId
  );
  if (applied.userId) {
    await db
      .update(partnerIntroductions)
      .set({ userId: applied.userId, appliedAt: new Date() })
      .where(eq(partnerIntroductions.id, row.id));
  }
  await db.insert(auditLogs).values({
    userId: actorId,
    action: INTRODUCTION_RECORDED_ACTION,
    resource: 'partner_introduction',
    resourceId: row.id,
    details: {
      partner: input.partner,
      placement,
      channel: input.channel,
      reference,
      introducedOn: input.introducedOn,
      evidence: input.evidence || null,
      outcome: applied.outcome,
      accountId: applied.userId,
    },
  });
  return {
    id: row.id,
    reference,
    outcome: applied.outcome,
    ...(applied.current ? { currentPartner: applied.current } : {}),
  };
}

export interface IntroductionRow {
  id: string;
  email: string;
  partner: string | null;
  placement: string | null;
  channel: string;
  source: string;
  introducedAt: string;
  reference: string | null;
  evidence: string | null;
  review: string[];
  accountId: string | null;
  accountPartner: string | null;
}

/** Latest introductions, optionally for one address or partner. */
export async function listIntroductions(filter: {
  email?: string;
  partner?: string;
  limit?: number;
}): Promise<IntroductionRow[]> {
  const where = [];
  if (filter.email) {
    where.push(
      eq(partnerIntroductions.email, filter.email.trim().toLowerCase())
    );
  }
  const partner = knownPartnerId(filter.partner);
  if (partner) where.push(eq(partnerIntroductions.partner, partner));
  const rows = await db
    .select({
      id: partnerIntroductions.id,
      email: partnerIntroductions.email,
      partner: partnerIntroductions.partner,
      placement: partnerIntroductions.placement,
      channel: partnerIntroductions.channel,
      source: partnerIntroductions.source,
      introducedAt: partnerIntroductions.introducedAt,
      reference: partnerIntroductions.reference,
      evidence: partnerIntroductions.evidence,
      attribution: partnerIntroductions.attribution,
      accountId: users.id,
      accountPartner: users.partner,
    })
    .from(partnerIntroductions)
    .leftJoin(users, sql`lower(${users.email}) = ${partnerIntroductions.email}`)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(partnerIntroductions.introducedAt))
    .limit(Math.min(Math.max(filter.limit ?? 100, 1), 500));
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    partner: r.partner,
    placement: r.placement,
    channel: r.channel,
    source: r.source,
    introducedAt: new Date(r.introducedAt).toISOString(),
    reference: r.reference,
    evidence: r.evidence,
    review:
      (r.attribution as StoredAttribution | null)?.resolution?.review ?? [],
    accountId: r.accountId,
    accountPartner: r.accountPartner,
  }));
}

// ------------------------------------------------------------ legacy import

/** Column headers of the sheets (gpr-lead-endpoint-v7.3.gs). */
const COLUMN = {
  received: 'received',
  email: 'email',
  widget: 'widget',
  referrer: 'page referrer',
  landing: 'landing page',
  submitted: 'submitted at (client)',
  utmSource: 'utm_source',
  utmMedium: 'utm_medium',
  utmCampaign: 'utm_campaign',
  utmTerm: 'utm_term',
  utmContent: 'utm_content',
} as const;

export interface LegacyRow {
  /** Row number in the sheet (1 = header). */
  row: number;
  legacyId: string;
  email: string;
  introducedAt: string;
  partner: string | null;
  placement: string | null;
  review: string[];
  touch: AttributionTouch;
}

export interface LegacyParse {
  rows: LegacyRow[];
  /** Row number (1 = header) → reason it was left out. */
  skipped: Array<{ row: number; reason: string }>;
  total: number;
}

/** "COMBINED @ refundsib" → "refundsib". */
function widgetPlacement(widget: string): string | null {
  const at = widget.lastIndexOf(' @ ');
  const p = (at >= 0 ? widget.slice(at + 3) : '').trim().toLowerCase();
  return p ? p.slice(0, 100) : null;
}

function pathOf(url: string): string | null {
  const v = url.trim();
  if (!v) return null;
  try {
    return new URL(v, 'https://www.germanypensionrefund.com').pathname.slice(
      0,
      500
    );
  } catch {
    return null;
  }
}

function queryOf(url: string): URLSearchParams {
  try {
    return new URL(url.trim(), 'https://www.germanypensionrefund.com')
      .searchParams;
  } catch {
    return new URLSearchParams();
  }
}

/**
 * Sheet timestamps: the widget's own ISO time when present, else the
 * "Received" cell as exported (ISO, 05.12.2026 14:03[:11], or with
 * slashes in the given day/month order). Sheet times count as Berlin time.
 */
export function legacyTimestamp(
  submitted: string,
  received: string,
  slashOrder: 'dmy' | 'mdy' | null
): Date | null {
  const iso = submitted.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(iso)) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const v = received.trim();
  let y: number, mo: number, da: number;
  let m =
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(
      v
    );
  let time: string[] = [];
  if (m) {
    [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
    time = [m[4], m[5], m[6]];
  } else if (
    (m =
      /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(
        v
      ))
  ) {
    [da, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    time = [m[4], m[5], m[6]];
  } else if (
    (m =
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(
        v
      ))
  ) {
    if (!slashOrder) return null;
    [da, mo] =
      slashOrder === 'dmy'
        ? [Number(m[1]), Number(m[2])]
        : [Number(m[2]), Number(m[1])];
    y = Number(m[3]);
    time = [m[4], m[5], m[6]];
  } else {
    return null;
  }
  if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
  const [h, mi, s] = time.map((t) => Number(t ?? 0));
  // Berlin wall time → UTC (CET +1, CEST +2 from the last Sunday of March
  // to the last Sunday of October).
  const lastSunday = (month: number) => {
    const d = new Date(Date.UTC(y, month + 1, 0));
    return d.getUTCDate() - d.getUTCDay();
  };
  const summer =
    (mo > 3 && mo < 10) ||
    (mo === 3 && da >= lastSunday(2)) ||
    (mo === 10 && da < lastSunday(9));
  const d = new Date(Date.UTC(y, mo - 1, da, h - (summer ? 2 : 1), mi, s || 0));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Slash dates in the file: which order they must be (null = undecidable). */
function slashOrderOf(values: string[]): 'dmy' | 'mdy' | null {
  for (const v of values) {
    const m = /^(\d{1,2})\/(\d{1,2})\/\d{4}/.exec(v.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) return 'dmy';
    if (Number(m[2]) > 12) return 'mdy';
  }
  return null;
}

/** Pure: the credited rows of one sheet's CSV export. */
export function parseLegacySheet(
  csv: string,
  sheet: LegacySheet,
  dateOrder?: 'dmy' | 'mdy'
): LegacyParse {
  const table = parseCsv(csv).filter((r) => r.some((c) => c.trim()));
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const idx = Object.fromEntries(
    Object.entries(COLUMN).map(([k, name]) => [k, col(name)])
  ) as Record<keyof typeof COLUMN, number>;
  if (idx.email < 0 || idx.received < 0) {
    throw new Error(
      'Not a sheet export: the header needs "Received" and "Email" columns.'
    );
  }
  const body = table.slice(1);
  const order =
    dateOrder ?? slashOrderOf(body.map((r) => r[idx.received] ?? ''));
  const cell = (r: string[], k: keyof typeof COLUMN) =>
    idx[k] >= 0 ? (r[idx[k]] ?? '').trim() : '';

  const rows: LegacyRow[] = [];
  const skipped: LegacyParse['skipped'] = [];
  const seen = new Set<string>();
  body.forEach((r, i) => {
    const rowNo = i + 2;
    const email = emailSchema.safeParse(cell(r, 'email'));
    if (!email.success) {
      skipped.push({ row: rowNo, reason: 'no valid e-mail' });
      return;
    }
    const at = legacyTimestamp(
      cell(r, 'submitted'),
      cell(r, 'received'),
      order
    );
    if (!at) {
      skipped.push({
        row: rowNo,
        reason: order
          ? 'unreadable date'
          : 'date order unclear (day/month): choose it and import again',
      });
      return;
    }
    const landing = cell(r, 'landing');
    const q = queryOf(landing);
    const pick = (k: keyof typeof COLUMN, param: string) =>
      cell(r, k) || q.get(param) || null;
    const touch: AttributionTouch = {
      at: at.toISOString(),
      landingPage: pathOf(landing),
      referrer:
        normaliseHost(
          (() => {
            try {
              return new URL(cell(r, 'referrer')).hostname;
            } catch {
              return '';
            }
          })()
        ) || null,
      placement: widgetPlacement(cell(r, 'widget')),
      utmSource: pick('utmSource', 'utm_source'),
      utmMedium: pick('utmMedium', 'utm_medium'),
      utmCampaign: pick('utmCampaign', 'utm_campaign'),
      utmTerm: pick('utmTerm', 'utm_term'),
      utmContent: pick('utmContent', 'utm_content'),
    };
    const clean = Object.fromEntries(
      Object.entries(touch).filter(([, v]) => v !== null && v !== '')
    ) as AttributionTouch;
    const resolution = resolveAttribution([clean]);
    if (resolution.excluded) {
      skipped.push({ row: rowNo, reason: `${resolution.excluded} traffic` });
      return;
    }
    if (!resolution.partner && !resolution.review.length) {
      skipped.push({ row: rowNo, reason: 'no partner evidence' });
      return;
    }
    const legacyId = `${sheet}:${crypto
      .createHash('sha256')
      .update(
        [sheet, email.data, cell(r, 'received'), cell(r, 'submitted')].join('|')
      )
      .digest('hex')
      .slice(0, 32)}`;
    if (seen.has(legacyId)) {
      skipped.push({ row: rowNo, reason: 'repeated row' });
      return;
    }
    seen.add(legacyId);
    rows.push({
      row: rowNo,
      legacyId,
      email: email.data,
      introducedAt: at.toISOString(),
      partner: resolution.partner,
      placement: resolution.placement,
      review: resolution.review,
      touch: clean,
    });
  });
  return { rows, skipped, total: body.length };
}

export interface LegacyImportResult {
  sheet: LegacySheet;
  dryRun: boolean;
  total: number;
  credited: number;
  /** Rows already imported earlier (same legacy id). */
  alreadyImported: number;
  imported: number;
  byPartner: Record<string, number>;
  accounts: Record<ApplyOutcome, number>;
  /**
   * Claims whose partner changes, or that a manager has to decide on. In a
   * dry run: what the import would do.
   */
  claims: LegacyClaimEffect[];
  skipped: LegacyParse['skipped'];
  /** The kept rows, first PREVIEW_ROWS of them, for a check before import. */
  rows: LegacyPreviewRow[];
}

export interface LegacyClaimEffect extends ClaimEffect {
  row: number;
  email: string;
}

export interface LegacyPreviewRow {
  row: number;
  email: string;
  introducedAt: string;
  partner: string | null;
  placement: string | null;
  review: string[];
  alreadyImported: boolean;
}

export const PREVIEW_ROWS = 200;

const SHEET_LABEL: Record<LegacySheet, string> = {
  leads: 'Leads',
  v0900: 'V0900',
  wegzug: 'Wegzug',
};

/** Import one sheet's CSV export (dry run first). Sends nothing. */
export async function importLegacySheet(
  csv: string,
  sheet: LegacySheet,
  opts: { dryRun: boolean; actorId: string; dateOrder?: 'dmy' | 'mdy' }
): Promise<LegacyImportResult> {
  const parsed = parseLegacySheet(csv, sheet, opts.dateOrder);
  const byPartner: Record<string, number> = {};
  parsed.rows.forEach((r) => {
    const k = r.partner ?? 'review only';
    byPartner[k] = (byPartner[k] ?? 0) + 1;
  });
  const existing = new Set<string>();
  const ids = parsed.rows.map((r) => r.legacyId);
  for (let i = 0; i < ids.length; i += 500) {
    const found = await db
      .select({ legacyId: partnerIntroductions.legacyId })
      .from(partnerIntroductions)
      .where(
        and(
          eq(partnerIntroductions.source, 'legacy_import'),
          inArray(partnerIntroductions.legacyId, ids.slice(i, i + 500))
        )
      );
    found.forEach((f) => f.legacyId && existing.add(f.legacyId));
  }
  const fresh = parsed.rows.filter((r) => !existing.has(r.legacyId));
  const accounts: Record<ApplyOutcome, number> = {
    applied: 0,
    no_account: 0,
    already_credited: 0,
    replaced: 0,
    after_order: 0,
    conflict: 0,
  };
  const result: LegacyImportResult = {
    sheet,
    dryRun: opts.dryRun,
    total: parsed.total,
    credited: parsed.rows.length,
    alreadyImported: parsed.rows.length - fresh.length,
    imported: 0,
    byPartner,
    accounts,
    claims: [],
    skipped: parsed.skipped,
    rows: parsed.rows.slice(0, PREVIEW_ROWS).map((r) => ({
      row: r.row,
      email: r.email,
      introducedAt: r.introducedAt,
      partner: r.partner,
      placement: r.placement,
      review: r.review,
      alreadyImported: existing.has(r.legacyId),
    })),
  };
  if (!fresh.length) return result;

  // Earliest row per e-mail decides an account's credit.
  const firstByEmail = new Map<string, LegacyRow>();
  for (const r of fresh) {
    const prev = firstByEmail.get(r.email);
    if (r.partner && (!prev || r.introducedAt < prev.introducedAt)) {
      firstByEmail.set(r.email, r);
    }
  }
  const noteEffect = (
    r: LegacyRow,
    { outcome, claims }: Awaited<ReturnType<typeof applyToAccount>>
  ) => {
    accounts[outcome] += 1;
    for (const c of claims) {
      const changes =
        (c.result === 'applied' || c.result === 'replaced') && c.from !== c.to;
      if (changes || c.result === 'conflict')
        result.claims.push({ row: r.row, email: r.email, ...c });
    }
  };
  for (const r of fresh) {
    const note = `Wix-era ${SHEET_LABEL[sheet]} sheet lead (${r.introducedAt.slice(0, 10)}) matched by e-mail: confirm identity before settlement`;
    const attribution = introductionCredit(
      r.partner ?? '',
      r.placement,
      {
        source: 'legacy_import',
        channel: sheet === 'leads' ? 'legacy_lead' : 'legacy_guide',
        sheet: SHEET_LABEL[sheet],
        introducedAt: r.introducedAt,
      },
      [r.touch],
      [note]
    );
    if (!r.partner) attribution.resolution.partner = null;
    if (opts.dryRun) {
      if (r.partner && firstByEmail.get(r.email) === r)
        noteEffect(
          r,
          await applyToAccount(
            r.email,
            r.partner,
            r.placement,
            attribution,
            null,
            opts.actorId
          )
        );
      continue;
    }
    const inserted = await db
      .insert(partnerIntroductions)
      .values({
        email: r.email,
        partner: r.partner,
        placement: r.placement,
        channel: sheet === 'leads' ? 'legacy_lead' : 'legacy_guide',
        source: 'legacy_import',
        introducedAt: new Date(r.introducedAt),
        legacyId: r.legacyId,
        attribution,
        createdBy: opts.actorId,
      })
      .onConflictDoNothing()
      .returning({ id: partnerIntroductions.id });
    if (!inserted.length) {
      result.alreadyImported += 1;
      continue;
    }
    result.imported += 1;
    if (r.partner && firstByEmail.get(r.email) === r) {
      const done = await applyToAccount(
        r.email,
        r.partner,
        r.placement,
        attribution,
        inserted[0].id,
        opts.actorId
      );
      noteEffect(r, done);
      if (done.userId) {
        await db
          .update(partnerIntroductions)
          .set({ userId: done.userId, appliedAt: new Date() })
          .where(
            and(
              eq(partnerIntroductions.email, r.email),
              isNull(partnerIntroductions.userId)
            )
          );
      }
    }
  }
  if (opts.dryRun) return result;
  await db.insert(auditLogs).values({
    userId: opts.actorId,
    action: LEGACY_IMPORTED_ACTION,
    resource: 'partner_introduction',
    details: {
      sheet,
      total: result.total,
      credited: result.credited,
      imported: result.imported,
      alreadyImported: result.alreadyImported,
      byPartner,
      accounts,
      claims: result.claims.map(({ email: _email, ...c }) => c),
      skipped: result.skipped.length,
    },
  });
  return result;
}
