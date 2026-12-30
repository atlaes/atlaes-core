/**
 * The DRV letter queue as staff see it (handover v1.2 ch. 05): "Needs
 * matching", "To review" and "Handled", searched, counted and paged on the
 * server. `pending` is the first two together, the number in the sidebar.
 */

import { and, asc, desc, eq, ne, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  LawFirmLettersService,
  type AdminLetterView,
} from '../law-firm-letters';

export const LETTER_TABS = [
  'pending',
  'needs_matching',
  'to_review',
  'handled',
] as const;
export type LetterTab = (typeof LETTER_TABS)[number];

const PAGE_SIZE = 25;
const PAGE_SIZE_MAX = 100;

const needsMatching = eq(lawFirmLetters.status, 'needs_review');
/** With a case and work to do, or handled outside and not acknowledged. */
const toReview = and(
  ne(lawFirmLetters.status, 'needs_review'),
  eq(lawFirmLetters.nextStepStatus, 'pending')
)!;

/** Every letter is in exactly one of the three tabs. */
export const tabWhere: Record<LetterTab, SQL> = {
  needs_matching: needsMatching,
  to_review: toReview,
  pending: or(needsMatching, toReview)!,
  handled: and(
    ne(lawFirmLetters.status, 'needs_review'),
    sql`${lawFirmLetters.nextStepStatus} is distinct from 'pending'`
  )!,
};

/** File name, what was read, sender, and the case it is or was handed in for. */
function searchWhere(q: string | undefined): SQL | undefined {
  const term = q?.trim();
  if (!term) return undefined;
  const escaped = term.replace(/[%_\\]/g, (m) => `\\${m}`);
  const like = `%${escaped}%`;
  const number = `%${escaped.replace(/\s+/g, '').toUpperCase()}%`;
  const l = lawFirmLetters;
  return sql`(
    ${l.fileName} ilike ${like}
    or ${l.emailFrom} ilike ${like}
    or ${l.extracted}->>'name' ilike ${like}
    or upper(replace(coalesce(${l.extracted}->>'vsnr', ''), ' ', '')) like ${number}
    or ${l.extracted}->>'az' ilike ${like}
    or exists (
      select 1 from claims.outside_handoffs h
      where h.letter_id = ${l.id} and h.external_reference ilike ${like}
    )
    or exists (
      select 1 from claims.claims c
      where c.id in (${l.claimId}, ${l.knownClaimId})
        and (
          (coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) ilike ${like}
          or c.law_firm_ref ilike ${like}
          or upper(replace(coalesce(c.vsnr, ''), ' ', '')) like ${number}
          or upper(replace(coalesce(c.sv_nummer, ''), ' ', '')) like ${number}
        )
    )
  )`;
}

export type LetterCounts = Record<LetterTab, number>;

export async function letterCounts(): Promise<LetterCounts> {
  const [row] = await db
    .select({
      needs_matching: sql<string>`count(*) filter (where ${tabWhere.needs_matching})`,
      to_review: sql<string>`count(*) filter (where ${tabWhere.to_review})`,
      handled: sql<string>`count(*) filter (where ${tabWhere.handled})`,
    })
    .from(lawFirmLetters);
  const needs_matching = Number(row?.needs_matching ?? 0);
  const to_review = Number(row?.to_review ?? 0);
  return {
    needs_matching,
    to_review,
    pending: needs_matching + to_review,
    handled: Number(row?.handled ?? 0),
  };
}

export interface LetterPage {
  letters: AdminLetterView[];
  tab: LetterTab;
  /** Letters that fit tab and search, on all pages. */
  total: number;
  page: number;
  pageSize: number;
  /** Per tab, whatever is searched for. */
  counts: LetterCounts;
}

export async function listQueue(input: {
  tab: LetterTab;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<LetterPage> {
  const pageSize = Math.min(input.pageSize || PAGE_SIZE, PAGE_SIZE_MAX);
  const where = and(tabWhere[input.tab], searchWhere(input.q));
  const [count] = await db
    .select({ n: sql<string>`count(*)` })
    .from(lawFirmLetters)
    .where(where);
  const total = Number(count?.n ?? 0);
  // The last letter of a page was handled: show the page before it.
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(input.page || 1, 1), pages);
  const rows: { id: string }[] = await db
    .select({ id: lawFirmLetters.id })
    .from(lawFirmLetters)
    .where(where)
    .orderBy(
      ...(input.tab === 'handled'
        ? [desc(lawFirmLetters.updatedAt)]
        : [asc(lawFirmLetters.createdAt)]),
      asc(lawFirmLetters.id)
    )
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const views = new Map(
    (rows.length
      ? await LawFirmLettersService.listAdmin(
          'attention',
          rows.map((r) => r.id)
        )
      : []
    ).map((v) => [v.id, v])
  );
  return {
    letters: rows.flatMap((r) => views.get(r.id) ?? []),
    tab: input.tab,
    total,
    page,
    pageSize,
    counts: await letterCounts(),
  };
}
