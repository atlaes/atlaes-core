/**
 * The partner register in the database (launch task 138): loading it into
 * memory for the matching rules, and what managers change. The rights are
 * checked in routes/partner-register-admin.ts.
 *
 * Every process keeps its own copy for a minute. `refreshPartnerRegister`
 * is awaited before a visit is matched (leads, new claims, sign-in, admin),
 * so a change counts everywhere within that minute. While the tables are
 * missing, or cannot be read, the last known register counts.
 */

import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { Context, Next } from 'hono';
import { z } from 'zod';
import { auditLogs } from '../drizzle/schema/shared';
import {
  COUNTED_EVENTS,
  partnerLinks,
  partnerTerms,
  partners,
  type PartnerLinkRow,
  type PartnerRow,
  type PartnerTermsRow,
} from '../drizzle/schema/partners';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { isMissingTable } from '../utils/missing-table';
import { todayBerlin } from './payout-flow/deadlines';
import {
  PARTNER_KINDS,
  buildRegister,
  linkValue,
  setPartnerRegister,
  type MatchType,
} from './partner-register';

const TTL_MS = 60_000;
let loadedAt = 0;
let loading: Promise<void> | null = null;

async function load(): Promise<void> {
  const rows: PartnerRow[] = await db
    .select()
    .from(partners)
    .orderBy(asc(partners.createdAt), asc(partners.label));
  const links: PartnerLinkRow[] = await db
    .select()
    .from(partnerLinks)
    .where(isNull(partnerLinks.removedAt))
    .orderBy(asc(partnerLinks.createdAt), asc(partnerLinks.value));
  if (!rows.length) return;
  setPartnerRegister(
    buildRegister(
      rows.map((p) => ({
        id: p.id,
        label: p.label,
        terms: p.kind,
        inactiveSince: p.inactiveSince?.toISOString() ?? null,
      })),
      links.map((l) => ({
        kind: l.kind,
        value: l.value,
        medium: l.medium || null,
        partner: l.partner,
        placement: l.placement,
        review: l.review,
      }))
    )
  );
}

/** Never throws: matching goes on with the register it has. */
export async function refreshPartnerRegister(force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < TTL_MS) return;
  if (loading && !force) return loading;
  const run = (async () => {
    try {
      await load();
    } catch (error) {
      if (!isMissingTable(error))
        logger.error('Partner register not loaded', toErrorMeta(error));
    }
    loadedAt = Date.now();
  })();
  loading = run;
  try {
    await run;
  } finally {
    if (loading === run) loading = null;
  }
}

/** Before routes whose input names a partner. */
export async function withPartnerRegister(
  _c: Context,
  next: Next
): Promise<void> {
  await refreshPartnerRegister();
  await next();
}

// ----------------------------------------------------------------- input

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date as YYYY-MM-DD')
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  }, 'This day does not exist');

export const newPartnerSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(
      /^[a-z][a-z0-9]{1,39}$/,
      'Short name: 2 to 40 small letters and digits, beginning with a letter'
    ),
  label: z.string().trim().min(2, 'Enter the name').max(100),
  kind: z.enum(PARTNER_KINDS),
  note: text(2000),
});

export const partnerChangeSchema = z
  .object({
    label: z.string().trim().min(2, 'Enter the name').max(100).optional(),
    kind: z.enum(PARTNER_KINDS).optional(),
    note: text(2000).optional(),
    active: z.boolean().optional(),
  })
  .strict();

const LINK_KINDS = [
  'entry_path',
  'placement',
  'utm_source_medium',
  'utm_source',
  'landing_page',
  'referrer_domain',
] as const satisfies readonly MatchType[];

export const linkSchema = z
  .object({
    kind: z.enum(LINK_KINDS),
    value: z.string().trim().min(1, 'Enter the value').max(255),
    medium: text(255),
    placement: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, 'Enter the placement')
      .max(100),
    review: text(300),
  })
  .superRefine((v, ctx) => {
    if ((v.kind === 'utm_source_medium') !== !!v.medium)
      ctx.addIssue({
        code: 'custom',
        path: ['medium'],
        message: v.medium
          ? 'Only a source with a medium has one'
          : 'Enter the medium',
      });
    const value = linkValue(v.kind, v.value);
    if (!value || value === '/')
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'This value cannot be looked up',
      });
  });

const money = (max: number) =>
  z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v, ctx) => {
      if (v === null || v === undefined || v === '') return null;
      const s = String(v).trim().replace(',', '.');
      if (!/^\d{1,8}(\.\d{1,2})?$/.test(s) || !Number(s) || Number(s) > max) {
        ctx.addIssue({
          code: 'custom',
          message: `Enter a number above 0, up to ${max}, with two decimals at most`,
        });
        return z.NEVER;
      }
      return s;
    });

export const termsSchema = z
  .object({
    placement: text(100).transform((v) => v?.toLowerCase() ?? null),
    ratePercent: money(100),
    rateEur: money(100_000),
    countedEvent: z.enum(COUNTED_EVENTS).nullish(),
    startsOn: isoDay.nullish(),
    note: text(2000),
    /** Needed when the terms start in the past. */
    reason: text(500),
  })
  .refine(
    (v) =>
      !v.startsOn ||
      v.startsOn >= todayBerlin() ||
      (v.reason?.length ?? 0) >= 3,
    {
      message:
        'These terms start in the past and change earlier reports: give a reason',
      path: ['reason'],
    }
  )
  .refine((v) => !(v.ratePercent && v.rateEur), {
    message: 'Enter a percentage or an amount, not both',
    path: ['rateEur'],
  })
  .refine(
    (v) => v.ratePercent || v.rateEur || v.countedEvent || v.startsOn || v.note,
    { message: 'Nothing is filled in' }
  )
  .refine((v) => !v.ratePercent || v.countedEvent !== 'qualified_lead', {
    message: 'An enquiry has no fee: enter an amount in euros',
    path: ['ratePercent'],
  });

// ---------------------------------------------------------------- output

export interface PartnerView {
  id: string;
  label: string;
  kind: PartnerRow['kind'];
  inactiveSince: string | null;
  note: string | null;
  links: PartnerLinkRow[];
  terms: PartnerTermsRow[];
}

export async function partnerRegisterView(): Promise<PartnerView[]> {
  const [rows, links, terms] = await Promise.all([
    db.select().from(partners).orderBy(asc(partners.label)),
    db
      .select()
      .from(partnerLinks)
      .where(isNull(partnerLinks.removedAt))
      .orderBy(asc(partnerLinks.kind), asc(partnerLinks.value)),
    allTerms(),
  ]);
  return (rows as PartnerRow[]).map((p) => ({
    id: p.id,
    label: p.label,
    kind: p.kind,
    inactiveSince: p.inactiveSince?.toISOString() ?? null,
    note: p.note,
    links: (links as PartnerLinkRow[]).filter((l) => l.partner === p.id),
    terms: terms.filter((t) => t.partner === p.id),
  }));
}

/** Every version, newest first, withdrawn ones too. */
export const allTerms = (): Promise<PartnerTermsRow[]> =>
  db
    .select()
    .from(partnerTerms)
    .orderBy(desc(partnerTerms.startsOn), desc(partnerTerms.createdAt));

// --------------------------------------------------------------- changes

export type ChangeResult = 'ok' | 'not_found' | 'exists';

const audit = (
  tx: any,
  actorId: string,
  action: string,
  details: Record<string, unknown>
) =>
  tx.insert(auditLogs).values({
    userId: actorId,
    action,
    resource: 'partner',
    details,
  });

export async function createPartner(
  input: z.output<typeof newPartnerSchema>,
  actorId: string
): Promise<ChangeResult> {
  const created = await db.transaction(async (tx: any) => {
    const rows = await tx
      .insert(partners)
      .values({ ...input, createdBy: actorId, updatedBy: actorId })
      .onConflictDoNothing()
      .returning({ id: partners.id });
    if (rows.length) await audit(tx, actorId, 'partner_created', input);
    return rows.length > 0;
  });
  await refreshPartnerRegister(true);
  return created ? 'ok' : 'exists';
}

export async function changePartner(
  id: string,
  input: z.output<typeof partnerChangeSchema>,
  actorId: string
): Promise<ChangeResult> {
  const found = await db.transaction(async (tx: any) => {
    const [row]: PartnerRow[] = await tx
      .select()
      .from(partners)
      .where(eq(partners.id, id))
      .for('update');
    if (!row) return false;
    const next = {
      label: input.label ?? row.label,
      kind: input.kind ?? row.kind,
      note: input.note === undefined ? row.note : input.note,
      // A second "inactive" does not move the first day.
      inactiveSince:
        input.active === undefined
          ? row.inactiveSince
          : input.active
            ? null
            : (row.inactiveSince ?? new Date()),
    };
    await tx
      .update(partners)
      .set({ ...next, updatedBy: actorId, updatedAt: new Date() })
      .where(eq(partners.id, id));
    await audit(tx, actorId, 'partner_changed', {
      partner: id,
      from: {
        label: row.label,
        kind: row.kind,
        note: row.note,
        inactiveSince: row.inactiveSince,
      },
      to: next,
    });
    return true;
  });
  await refreshPartnerRegister(true);
  return found ? 'ok' : 'not_found';
}

/** 'exists': in use, by this partner or by another one. */
export async function addPartnerLink(
  partner: string,
  input: z.output<typeof linkSchema>,
  actorId: string
): Promise<ChangeResult> {
  const row = {
    kind: input.kind,
    value: linkValue(input.kind, input.value),
    medium: input.medium ? linkValue('utm_source', input.medium) : '',
    partner,
    placement: input.placement,
    review: input.review,
    updatedBy: actorId,
  };
  const result = await db.transaction(
    async (tx: any): Promise<ChangeResult> => {
      const [known] = await tx
        .select({ id: partners.id })
        .from(partners)
        .where(eq(partners.id, partner));
      if (!known) return 'not_found';
      const inserted = await tx
        .insert(partnerLinks)
        .values(row)
        .onConflictDoNothing()
        .returning({ id: partnerLinks.id });
      if (!inserted.length) {
        const [old]: PartnerLinkRow[] = await tx
          .select()
          .from(partnerLinks)
          .where(
            and(
              eq(partnerLinks.kind, row.kind),
              eq(partnerLinks.value, row.value),
              eq(partnerLinks.medium, row.medium)
            )
          )
          .for('update');
        if (!old?.removedAt) return 'exists';
        await tx
          .update(partnerLinks)
          .set({ ...row, removedAt: null, updatedAt: new Date() })
          .where(eq(partnerLinks.id, old.id));
      }
      await audit(tx, actorId, 'partner_link_added', row);
      return 'ok';
    }
  );
  await refreshPartnerRegister(true);
  return result;
}

export async function removePartnerLink(
  partner: string,
  linkId: string,
  actorId: string
): Promise<ChangeResult> {
  const removed = await db.transaction(async (tx: any) => {
    const [row]: PartnerLinkRow[] = await tx
      .update(partnerLinks)
      .set({
        removedAt: new Date(),
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(
        and(
          eq(partnerLinks.id, linkId),
          eq(partnerLinks.partner, partner),
          isNull(partnerLinks.removedAt)
        )
      )
      .returning();
    if (row)
      await audit(tx, actorId, 'partner_link_removed', {
        partner,
        kind: row.kind,
        value: row.value,
        medium: row.medium,
        placement: row.placement,
      });
    return !!row;
  });
  await refreshPartnerRegister(true);
  return removed ? 'ok' : 'not_found';
}

export async function addPartnerTerms(
  partner: string,
  { reason, ...input }: z.output<typeof termsSchema>,
  actorId: string
): Promise<ChangeResult> {
  const backdatedReason =
    input.startsOn && input.startsOn < todayBerlin() ? reason : null;
  return db.transaction(async (tx: any): Promise<ChangeResult> => {
    const [known] = await tx
      .select({ id: partners.id })
      .from(partners)
      .where(eq(partners.id, partner));
    if (!known) return 'not_found';
    await tx
      .insert(partnerTerms)
      .values({ ...input, backdatedReason, partner, createdBy: actorId });
    await audit(tx, actorId, 'partner_terms_added', {
      partner,
      ...input,
      backdatedReason,
    });
    return 'ok';
  });
}

export async function withdrawPartnerTerms(
  partner: string,
  termsId: string,
  reason: string,
  actorId: string
): Promise<ChangeResult> {
  return db.transaction(async (tx: any): Promise<ChangeResult> => {
    const rows = await tx
      .update(partnerTerms)
      .set({
        withdrawnAt: new Date(),
        withdrawnBy: actorId,
        withdrawnReason: reason,
      })
      .where(
        and(
          eq(partnerTerms.id, termsId),
          eq(partnerTerms.partner, partner),
          isNull(partnerTerms.withdrawnAt)
        )
      )
      .returning({ id: partnerTerms.id });
    if (!rows.length) return 'not_found';
    await audit(tx, actorId, 'partner_terms_withdrawn', {
      partner,
      termsId,
      reason,
    });
    return 'ok';
  });
}
