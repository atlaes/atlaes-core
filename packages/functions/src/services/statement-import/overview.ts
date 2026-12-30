/**
 * What staff see under "Funds received" (handover v1.2 ch. 07): the bank
 * statements with their period and whether every row is accounted for, all
 * incoming credits, and what needs attention. Read only, except for the
 * period staff confirm. Sums are added up in cents.
 */

import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable, isBavCashout } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  STATEMENT_LINE_STATUSES,
  statementImports,
  statementLines,
  type StatementImportRow,
  type StatementImportState,
  type StatementLineStatus,
} from '../../drizzle/schema/payout-queue';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { alias } from 'drizzle-orm/pg-core';
import { overrideNote } from './bookings';
import type { OverrideDetails, OverrideNote } from './gate';
import { bookingDateOf } from './columns';
import {
  rowPeriod,
  statementCoverage,
  statementOverdue,
  untilUpload,
  type Coverage,
  type Period,
} from './coverage';

type Counts = Record<StatementLineStatus, number>;

export interface StatementCheck {
  /** Null: imported before the rows of a file were counted. */
  complete: boolean | null;
  /** Why it is not complete. */
  reasons: string[];
}

/**
 * Every row of the file is a line, readable or dismissed, and the amounts add
 * up (without their sign). The file is counted apart from the parser, see
 * ./file-check.ts.
 */
export function statementCheck(input: {
  state: StatementImportState;
  fileRows: number | null;
  fileCents: number | null;
  lines: number;
  lineCents: number;
  unreadable: number;
}): StatementCheck {
  if (input.state !== 'done')
    return { complete: false, reasons: ['The file is not processed yet.'] };
  if (input.fileRows == null || input.fileCents == null)
    return { complete: null, reasons: [] };
  const reasons: string[] = [];
  const missing = input.fileRows - input.lines;
  if (missing)
    reasons.push(
      missing > 0
        ? `${missing} ${missing === 1 ? 'row' : 'rows'} of the file ${missing === 1 ? 'is' : 'are'} missing here.`
        : `${-missing} more ${missing === -1 ? 'row' : 'rows'} here than in the file.`
    );
  if (input.unreadable)
    reasons.push(
      `${input.unreadable} ${input.unreadable === 1 ? 'row' : 'rows'} could not be read.`
    );
  if (input.fileCents !== input.lineCents)
    reasons.push('The amounts of the rows do not add up to those in the file.');
  return { complete: reasons.length === 0, reasons };
}

export interface StatementSummary {
  id: string;
  firm: { id: string; name: string };
  fileName: string;
  uploadedAt: string | null;
  uploadedBy: string | null;
  uploadedVia: 'firm' | 'staff';
  state: StatementImportState;
  error: string | null;
  /** The original can be downloaded. */
  stored: boolean;
  period: (Period & { source: string | null; note: string | null }) | null;
  rows: number;
  counts: Counts;
  check: StatementCheck;
  /** Refused, and booked by a manager with this reason. */
  override: (OverrideNote & { refusals: string[] }) | null;
  /** Who confirmed its summary; null if nobody had to. */
  confirmed: { by: string | null; at: string } | null;
  /** Managers only. `outside`: handled outside the platform. */
  totals?: { credits: number; booked: number; outside: number };
}

const cents = (v: string | number | null) => Math.round(Number(v ?? 0) * 100);
const nameOf = (c: { firstName: string | null; lastName: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ');

export async function listStatements(opts: {
  id?: string;
  withTotals: boolean;
}): Promise<StatementSummary[]> {
  const overrider = alias(users, 'overrider');
  const confirmer = alias(users, 'confirmer');
  const imports = await db
    .select({
      row: statementImports,
      firm: lawFirms.name,
      email: users.email,
      overrideBy: overrider.email,
      confirmedBy: confirmer.email,
    })
    .from(statementImports)
    .leftJoin(lawFirms, eq(lawFirms.id, statementImports.lawFirmId))
    .leftJoin(users, eq(users.id, statementImports.uploadedBy))
    .leftJoin(overrider, eq(overrider.id, statementImports.overrideBy))
    .leftJoin(confirmer, eq(confirmer.id, statementImports.confirmedBy))
    .where(opts.id ? eq(statementImports.id, opts.id) : undefined)
    .orderBy(desc(statementImports.createdAt));
  if (!imports.length) return [];
  const sums = await db
    .select({
      importId: statementLines.importId,
      status: statementLines.status,
      n: sql<number>`count(*)::int`,
      credits: sql<string>`coalesce(sum(${statementLines.amount}) filter (where ${statementLines.amount} > 0), 0)`,
      amounts: sql<string>`coalesce(sum(abs(${statementLines.amount})), 0)`,
    })
    .from(statementLines)
    .where(
      inArray(
        statementLines.importId,
        imports.map((i) => i.row.id)
      )
    )
    .groupBy(statementLines.importId, statementLines.status);
  return imports.map(({ row, firm, email, overrideBy, confirmedBy }) => {
    const note = overrideNote(row.overrideReason, overrideBy, row.overrideAt);
    const own = sums.filter((s) => s.importId === row.id);
    const counts = Object.fromEntries(
      STATEMENT_LINE_STATUSES.map((status) => [
        status,
        own.find((s) => s.status === status)?.n ?? 0,
      ])
    ) as Counts;
    const lines = own.reduce((n, s) => n + s.n, 0);
    const lineCents = own.reduce((n, s) => n + cents(s.credits), 0);
    const sumOf = (...wanted: string[]) =>
      own
        .filter((s) => wanted.includes(s.status))
        .reduce((n, s) => n + cents(s.credits), 0) / 100;
    return {
      id: row.id,
      firm: { id: row.lawFirmId, name: firm ?? 'Unknown firm' },
      fileName: row.fileName,
      uploadedAt: row.createdAt?.toISOString() ?? null,
      uploadedBy: email,
      uploadedVia: row.uploadedVia,
      state: row.state,
      error: row.error,
      confirmed: row.confirmedAt && {
        by: confirmedBy,
        at: row.confirmedAt.toISOString(),
      },
      override: note && {
        ...note,
        refusals:
          (row.overrideDetails as OverrideDetails | null)?.refusals ?? [],
      },
      stored: !!row.s3Key,
      period:
        row.periodFrom && row.periodTo
          ? {
              from: row.periodFrom,
              to: row.periodTo,
              source: row.periodSource,
              note: row.periodNote,
            }
          : null,
      rows: row.fileRows ?? lines,
      counts,
      check: statementCheck({
        state: row.state,
        fileRows: row.fileRows,
        fileCents: row.fileTotal == null ? null : cents(row.fileTotal),
        lines,
        lineCents: own.reduce((n, s) => n + cents(s.amounts), 0),
        unreadable: counts.invalid,
      }),
      ...(opts.withTotals
        ? {
            totals: {
              credits: lineCents / 100,
              booked: sumOf('matched', 'assigned'),
              outside: sumOf('outside'),
            },
          }
        : {}),
    };
  });
}

/** Files that need somebody: not stored, not processed, not complete. */
export const needsAttention = (
  s: StatementSummary,
  now = Date.now()
): boolean =>
  s.state === 'received'
    ? // Being processed right now, for the first minutes.
      now - Date.parse(s.uploadedAt ?? '') > 5 * 60_000
    : s.state !== 'done' || s.check.complete === false;

export interface FirmMonitoring {
  firm: { id: string; name: string };
  lastUpload: {
    at: string;
    day: string;
    fileName: string;
    daysAgo: number;
  } | null;
  /** No statement for as many days as the setting allows. */
  overdue: boolean;
  limitDays: number;
  coverage: Coverage;
}

/** Per active firm: its last upload and, apart from that, the days covered. */
export async function statementMonitoring(
  now = new Date()
): Promise<FirmMonitoring[]> {
  const { days: limitDays } = await OpsSettingsService.statementWarning();
  const firms = await db
    .select({ id: lawFirms.id, name: lawFirms.name })
    .from(lawFirms)
    .where(eq(lawFirms.active, true))
    .orderBy(asc(lawFirms.name));
  const imports: StatementImportRow[] = await db
    .select()
    .from(statementImports)
    .where(ne(statementImports.state, 'not_stored'))
    .orderBy(desc(statementImports.createdAt));
  const today = todayBerlin(now);
  return firms.map((firm) => {
    const own = imports.filter((i) => i.lawFirmId === firm.id);
    const last = own.find((i) => i.createdAt);
    const day = last ? todayBerlin(last.createdAt!) : null;
    const since = statementOverdue(day, today, limitDays);
    return {
      firm,
      lastUpload: last
        ? {
            at: last.createdAt!.toISOString(),
            day: day!,
            fileName: last.fileName,
            daysAgo: since!.days,
          }
        : null,
      overdue: !!since?.overdue,
      limitDays,
      coverage: statementCoverage(
        own.flatMap((i) =>
          i.state === 'done' && i.periodFrom && i.periodTo
            ? (untilUpload(
                { from: i.periodFrom, to: i.periodTo },
                todayBerlin(i.createdAt ?? now)
              ) ?? [])
            : []
        )
      ),
    };
  });
}

/** Staff read the period on the statement itself; it must hold every row. */
export async function confirmPeriod(input: {
  importId: string;
  from: string;
  to: string;
  note: string;
  actorId: string;
}): Promise<void> {
  await db.transaction(async (tx: any) => {
    const [row]: StatementImportRow[] = await tx
      .select()
      .from(statementImports)
      .where(eq(statementImports.id, input.importId))
      .for('update');
    if (!row) throw new Error('Statement not found');
    if (row.state !== 'done')
      throw new Error('Invalid state: process the statement first');
    const lines = await tx
      .select({ raw: statementLines.raw, valueDate: statementLines.valueDate })
      .from(statementLines)
      .where(eq(statementLines.importId, row.id));
    const uploadDay = todayBerlin(row.createdAt ?? new Date());
    const rows = rowPeriod(
      lines.map((l: { raw: unknown; valueDate: string | null }) => ({
        bookingDate: bookingDateOf(l.raw),
        valueDate: l.valueDate,
      })),
      uploadDay
    );
    if (
      input.from > input.to ||
      (rows && (input.from > rows.from || input.to < rows.to))
    )
      throw new Error(
        rows
          ? `Invalid period: it has to contain every booking (${rows.from} to ${rows.to})`
          : 'Invalid period'
      );
    if (input.to > uploadDay)
      throw new Error(
        `Invalid period: it cannot end after the upload (${uploadDay})`
      );
    await tx
      .update(statementImports)
      .set({
        periodFrom: input.from,
        periodTo: input.to,
        periodSource: 'staff',
        periodNote: input.note,
      })
      .where(eq(statementImports.id, row.id));
    await tx.insert(auditLogs).values({
      userId: input.actorId,
      action: 'statement_period_confirmed',
      resource: 'law_firm',
      resourceId: row.lawFirmId,
      details: {
        importId: row.id,
        before: { from: row.periodFrom, to: row.periodTo },
        after: { from: input.from, to: input.to },
        note: input.note,
      },
    });
  });
}

export interface AmountDifference {
  claimId: string;
  name: string;
  amountReceived: number;
  valueDate: string;
}

/** Money and published decision differ, and nobody has matched them yet. */
export async function amountDifferences(): Promise<AmountDifference[]> {
  const rows = await db
    .select({ claim: claimsTable, release: payoutReleases })
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(
      and(
        eq(payoutReleases.status, 'open'),
        sql`${payoutReleases.matchedAt} is null`,
        eq(claimsTable.payoutAmountMismatch, true)
      )
    )
    .orderBy(asc(payoutReleases.valueDate));
  return rows
    .filter((r) => !isBavCashout(r.claim))
    .map((r) => ({
      claimId: r.claim.id,
      name: nameOf(r.claim),
      amountReceived: Number(r.release.amountReceivedEur),
      valueDate: r.release.valueDate,
    }));
}

export type PayoutState =
  | 'waiting_for_decision'
  | 'waiting_for_client'
  | 'waiting_for_transfer'
  | 'partly_paid'
  | 'paid';

export interface IncomingPayment {
  /** Statement line, or receipt for money recorded by hand. */
  id: string;
  source: 'statement' | 'by_hand';
  firm: string | null;
  importId: string | null;
  fileName: string | null;
  lineNo: number | null;
  valueDate: string;
  amount: number;
  reference: string;
  payer: string;
  status: StatementLineStatus;
  case: { claimId: string; name: string; company: boolean } | null;
  decision: { amount: number | null; publishedAt: string } | null;
  payout: PayoutState | null;
  /** Why a manager had the refused file of it booked. */
  overrideReason: string | null;
}

export const PAYMENT_PAGE = 50;

/**
 * Every incoming credit once: the credit lines of the statements without
 * those seen before, and money recorded by hand that no line stands for.
 */
export async function incomingPayments(opts: {
  q?: string;
  status?: string;
  page?: number;
  all?: boolean;
}): Promise<{ payments: IncomingPayment[]; total: number }> {
  const q = opts.q?.trim() ?? '';
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  // "1.234,56" and "1234.56" both find the amount.
  const amount = /^\d[\d.,]*$/.test(q)
    ? (/,\d{1,2}$/.test(q)
        ? q.replace(/\./g, '').replace(',', '.')
        : q.replace(/,/g, '')
      ).replace(/\.$/, '')
    : null;
  const status = STATEMENT_LINE_STATUSES.find((s) => s === opts.status);
  const page = Math.max(1, opts.page ?? 1);
  const credits = sql`
    select l.id, 'statement' as source, l.law_firm_id, l.import_id, l.line_no,
      l.value_date, l.amount, coalesce(l.reference, '') as reference,
      coalesce(l.payer, '') as payer, l.status, l.claim_id, r.payout_release_id
    from claims.statement_lines l
    left join claims.funds_receipts r on r.statement_line_id = l.id
    where l.status in ('matched', 'assigned', 'unmatched', 'dismissed', 'outside') and l.amount > 0 and l.value_date is not null
    union all
    select r.id, 'by_hand', c.law_firm_id, null, null, r.value_date,
      r.amount_received, coalesce(p.statement_reference, ''), '', 'assigned',
      r.claim_id, r.payout_release_id
    from claims.funds_receipts r
    join claims.claims c on c.id = r.claim_id
    left join claims.payout_releases p on p.id = r.payout_release_id
    where r.statement_line_id is null and p.status is distinct from 'cancelled'`;
  const where = sql`
    from (${credits}) x
    left join shared.law_firms f on f.id = x.law_firm_id
    left join claims.statement_imports i on i.id = x.import_id
    left join claims.claims c on c.id = x.claim_id
    left join claims.payout_releases p on p.id = x.payout_release_id
    left join lateral (
      select d.refund_amount_eur, d.published_at from claims.payout_decisions d
      where d.claim_id = x.claim_id and d.published_at is not null
        and (p.decision_id is null or d.id = p.decision_id)
      order by d.published_at desc limit 1
    ) d on true
    left join lateral (
      select count(*)::int as n, count(*) filter (where o.status = 'paid')::int as paid
      from claims.payout_lines o where o.payout_release_id = p.id
    ) o on true
    where ${status ? sql`x.status = ${status}` : sql`true`}
      and ${
        q
          ? sql`(x.reference ilike ${like} or x.payer ilike ${like} or i.file_name ilike ${like}
              or (coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) ilike ${like}
              or c.law_firm_ref ilike ${like} or replace(coalesce(c.vsnr, ''), ' ', '') ilike ${like.replace(/ /g, '')}
              ${amount && Number.isFinite(Number(amount)) ? sql`or x.amount = ${amount}::numeric` : sql``})`
          : sql`true`
      }`;
  const [count] = (await db.execute(
    sql`select count(*)::int as n ${where}`
  )) as unknown as { n: number }[];
  const rows = (await db.execute(sql`
    select x.*, x.value_date::text as day, f.name as firm, i.file_name,
      case when x.status in ('matched', 'assigned') then i.override_reason end as override_reason,
      c.first_name, c.last_name, c.case_type, c.pension_type, c.application_id,
      p.status as release_status, p.matched_at, d.refund_amount_eur,
      d.published_at, o.n as lines, o.paid ${where}
    order by x.value_date desc, x.id
    ${opts.all ? sql`` : sql`limit ${PAYMENT_PAGE} offset ${(page - 1) * PAYMENT_PAGE}`}
  `)) as unknown as Record<string, any>[];
  return {
    total: count?.n ?? 0,
    payments: rows.map((r) => {
      const company =
        !!r.claim_id &&
        isBavCashout({
          caseType: r.case_type,
          pensionType: r.pension_type,
          applicationId: r.application_id,
        });
      return {
        id: r.id,
        source: r.source,
        firm: r.firm,
        importId: r.import_id,
        fileName: r.file_name,
        lineNo: r.line_no,
        valueDate: r.day,
        amount: Number(r.amount),
        reference: r.reference,
        payer: r.payer,
        status: r.status,
        case: r.claim_id
          ? {
              claimId: r.claim_id,
              name: nameOf({ firstName: r.first_name, lastName: r.last_name }),
              company,
            }
          : null,
        decision: r.published_at
          ? {
              amount:
                r.refund_amount_eur == null
                  ? null
                  : Number(r.refund_amount_eur),
              publishedAt: new Date(r.published_at).toISOString(),
            }
          : null,
        payout: payoutState(r, company),
        overrideReason: r.override_reason ?? null,
      };
    }),
  };
}

function payoutState(
  r: Record<string, any>,
  company: boolean
): PayoutState | null {
  if (r.release_status === 'open')
    return company || r.matched_at
      ? 'waiting_for_client'
      : 'waiting_for_decision';
  if (r.release_status !== 'signed') return null;
  if (!r.lines || !r.paid) return 'waiting_for_transfer';
  return r.paid < r.lines ? 'partly_paid' : 'paid';
}

const csvCell = (v: string) => {
  // A reference typed by a payer must not run as a formula in Excel.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const toCsv = (rows: (string | number | null)[][]): string =>
  `\uFEFF${rows
    .map((r) =>
      r
        .map((v) => (typeof v === 'number' ? v.toFixed(2) : csvCell(v ?? '')))
        .join(';')
    )
    .join('\r\n')}\r\n`;

export async function incomingPaymentsCsv(opts: {
  q?: string;
  status?: string;
}): Promise<string> {
  const { payments } = await incomingPayments({ ...opts, all: true });
  return toCsv([
    [
      'Value date',
      'Amount',
      'Reference',
      'Payer',
      'Status',
      'File',
      'Line',
      'Case ID',
      'Name',
      'Payout',
      'Refused file, booked by a manager because',
    ],
    ...payments.map((p) => [
      p.valueDate,
      p.amount,
      p.reference,
      p.payer,
      p.status,
      p.fileName ?? 'Recorded by hand',
      p.lineNo == null ? '' : String(p.lineNo),
      p.case?.claimId ?? '',
      p.case?.name ?? '',
      p.payout ?? '',
      p.overrideReason ?? '',
    ]),
  ]);
}
