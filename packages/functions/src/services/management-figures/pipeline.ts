/**
 * Loads the open orders for the pipeline (pipeline-rules.ts), in one round
 * of queries however many there are.
 *
 * An order here is a German pension refund the client ordered that is not
 * completed, closed or withdrawn. Leads and drafts are no orders, and the
 * payout customers staff created for old mandates never ordered on the
 * platform. Test and staff accounts are left out.
 *
 * Orders of the platform all carry the standard terms; other terms exist
 * for old mandates only.
 */

import { and, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { isE2eTestAddress } from '../../utils/e2e';
import { whenTableExists } from '../../utils/missing-table';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { applications } from '../../drizzle/schema/gpr';
import { leads } from '../../drizzle/schema/leads';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { fundsReceipts } from '../../drizzle/schema/payout-queue';
import { refundEstimates } from '../../drizzle/schema/refund-estimates';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { users } from '../../drizzle/schema/shared';
import { isDirectDrvRefund } from '../drv-pack/route';
import { invoicingConfig } from '../invoicing/config';
import { orderedCondition } from '../orders';
import { payoutFeeConfig } from '../payout-flow/config';
import { todayBerlin } from '../payout-flow/deadlines';
import { SURVIVOR_CLAIM_TYPE } from '../survivor-claim';
import { toCents } from './money';
import {
  pipelineOrder,
  type OrderFacts,
  type PipelineOrder,
} from './pipeline-rules';
import { loadCredits } from './refunds';
import { invoicedReceipts, loadInvoices } from './revenue';

/** The orders of the pipeline, or this one if it is among them. */
export const openOrder = (claimId?: string) =>
  and(
    eq(claimsTable.caseType, 'drv_refund'),
    eq(claimsTable.payoutOnly, false),
    sql`coalesce(${claimsTable.status}, 'draft') not in ('completed', 'rejected')`,
    orderedCondition(claimsTable),
    isNull(contractWithdrawals.id),
    claimId ? eq(claimsTable.id, claimId) : undefined
  );
/** The withdrawal that is in force; joined for `openOrder`. */
export const withdrawalInForce = and(
  eq(contractWithdrawals.claimId, claimsTable.id),
  isNull(contractWithdrawals.notEffectiveAt)
);

const day = (d: Date | null) => (d ? todayBerlin(d) : null);
const byClaim = <T extends { claimId: string }>(rows: T[]) => {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const list = map.get(r.claimId);
    if (list) list.push(r);
    else map.set(r.claimId, [r]);
  }
  return map;
};

export async function loadOrders(): Promise<OrderFacts[]> {
  const [claims, credits, invoices, receipts, decisions, checks, staff] =
    await Promise.all([
      db
        .select({
          id: claimsTable.id,
          userId: claimsTable.userId,
          email: users.email,
          role: users.role,
          firstName: claimsTable.firstName,
          lastName: claimsTable.lastName,
          caseRef: claimsTable.lawFirmRef,
          claimType: claimsTable.claimType,
          caseType: claimsTable.caseType,
          pensionType: claimsTable.pensionType,
          handlingRoute: claimsTable.handlingRoute,
          applicationId: claimsTable.applicationId,
          submittedAt: claimsTable.submittedAt,
          placedAt: refundOrders.placedAt,
          fileFrom: claimsTable.fileFrom,
          postedAt: claimsTable.lawFirmSubmittedAt,
          dispatchedAt: claimsTable.submissionDispatchedAt,
          deregistration: claimsTable.deregistrationSurcharge,
          calculated: applications.statePensionRefund,
          calculatedAt: applications.createdAt,
        })
        .from(claimsTable)
        .innerJoin(users, eq(users.id, claimsTable.userId))
        .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
        .leftJoin(contractWithdrawals, withdrawalInForce)
        .leftJoin(applications, eq(applications.id, claimsTable.applicationId))
        .where(openOrder())
        .orderBy(desc(claimsTable.submittedAt), desc(claimsTable.id)),
      loadCredits(),
      loadInvoices(),
      db
        .select({
          id: fundsReceipts.id,
          claimId: fundsReceipts.claimId,
          amount: fundsReceipts.amountReceived,
          fee: fundsReceipts.fee,
          firm: fundsReceipts.lawFirmFee,
          atlaes: fundsReceipts.atlaesShare,
          surcharge: fundsReceipts.deregistrationSurcharge,
          on: fundsReceipts.valueDate,
        })
        .from(fundsReceipts),
      db
        .select({
          id: payoutDecisions.id,
          claimId: payoutDecisions.claimId,
          refundAmountEur: payoutDecisions.refundAmountEur,
          awardBasis: payoutDecisions.awardBasis,
          priorAwardEur: payoutDecisions.priorAwardEur,
          on: sql<string>`coalesce(${payoutDecisions.decisionDate}, ${payoutDecisions.receivedAt})::text`,
        })
        .from(payoutDecisions)
        .where(
          and(
            isNotNull(payoutDecisions.publishedAt),
            ne(payoutDecisions.source, 'upload_rejected')
          )
        )
        .orderBy(desc(payoutDecisions.createdAt)),
      db
        .select({
          email: leads.email,
          userId: leads.userId,
          amount: sql<
            string | null
          >`coalesce(${leads.answers}->'estimate'->>'estimateEur', ${leads.estimateEur}::text)`,
          at: leads.createdAt,
        })
        .from(leads)
        .where(
          or(
            isNotNull(leads.estimateEur),
            sql`${leads.answers}->'estimate'->>'estimateEur' is not null`
          )
        )
        .orderBy(desc(leads.createdAt)),
      whenTableExists(() => latestStaffValues(), []),
    ]);

  const notCounted = new Set(
    credits.filter((c) => c.correction).map((c) => c.id)
  );
  const invoiced = invoicedReceipts(invoices);
  const receiptsOf = byClaim(receipts.filter((r) => !notCounted.has(r.id)));
  const decisionsOf = byClaim(decisions);
  const staffOf = new Map(staff.map((s) => [s.claimId, s]));
  // Newest first, so the first one per person is the last check.
  const checkOf = new Map<string, (typeof checks)[number]>();
  for (const c of checks)
    for (const key of [c.userId, c.email.toLowerCase()])
      if (key && !checkOf.has(key)) checkOf.set(key, c);

  return claims
    .filter((c) => (c.role ?? 'user') === 'user' && !isE2eTestAddress(c.email))
    .map((c): OrderFacts => {
      const own = receiptsOf.get(c.id) ?? [];
      const published = decisionsOf.get(c.id) ?? [];
      const staffValue = staffOf.get(c.id);
      // The check is about the person's own contributions.
      const check =
        c.claimType === SURVIVOR_CLAIM_TYPE
          ? undefined
          : (checkOf.get(c.userId) ?? checkOf.get(c.email.toLowerCase()));
      return {
        claimId: c.id,
        claimant: [c.firstName, c.lastName].filter(Boolean).join(' '),
        caseRef: c.caseRef,
        orderedOn: day(c.placedAt ?? c.submittedAt),
        fileFrom: c.fileFrom,
        filed: !!(
          c.postedAt ||
          c.dispatchedAt ||
          own.length ||
          published.length
        ),
        direct: isDirectDrvRefund(c),
        deregistration: !!c.deregistration,
        staff: staffValue?.amountEur
          ? {
              amountEur: staffValue.amountEur,
              on: todayBerlin(staffValue.createdAt),
              reason: staffValue.reason,
            }
          : null,
        decisions: published,
        receipts: own.map((r) => ({
          id: r.id,
          amountCents: toCents(r.amount),
          feeCents: toCents(r.fee),
          firmCents: toCents(r.firm),
          atlaesCents: toCents(r.atlaes),
          surchargeCents: toCents(r.surcharge),
          on: r.on,
          invoiced: invoiced.has(r.id),
        })),
        check:
          check?.amount != null
            ? { amountEur: Number(check.amount), on: todayBerlin(check.at) }
            : null,
        calculator: c.calculated
          ? { amountEur: c.calculated, on: day(c.calculatedAt) }
          : null,
      };
    });
}

/** The last entry per claim; one without an amount took the value back. */
const latestStaffValues = () =>
  db
    .selectDistinctOn([refundEstimates.claimId], {
      claimId: refundEstimates.claimId,
      amountEur: refundEstimates.amountEur,
      reason: refundEstimates.reason,
      createdAt: refundEstimates.createdAt,
    })
    .from(refundEstimates)
    .orderBy(refundEstimates.claimId, desc(refundEstimates.createdAt));

export async function loadPipeline(now: Date): Promise<{
  orders: PipelineOrder[];
  /** Open orders whose refund is invoiced in full. */
  invoicedInFull: number;
}> {
  const { taxRatePercent, amountBasis } = invoicingConfig();
  const terms = {
    fee: payoutFeeConfig(),
    taxRatePercent,
    invoicedPart: amountBasis,
  };
  const today = todayBerlin(now);
  const all = (await loadOrders()).map((o) => pipelineOrder(o, terms, today));
  const orders = all.filter((o): o is PipelineOrder => !!o);
  return { orders, invoicedInFull: all.length - orders.length };
}
