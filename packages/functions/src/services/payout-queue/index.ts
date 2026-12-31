/**
 * Law-firm payout queue (platform brief Part 2 §5) — replaces the gsheet
 * "Übersicht Überweisungen".
 *
 * Visible: cases of the firm with a signed Zahlungserklärung (release row
 * status 'signed', review flag clear) and at least one open transfer line.
 * Lines are materialised from the release on first view (or when the
 * release flow calls `onReleased`). No address, date of birth or VSNR.
 */

import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { getPresignedUrl } from '../../utils/s3';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import {
  payoutDecisions,
  payoutReleases,
  UPLOAD_REJECTED,
} from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  lawFirmDebits,
  payoutLines,
  type InvoiceRow,
  type PayoutLineRow,
} from '../../drizzle/schema/payout-queue';
import { CONVERSION_PROVIDER } from '../payout-flow/providers';
import { InvoicingService } from '../invoicing';
import { payoutReleaseHolds } from '../../drizzle/schema/payout-holds';
import { claimPayoutColumns } from './claim-columns';
import { isDirectDrvRefund } from '../drv-pack/route';
import { round2 } from '../drv-pack/fee';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { isAdditionalRefund } from '../payout-flow/additional-award';
import { clientDueEur } from '../payout-flow/due';
import { readinessGated } from '../payout-flow/readiness';
import { StaffTaskSources } from '../staff-tasks/sources';
import { addDays, type IsoDate } from '../client-updates/schedule';
import { businessDayOnOrAfter, nextBusinessDay } from '../working-days';
import {
  atlaesAccount,
  collectionAccount,
  dailyTransferLimitEur,
  payoutFeeConfig,
} from './config';
import {
  planTransfers,
  proposeParts,
  splitProblem,
  type ProposedPart,
} from './forecast';
import {
  MISSING,
  bankAddressLine,
  buildPayoutLines,
  dayDe,
  exportCsv,
  partReference,
  stripPartReference,
  sumCheck,
  type ExportRow,
  type RouteCode,
} from './lines';
import { firmLineText } from './firm-text';
import { lineWasReplaced, lockForTransfer } from './transfer-lock';

export * from './lines';
export { FundsService } from './funds';

const DOWNLOAD_TTL_SECONDS = 15 * 60;

/** The portal shows its own German text for it (apps/admin portal/errors). */
const TRANSFER_CHANGED =
  'This transfer has changed since you opened the page. Check the amount in the refreshed queue before you record it.';

/** Mark paid on a case ATLAES has put on payout hold (route: 409). */
export class PayoutOnHoldError extends Error {
  constructor() {
    super(
      'This case is on hold at ATLAES. Do not transfer; if the transfer already went out, contact ATLAES.'
    );
    this.name = 'PayoutOnHoldError';
  }
}

/** A queue action the current state does not allow (route: 409). */
export class PayoutQueueError extends Error {
  constructor(
    message: string,
    readonly code: 'over_limit' | 'conflict' = 'conflict'
  ) {
    super(message);
    this.name = 'PayoutQueueError';
  }
}

export interface QueueLine {
  id: string;
  kind: 'atlaes' | 'client';
  recipient: string;
  amount: number;
  account: string;
  bic: string | null;
  bank: string | null;
  transferMethod: string;
  reference: string;
  currency: string | null;
  route: string | null;
  /** SWIFT: the receiving bank's address. */
  bankAddress: string | null;
  status: 'open' | 'paid';
  paidOn: string | null;
  remarks: string | null;
  /** Split transfer: "Part 1 of 2". */
  part: number;
  parts: number;
  plannedOn: string | null;
  /** Day the transfer fits the daily limit, and what it leaves free. */
  forecast: { date: string; leftAfter: number } | null;
  /** Over the daily limit: the transfers to confirm first. */
  proposal: ProposedPart[] | null;
  /** Needs more than two days: ATLAES sets the plan. */
  needsPlan: boolean;
}

export interface QueueCase {
  claimId: string;
  releaseId: string;
  clientName: string;
  zeSignedAt: string | null;
  invoiceNumber: string | null;
  valueDate: string;
  totalReceived: number;
  lawFirmFee: number;
  atlaesShare: number;
  sumOk: boolean;
  hasZe: boolean;
  hasBescheid: boolean;
  /** ATLAES payout hold: the firm must not transfer; Mark paid is refused. */
  onHold: boolean;
  /** Why, in German; null = no reason was given for the firm. */
  holdReason: string | null;
  /** The client signed a new instruction in place of an earlier one. */
  instructionChanged: boolean;
  /** "Priority payout requested" by ATLAES: queued ahead (v1.6 §5). */
  priority: boolean;
  /** Client amount and how much of it has been sent. */
  clientAmount: number;
  clientSent: number;
  lines: QueueLine[];
}

export interface QueueDebit {
  id: string;
  paidOn: string;
  amount: number;
  note: string | null;
}

export interface QueueView {
  cases: QueueCase[];
  /** Queue transfers and other debits recorded for today (Berlin). */
  paidTodayEur: number;
  otherDebitsTodayEur: number;
  remainingTodayEur: number;
  dailyLimitEur: number;
  today: string;
  /** The next working day after today and what is free on it. */
  nextDay: { date: string; freeEur: number; plannedEur: number };
  /** Recent days with more recorded than the limit allows. */
  overruns: { date: string; totalEur: number }[];
  /** Other debits, today and later. */
  debits: QueueDebit[];
  /** Transfers recorded lately, so a wrong entry can be corrected. */
  recent: RecentTransfer[];
}

export interface RecentTransfer {
  id: string;
  clientName: string;
  kind: 'atlaes' | 'client';
  part: number;
  parts: number;
  amount: number;
  paidOn: string;
}

const RECENT_DAYS = 14;

const OVERRUN_LOOKBACK_DAYS = 30;
const todayIso = () => todayBerlin();
const n = (v: string | number | null | undefined) =>
  v == null ? 0 : Number(v);
const nameOf = (c: { firstName: string | null; lastName: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ').trim() || '—';

function queueLine(
  l: PayoutLineRow,
  invoice: InvoiceRow | null,
  bankAddress: string | null
): QueueLine {
  const remarks = [l.remarks];
  if (
    l.kind === 'atlaes' &&
    l.status === 'paid' &&
    invoice?.status === 'paid'
  ) {
    remarks.push(
      invoice.providerPaidSyncedAt || invoice.provider === 'lexoffice'
        ? 'Invoice set to paid (Lexoffice)'
        : 'Invoice set to paid'
    );
  }
  return {
    id: l.id,
    kind: l.kind as QueueLine['kind'],
    recipient: firmLineText(l.recipient),
    amount: n(l.amount),
    account: firmLineText(l.account),
    bic: l.bic,
    bank: l.bank,
    transferMethod: l.transferMethod,
    reference: firmLineText(l.reference),
    currency: l.currency,
    route: l.route,
    bankAddress,
    status: l.status as QueueLine['status'],
    paidOn: l.paidOn,
    remarks: firmLineText(remarks.filter(Boolean).join(' · ') || null),
    part: l.part,
    parts: l.parts,
    plannedOn: l.plannedOn,
    forecast: null,
    proposal: null,
    needsPlan: false,
  };
}

export class PayoutQueueService {
  /**
   * Create the transfer lines for a signed release (idempotent). Called
   * from the queue listing; the release flow may also call it right after
   * signing.
   */
  static async onReleased(releaseId: string): Promise<PayoutLineRow[]> {
    const existing = await db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.payoutReleaseId, releaseId));
    // After a bank change only the transfer to ATLAES is still there.
    if (existing.some((l) => l.kind === 'client')) return existing;

    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!release || release.status !== 'signed') return [];
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, release.claimId))
      .limit(1);
    if (!claim) return [];
    // Direct client submission: no transfer queue for this route (a
    // release left from before a route change never produces lines).
    if (isDirectDrvRefund(claim)) {
      logger.warn('Payout queue: direct-route claim, no lines created', {
        claimId: claim.id,
        releaseId,
      });
      return [];
    }
    // "Payout details need review" (changed IBAN, third-party holder, …)
    // holds the transfer until ATLAES clears it. Checked here, not only in
    // the queue listing, because signing calls this directly: the lines
    // (and with them E3 "added to the payout queue") must not exist before
    // the review is cleared. clearReview queues the release afterwards.
    if (
      claim.payoutDetailsReviewRequired ||
      (release.reviewRequired && !release.reviewClearedAt)
    ) {
      logger.info('Payout queue: release waits for the details review', {
        claimId: claim.id,
        releaseId,
      });
      return [];
    }
    // ATLAES payout hold: same rule, no lines while it is set.
    // setPayoutHold queues the signed releases when the hold is cleared.
    if (claim.payoutHoldAt || release.heldAt) {
      logger.info('Payout queue: release waits for the payout hold', {
        claimId: claim.id,
        releaseId,
      });
      return [];
    }

    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.payoutReleaseId, release.id))
      .limit(1);

    const invoiceNumber =
      release.invoiceNumber ??
      (receipt ? await this.invoiceNumberForReceipt(receipt.id) : null);
    const route = (release.route as RouteCode | null) ?? null;

    const drafts = buildPayoutLines({
      clientName: nameOf(claim),
      figures: {
        amountReceived: n(release.amountReceivedEur),
        fee: n(release.feeEur),
        feeCapped: release.feeCapped,
        smallRefund: release.smallRefund,
        lawFirmFee: n(release.lawFirmFeeEur),
        atlaesShare: n(release.atlaesShareEur),
        // Less after a payment that came back short (due.ts).
        clientAmount: clientDueEur(release),
        deregistrationSurcharge: n(release.deregistrationSurchargeEur),
        additional: isAdditionalRefund(release),
        invoiceNumber,
        route,
        account: release.account ?? null,
      },
      atlaes: await atlaesAccount(),
      feeCapEur: release.feeConfig?.capEur ?? payoutFeeConfig().capEur,
      // Route B pays into the SummitFX (TransferMate) collection account.
      collectionAccount:
        route === 'B' ? await collectionAccount('summitfx_collection') : null,
      providerName: CONVERSION_PROVIDER,
    });

    const rows = await db.transaction(async (tx) => {
      // The account above is only right for the instruction it was read from.
      const now = await lockForTransfer(tx, release.id);
      if (
        !now.signed ||
        now.held ||
        now.instructionVersion !== release.instructionVersion
      )
        return null;
      return tx
        .insert(payoutLines)
        .values(
          drafts.map((d) => ({
            claimId: claim.id,
            payoutReleaseId: release.id,
            fundsReceiptId: receipt?.id ?? null,
            lawFirmId: claim.lawFirmId,
            kind: d.kind,
            route: d.route,
            recipient: d.recipient,
            amount: d.amount.toFixed(2),
            account: d.account,
            bic: d.bic,
            bank: d.bank,
            transferMethod: d.transferMethod,
            reference: d.reference,
            currency: d.currency,
            remarks: d.remarks,
          }))
        )
        .onConflictDoNothing()
        .returning();
    });
    if (!rows) return [];
    if (receipt && !receipt.releasedAt) {
      await db
        .update(fundsReceipts)
        .set({ releasedAt: new Date() })
        .where(eq(fundsReceipts.id, receipt.id));
    }
    return db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.payoutReleaseId, releaseId));
  }

  private static async invoiceNumberForReceipt(receiptId: string) {
    const [inv] = await db
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.fundsReceiptId, receiptId),
          eq(invoices.kind, 'invoice')
        )
      )
      .orderBy(desc(invoices.createdAt))
      .limit(1);
    return inv && inv.status !== 'cancelled' ? inv.invoiceNumber : null;
  }

  /** Signed, review-cleared releases of the firm without lines yet. */
  private static async materialiseForFirm(firmId: string): Promise<void> {
    const pending = await db
      .select({ id: payoutReleases.id })
      .from(payoutReleases)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
      .where(
        and(
          eq(claimsTable.lawFirmId, firmId),
          eq(payoutReleases.status, 'signed'),
          // "payout details need review" blocks the queue until cleared.
          eq(claimsTable.payoutDetailsReviewRequired, false),
          isNull(claimsTable.payoutHoldAt),
          isNull(payoutReleases.heldAt),
          sql`(${payoutReleases.reviewRequired} = false OR ${payoutReleases.reviewClearedAt} IS NOT NULL)`,
          sql`NOT EXISTS (SELECT 1 FROM ${payoutLines} pl WHERE pl.payout_release_id = ${payoutReleases.id} AND pl.kind = 'client')`
        )
      );
    for (const r of pending) {
      try {
        await this.onReleased(r.id);
      } catch (error) {
        logger.error('[PayoutQueue] line creation failed', toErrorMeta(error));
      }
    }
  }

  /** Recorded debits per actual transfer date, each counted once. */
  private static async usage(
    firmId: string,
    from: IsoDate,
    tx: Pick<typeof db, 'select'> = db
  ): Promise<{ queue: Map<string, number>; other: QueueDebit[] }> {
    const rows = await tx
      .select({
        paidOn: payoutLines.paidOn,
        total: sql<string>`SUM(${payoutLines.amount})`,
      })
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.lawFirmId, firmId),
          eq(payoutLines.status, 'paid'),
          gte(payoutLines.paidOn, from)
        )
      )
      .groupBy(payoutLines.paidOn);
    const debits = await tx
      .select()
      .from(lawFirmDebits)
      .where(
        and(
          eq(lawFirmDebits.lawFirmId, firmId),
          isNull(lawFirmDebits.removedAt),
          gte(lawFirmDebits.paidOn, from)
        )
      )
      .orderBy(asc(lawFirmDebits.paidOn), asc(lawFirmDebits.createdAt));
    return {
      queue: new Map(rows.map((r) => [r.paidOn as string, n(r.total)])),
      other: debits.map((d) => ({
        id: d.id,
        paidOn: d.paidOn,
        amount: n(d.amount),
        note: d.note,
      })),
    };
  }

  static async paidTodayEur(
    firmId: string,
    today = todayIso(),
    /** Inside a transaction: its own connection, never a second one. */
    tx: Pick<typeof db, 'select'> = db
  ): Promise<number> {
    const { queue, other } = await this.usage(firmId, today, tx);
    return round2(
      (queue.get(today) ?? 0) +
        other
          .filter((d) => d.paidOn === today)
          .reduce((sum, d) => sum + d.amount, 0)
    );
  }

  static async listQueue(
    firmId: string,
    today: IsoDate = todayIso()
  ): Promise<QueueView> {
    await this.materialiseForFirm(firmId);

    // Releases with at least one open line.
    const openReleaseIds = (
      await db
        .selectDistinct({ id: payoutLines.payoutReleaseId })
        .from(payoutLines)
        .where(
          and(eq(payoutLines.lawFirmId, firmId), eq(payoutLines.status, 'open'))
        )
    ).map((r) => r.id);

    const cases: QueueCase[] = [];
    if (openReleaseIds.length) {
      const releases = await db
        .select()
        .from(payoutReleases)
        .where(inArray(payoutReleases.id, openReleaseIds))
        // v1.6 §5: priority requests first, then the oldest signature;
        // the release id breaks exact ties.
        .orderBy(
          sql`${payoutReleases.priorityRequestedAt} IS NULL`,
          asc(payoutReleases.signedAt),
          asc(payoutReleases.id)
        );
      const claimIds = [...new Set(releases.map((r) => r.claimId))];
      const claimRows = await db
        .select({
          id: claimsTable.id,
          firstName: claimsTable.firstName,
          lastName: claimsTable.lastName,
          payoutZeS3Key: claimsTable.payoutZeS3Key,
          payoutHoldAt: claimsTable.payoutHoldAt,
        })
        .from(claimsTable)
        .where(inArray(claimsTable.id, claimIds));
      const heldIds = releases.filter((r) => r.heldAt).map((r) => r.id);
      const firmReasons = new Map(
        heldIds.length
          ? (
              await db
                .select({
                  releaseId: payoutReleaseHolds.releaseId,
                  reason: payoutReleaseHolds.firmReason,
                })
                .from(payoutReleaseHolds)
                .where(
                  and(
                    inArray(payoutReleaseHolds.releaseId, heldIds),
                    isNull(payoutReleaseHolds.liftedAt)
                  )
                )
            ).map((h) => [h.releaseId, h.reason])
          : []
      );
      const lines = await db
        .select()
        .from(payoutLines)
        .where(inArray(payoutLines.payoutReleaseId, openReleaseIds))
        .orderBy(asc(payoutLines.part));
      const receiptIds = lines
        .map((l) => l.fundsReceiptId)
        .filter(Boolean) as string[];
      const invoiceRows = receiptIds.length
        ? await db
            .select()
            .from(invoices)
            .where(
              and(
                inArray(invoices.fundsReceiptId, receiptIds),
                eq(invoices.kind, 'invoice')
              )
            )
        : [];
      const bescheidClaims = new Set(
        (
          await db
            .selectDistinct({ claimId: payoutDecisions.claimId })
            .from(payoutDecisions)
            .where(
              and(
                inArray(payoutDecisions.claimId, claimIds),
                isNotNull(payoutDecisions.publishedAt),
                isNotNull(payoutDecisions.documentId)
              )
            )
        ).map((r) => r.claimId)
      );

      for (const r of releases) {
        const claim = claimRows.find((c) => c.id === r.claimId);
        // The client's payment (or its funding) first, then ATLAES.
        const rl = lines
          .filter((l) => l.payoutReleaseId === r.id)
          .sort((a, b) =>
            a.kind === b.kind ? a.part - b.part : a.kind === 'client' ? -1 : 1
          );
        const clientLines = rl.filter((l) => l.kind === 'client');
        const address =
          r.route === 'C' && r.account ? bankAddressLine(r.account) : null;
        const inv =
          invoiceRows
            .filter((i) =>
              rl.some((l) => l.fundsReceiptId === i.fundsReceiptId)
            )
            .sort(
              (a, b) =>
                (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)
            )[0] ?? null;
        const figures = {
          amountReceived: n(r.amountReceivedEur),
          lawFirmFee: n(r.lawFirmFeeEur),
          atlaesShare: n(r.atlaesShareEur),
          clientAmount: n(r.clientAmountEur),
        };
        cases.push({
          claimId: r.claimId,
          releaseId: r.id,
          clientName: claim ? nameOf(claim) : '—',
          zeSignedAt: r.signedAt ? r.signedAt.toISOString() : null,
          invoiceNumber: r.invoiceNumber ?? inv?.invoiceNumber ?? null,
          valueDate: r.valueDate,
          totalReceived: figures.amountReceived,
          lawFirmFee: figures.lawFirmFee,
          atlaesShare: figures.atlaesShare,
          sumOk: sumCheck(figures),
          hasZe: !!r.zeS3Key,
          hasBescheid: bescheidClaims.has(r.claimId),
          onHold: !!claim?.payoutHoldAt || !!r.heldAt,
          holdReason: firmReasons.get(r.id) ?? null,
          instructionChanged: r.instructionVersion > 1,
          priority: !!r.priorityRequestedAt,
          clientAmount: clientDueEur(r),
          clientSent: round2(
            clientLines
              .filter((l) => l.status === 'paid')
              .reduce((sum, l) => sum + n(l.amount), 0)
          ),
          lines: rl.map((l) =>
            queueLine(
              l,
              l.kind === 'atlaes' ? inv : null,
              l.kind === 'client' ? address || null : null
            )
          ),
        });
      }
    }

    const limit = dailyTransferLimitEur();
    const closures = await OpsSettingsService.closures();
    const { queue, other } = await this.usage(
      firmId,
      addDays(today, -OVERRUN_LOOKBACK_DAYS)
    );
    const used = new Map(queue);
    for (const d of other)
      used.set(d.paidOn, round2((used.get(d.paidOn) ?? 0) + d.amount));

    const missing = new Set<string>(Object.values(MISSING));
    const open = cases.flatMap((c) =>
      c.lines
        .filter((l) => l.status === 'open')
        .map((l) => ({ c, l, blocked: c.onHold || missing.has(l.account) }))
    );
    for (const { l } of open)
      l.needsPlan = l.parts === 1 && l.amount > 2 * limit;
    const plan = planTransfers({
      today,
      limit,
      closures,
      usedByDate: used,
      lines: open.map(({ c, l, blocked }) => ({
        id: l.id,
        amount: l.amount,
        blocked: blocked || l.needsPlan,
        part:
          l.parts > 1 && l.plannedOn
            ? { releaseId: c.releaseId, number: l.part, plannedOn: l.plannedOn }
            : null,
      })),
    });
    const next = nextBusinessDay(today, closures);
    let plannedNext = 0;
    for (const { l } of open) {
      const f = plan.get(l.id);
      if (!f) continue;
      l.forecast = { date: f.date, leftAfter: f.leftAfter };
      l.proposal = f.proposal ?? null;
      for (const p of f.proposal ?? [{ amount: l.amount, date: f.date }])
        if (p.date === next) plannedNext = round2(plannedNext + p.amount);
    }

    const usedOn = (d: string) => used.get(d) ?? 0;
    return {
      cases,
      paidTodayEur: usedOn(today),
      otherDebitsTodayEur: round2(
        other
          .filter((d) => d.paidOn === today)
          .reduce((sum, d) => sum + d.amount, 0)
      ),
      remainingTodayEur: round2(Math.max(0, limit - usedOn(today))),
      dailyLimitEur: limit,
      today,
      nextDay: {
        date: next,
        freeEur: round2(Math.max(0, limit - usedOn(next))),
        plannedEur: plannedNext,
      },
      overruns: [...used]
        .filter(([, total]) => total > limit)
        .sort(([a], [b]) => (a < b ? 1 : -1))
        .map(([date, totalEur]) => ({ date, totalEur })),
      debits: other.filter((d) => d.paidOn >= today),
      recent: await this.recentTransfers(firmId, addDays(today, -RECENT_DAYS)),
    };
  }

  private static async recentTransfers(
    firmId: string,
    from: IsoDate
  ): Promise<RecentTransfer[]> {
    const rows = await db
      .select({
        line: payoutLines,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
      })
      .from(payoutLines)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutLines.claimId))
      .where(
        and(
          eq(payoutLines.lawFirmId, firmId),
          eq(payoutLines.status, 'paid'),
          gte(payoutLines.paidOn, from)
        )
      )
      .orderBy(desc(payoutLines.paidOn), desc(payoutLines.paidAt))
      .limit(100);
    return rows.map(({ line, ...claim }) => ({
      id: line.id,
      clientName: nameOf(claim),
      kind: line.kind as RecentTransfer['kind'],
      part: line.part,
      parts: line.parts,
      amount: n(line.amount),
      paidOn: line.paidOn as string,
    }));
  }

  /**
   * The day the last open client transfer of each signed release fits the
   * plan, for the CS follow-up. Internal.
   */
  static async forecastByRelease(
    firmId: string,
    today: IsoDate = todayIso()
  ): Promise<Map<string, IsoDate>> {
    const out = new Map<string, IsoDate>();
    for (const c of (await this.listQueue(firmId, today)).cases) {
      const days = c.lines
        .filter((l) => l.kind === 'client' && l.status === 'open')
        .map(
          (l) => l.proposal?.[l.proposal.length - 1].date ?? l.forecast?.date
        );
      if (!days.length || days.some((d) => !d)) continue;
      out.set(c.releaseId, (days as string[]).sort()[days.length - 1]);
    }
    return out;
  }

  // ---------------- split transfers ----------------

  /**
   * Replaces a client transfer over the daily limit with parts on separate
   * banking days, under the same signed instruction. The first part takes
   * over the original line, so the whole amount is never payable next to
   * its parts. The firm confirms two parts; more need ATLAES (`staff`).
   */
  static async splitLine(input: {
    /** The firm's own line; staff pass the release instead. */
    firmId?: string;
    lineId?: string;
    releaseId?: string;
    /** Omitted by staff: the proposed plan. */
    parts?: ProposedPart[];
    staff?: boolean;
    actorId: string;
    ip?: string | null;
    today?: IsoDate;
  }): Promise<PayoutLineRow[]> {
    const limit = dailyTransferLimitEur();
    const closures = await OpsSettingsService.closures();
    const today = input.today ?? todayIso();
    return db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(payoutLines)
        .where(
          input.lineId
            ? and(
                eq(payoutLines.id, input.lineId),
                eq(payoutLines.kind, 'client'),
                input.firmId
                  ? eq(payoutLines.lawFirmId, input.firmId)
                  : undefined
              )
            : and(
                eq(payoutLines.payoutReleaseId, input.releaseId ?? ''),
                eq(payoutLines.kind, 'client'),
                eq(payoutLines.part, 1)
              )
        )
        .limit(1);
      if (!target) throw new Error('Line not found');
      const state = await lockForTransfer(tx, target.payoutReleaseId);
      if (state.held) throw new PayoutOnHoldError();
      if (!state.signed) throw new PayoutQueueError(TRANSFER_CHANGED);
      const lines = await tx
        .select()
        .from(payoutLines)
        .where(
          and(
            eq(payoutLines.payoutReleaseId, target.payoutReleaseId),
            eq(payoutLines.kind, 'client')
          )
        )
        .orderBy(asc(payoutLines.part))
        .for('update');
      if (!lines.length || lines.some((l) => l.status !== 'open'))
        throw new PayoutQueueError(
          'Part of this payout has already been sent. Refresh the page.'
        );
      const total = round2(lines.reduce((sum, l) => sum + n(l.amount), 0));
      if (total <= limit)
        throw new PayoutQueueError(
          'This transfer fits the daily limit and stays one payment.'
        );
      if (total > 2 * limit && !input.staff)
        throw new PayoutQueueError(
          'This amount needs more than two days. ATLAES sets the plan for it.'
        );
      const parts =
        input.parts ??
        proposeParts(
          total,
          businessDayOnOrAfter(today, closures),
          limit,
          closures
        ) ??
        [];
      const problem = splitProblem(parts, total, limit, closures, today);
      if (problem) throw new PayoutQueueError(problem);
      if (parts.length > 2 && !input.staff)
        throw new PayoutQueueError('Use two transfers.');

      const [first, ...rest] = lines;
      const base = stripPartReference(first.reference);
      // A conversion provider matches the credit by its own reference, so
      // that one stays as it is.
      const reference = (i: number) =>
        first.route === 'B'
          ? first.reference
          : partReference(base, i + 1, parts.length);
      if (rest.length)
        await tx.delete(payoutLines).where(
          inArray(
            payoutLines.id,
            rest.map((l) => l.id)
          )
        );
      const saved: PayoutLineRow[] = [];
      for (const [i, p] of parts.entries()) {
        const set = {
          amount: p.amount.toFixed(2),
          part: i + 1,
          parts: parts.length,
          plannedOn: p.date,
          reference: reference(i),
        };
        const { id: _id, createdAt: _createdAt, ...copy } = first;
        const [row] =
          i === 0
            ? await tx
                .update(payoutLines)
                .set(set)
                .where(eq(payoutLines.id, first.id))
                .returning()
            : await tx
                .insert(payoutLines)
                .values({ ...copy, ...set })
                .returning();
        saved.push(row);
      }
      await tx.insert(auditLogs).values({
        userId: input.actorId,
        action: 'payout_line_split',
        resource: 'claim',
        resourceId: first.claimId,
        details: {
          releaseId: first.payoutReleaseId,
          total,
          staff: !!input.staff,
          parts: saved.map((l) => ({
            lineId: l.id,
            part: l.part,
            amount: l.amount,
            plannedOn: l.plannedOn,
          })),
        },
        ipAddress: input.ip ?? null,
      });
      return saved;
    });
  }

  // ---------------- other debits ----------------

  static async addDebit(input: {
    firmId: string;
    paidOn: IsoDate;
    amount: number;
    note: string | null;
    actorId: string;
    ip?: string | null;
  }): Promise<void> {
    if (!(input.amount > 0)) throw new Error('Invalid amount');
    const [row] = await db
      .insert(lawFirmDebits)
      .values({
        lawFirmId: input.firmId,
        paidOn: input.paidOn,
        amount: input.amount.toFixed(2),
        note: input.note?.trim() || null,
        createdBy: input.actorId,
      })
      .returning();
    await this.auditDebit('law_firm_debit_recorded', input, row);
  }

  static async removeDebit(input: {
    firmId: string;
    id: string;
    actorId: string;
    ip?: string | null;
  }): Promise<void> {
    const [row] = await db
      .update(lawFirmDebits)
      .set({ removedAt: new Date(), removedBy: input.actorId })
      .where(
        and(
          eq(lawFirmDebits.id, input.id),
          eq(lawFirmDebits.lawFirmId, input.firmId),
          isNull(lawFirmDebits.removedAt)
        )
      )
      .returning();
    if (!row) throw new Error('Debit not found');
    await this.auditDebit('law_firm_debit_removed', input, row);
  }

  private static async auditDebit(
    action: string,
    input: { firmId: string; actorId: string; ip?: string | null },
    row: typeof lawFirmDebits.$inferSelect
  ): Promise<void> {
    await db.insert(auditLogs).values({
      userId: input.actorId,
      action,
      resource: 'law_firm',
      resourceId: input.firmId,
      details: { id: row.id, paidOn: row.paidOn, amount: row.amount },
      ipAddress: input.ip ?? null,
    });
  }

  // ---------------- priority request (staff) ----------------

  /**
   * "Priority payout requested" for one payout; `reason` null clears it.
   * Shown to the firm next to the case. Order, limit and checks stay.
   */
  static async setPriority(
    releaseId: string,
    reason: string | null,
    actorId: string
  ): Promise<void> {
    const text = reason?.trim() || null;
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!r || r.status === 'cancelled') throw new Error('Release not found');
    if (text) {
      const lines = await db
        .select({ status: payoutLines.status })
        .from(payoutLines)
        .where(
          and(
            eq(payoutLines.payoutReleaseId, releaseId),
            eq(payoutLines.kind, 'client')
          )
        );
      if (lines.length && lines.every((l) => l.status === 'paid'))
        throw new PayoutQueueError('This payout has already been sent.');
    } else if (!r.priorityRequestedAt) return;
    await db
      .update(payoutReleases)
      .set({
        priorityRequestedAt: text ? new Date() : null,
        priorityRequestedBy: text ? actorId : null,
        priorityReason: text,
        updatedAt: new Date(),
      })
      .where(eq(payoutReleases.id, releaseId));
    await db.insert(auditLogs).values({
      userId: actorId,
      action: text ? 'payout_priority_requested' : 'payout_priority_cleared',
      resource: 'claim',
      resourceId: r.claimId,
      details: { releaseId, reason: text ?? r.priorityReason },
    });
  }

  /** A refused "Mark paid" may mean that money left: staff must know. */
  private static async reportRefused(
    input: { firmId: string; lineId: string; actorId: string },
    paidOn: string
  ): Promise<void> {
    try {
      const { TransferReportService } =
        await import('../payout-flow/transfer-reports');
      await TransferReportService.record({
        firmId: input.firmId,
        lineId: input.lineId,
        actorId: input.actorId,
        paidOn,
      });
    } catch (error) {
      logger.error('[PayoutQueue] refused transfer not reported', {
        lineId: input.lineId,
        ...toErrorMeta(error),
      });
    }
  }

  /** "Mark paid" (brief §5): date defaults to today, editable. */
  static async markLinePaid(input: {
    firmId: string;
    lineId: string;
    paidOn?: string | null;
    /** What the firm saw and transferred; refused if the line changed. */
    seen?: { amount: number; part: number; parts: number };
    /** The day goes over the limit and the firm confirmed it did. */
    confirmOverrun?: boolean;
    /**
     * A manager records a transfer that had gone out before the hold
     * (payout-flow/bank-change.ts, reconcile). Never from the portal.
     */
    duringHold?: boolean;
    actorId: string;
    ip?: string | null;
  }): Promise<{
    line: PayoutLineRow;
    caseClosed: boolean;
    invoicePaid: boolean;
  }> {
    const paidOn = input.paidOn || todayIso();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw new Error('Invalid date');
    if (paidOn > todayIso())
      throw new Error('Invalid date: the transfer date is in the future');
    const [line] = await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.id, input.lineId),
          eq(payoutLines.lawFirmId, input.firmId)
        )
      )
      .limit(1);
    if (!line) {
      if (await lineWasReplaced(input.lineId)) {
        await this.reportRefused(input, paidOn);
        throw new PayoutQueueError(TRANSFER_CHANGED);
      }
      throw new Error('Line not found');
    }
    if (line.status === 'paid') {
      return { line, caseClosed: false, invoicePaid: false };
    }
    const [rel] = await db
      .select({
        signedAt: payoutReleases.signedAt,
        heldAt: payoutReleases.heldAt,
        claim: claimsTable,
      })
      .from(payoutReleases)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
      .where(eq(payoutReleases.id, line.payoutReleaseId))
      .limit(1);
    // GPR, before the other checks: whatever else is wrong with the entry,
    // the firm says that money left while it should not.
    if (
      !input.duringHold &&
      rel &&
      (rel.heldAt || rel.claim.payoutHoldAt) &&
      readinessGated(rel.claim)
    ) {
      await this.reportRefused(input, paidOn);
      throw new PayoutOnHoldError();
    }
    // v1.6 §2: an actual date from the signature through today (Berlin).
    if (rel?.signedAt && paidOn < todayBerlin(rel.signedAt))
      throw new PayoutQueueError(
        'The transfer date is before the client signed the payment instruction. Enter the date you actually sent it.'
      );
    const changed = () => new PayoutQueueError(TRANSFER_CHANGED);
    if (
      input.seen &&
      (round2(input.seen.amount) !== round2(n(line.amount)) ||
        input.seen.part !== line.part ||
        input.seen.parts !== line.parts)
    )
      throw changed();
    const limit = dailyTransferLimitEur();
    if (n(line.amount) > limit)
      throw new PayoutQueueError(
        'This amount is over the daily limit. Confirm the separate transfers first.'
      );
    if (line.part > 1) {
      const earlier = await db
        .select({ status: payoutLines.status })
        .from(payoutLines)
        .where(
          and(
            eq(payoutLines.payoutReleaseId, line.payoutReleaseId),
            eq(payoutLines.kind, line.kind),
            lt(payoutLines.part, line.part)
          )
        );
      if (earlier.some((l) => l.status !== 'paid'))
        throw new PayoutQueueError('Record the earlier part first.');
    }
    // v1.6 §5: two saves for the same firm and day are taken one after the
    // other, so the capacity check and the save cannot both pass on the
    // same free euros. The lock ends with the transaction.
    const save = db.transaction(async (tx) => {
      const state = await lockForTransfer(tx, line.payoutReleaseId);
      if (state.held && !input.duringHold) throw new PayoutOnHoldError();
      if (!state.signed) throw changed();
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`payout-day:${input.firmId}:${paidOn}`}))`
      );
      const after = round2(
        (await this.paidTodayEur(input.firmId, paidOn, tx)) + n(line.amount)
      );
      if (after > limit && !input.confirmOverrun)
        throw new PayoutQueueError(
          `This would bring ${paidOn} to EUR ${after.toFixed(2)}, over the daily limit. Check the date, or confirm that the transfer went out on that day.`,
          'over_limit'
        );
      const [updated] = await tx
        .update(payoutLines)
        .set({
          status: 'paid',
          paidOn,
          paidBy: input.actorId,
          paidAt: new Date(),
        })
        .where(
          and(
            eq(payoutLines.id, line.id),
            eq(payoutLines.status, 'open'),
            // Not split again since it was read.
            eq(payoutLines.amount, line.amount),
            eq(payoutLines.part, line.part),
            eq(payoutLines.parts, line.parts)
          )
        )
        .returning();
      return { after, updated };
    });
    const { after, updated } = await save.catch(async (error: unknown) => {
      // Held at this very moment.
      if (error instanceof PayoutOnHoldError)
        await this.reportRefused(input, paidOn);
      throw error;
    });
    if (!updated) {
      const [fresh] = await db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.id, line.id));
      if (!fresh && (await lineWasReplaced(line.id)))
        await this.reportRefused(input, paidOn);
      if (fresh?.status !== 'paid') throw changed();
      return { line: fresh, caseClosed: false, invoicePaid: false };
    }

    await db.insert(auditLogs).values({
      userId: input.actorId,
      action: 'payout_line_paid',
      resource: 'claim',
      resourceId: line.claimId,
      details: {
        lineId: line.id,
        kind: line.kind,
        amount: line.amount,
        recipient: line.recipient,
        reference: line.reference,
        part: line.part,
        parts: line.parts,
        paidOn,
        ...(after > limit ? { overLimit: after } : {}),
      },
      ipAddress: input.ip ?? null,
    });

    // The hold is over and the firm records it again: its report is settled.
    if (!input.duringHold) {
      const { TransferReportService } =
        await import('../payout-flow/transfer-reports');
      const settled = await TransferReportService.close(
        [line.id],
        { outcome: 'sent', note: 'Recorded by the law firm' },
        input.actorId
      );
      if (settled.length)
        await StaffTaskSources.payoutAlertsChanged(db, line.claimId);
    }

    let invoicePaid = false;
    if (line.kind === 'atlaes') {
      try {
        const inv = await this.invoiceForLine(line);
        if (inv) {
          await InvoicingService.markPaid(inv.id, paidOn, input.actorId);
          invoicePaid = true;
        }
      } catch (error) {
        logger.error('[PayoutQueue] invoice paid failed', toErrorMeta(error));
      }
    }
    // E3/E4A/E4B scheduling: Katja's transfer of the client amount is the
    // payment (route A/C) or the TransferMate funding (route B).
    if (line.kind === 'client') {
      // Route B: this only funds the payment partner.
      if (line.route !== 'B') {
        const { PayoutConfirmationService } =
          await import('../payout-flow/confirmations');
        await PayoutConfirmationService.onClientTransferSent(
          line.payoutReleaseId,
          line.part
        );
        // v1.6 §1–§2: after the final part, the platform saves the payment
        // summary; the planner e-mails the client once it is ready.
        try {
          const { PayoutSummaryService } =
            await import('../payout-flow/summary');
          await PayoutSummaryService.onDispatched(line.payoutReleaseId, {
            id: input.actorId,
          });
        } catch (error) {
          logger.error(
            '[PayoutQueue] payment summary failed',
            toErrorMeta(error)
          );
        }
      }
      const { PayoutEmailService } = await import('../payout-emails');
      await PayoutEmailService.run(line.claimId);
      const [left] = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(payoutLines)
        .where(
          and(
            eq(payoutLines.payoutReleaseId, line.payoutReleaseId),
            eq(payoutLines.kind, 'client'),
            eq(payoutLines.status, 'open')
          )
        );
      // The request has done its job once the client's payment is out.
      if ((left?.c ?? 0) === 0)
        await this.setPriority(line.payoutReleaseId, null, input.actorId);
    }

    const [open] = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.claimId, line.claimId),
          eq(payoutLines.status, 'open')
        )
      );
    // A held release can have no transfer in the queue and still be unpaid.
    // With one, nothing is open any more, so it has been paid.
    const [held] = await db
      .select({ id: payoutReleases.id })
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.claimId, line.claimId),
          ne(payoutReleases.status, 'cancelled'),
          isNotNull(payoutReleases.heldAt),
          notExists(
            db
              .select({ id: payoutLines.id })
              .from(payoutLines)
              .where(
                and(
                  eq(payoutLines.payoutReleaseId, payoutReleases.id),
                  eq(payoutLines.kind, 'client')
                )
              )
          )
        )
      )
      .limit(1);
    const caseClosed = (open?.c ?? 0) === 0 && !held;
    if (caseClosed) {
      await db
        .update(claimPayoutColumns)
        .set({ paidOutAt: new Date(), updatedAt: new Date() })
        .where(eq(claimPayoutColumns.id, line.claimId));
      await db.insert(auditLogs).values({
        userId: input.actorId,
        action: 'paid_out',
        resource: 'claim',
        resourceId: line.claimId,
        details: { lastLineId: line.id, paidOn },
      });
    }
    return { line: updated, caseClosed, invoicePaid };
  }

  /**
   * Corrects a recorded transfer: another date, or `paidOn` null when it
   * did not go out or came back. The line is then open again and ATLAES
   * gets a task, because the client or the invoice may already show it as
   * paid.
   */
  static async correctLine(input: {
    firmId: string;
    lineId: string;
    paidOn: string | null;
    reason: string;
    actorId: string;
    ip?: string | null;
  }): Promise<void> {
    const reason = input.reason.trim();
    if (!reason) throw new Error('Invalid reason: say what happened');
    if (input.paidOn && input.paidOn > todayIso())
      throw new Error('Invalid date: the transfer date is in the future');
    const [line] = await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.id, input.lineId),
          eq(payoutLines.lawFirmId, input.firmId)
        )
      )
      .limit(1);
    if (!line) throw new Error('Line not found');
    if (line.status !== 'paid')
      throw new PayoutQueueError('This transfer is not marked as paid.');
    if (!input.paidOn) {
      const later = await db
        .select({ status: payoutLines.status })
        .from(payoutLines)
        .where(
          and(
            eq(payoutLines.payoutReleaseId, line.payoutReleaseId),
            eq(payoutLines.kind, line.kind),
            gt(payoutLines.part, line.part)
          )
        );
      if (later.some((l) => l.status === 'paid'))
        throw new PayoutQueueError('Correct the later part first.');
    }
    // GPR: the client's payment is not simply open again. It is stopped,
    // and a manager decides on a new transfer (returned-payments.ts).
    if (!input.paidOn && line.kind === 'client') {
      const [c] = await db
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, line.claimId))
        .limit(1);
      if (c && readinessGated(c)) {
        const { ReturnedPaymentService } =
          await import('../payout-flow/returned-payments');
        await ReturnedPaymentService.record(
          line.claimId,
          line.payoutReleaseId,
          { reason, lineId: line.id, source: 'firm' },
          { id: input.actorId }
        ).catch((error: unknown) => {
          throw error instanceof Error && 'status' in error
            ? new PayoutQueueError(error.message)
            : error;
        });
        await db.insert(auditLogs).values({
          userId: input.actorId,
          action: 'payout_line_corrected',
          resource: 'claim',
          resourceId: line.claimId,
          details: {
            lineId: line.id,
            kind: line.kind,
            part: line.part,
            amount: line.amount,
            before: line.paidOn,
            after: null,
            reason,
          },
          ipAddress: input.ip ?? null,
        });
        return;
      }
    }
    await db
      .update(payoutLines)
      .set(
        input.paidOn
          ? { paidOn: input.paidOn }
          : { status: 'open', paidOn: null, paidBy: null, paidAt: null }
      )
      .where(eq(payoutLines.id, line.id));
    await db.insert(auditLogs).values({
      userId: input.actorId,
      action: 'payout_line_corrected',
      resource: 'claim',
      resourceId: line.claimId,
      details: {
        lineId: line.id,
        kind: line.kind,
        part: line.part,
        amount: line.amount,
        before: line.paidOn,
        after: input.paidOn,
        reason,
      },
      ipAddress: input.ip ?? null,
    });
    // v1.6 §3: a summary that shows the wrong transfer is withdrawn at
    // once; with a corrected date a new version replaces it.
    if (line.kind === 'client' && line.route !== 'B') {
      const { PayoutSummaryService } = await import('../payout-flow/summary');
      await PayoutSummaryService.withdraw(
        line.payoutReleaseId,
        `Transfer corrected by the law firm: ${reason}`,
        { id: input.actorId }
      );
      if (input.paidOn)
        await PayoutSummaryService.onDispatched(line.payoutReleaseId, {
          id: input.actorId,
        });
    }
    if (input.paidOn) return;
    await db
      .update(claimPayoutColumns)
      .set({ paidOutAt: null, updatedAt: new Date() })
      .where(eq(claimPayoutColumns.id, line.claimId));
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, line.claimId))
      .limit(1);
    const client = line.kind === 'client';
    if (client && line.route !== 'B') {
      const { PayoutConfirmationService } =
        await import('../payout-flow/confirmations');
      await PayoutConfirmationService.onClientLineReopened(
        line.payoutReleaseId,
        line.part,
        input.actorId
      );
    }
    const { PayoutEmailService } = await import('../payout-emails');
    await PayoutEmailService.openTask(
      { claim, managerEmail: null },
      {
        task: 'transfer_corrected',
        key: `transfer_corrected:${line.id}:${line.paidAt?.getTime() ?? 0}`,
        releaseId: line.payoutReleaseId,
        urgent: client,
        detail: `The law firm took back the transfer of EUR ${line.amount} to ${client ? 'the client' : 'ATLAES'} recorded for ${line.paidOn}: ${reason} ${
          client
            ? 'Check what the client has been told and update them.'
            : 'Check the invoice in Lexware; it may show as paid.'
        }`,
      }
    );
    if (client) await PayoutEmailService.run(line.claimId);
  }

  private static async invoiceForLine(
    line: PayoutLineRow
  ): Promise<InvoiceRow | null> {
    if (line.fundsReceiptId) {
      const [inv] = await db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.fundsReceiptId, line.fundsReceiptId),
            eq(invoices.kind, 'invoice')
          )
        )
        .orderBy(desc(invoices.createdAt))
        .limit(1);
      if (inv && inv.status !== 'cancelled') return inv;
    }
    const [inv] = await db
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.claimId, line.claimId),
          eq(invoices.kind, 'invoice'),
          eq(invoices.invoiceNumber, line.reference)
        )
      )
      .limit(1);
    return inv ?? null;
  }

  static async exportCsv(firmId: string): Promise<string> {
    const view = await this.listQueue(firmId);
    const rows: ExportRow[] = [];
    // The export is the transfer list: a case on hold is left out.
    for (const c of view.cases.filter((x) => !x.onHold)) {
      for (const l of c.lines) {
        rows.push({
          clientName: c.clientName,
          zeSigned: !!c.zeSignedAt,
          valueDate: c.valueDate,
          totalReceived: c.totalReceived,
          lawFirmFee: c.lawFirmFee,
          atlaesShare: c.atlaesShare,
          sumOk: c.sumOk,
          recipient: l.recipient,
          amount: l.amount,
          account: l.account,
          bic: l.bic,
          bank: l.bank,
          transferMethod: l.transferMethod,
          reference: l.reference,
          status:
            l.status === 'paid'
              ? `überwiesen ${l.paidOn ? dayDe(l.paidOn) : ''}`.trim()
              : l.needsPlan || l.proposal
                ? 'aufzuteilen'
                : 'offen',
          remarks:
            [
              l.parts > 1 ? `Teilzahlung ${l.part} von ${l.parts}` : null,
              l.remarks,
            ]
              .filter(Boolean)
              .join(' · ') || null,
        });
      }
    }
    return exportCsv(rows);
  }

  /** ZE / Bescheid download for a case in the firm's queue (logged). */
  static async getDownload(input: {
    firmId: string;
    claimId: string;
    /** The payout the documents belong to; a case can have several. */
    releaseId?: string | null;
    kind: 'ze' | 'bescheid';
    actorId: string;
    ip?: string | null;
  }): Promise<{ url: string; fileName: string } | null> {
    const [visible] = await db
      .select({ id: payoutLines.id })
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.claimId, input.claimId),
          eq(payoutLines.lawFirmId, input.firmId),
          input.releaseId
            ? eq(payoutLines.payoutReleaseId, input.releaseId)
            : undefined
        )
      )
      .limit(1);
    if (!visible) throw new Error('Claim not found');

    let key: string | null = null;
    let fileName = '';
    if (input.kind === 'ze') {
      const [release] = await db
        .select({
          key: payoutReleases.zeS3Key,
          num: payoutReleases.zeDocumentNumber,
        })
        .from(payoutReleases)
        .where(
          and(
            eq(payoutReleases.claimId, input.claimId),
            input.releaseId
              ? eq(payoutReleases.id, input.releaseId)
              : undefined,
            eq(payoutReleases.status, 'signed')
          )
        )
        .orderBy(desc(payoutReleases.signedAt))
        .limit(1);
      const [claim] = await db
        .select({ key: claimsTable.payoutZeS3Key })
        .from(claimsTable)
        .where(eq(claimsTable.id, input.claimId))
        .limit(1);
      // The claim names the latest instruction, not necessarily this one.
      key = release?.key ?? (input.releaseId ? null : claim?.key) ?? null;
      fileName = `Zahlungserklaerung${release?.num ? `_${release.num}` : ''}.pdf`;
    } else {
      const [linked] = input.releaseId
        ? await db
            .select({ decisionId: payoutReleases.decisionId })
            .from(payoutReleases)
            .where(eq(payoutReleases.id, input.releaseId))
            .limit(1)
        : [];
      const [dec] = await db
        .select({ key: documents.s3Key, name: documents.fileName })
        .from(payoutDecisions)
        .innerJoin(documents, eq(documents.id, payoutDecisions.documentId))
        .where(
          and(
            eq(payoutDecisions.claimId, input.claimId),
            linked?.decisionId
              ? eq(payoutDecisions.id, linked.decisionId)
              : isNotNull(payoutDecisions.publishedAt)
          )
        )
        .orderBy(desc(payoutDecisions.createdAt))
        .limit(1);
      if (dec) {
        key = dec.key;
        fileName = dec.name;
      } else {
        const [doc] = await db
          .select({ key: documents.s3Key, name: documents.fileName })
          .from(claimDocuments)
          .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
          .where(
            and(
              eq(claimDocuments.claimId, input.claimId),
              eq(claimDocuments.documentRole, 'drv_refund_decision'),
              // Not a client upload staff rejected.
              notInArray(
                claimDocuments.documentId,
                db
                  .select({ id: payoutDecisions.documentId })
                  .from(payoutDecisions)
                  .where(
                    and(
                      eq(payoutDecisions.claimId, input.claimId),
                      eq(payoutDecisions.source, UPLOAD_REJECTED),
                      isNotNull(payoutDecisions.documentId)
                    )
                  )
              )
            )
          )
          .orderBy(desc(claimDocuments.createdAt))
          .limit(1);
        key = doc?.key ?? null;
        fileName = doc?.name ?? 'Bescheid.pdf';
      }
    }
    if (!key) return null;
    const url = await getPresignedUrl(key, DOWNLOAD_TTL_SECONDS);
    if (!url) return null;
    await db.insert(auditLogs).values({
      userId: input.actorId,
      action:
        input.kind === 'ze'
          ? 'law_firm_ze_download'
          : 'law_firm_bescheid_download',
      resource: 'claim',
      resourceId: input.claimId,
      details: { fileName },
      ipAddress: input.ip ?? null,
    });
    return { url, fileName };
  }
}
