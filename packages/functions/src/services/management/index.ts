/**
 * The figures of Home → Management (handover v1.2 ch. 12): what happened in
 * the reporting month, the open cases now, decisions and payments, and the
 * time the pension offices take. Read only.
 *
 * A figure is the length (or the sum) of the rows of its metric, and the
 * list behind it is a page of the same rows: they cannot differ. The number
 * of queries does not grow with the claims, except for second applications
 * at the law firm (services/law-firm-monitor.ts). Leads, refunds, revenue, single
 * offices and complaints have their own services and blocks. The law firm
 * figures are services/law-firm-monitor.ts. Claims of the automatic tests
 * are in no figure (services/test-claims.ts).
 */

import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import {
  claimWorkflowStates,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { eligibilityDecisions } from '../../drizzle/schema/eligibility-decisions';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { users } from '../../drizzle/schema/shared';
import { endedState, type EndedState } from '../claim-ended';
import { placedClaims, releaseFacts } from '../claims-list';
import { closedKind, placeClaim } from '../claims-list/rule';
import { claimCase } from '../client-updates/case-columns';
import { postedOf } from '../document-signing/pack-current';
import { LawFirmMonitorService } from '../law-firm-monitor';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { clientDueCents } from '../payout-flow/due';
import { RefundDocumentsService } from '../payout-flow/refund-documents';
import { replacedSent } from '../payout-flow/release-holds';
import { clientTransfer } from '../payout-queue/lines';
import { statementMonitoring } from '../statement-import/overview';
import { testClaimIds } from '../test-claims';
import {
  GPR_ONLY,
  SECTION_METRICS,
  bucketOf,
  drvPerformance,
  earliestFiling,
  filingBuckets,
  drvCaseOf,
  openMetric,
  openSixMonths,
  payoutMetric,
  sectionOf,
  serviceOfRow,
  type DecisionLetter,
  type DrvCase,
  type DrvFacts,
  type FilingBucket,
  type ManagementService,
  type Metric,
  type Section,
} from './rules';

export const PAGE_SIZE = 25;

/** One line of a list. The name and reference are added for a page only. */
export interface MetricRow {
  /** Unique in its list: a claim can have two payouts. */
  key: string;
  claimId: string;
  /** What the figure is about: filed, ordered, credited on … */
  date: IsoDate | null;
  /** A second date: the decision. */
  until?: IsoDate | null;
  stage?: string | null;
  amountCents?: number | null;
}

type Rows = Partial<Record<Metric, MetricRow[]>>;

export interface Scope {
  service: ManagementService;
  /** YYYY-MM */
  month: string;
}

const cents = (v: string | number | null) =>
  v === null ? null : Math.round(Number(v) * 100);
const byDate = (a: MetricRow, b: MetricRow) =>
  (a.date ?? '9999').localeCompare(b.date ?? '9999') ||
  a.key.localeCompare(b.key);

/** What decides the service of a claim. */
const CASE = {
  caseType: claimsTable.caseType,
  pensionType: claimsTable.pensionType,
  applicationId: claimsTable.applicationId,
};
/** A payout customer ordered no refund service. */
const ownService = and(
  eq(claimsTable.payoutOnly, false),
  ne(claimsTable.status, 'deleted')
);

// -------------------------------------------------------------------- month

async function monthRows({ service, month }: Scope, now: Date) {
  const gpr = service === 'gpr';
  const inMonth = (at: IsoDate | null) => !!at && at.startsWith(month);
  /** Wide enough for either end of the Berlin month. */
  const near = (column: any) =>
    sql`${column} >= (${`${month}-01`}::date - 1) and ${column} < (${`${month}-01`}::date + 33)`;
  const orders = async (): Promise<MetricRow[]> => {
    const rows = gpr
      ? await db
          .select({ id: claimsTable.id, at: refundOrders.placedAt, ...CASE })
          .from(refundOrders)
          .innerJoin(claimsTable, eq(claimsTable.id, refundOrders.claimId))
          .where(and(ownService, near(refundOrders.placedAt)))
      : await db
          .select({ id: claimsTable.id, at: claimsTable.submittedAt, ...CASE })
          .from(claimsTable)
          .where(and(ownService, near(claimsTable.submittedAt)));
    return rows
      .filter((r) => serviceOfRow(r) === service)
      .map((r) => ({
        key: r.id,
        claimId: r.id,
        date: r.at && todayBerlin(r.at),
      }));
  };
  const releases = async (): Promise<MetricRow[]> => {
    if (gpr) {
      // The figure of the law firm section, not a second count.
      // The release that stands, in the month it was made: one that was
      // taken back is none, and a new release is a new date.
      const { cases } = await LawFirmMonitorService.records(
        'released',
        now,
        month
      );
      return cases.map((c) => ({
        key: `${c.claimId}:${c.releasedOn}:${c.secondApplication}`,
        claimId: c.claimId,
        date: c.releasedOn,
        stage: c.secondApplication ? 'Second application' : null,
      }));
    }
    const rows = await db
      .select({
        id: claimsTable.id,
        at: claimsTable.lawFirmReleasedAt,
        ...CASE,
      })
      .from(claimsTable)
      .where(and(ownService, near(claimsTable.lawFirmReleasedAt)));
    return rows
      .filter((r) => serviceOfRow(r) === service)
      .map((r) => ({
        key: r.id,
        claimId: r.id,
        date: r.at && todayBerlin(r.at),
      }));
  };
  // The first time the claim became completed: closing it again after a
  // correction is no second completion.
  const completions = async () => {
    const first = db
      .select({
        claimId: claimWorkflowStates.claimId,
        at: sql<string>`min(${claimWorkflowStates.createdAt})`.as('first_at'),
      })
      .from(claimWorkflowStates)
      .where(
        and(
          eq(claimWorkflowStates.state, 'completed'),
          sql`${claimWorkflowStates.previousState} is distinct from 'completed'`
        )
      )
      .groupBy(claimWorkflowStates.claimId)
      .as('first_completion');
    const rows = await db
      .select({ id: claimsTable.id, at: first.at, ...CASE })
      .from(claimsTable)
      .leftJoin(first, eq(first.claimId, claimsTable.id))
      .where(and(ownService, sql`${endedState} = 'completed'`));
    return rows
      .filter((r) => serviceOfRow(r) === service)
      .map((r) => ({
        key: r.id,
        claimId: r.id,
        date: r.at ? todayBerlin(new Date(r.at)) : null,
      }));
  };
  const [test, ...found] = await Promise.all([
    testClaimIds(),
    orders(),
    releases(),
    completions(),
  ]);
  const [o, r, done] = found.map((rows) =>
    rows.filter((x) => !test.has(x.claimId))
  );
  return {
    orders: o.filter((x) => inMonth(x.date)),
    releases: r.filter((x) => inMonth(x.date)),
    completed: done.filter((x) => inMonth(x.date)),
    /** At a time nobody recorded; in no month. */
    completed_undated: done.filter((x) => !x.date),
  } satisfies Rows;
}

// --------------------------------------------------------------- open cases

/**
 * The claims with the law firm by the posted rule of the platform
 * (document-signing/pack-current.ts), as in the law firm section: a date
 * recorded by staff counts, not against the firm's "not posted".
 */
export async function claimsByPosting(today: IsoDate) {
  const claims = await placedClaims(today);
  const withFirm = claims.filter(
    ({ facts: f }) =>
      f.caseType === 'drv_refund' &&
      f.route === 'law_firm' &&
      !f.ended &&
      (f.postedOn || f.stopped)
  );
  const posted = await postedOf(withFirm);
  const again = new Set(withFirm.map((c) => c.id));
  return claims.map((c) => {
    if (!again.has(c.id) || posted.has(c.id) === !!c.facts.postedOn) return c;
    const facts = posted.has(c.id)
      ? { ...c.facts, sentUndated: true }
      : { ...c.facts, postedOn: null };
    return { ...c, facts, ...placeClaim(facts) };
  });
}

async function openRows({ service }: Scope, now: Date) {
  const today = todayBerlin(now);
  const rows = Object.fromEntries(
    SECTION_METRICS.open.map((m) => [m, [] as MetricRow[]])
  ) as Record<(typeof SECTION_METRICS)['open'][number], MetricRow[]>;
  const [claims, test] = await Promise.all([
    claimsByPosting(today),
    testClaimIds(),
  ]);
  for (const c of claims) {
    if (test.has(c.id)) continue;
    if ((c.facts.caseType === 'drv_refund') !== (service === 'gpr')) continue;
    const metric = openMetric(c);
    if (!metric) continue;
    const f = c.facts;
    const row: MetricRow = {
      key: c.id,
      claimId: c.id,
      stage: [c.stage, c.reason].filter(Boolean).join(' · '),
      date:
        metric === 'open_eligibility'
          ? earliestFiling(f)
          : metric === 'open_firm'
            ? f.releasedOn
            : metric === 'open_office'
              ? f.postedOn
              : metric === 'open_intake'
                ? c.createdAt && todayBerlin(c.createdAt)
                : null,
    };
    rows[metric].push(row);
    if (openSixMonths(c, f)) rows.open_office_6m.push(row);
  }
  return rows;
}

// ----------------------------------------------------------------- payments

async function paymentRows({ month }: Scope, now: Date) {
  const [pairs, lines, holds, returns, listed, test] = await Promise.all([
    db
      .select({
        r: payoutReleases,
        holdAt: claimsTable.payoutHoldAt,
        ...CASE,
      })
      .from(payoutReleases)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
      .where(
        and(
          ne(payoutReleases.status, 'cancelled'),
          ne(claimsTable.status, 'deleted')
        )
      ),
    db.select().from(payoutLines).where(eq(payoutLines.kind, 'client')),
    whenTableExists(
      () =>
        db
          .select()
          .from(payoutReleaseHolds)
          .where(isNull(payoutReleaseHolds.liftedAt)),
      []
    ),
    whenTableExists(
      () =>
        db
          .select({ releaseId: payoutReturns.releaseId })
          .from(payoutReturns)
          .where(isNull(payoutReturns.closedAt)),
      []
    ),
    RefundDocumentsService.list(now),
    testClaimIds(),
  ]);
  const items = listed.items.filter((i) => !test.has(i.claimId));
  const group = <T>(rows: T[], key: (r: T) => string | null) => {
    const out = new Map<string, T[]>();
    for (const r of rows) {
      const k = key(r);
      if (k) out.set(k, [...(out.get(k) ?? []), r]);
    }
    return out;
  };
  const rest = {
    lines: group(lines, (l) => l.payoutReleaseId),
    releaseHolds: group(holds, (h) => h.releaseId),
    returned: new Set(returns.map((r) => r.releaseId)),
  };
  const refunds = pairs.filter(
    (p) => resolveCaseType(p) === 'drv_refund' && !test.has(p.r.claimId)
  );
  const replaced = await replacedSent(refunds.map((p) => p.r.id));

  const rows = Object.fromEntries(
    SECTION_METRICS.payments.map((m) => [m, [] as MetricRow[]])
  ) as Record<(typeof SECTION_METRICS)['payments'][number], MetricRow[]>;
  for (const i of items)
    rows[
      i.kind === 'decision'
        ? 'funds_only'
        : i.kind === 'payment'
          ? 'decision_only'
          : 'to_reconcile'
    ].push({
      key: i.key,
      claimId: i.claimId,
      date: i.receivedOn,
      stage: `Working day ${i.workingDay}`,
      amountCents: cents(i.amountEur),
    });
  for (const { r, holdAt } of refunds) {
    const signed = r.status === 'signed';
    const facts = releaseFacts(r, rest);
    const base = { key: r.id, claimId: r.claimId };
    const due = clientDueCents(r);
    // What the law firm has not transferred yet, as in the payments
    // overview (payout-flow/overview.ts).
    const sent = clientTransfer(rest.lines.get(r.id) ?? [])?.sent ?? 0;
    const left = Math.max(0, due - cents(sent)! - (replaced.get(r.id) ?? 0));
    // Money at SummitFX left the account and is not with the client.
    const unpaid = facts.method === 'FX' ? due : left;
    const metric = payoutMetric({ ...facts, signed, caseHeld: !!holdAt });
    if (metric)
      rows[metric].push({
        ...base,
        date: (signed && r.signedAt && todayBerlin(r.signedAt)) || r.valueDate,
        stage:
          metric === 'payout_on_hold'
            ? (facts.held?.reason ?? null)
            : metric === 'investigations'
              ? facts.returned
                ? 'Payment came back'
                : 'Not received by the client'
              : metric === 'awaiting_transfer'
                ? ({
                    funding: 'With SummitFX, not sent yet',
                    part_sent: 'Sent in part',
                  }[facts.transfer as string] ?? 'Not sent')
                : null,
        amountCents:
          metric === 'payout_on_hold' || metric === 'awaiting_transfer'
            ? unpaid
            : due,
      });
    // Authorised and still to be sent, on hold or not.
    if (metric && signed && left > 0)
      rows.outstanding.push({
        ...base,
        date: r.signedAt && todayBerlin(r.signedAt),
        stage: [
          metric === 'payout_on_hold' && 'On hold',
          metric === 'investigations' && 'Under investigation',
          left < due ? 'Sent in part' : 'Not sent',
        ]
          .filter(Boolean)
          .join(' · '),
        amountCents: left,
      });
    // One row per credit, also when it is paid out in parts.
    if (
      (facts.matched || signed) &&
      !r.assignmentStoppedAt &&
      r.valueDate.startsWith(month)
    )
      rows.matched_in_month.push({
        ...base,
        date: r.valueDate,
        amountCents: cents(r.amountReceivedEur),
      });
  }
  return rows;
}

// ---------------------------------------------------------- DRV performance

export interface DrvLetter extends DecisionLetter {
  office: string | null;
  /** Set on a rejection. */
  rejectionId: string | null;
}

const drvCases = async (today: IsoDate): Promise<DrvCase[]> =>
  (await drvFacts()).map((f) => drvCaseOf(f, today));

/**
 * The claims whose application was posted, with their decisions. Also the
 * base of the figures by pension office (services/office-times), so that
 * both count the same claims.
 */
export async function drvFacts(): Promise<
  (Omit<DrvFacts, 'letters'> & { letters: DrvLetter[] })[]
> {
  const test = await testClaimIds();
  const [claims, dates, filings, decisions, rejections, credits, reviews] =
    await Promise.all([
      db
        .select({
          id: claimsTable.id,
          status: claimsTable.status,
          handlingRoute: claimsTable.handlingRoute,
          lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
          submissionDispatchedAt: claimsTable.submissionDispatchedAt,
          ended: sql<EndedState | null>`${endedState}`,
          ...CASE,
        })
        .from(claimsTable)
        .where(and(ownService, ne(claimsTable.status, 'draft'))),
      db
        .select({
          id: claimCase.id,
          submissionDate: claimCase.submissionDate,
          decisionReceivedAt: claimCase.decisionReceivedAt,
          fundsReceivedAt: claimCase.fundsReceivedAt,
          stopReason: claimCase.clientUpdateStopReason,
        })
        .from(claimCase),
      whenTableExists(
        () =>
          db
            .select({
              claimId: claimFilings.claimId,
              filedOn: claimFilings.filedOn,
            })
            .from(claimFilings)
            .where(
              and(
                eq(claimFilings.number, 1),
                inArray(
                  claimFilings.claimId,
                  db
                    .select({ id: claimFilings.claimId })
                    .from(claimFilings)
                    .where(gt(claimFilings.number, 1))
                )
              )
            ),
        []
      ),
      db
        .select({
          claimId: payoutDecisions.claimId,
          date: payoutDecisions.decisionDate,
          receivedOn: payoutDecisions.receivedAt,
          office: payoutDecisions.office,
        })
        .from(payoutDecisions)
        .where(isNotNull(payoutDecisions.publishedAt)),
      whenTableExists(
        () =>
          db
            .select({
              rejectionId: drvRejections.id,
              claimId: drvRejections.claimId,
              date: drvRejections.decisionDate,
              arrivedAt: drvRejections.createdAt,
            })
            .from(drvRejections)
            .where(eq(drvRejections.state, 'recorded')),
        []
      ),
      db
        .selectDistinct({ claimId: payoutReleases.claimId })
        .from(payoutReleases)
        .where(ne(payoutReleases.status, 'cancelled')),
      whenTableExists(
        () =>
          db
            .selectDistinctOn([eligibilityDecisions.claimId], {
              claimId: eligibilityDecisions.claimId,
              kind: eligibilityDecisions.kind,
            })
            .from(eligibilityDecisions)
            .orderBy(
              eligibilityDecisions.claimId,
              desc(eligibilityDecisions.createdAt)
            ),
        []
      ),
    ]);
  const caseOf = new Map(dates.map((d) => [d.id, d]));
  // From the second application on, the claim holds the later date.
  const firstOf = new Map(filings.map((f) => [f.claimId, f.filedOn]));
  const credited = new Set(credits.map((c) => c.claimId));
  const eligibility = new Map(reviews.map((r) => [r.claimId, r.kind]));
  const rejectedIds = new Set(rejections.map((r) => r.claimId));
  const known = new Map<string, DrvLetter[]>();
  for (const l of [
    ...decisions.map((d) => ({ ...d, rejectionId: null })),
    ...rejections.map(({ arrivedAt, ...r }) => ({
      ...r,
      office: null,
      receivedOn: todayBerlin(arrivedAt),
    })),
  ])
    if (l.claimId) known.set(l.claimId, [...(known.get(l.claimId) ?? []), l]);
  const refunds = claims.filter(
    (c) => resolveCaseType(c) === 'drv_refund' && !test.has(c.id)
  );
  // Only a date of staff: the firm may have answered that it did not post.
  const dateOnly = refunds.filter(
    (c) =>
      !c.lawFirmSubmittedAt &&
      !c.submissionDispatchedAt &&
      c.handlingRoute !== 'direct' &&
      !firstOf.has(c.id) &&
      !known.has(c.id) &&
      !!caseOf.get(c.id)?.submissionDate
  );
  const posted = await postedOf(dateOnly);
  const notPosted = new Set(
    dateOnly.filter((c) => !posted.has(c.id)).map((c) => c.id)
  );
  return refunds.flatMap((c) => {
    if (notPosted.has(c.id)) return [];
    const d = caseOf.get(c.id);
    const postedAt = c.lawFirmSubmittedAt ?? c.submissionDispatchedAt;
    const postedOn =
      firstOf.get(c.id) ??
      d?.submissionDate ??
      (postedAt && todayBerlin(postedAt));
    if (!postedOn) return [];
    const letters = known.get(c.id) ?? [];
    const kind = closedKind({
      ended: c.ended,
      status: c.status ?? '',
      eligibility: eligibility.get(c.id) ?? null,
      stopReason: d?.stopReason ?? null,
      rejection: rejectedIds.has(c.id) ? { state: 'recorded' } : null,
    });
    return [
      {
        claimId: c.id,
        postedOn,
        letters,
        notedOn: d?.decisionReceivedAt
          ? todayBerlin(d.decisionReceivedAt)
          : null,
        settled:
          credited.has(c.id) ||
          !!d?.fundsReceivedAt ||
          kind === 'completed' ||
          kind === 'rejected',
        ended:
          kind === 'withdrawn'
            ? 'withdrawn'
            : kind === 'ineligible' || kind === 'other'
              ? 'closed'
              : null,
      },
    ];
  });
}

const drvRow = (c: DrvCase): MetricRow => ({
  key: c.claimId,
  claimId: c.claimId,
  date: c.postedOn,
  until: c.decisionDate,
});

// ------------------------------------------------------------------- answers

const sum = (rows: MetricRow[]) =>
  rows.reduce((n, r) => n + (r.amountCents ?? 0), 0);

/** The rows of a section, every metric of it. */
async function rowsOf(
  section: Section,
  scope: Scope,
  now: Date
): Promise<Rows> {
  switch (section) {
    case 'month':
      return monthRows(scope, now);
    case 'open':
      return openRows(scope, now);
    case 'payments':
      return paymentRows(scope, now);
    case 'drv': {
      const { rows } = drvPerformance(
        await drvCases(todayBerlin(now)),
        scope.month,
        todayBerlin(now)
      );
      return Object.fromEntries(
        Object.entries(rows).map(([k, v]) => [k, v.map(drvRow)])
      );
    }
  }
}

const countsOf = (rows: Rows) =>
  Object.fromEntries(
    Object.entries(rows).map(([k, v]) => [k, v.length])
  ) as Partial<Record<Metric, number>>;

export class ManagementDashboard {
  /** The figures of one section; `available: false` for another service. */
  static async section(section: Section, scope: Scope, now = new Date()) {
    const today = todayBerlin(now);
    const base = { section, ...scope, observedAt: now.toISOString() };
    if (scope.service !== 'gpr' && GPR_ONLY.includes(section))
      return { ...base, available: false as const };
    const head = { ...base, available: true as const };
    switch (section) {
      case 'month':
        return { ...head, counts: countsOf(await monthRows(scope, now)) };
      case 'open': {
        const rows = await openRows(scope, now);
        const buckets = filingBuckets(today).map((b) => ({
          ...b,
          count: rows.open_eligibility.filter(
            (r) => bucketOf(r.date, today) === b.key
          ).length,
        }));
        return {
          ...head,
          counts: countsOf(rows),
          // Nothing is filed later in a month as a rule: shown when it is.
          buckets: buckets.filter((b) => b.key !== 'm0' || b.count),
        };
      }
      case 'payments': {
        const [rows, firms] = await Promise.all([
          paymentRows(scope, now),
          statementMonitoring(now),
        ]);
        return {
          ...head,
          counts: countsOf(rows),
          amounts: Object.fromEntries(
            Object.entries(rows).map(([k, v]) => [k, sum(v)])
          ) as Partial<Record<Metric, number>>,
          /** Rows without a known amount: the sum leaves them out. */
          withoutAmount: Object.fromEntries(
            Object.entries(rows).map(([k, v]) => [
              k,
              v.filter((r) => r.amountCents == null).length,
            ])
          ) as Partial<Record<Metric, number>>,
          statementGaps: firms.reduce((n, f) => n + f.coverage.gaps.length, 0),
        };
      }
      case 'drv': {
        const { rows, ...figures } = drvPerformance(
          await drvCases(today),
          scope.month,
          today
        );
        return {
          ...head,
          counts: Object.fromEntries(
            Object.entries(rows).map(([k, v]) => [k, v.length])
          ) as Partial<Record<Metric, number>>,
          ...figures,
        };
      }
    }
  }

  /** A page of the rows behind one figure, the oldest first. */
  static async records(
    metric: Metric,
    scope: Scope & { bucket?: FilingBucket['key']; page?: number },
    now = new Date()
  ) {
    const section = sectionOf(metric)!;
    const today = todayBerlin(now);
    const open = scope.service === 'gpr' || !GPR_ONLY.includes(section);
    const bucket = metric === 'open_eligibility' ? scope.bucket : undefined;
    const all = (open && (await rowsOf(section, scope, now))[metric]) || [];
    const found = all
      .filter((r) => !bucket || bucketOf(r.date, today) === bucket)
      .sort(byDate);
    const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
    const page = Math.min(Math.max(1, scope.page ?? 1), pages);
    const slice = found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const people = slice.length
      ? await db
          .select({
            id: claimsTable.id,
            firstName: claimsTable.firstName,
            lastName: claimsTable.lastName,
            email: users.email,
            lawFirmRef: claimsTable.lawFirmRef,
          })
          .from(claimsTable)
          .leftJoin(users, eq(users.id, claimsTable.userId))
          .where(
            inArray(
              claimsTable.id,
              slice.map((r) => r.claimId)
            )
          )
      : [];
    const byId = new Map(people.map((p) => [p.id, p]));
    return {
      metric,
      service: scope.service,
      month: scope.month,
      bucket: filingBuckets(today).find((b) => b.key === bucket) ?? null,
      observedAt: now.toISOString(),
      total: found.length,
      totalCents: sum(found),
      page,
      limit: PAGE_SIZE,
      rows: slice.map((r) => {
        const p = byId.get(r.claimId);
        return {
          ...r,
          client:
            [p?.firstName, p?.lastName].filter(Boolean).join(' ') ||
            p?.email ||
            'Unnamed',
          reference: p?.lawFirmRef ?? null,
        };
      }),
    };
  }
}
