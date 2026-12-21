/**
 * Client review-and-release payout flow (platform brief 2026-09-16,
 * Part 2 §2–§4; Figma section B screens 08–13).
 *
 * Events (either can come first; review never blocks release):
 *  - E2 "Bescheid received" → `recordDecision` (admin upload + OCR) →
 *    `onDecisionRecorded`: review task in the client account.
 *  - E1 "Funds received" → `onFundsRecorded` (called by the law firm's
 *    statement upload, stream P3, or the admin fallback endpoint): fee
 *    split frozen, release task in the client account.
 *
 * Release: bank details (prefilled from intake, validated per country) →
 * route (non-EUR only, text F) → drawn signature → Zahlungserklärung PDF
 * (D + E, gpr-payout/zahlungserklaerung.ts) stored on the case; the claim
 * gets `payout_released_at` and enters the law-firm payout queue.
 *
 * Queue contract for stream P3 (see migration 0020):
 *   claims.claims.payout_released_at IS NOT NULL
 *   AND claims.claims.payout_details_review_required = false
 *   → lines from claims.payout_releases WHERE status = 'signed'
 *     (atlaes_share_eur → ATLAES IBAN with invoice_number; client_amount_eur
 *     → account / route; ze_document_id + ze_s3_key = the signed ZE).
 */

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { getPresignedUrl, uploadFile, downloadFile } from '../../utils/s3';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  payoutCustomerInputs,
  payoutDecisions,
  payoutReleases,
  type DecisionRecipient,
  type PayoutAccount,
  type PayoutDecisionPeriod,
  type PayoutReviewReason,
  type PayoutRouteChoiceLog,
} from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { computeFeeSplit, deregistrationSurchargeFor } from '../drv-pack/fee';
import { invoiceAmount } from '../invoicing/build';
import { invoicingConfig } from '../invoicing/config';
import { DIRECT_ROUTE_NO_ESCROW, isDirectDrvRefund } from '../drv-pack/route';
import { extractDrvRefundDecisionDetails } from '../drv-refund-decision-extraction';
import {
  buildZahlungserklaerungText,
  renderZahlungserklaerung,
  type ZahlungserklaerungInput,
  type ZahlungserklaerungText,
} from '../gpr-payout/zahlungserklaerung';
import { PayoutEmailService } from '../payout-emails';
import { sendOpsLawFirmActivityEmail } from '../email';
import { mailBrandForClaim } from '../mail-brand';
import { PayoutAccountsService } from '../payout-accounts';
import { sendClientUpdateEmail } from '../client-updates/emails/send';
import { accountUrl, adminCaseUrl } from '../client-updates';
import { payoutFeeConfig, ROUTE_DISCLOSURE_VERSION } from './config';
import {
  capReviewDate,
  formalDeadline,
  isIsoDate,
  reviewDates,
  todayBerlin,
  verifiedDatesProblem,
  type FormalDeadline,
  type IsoDate,
} from './deadlines';
import {
  buildRefundBreakdown,
  figureProblems,
  SMALL_REFUND_FLAG,
  type RefundBreakdown,
  type ReleaseFigures,
} from './refund-breakdown';
import {
  buildRouteOptions,
  routeForOption,
  type PayoutRouteCode,
  type RouteOptions,
} from './providers';
import { ecbReferenceRate } from './ecb';
import { routingLabelFor } from './intake-profiles';
import { normaliseCurrency } from './currency-routing';
import {
  checkPeriods,
  parsePeriodsFromOcr,
  type PeriodsCheck,
} from './periods';
import type { ReportDraftView, ReportView } from './decision-report';
import { holderIsClient, reviewReasons } from './review-flags';
import {
  autoMatchTarget,
  readinessGap,
  readinessGated,
  releaseOpenToClient,
} from './readiness';
import {
  compact,
  countryCode,
  isValidIban,
  SEPA_COUNTRIES,
  validateBankDetails,
  type BankDetailsInput,
  type BankValidationResult,
} from './bank-validation';

export interface Actor {
  id: string;
  email?: string;
}

export class PayoutFlowError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
    readonly code?: string
  ) {
    super(message);
    this.name = 'PayoutFlowError';
  }
}

type ClaimRow = typeof claimsTable.$inferSelect;
type DecisionRow = typeof payoutDecisions.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

const n = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined || v === '' ? null : Number(v);

const MAX_UPLOAD = 10 * 1024 * 1024;
const UPLOAD_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/jpg',
];

export function checkUpload(file: File, maxBytes = MAX_UPLOAD): void {
  if (file.size > maxBytes)
    throw new PayoutFlowError(
      `${file.name}: file size exceeds ${Math.round(maxBytes / 1024 / 1024)}MB`
    );
  if (!UPLOAD_TYPES.includes(file.type))
    throw new PayoutFlowError(`${file.name}: only PDF, JPG or PNG files`);
}

/** Date whose local fields show Europe/Berlin wall-clock time (for the ZE). */
export function berlinWallClock(d: Date): Date {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  );
  return new Date(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second)
  );
}

function documentNumber(now = new Date()): string {
  return `ZE-${now.getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

export function claimantName(
  c: Pick<ClaimRow, 'firstName' | 'lastName' | 'id'>
): string {
  return (
    [c.firstName, c.lastName].filter(Boolean).join(' ').trim() ||
    c.id.slice(0, 8)
  );
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface DecisionView {
  id: string;
  receivedAt: IsoDate;
  decisionDate: IsoDate | null;
  office: string | null;
  refundAmountEur: number | null;
  /** Client: only rows that passed the check; staff see all of them. */
  periods: PayoutDecisionPeriod[];
  periodsCheck: PeriodsCheck;
  /**
   * GPR: the formal objection deadline as verified by Vividius, or
   * "unverified" (the client checks the decision). null for bAV.
   */
  formalDeadline: FormalDeadline | null;
  /** Requested review date; separate from the formal deadline. */
  clientReviewBy: IsoDate;
  reviewOutcome: string | null;
  reviewedAt: string | null;
  hasDocument: boolean;
  pageCount: number | null;
  recipient: string | null;
  atlaesReceivedAt: IsoDate | null;
  reviewDueVerified: boolean;
  source: string;
  publishedAt: string | null;
}

export interface ReleaseView {
  id: string;
  status: string;
  valueDate: IsoDate;
  amountReceivedEur: number;
  /** Screen 2 figures; null while `figures_check` holds the release. */
  breakdown: RefundBreakdown | null;
  /** Own EUR account at a SEPA bank on file: no method choice needed. */
  sepaReady: boolean;
  account: PayoutAccount | null;
  /** Intake bank details (prefill when `account` is null). */
  prefill: PayoutAccount;
  /** The client chose "Add bank details later" at intake (PR #160). */
  bankDetailsDeferred: boolean;
  route: PayoutRouteCode | null;
  routeChoice: PayoutRouteChoiceLog | null;
  reviewRequired: boolean;
  signedAt: string | null;
  zeDocumentNumber: string | null;
  blockers: string[];
  /** The decision this release pays out (spec v1.5 match). */
  decisionId: string | null;
  matchedAt: string | null;
}

export interface ClientPayoutTask {
  kind:
    | 'review_decision'
    | 'release_refund'
    | 'upload_decision'
    | 'confirm_receipt';
  id: string;
  title: string;
  dueDate: IsoDate | null;
  href: string;
}

export interface ClientPayoutState {
  claimId: string;
  /**
   * 'escrow': the refund arrives on the escrow account and the client
   * releases it with the ZE. 'direct_to_client': direct client submission,
   * the DRV pays the client; no release, no ZE (not applicable).
   */
  payoutRoute: 'escrow' | 'direct_to_client';
  zeApplicable: boolean;
  client: { firstName: string | null; lastName: string | null };
  tasks: ClientPayoutTask[];
  decision: DecisionView | null;
  release: ReleaseView | null;
  /** Unfinished report on the shown decision (screen 1a). */
  reportDraft: ReportDraftView | null;
  /** Latest submitted report; documents can still be added to it. */
  report: ReportView | null;
  /**
   * Funds are in but no verified decision (EM): the client can upload the
   * letter or say it has not arrived.
   */
  decisionRequest: {
    open: boolean;
    uploadedAt: string | null;
    notReceivedAt: string | null;
  };
  /** After signing: where the payout stands (escrow spec 30 Oct 2026). */
  transfer: ClientTransferView | null;
}

export interface ClientTransferView {
  releaseId: string;
  route: PayoutRouteCode | null;
  /** queued → sent (own bank) / funding (TransferMate, onward pending). */
  stage: 'queued' | 'funding' | 'sent';
  sentOn: IsoDate | null;
  amountSent: number | null;
  currency: string;
  expectedArrival: IsoDate | null;
  hasReceipt: boolean;
  receiptStatus: string | null;
}

/**
 * A DRV decision has a formal objection deadline Vividius verifies; the
 * bAV provider's letter keeps the 30 Oct 2026 dates.
 */
export function hasFormalDeadline(c: Pick<ClaimRow, 'caseType'>): boolean {
  return c.caseType !== 'bav_cashout';
}

interface VerifiedDatesInput {
  /** Notification date and formal deadline as verified by Vividius. */
  notificationDate?: IsoDate | null;
  objectionDeadline?: IsoDate | null;
}

/** The verified dates to store, or null when none were entered. */
function verifiedDates(
  claim: Pick<ClaimRow, 'caseType'>,
  input: VerifiedDatesInput,
  actor: Actor
) {
  const notificationDate = input.notificationDate || null;
  const objectionDeadline = input.objectionDeadline || null;
  if (!notificationDate && !objectionDeadline) return null;
  if (!hasFormalDeadline(claim))
    throw new PayoutFlowError(
      'A verified objection deadline applies to DRV decisions only'
    );
  const problem = verifiedDatesProblem(
    notificationDate,
    objectionDeadline,
    todayBerlin()
  );
  if (problem) throw new PayoutFlowError(problem, 400, 'deadline_invalid');
  return {
    notificationDate,
    objectionDeadline,
    deadlineVerifiedAt: new Date(),
    deadlineVerifiedBy: actor.id,
  };
}

function decisionView(
  d: DecisionRow,
  claim: Pick<ClaimRow, 'caseType'>
): DecisionView {
  const ext = (d.extraction ?? {}) as { pageCount?: number };
  const periods = (d.periods ?? []) as PayoutDecisionPeriod[];
  return {
    id: d.id,
    receivedAt: d.receivedAt,
    decisionDate: d.decisionDate ?? null,
    office: d.office ?? null,
    refundAmountEur: n(d.refundAmountEur),
    periods,
    periodsCheck: checkPeriods(periods, n(d.refundAmountEur)),
    formalDeadline: hasFormalDeadline(claim)
      ? formalDeadline(d, todayBerlin())
      : null,
    clientReviewBy: d.clientReviewBy,
    reviewOutcome: d.reviewOutcome ?? null,
    reviewedAt: d.reviewedAt ? d.reviewedAt.toISOString() : null,
    hasDocument: !!d.documentId,
    pageCount: typeof ext.pageCount === 'number' ? ext.pageCount : null,
    recipient: d.recipient ?? null,
    atlaesReceivedAt: d.atlaesReceivedAt ?? null,
    reviewDueVerified: !!d.reviewDueVerifiedAt,
    source: d.source,
    publishedAt: d.publishedAt ? d.publishedAt.toISOString() : null,
  };
}

/** The client never sees rows that do not match the approved amount. */
function clientDecisionView(
  d: DecisionRow,
  claim: Pick<ClaimRow, 'caseType'>
): DecisionView {
  const v = decisionView(d, claim);
  return v.periodsCheck === 'ok' ? v : { ...v, periods: [] };
}

function intakeAccount(c: ClaimRow): PayoutAccount {
  const country = countryCode(c.bankCountry) ?? '';
  return {
    accountHolder:
      c.accountHolderName ||
      [c.firstName, c.lastName].filter(Boolean).join(' '),
    bank: c.bankName ?? '',
    country,
    currency: (c.preferredCurrency || (c.iban ? 'EUR' : '')).toUpperCase(),
    iban: c.iban ?? null,
    bic: c.swiftBic ?? null,
    accountNumber: c.accountNumber ?? null,
    ...intakeRouting(c),
  };
}

/** The intake's local clearing code (0046) or, on older claims, the BSB. */
function intakeRouting(c: ClaimRow): {
  routingLabel: string | null;
  routingValue: string | null;
} {
  if (c.bankRoutingCode) {
    return {
      routingLabel: routingLabelFor(c.requestedCurrency || c.preferredCurrency),
      routingValue: c.bankRoutingCode,
    };
  }
  return { routingLabel: c.bsb ? 'BSB' : null, routingValue: c.bsb ?? null };
}

/** The ATLAES IBAN ops set in the admin (or the legacy env value). */
async function currentAtlaesIban(): Promise<string | null> {
  return (await PayoutAccountsService.get('atlaes'))?.iban ?? null;
}

function releaseFigures(r: ReleaseRow): ReleaseFigures {
  return {
    amountReceived: Number(r.amountReceivedEur),
    fee: Number(r.feeEur),
    deregistration: Number(r.deregistrationSurchargeEur ?? 0),
    lawFirmFee: Number(r.lawFirmFeeEur),
    atlaesShare: Number(r.atlaesShareEur),
    clientAmount: Number(r.clientAmountEur),
    capped: r.feeCapped,
    smallRefund: r.smallRefund,
  };
}

/** Why the figures of a release are held for staff (spec v1.5, screen 2). */
export async function releaseFigureProblems(r: ReleaseRow): Promise<string[]> {
  const figures = releaseFigures(r);
  const [invoice] = r.invoiceNumber
    ? await db
        .select({ gross: invoices.grossAmount })
        .from(invoices)
        .where(
          and(
            eq(invoices.claimId, r.claimId),
            eq(invoices.invoiceNumber, r.invoiceNumber),
            eq(invoices.kind, 'invoice'),
            isNull(invoices.cancelledAt)
          )
        )
        .orderBy(desc(invoices.createdAt))
        .limit(1)
    : [];
  return figureProblems(
    figures,
    payoutFeeConfig(),
    invoice
      ? {
          gross: Number(invoice.gross),
          expected: invoiceAmount(
            { ...figures, valueDate: r.valueDate },
            invoicingConfig()
          ),
        }
      : null
  );
}

/**
 * The saved account can take the refund by SEPA without a method choice:
 * the client's own EUR account with a valid IBAN from a SEPA country, and
 * nothing that staff would have to check first.
 */
function sepaReady(c: ClaimRow, r: ReleaseRow): boolean {
  const a = (r.account as PayoutAccount | null) ?? intakeAccount(c);
  return (
    (a.currency ?? '').toUpperCase() === 'EUR' &&
    isValidIban(a.iban) &&
    SEPA_COUNTRIES.has(compact(a.iban).slice(0, 2)) &&
    !!a.accountHolder &&
    holderIsClient(a.accountHolder, {
      firstName: c.firstName,
      lastName: c.lastName,
      residenceCountry: c.currentCountry,
      nationality: c.nationality,
    }) &&
    !r.reviewRequired
  );
}

async function signingBlockers(
  c: ClaimRow,
  r: ReleaseRow,
  atlaesIban: string | null,
  decisionPublished = true
): Promise<string[]> {
  const out: string[] = [];
  if ((await releaseFigureProblems(r)).length) out.push('figures_check');
  // Escrow payout spec (30 Oct 2026): payout authorisation needs the
  // published decision and no payout hold.
  if (!decisionPublished) out.push('decision_missing');
  // Spec v1.5: a GPR release waits until the decision is matched to it.
  if (readinessGated(c) && !r.matchedAt) out.push('not_matched');
  if (c.payoutHoldAt) out.push('payout_hold');
  if (!r.account) out.push('bank_details_missing');
  if (!r.route) out.push('route_missing');
  if (!r.invoiceNumber) out.push('invoice_missing');
  if (!c.lawFirmRef) out.push('aktenzeichen_missing');
  if (!atlaesIban) out.push('atlaes_iban_missing');
  return out;
}

async function releaseView(
  c: ClaimRow,
  r: ReleaseRow,
  atlaesIban: string | null,
  decisionPublished = true
): Promise<ReleaseView> {
  const blockers =
    r.status === 'open'
      ? await signingBlockers(c, r, atlaesIban, decisionPublished)
      : [];
  return {
    id: r.id,
    status: r.status,
    valueDate: r.valueDate,
    amountReceivedEur: Number(r.amountReceivedEur),
    breakdown: blockers.includes('figures_check')
      ? null
      : buildRefundBreakdown(releaseFigures(r), payoutFeeConfig()),
    sepaReady: sepaReady(c, r),
    account: (r.account as PayoutAccount | null) ?? null,
    prefill: intakeAccount(c),
    bankDetailsDeferred: !!c.bankDetailsDeferredAt,
    route: (r.route as PayoutRouteCode | null) ?? null,
    routeChoice: (r.routeChoice as PayoutRouteChoiceLog | null) ?? null,
    reviewRequired: r.reviewRequired,
    signedAt: r.signedAt ? r.signedAt.toISOString() : null,
    zeDocumentNumber: r.zeDocumentNumber ?? null,
    decisionId: r.decisionId ?? null,
    matchedAt: r.matchedAt ? r.matchedAt.toISOString() : null,
    blockers,
  };
}

export interface DeregistrationSurchargeView {
  enabled: boolean;
  reason: string | null;
  setAt: string | null;
  setBy: string | null;
  /** Configured amount (EUR incl. VAT) added when enabled. */
  amountEur: number;
  /** Amount frozen on the live release, when funds are recorded. */
  appliedEur: number | null;
  /** True once a live (open/signed) release exists. */
  locked: boolean;
}

function deregistrationSurchargeView(
  c: ClaimRow,
  rows: ReleaseRow[]
): DeregistrationSurchargeView {
  const live = rows.find((r) => r.status !== 'cancelled') ?? null;
  return {
    enabled: c.deregistrationSurcharge,
    reason: c.deregistrationSurchargeReason ?? null,
    setAt: c.deregistrationSurchargeSetAt
      ? c.deregistrationSurchargeSetAt.toISOString()
      : null,
    setBy: c.deregistrationSurchargeSetBy ?? null,
    amountEur: deregistrationSurchargeFor(true, payoutFeeConfig()),
    appliedEur: live ? Number(live.deregistrationSurchargeEur ?? 0) : null,
    locked: live !== null,
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

const DUPLICATE_WINDOW_DAYS = 14;

/** An earlier release that records the same money, or null. */
export function findDuplicateRelease(
  releases: Pick<
    ReleaseRow,
    'id' | 'status' | 'amountReceivedEur' | 'valueDate' | 'statementReference'
  >[],
  input: {
    amountEur: number;
    valueDate: string;
    statementReference?: string | null;
    confirmAdditionalPayment?: boolean;
  }
): {
  id: string;
  status: string;
  amountReceivedEur: string;
  valueDate: string;
  sameReference: boolean;
} | null {
  const ref = input.statementReference?.trim() || null;
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  for (const r of releases) {
    if (r.status === 'cancelled') continue;
    const sameReference = !!ref && r.statementReference?.trim() === ref;
    const sameMoney =
      Math.abs(Number(r.amountReceivedEur) - input.amountEur) < 0.005 &&
      !!r.valueDate &&
      Math.abs(day(String(r.valueDate)) - day(input.valueDate)) <=
        DUPLICATE_WINDOW_DAYS;
    if (sameReference || (sameMoney && !input.confirmAdditionalPayment)) {
      return {
        id: r.id,
        status: r.status,
        amountReceivedEur: String(r.amountReceivedEur),
        valueDate: String(r.valueDate),
        sameReference,
      };
    }
  }
  return null;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : v
  );
}

export class PayoutFlowService {
  // ---------------- lookups ----------------

  static async getClaim(claimId: string): Promise<ClaimRow> {
    const [row] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!row) throw new PayoutFlowError('Claim not found', 404);
    return row;
  }

  /**
   * The client's payout claim. The escrow payout exists for DRV refunds
   * only, so a DRV refund wins over a more recently touched VBL or bAV
   * claim of the same account; among several, the one that has a payout
   * decision, then the most recently updated.
   */
  static async claimForUser(userId: string): Promise<ClaimRow> {
    const rows = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.userId, userId))
      .orderBy(desc(claimsTable.updatedAt));
    const submitted = rows.filter((r) => r.status !== 'draft');
    const drv = submitted.filter((r) => resolveCaseType(r) === 'drv_refund');
    let row: ClaimRow | undefined = drv[0];
    if (drv.length > 1) {
      const withDecision = await db
        .select({ claimId: payoutDecisions.claimId })
        .from(payoutDecisions)
        .where(
          inArray(
            payoutDecisions.claimId,
            drv.map((r) => r.id)
          )
        );
      const ids = new Set(withDecision.map((d) => d.claimId));
      row = drv.find((r) => ids.has(r.id)) ?? drv[0];
    }
    row = row ?? submitted[0];
    if (!row) throw new PayoutFlowError('No application found', 404);
    return row;
  }

  private static async latestDecision(
    claimId: string,
    publishedOnly = false
  ): Promise<DecisionRow | null> {
    const [d] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claimId),
          publishedOnly ? isNotNull(payoutDecisions.publishedAt) : undefined
        )
      )
      .orderBy(desc(payoutDecisions.createdAt))
      .limit(1);
    return d ?? null;
  }

  private static async decisionById(id: string): Promise<DecisionRow | null> {
    const [d] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(eq(payoutDecisions.id, id), isNotNull(payoutDecisions.publishedAt))
      )
      .limit(1);
    return d ?? null;
  }

  /** A client-uploaded decision waiting for admin verification. */
  static async pendingClientUpload(
    claimId: string
  ): Promise<DecisionRow | null> {
    const [d] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claimId),
          eq(payoutDecisions.source, 'client_upload'),
          isNull(payoutDecisions.publishedAt)
        )
      )
      .orderBy(desc(payoutDecisions.createdAt))
      .limit(1);
    return d ?? null;
  }

  static async releases(claimId: string): Promise<ReleaseRow[]> {
    return db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId))
      .orderBy(asc(payoutReleases.createdAt));
  }

  /** Oldest open release, else the latest signed one. */
  private static currentRelease(rows: ReleaseRow[]): ReleaseRow | null {
    return (
      rows.find((r) => r.status === 'open') ??
      [...rows].reverse().find((r) => r.status === 'signed') ??
      null
    );
  }

  private static async releaseForUser(
    userId: string,
    releaseId: string
  ): Promise<{ claim: ClaimRow; release: ReleaseRow }> {
    const claim = await this.claimForUser(userId);
    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claim.id)
        )
      )
      .limit(1);
    if (!release) throw new PayoutFlowError('Release not found', 404);
    // Direct client submission: no bank step, route choice or ZE signing
    // on an open release (a signed one stays viewable).
    if (release.status === 'open' && isDirectDrvRefund(claim))
      throw new PayoutFlowError(DIRECT_ROUTE_NO_ESCROW, 409, 'direct_route');
    // Spec v1.5: closed until matched, also through a saved link.
    if (!releaseOpenToClient(readinessGated(claim), release))
      throw new PayoutFlowError('Release not found', 404);
    return { claim, release };
  }

  static async decisionForUser(
    userId: string,
    decisionId: string
  ): Promise<{ claim: ClaimRow; decision: DecisionRow }> {
    const claim = await this.claimForUser(userId);
    const [decision] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.id, decisionId),
          eq(payoutDecisions.claimId, claim.id),
          // Unverified uploads are not the client's to review yet.
          isNotNull(payoutDecisions.publishedAt)
        )
      )
      .limit(1);
    if (!decision) throw new PayoutFlowError('Decision not found', 404);
    // Spec v1.5: a GPR decision opens with the release it is matched to.
    if (readinessGated(claim)) {
      const [linked] = await db
        .select({ id: payoutReleases.id })
        .from(payoutReleases)
        .where(
          and(
            eq(payoutReleases.claimId, claim.id),
            eq(payoutReleases.decisionId, decisionId),
            isNotNull(payoutReleases.matchedAt)
          )
        )
        .limit(1);
      if (!linked) throw new PayoutFlowError('Decision not found', 404);
    }
    return { claim, decision };
  }

  static async audit(
    actor: Actor | null,
    action: string,
    claimId: string,
    details: Record<string, unknown>
  ): Promise<void> {
    await db.insert(auditLogs).values({
      userId: actor?.id ?? null,
      action,
      resource: 'claim',
      resourceId: claimId,
      details,
    });
  }

  static async storeFile(
    claim: ClaimRow,
    folder: string,
    file: { name: string; type: string; bytes: Buffer },
    documentType: string,
    role: string | null
  ): Promise<string> {
    const ext = file.name.split('.').pop() || 'bin';
    const s3Key = `claims/${claim.id}/payout/${folder}/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, file.bytes, file.type);
    const [doc] = await db
      .insert(documents)
      .values({
        userId: claim.userId,
        fileName: file.name,
        fileType: file.type,
        fileSize: file.bytes.length,
        s3Key,
        documentType,
        status: 'completed',
      })
      .returning();
    if (role) {
      await db
        .insert(claimDocuments)
        .values({ claimId: claim.id, documentId: doc.id, documentRole: role });
    }
    return doc.id;
  }

  // ---------------- events (E1 / E2) ----------------

  /**
   * E2 recorded (admin upload or another stream). Feeds the client-update
   * engine, checks the OCR amount against received funds, and sends
   * A2/A3 where they apply. Non-throwing for the hooks.
   */
  static async onDecisionRecorded(
    claimId: string,
    input: { decisionId?: string | null; receivedAt: IsoDate },
    actor: Actor | null = null
  ): Promise<void> {
    try {
      const { ClientUpdatesService } = await import('../client-updates');
      // Spec v1.5: GPR keeps the regular CS updates until the payout
      // invitation; the decision alone no longer ends the sequence.
      const claim = await this.getClaim(claimId);
      await ClientUpdatesService.onDecision(
        claimId,
        new Date(`${input.receivedAt}T12:00:00Z`),
        actor ? { id: actor.id, email: actor.email ?? '' } : null,
        { keepSequence: readinessGated(claim) }
      );
    } catch (error) {
      logger.error('Payout: client-update decision hook failed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
    await this.checkAmountMismatch(claimId).catch((error) =>
      logger.error('Payout: amount check failed', {
        claimId,
        ...toErrorMeta(error),
      })
    );
    await this.matchReleases(claimId, actor).catch((error) =>
      logger.error('Payout: release match failed', {
        claimId,
        ...toErrorMeta(error),
      })
    );
    await PayoutEmailService.run(claimId);
  }

  /**
   * E1: a statement line was matched to the case (stream P3) or ops
   * recorded the funds. Amount and value date are authoritative. Creates
   * the release (fee split frozen), flags small refunds for the annual
   * settlement, feeds the client-update engine, sends A1/A3.
   */
  static async onFundsRecorded(
    claimId: string,
    input: {
      amountEur: number;
      valueDate: IsoDate;
      statementReference?: string | null;
      /**
       * Ops confirm a genuine further payment for a case whose earlier
       * release is already signed (same amount within 14 days would
       * otherwise be refused as the same money recorded twice).
       */
      confirmAdditionalPayment?: boolean;
    },
    actor: Actor | null = null
  ): Promise<ReleaseRow> {
    if (!(input.amountEur > 0))
      throw new PayoutFlowError('Amount must be positive');
    if (!isIsoDate(input.valueDate))
      throw new PayoutFlowError('Invalid value date');
    const claim = await this.getClaim(claimId);
    // Direct client submission: no escrow funds, no release, no ZE.
    if (isDirectDrvRefund(claim))
      throw new PayoutFlowError(DIRECT_ROUTE_NO_ESCROW, 409, 'direct_route');
    // One open release per case: funds recorded by ops and again by the
    // statement import (or twice by ops) must not produce two releases,
    // two invoices and two ZEs. Cancel the open one first to re-record.
    const existing = await this.releases(claimId);
    const open = existing.find((r) => r.status === 'open');
    if (open) {
      throw new PayoutFlowError(
        `Funds are already recorded for this case (open release ${open.id}); cancel it before recording again`,
        409
      );
    }
    // Once the client has signed, the release is no longer "open", so the
    // check above let the same money through again (ops' manual record,
    // then the statement line, or the line assigned by hand): a second
    // release, invoice, ZE and payout line. The same statement reference is
    // always the same money; the same amount within 14 days is treated as
    // the same money unless ops confirm a further payment.
    const duplicate = findDuplicateRelease(existing, input);
    if (duplicate) {
      throw new PayoutFlowError(
        `These funds are already recorded for this case (release ${duplicate.id}, €${Number(duplicate.amountReceivedEur).toFixed(2)} on ${duplicate.valueDate}, ${duplicate.status})${duplicate.sameReference ? '' : '; if this is a further payment, confirm it as an additional payment'}`,
        409,
        'funds_already_recorded'
      );
    }
    const cfg = payoutFeeConfig();
    const split = computeFeeSplit(input.amountEur, cfg, {
      deregistrationSurchargeEur: deregistrationSurchargeFor(
        claim.deregistrationSurcharge,
        cfg
      ),
    });
    const [release] = await db
      .insert(payoutReleases)
      .values({
        claimId,
        amountReceivedEur: split.amountReceived.toFixed(2),
        valueDate: input.valueDate,
        statementReference: input.statementReference ?? null,
        feeEur: split.fee.toFixed(2),
        feeCapped: split.capped,
        smallRefund: split.smallRefund,
        lawFirmFeeEur: split.lawFirmFee.toFixed(2),
        atlaesShareEur: split.atlaesShare.toFixed(2),
        clientAmountEur: split.clientAmount.toFixed(2),
        deregistrationSurchargeEur: split.deregistrationSurcharge.toFixed(2),
      })
      .returning();
    await db
      .update(claimsTable)
      .set({ payoutSmallRefund: split.smallRefund, updatedAt: new Date() })
      .where(eq(claimsTable.id, claimId));
    await this.audit(actor, 'payout_funds_recorded', claimId, {
      releaseId: release.id,
      valueDate: input.valueDate,
      ...split,
      flags: split.smallRefund ? [SMALL_REFUND_FLAG] : [],
    });
    try {
      const { ClientUpdatesService } = await import('../client-updates');
      await ClientUpdatesService.onFundsReceived(
        claimId,
        new Date(`${input.valueDate}T12:00:00Z`),
        actor ? { id: actor.id, email: actor.email ?? '' } : null,
        { keepSequence: readinessGated(claim) }
      );
    } catch (error) {
      logger.error('Payout: client-update funds hook failed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
    await this.checkAmountMismatch(claimId).catch((error) =>
      logger.error('Payout: amount check failed', {
        claimId,
        ...toErrorMeta(error),
      })
    );
    await this.matchReleases(claimId, actor).catch((error) =>
      logger.error('Payout: release match failed', {
        claimId,
        ...toErrorMeta(error),
      })
    );
    await PayoutEmailService.run(claimId);
    logger.info('Payout funds recorded', {
      claimId: claim.id,
      releaseId: release.id,
      smallRefund: split.smallRefund,
    });
    return release;
  }

  /** OCR amount ≠ received amount → non-blocking admin flag. */
  private static async checkAmountMismatch(claimId: string): Promise<void> {
    const decision = await this.latestDecision(claimId);
    const rows = await this.releases(claimId);
    if (!decision || !rows.length || decision.refundAmountEur === null) return;
    const received = rows.reduce((s, r) => s + Number(r.amountReceivedEur), 0);
    const mismatch =
      Math.abs(received - Number(decision.refundAmountEur)) >= 0.005;
    const claim = await this.getClaim(claimId);
    if (claim.payoutAmountMismatch === mismatch) return;
    await db
      .update(claimsTable)
      .set({ payoutAmountMismatch: mismatch, updatedAt: new Date() })
      .where(eq(claimsTable.id, claimId));
    if (mismatch) {
      await sendOpsLawFirmActivityEmail({
        brand: mailBrandForClaim(claim),
        subject: `Amount mismatch: ${claimantName(claim)}`,
        summary: `The decision amount for ${claimantName(claim)} differs from the funds received.`,
        detailLines: [
          `Decision (OCR/admin): €${Number(decision.refundAmountEur).toFixed(2)}.`,
          `Received in escrow: €${received.toFixed(2)}.`,
          readinessGated(claim)
            ? 'The client is not invited until staff match the decision to the funds in the admin (Escrow payout → Match).'
            : 'Non-blocking: release and payout continue on the received amount.',
        ],
        claimUrl: adminCaseUrl(claimId),
      }).catch(() => false);
    }
  }

  /**
   * Spec v1.5 §A: match the published decision to the waiting release when
   * the amounts agree to the cent and nothing is ambiguous. Anything else
   * stays for staff (matchRelease). Only GPR releases wait for a match.
   */
  static async matchReleases(
    claimId: string,
    actor: Actor | null = null
  ): Promise<string | null> {
    const claim = await this.getClaim(claimId);
    if (!readinessGated(claim)) return null;
    const decision = await this.latestDecision(claimId, true);
    const target = autoMatchTarget(decision, await this.releases(claimId));
    if (!decision || !target) return null;
    const [row] = await db
      .update(payoutReleases)
      .set({
        decisionId: decision.id,
        matchedAt: new Date(),
        matchedBy: 'auto',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payoutReleases.id, target.id),
          eq(payoutReleases.status, 'open'),
          isNull(payoutReleases.matchedAt)
        )
      )
      .returning();
    if (!row) return null;
    await this.audit(actor, 'payout_release_matched', claimId, {
      releaseId: row.id,
      decisionId: decision.id,
      amountEur: row.amountReceivedEur,
      matchedBy: 'auto',
    });
    return row.id;
  }

  /**
   * ATLAES Admin: staff confirm that the open release pays out the latest
   * published decision (amounts differ, the decision has no amount, or a
   * further payment). Opens the payout to the client; the invitation goes
   * out once.
   */
  static async matchRelease(
    releaseId: string,
    input: { note?: string | null },
    actor: Actor
  ): Promise<void> {
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!r) throw new PayoutFlowError('Release not found', 404);
    if (r.status !== 'open')
      throw new PayoutFlowError('This release is no longer open', 409);
    if (r.matchedAt)
      throw new PayoutFlowError('This release is already matched', 409);
    const decision = await this.latestDecision(r.claimId, true);
    if (!decision)
      throw new PayoutFlowError(
        'Publish the decision before matching it to the funds',
        409,
        'decision_missing'
      );
    const gap = readinessGap(decision, r);
    const note = input.note?.trim() || null;
    if (gap && !note)
      throw new PayoutFlowError(
        'Explain why the decision and the funds belong together (the amounts do not match to the cent)',
        400,
        'note_required'
      );
    const [row] = await db
      .update(payoutReleases)
      .set({
        decisionId: decision.id,
        matchedAt: new Date(),
        matchedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.status, 'open'),
          isNull(payoutReleases.matchedAt)
        )
      )
      .returning();
    if (!row) throw new PayoutFlowError('This release is already matched', 409);
    await this.audit(actor, 'payout_release_matched', r.claimId, {
      releaseId,
      decisionId: decision.id,
      amountEur: r.amountReceivedEur,
      decisionAmountEur: decision.refundAmountEur,
      gap,
      note,
      matchedBy: 'staff',
    });
    await PayoutEmailService.run(r.claimId);
  }

  // ---------------- admin: decision (E2) ----------------

  /**
   * Attach a Bescheid, run OCR, store the decision record. Admin values
   * override extracted ones. GPR: the formal objection deadline is only
   * stored when Vividius verified it (with the notification date), never
   * calculated (spec v1.5). The requested review date starts from the
   * receipt date unless admin supplies one.
   *
   * Escrow payout spec (30 Oct 2026): `receivedAt` is the actual
   * recipient's receipt date, `atlaesReceivedAt` ATLAES's own (the
   * timers run from it). An admin upload is published at once unless
   * `publish` is false; a client upload never is (`source`).
   */
  static async recordDecision(
    claimId: string,
    input: {
      file: File;
      receivedAt?: IsoDate | null;
      decisionDate?: IsoDate | null;
      office?: string | null;
      refundAmountEur?: number | null;
      periods?: PayoutDecisionPeriod[] | null;
      runExtraction?: boolean;
      recipient?: DecisionRecipient | null;
      atlaesReceivedAt?: IsoDate | null;
      reviewBy?: IsoDate | null;
      notificationDate?: IsoDate | null;
      objectionDeadline?: IsoDate | null;
      publish?: boolean;
      source?: 'admin' | 'client_upload';
      /** A client's pages merged into one PDF may exceed the 10MB limit. */
      maxBytes?: number;
    },
    actor: Actor
  ): Promise<DecisionView> {
    const claim = await this.getClaim(claimId);
    checkUpload(input.file, input.maxBytes);
    const verified = verifiedDates(claim, input, actor);
    const bytes = Buffer.from(await input.file.arrayBuffer());
    const documentId = await this.storeFile(
      claim,
      'bescheid',
      { name: input.file.name, type: input.file.type, bytes },
      'drv_refund_decision',
      'drv_refund_decision'
    );

    let pageCount: number | null = null;
    if (input.file.type === 'application/pdf') {
      try {
        pageCount = (
          await PDFDocument.load(bytes, { ignoreEncryption: true })
        ).getPageCount();
      } catch {
        pageCount = null;
      }
    } else pageCount = 1;

    let extraction: Record<string, unknown> | null = null;
    let extractionError: string | null = null;
    let ocrPeriods: PayoutDecisionPeriod[] = [];
    if (input.runExtraction !== false) {
      try {
        const res = await extractDrvRefundDecisionDetails({
          fileBuffer: bytes,
          fileName: input.file.name,
          mimeType: input.file.type,
        });
        ocrPeriods = parsePeriodsFromOcr(res.rawText);
        extraction = {
          details: res.details,
          confidence: res.confidence,
          missingFields: res.missingFields,
          model: res.model,
          periods: ocrPeriods,
        };
      } catch (error) {
        extractionError =
          error instanceof Error ? error.message : String(error);
        logger.warn('Payout: Bescheid extraction failed', {
          claimId,
          extractionError,
        });
      }
    }
    const details = (extraction?.details ?? {}) as {
      drvOffice?: string | null;
      decisionDate?: string | null;
      refundAmount?: string | null;
    };
    const receivedAt =
      input.receivedAt && isIsoDate(input.receivedAt)
        ? input.receivedAt
        : todayBerlin();
    const dates = reviewDates(receivedAt);
    if (input.reviewBy) {
      if (!isIsoDate(input.reviewBy))
        throw new PayoutFlowError('Invalid review due date');
      dates.clientReviewBy = input.reviewBy;
    }
    const source = input.source ?? 'admin';
    const publish = source === 'admin' && input.publish !== false;
    const atlaesReceivedAt =
      input.atlaesReceivedAt && isIsoDate(input.atlaesReceivedAt)
        ? input.atlaesReceivedAt
        : source === 'admin'
          ? todayBerlin()
          : null;
    const amount =
      input.refundAmountEur ??
      (details.refundAmount ? Number(details.refundAmount) : null);

    const [row] = await db
      .insert(payoutDecisions)
      .values({
        claimId,
        documentId,
        receivedAt,
        decisionDate: input.decisionDate ?? details.decisionDate ?? null,
        office: input.office ?? details.drvOffice ?? null,
        refundAmountEur:
          amount !== null && Number.isFinite(amount) ? amount.toFixed(2) : null,
        periods: input.periods ?? ocrPeriods,
        objectionDeadline: hasFormalDeadline(claim)
          ? null
          : dates.objectionDeadline,
        ...(verified ?? {}),
        clientReviewBy:
          verified && !input.reviewBy
            ? capReviewDate(
                dates.clientReviewBy,
                verified.objectionDeadline,
                todayBerlin()
              )
            : dates.clientReviewBy,
        extraction: { ...(extraction ?? {}), pageCount },
        extractionError,
        recipient:
          input.recipient ?? (source === 'admin' ? 'law_firm' : 'client'),
        atlaesReceivedAt,
        reviewDueVerifiedAt: input.reviewBy ? new Date() : null,
        source,
        publishedAt: publish ? new Date() : null,
        publishedBy: publish ? actor.id : null,
        createdBy: actor.id,
      })
      .returning();
    await this.audit(actor, 'payout_decision_recorded', claimId, {
      decisionId: row.id,
      documentId,
      receivedAt,
      atlaesReceivedAt,
      source,
      published: publish,
      clientReviewBy: row.clientReviewBy,
      notificationDate: row.notificationDate,
      objectionDeadline: row.objectionDeadline,
      deadlineVerified: !!row.deadlineVerifiedAt,
      extractionError,
    });
    // An unpublished decision is not a client-facing event yet.
    if (!publish) return decisionView(row, claim);
    await this.flagPeriods(claim, row);
    await this.onDecisionRecorded(
      claimId,
      { decisionId: row.id, receivedAt },
      actor
    );
    return decisionView(row, claim);
  }

  /** Admin corrections of the extracted values. */
  static async updateDecision(
    claimId: string,
    decisionId: string,
    patch: {
      receivedAt?: IsoDate;
      decisionDate?: IsoDate | null;
      office?: string | null;
      refundAmountEur?: number | null;
      periods?: PayoutDecisionPeriod[];
      recipient?: DecisionRecipient | null;
      atlaesReceivedAt?: IsoDate;
      /** Admin-verified review due date (kept on later receivedAt edits). */
      reviewBy?: IsoDate;
      /** Both null: the recorded deadline was wrong, unverified again. */
      notificationDate?: IsoDate | null;
      objectionDeadline?: IsoDate | null;
    },
    actor: Actor
  ): Promise<DecisionView> {
    const claim = await this.getClaim(claimId);
    const [d] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.id, decisionId),
          eq(payoutDecisions.claimId, claimId)
        )
      )
      .limit(1);
    if (!d) throw new PayoutFlowError('Decision not found', 404);
    const set: Partial<typeof payoutDecisions.$inferInsert> = {
      correctedBy: actor.id,
      correctedAt: new Date(),
      updatedAt: new Date(),
    };
    if (patch.receivedAt !== undefined) {
      if (!isIsoDate(patch.receivedAt))
        throw new PayoutFlowError('Invalid receivedAt');
      const dates = reviewDates(patch.receivedAt);
      set.receivedAt = patch.receivedAt;
      // GPR: the receipt date never moves the formal deadline.
      if (!hasFormalDeadline(claim))
        set.objectionDeadline = dates.objectionDeadline;
      if (!d.reviewDueVerifiedAt) set.clientReviewBy = dates.clientReviewBy;
    }
    const deadlineTouched =
      patch.notificationDate !== undefined ||
      patch.objectionDeadline !== undefined;
    if (deadlineTouched) {
      const verified = verifiedDates(claim, patch, actor);
      if (verified) {
        Object.assign(set, verified);
        if (!d.reviewDueVerifiedAt && !d.reviewOutcome)
          set.clientReviewBy = capReviewDate(
            set.clientReviewBy ?? d.clientReviewBy,
            verified.objectionDeadline,
            todayBerlin()
          );
      } else if (hasFormalDeadline(claim)) {
        Object.assign(set, {
          notificationDate: null,
          objectionDeadline: null,
          deadlineVerifiedAt: null,
          deadlineVerifiedBy: null,
        });
      }
    }
    if (patch.reviewBy !== undefined) {
      if (!isIsoDate(patch.reviewBy))
        throw new PayoutFlowError('Invalid review due date');
      set.clientReviewBy = patch.reviewBy;
      set.reviewDueVerifiedAt = new Date();
    }
    if (patch.atlaesReceivedAt !== undefined) {
      if (!isIsoDate(patch.atlaesReceivedAt))
        throw new PayoutFlowError('Invalid ATLAES receipt date');
      set.atlaesReceivedAt = patch.atlaesReceivedAt;
    }
    if (patch.recipient !== undefined) set.recipient = patch.recipient;
    if (patch.decisionDate !== undefined) set.decisionDate = patch.decisionDate;
    if (patch.office !== undefined) set.office = patch.office;
    if (patch.refundAmountEur !== undefined)
      set.refundAmountEur =
        patch.refundAmountEur === null
          ? null
          : patch.refundAmountEur.toFixed(2);
    if (patch.periods !== undefined) set.periods = patch.periods;
    const [row] = await db
      .update(payoutDecisions)
      .set(set)
      .where(eq(payoutDecisions.id, decisionId))
      .returning();
    await this.audit(actor, 'payout_decision_corrected', claimId, {
      decisionId,
      patch,
    });
    if (patch.refundAmountEur !== undefined) {
      await this.checkAmountMismatch(claimId).catch(() => undefined);
      // A corrected amount can be what the match waited for.
      if (row.publishedAt)
        await this.matchReleases(claimId, actor).catch(() => null);
    }
    if (row.publishedAt) {
      await this.flagPeriods(claim, row);
      await PayoutEmailService.run(claimId);
    }
    return decisionView(row, claim);
  }

  /**
   * Spec v1.5 screen 1: periods that do not add up to the approved amount
   * are kept from the client and checked by staff against the decision.
   * The task closes once the corrected rows add up.
   */
  private static async flagPeriods(
    claim: ClaimRow,
    d: DecisionRow
  ): Promise<void> {
    if (!hasFormalDeadline(claim)) return;
    const key = `periods_check:${d.id}`;
    try {
      const check = checkPeriods(d.periods ?? [], n(d.refundAmountEur));
      if (check === 'check')
        await PayoutEmailService.openTask(
          { claim, managerEmail: null },
          {
            task: 'periods_check',
            key,
            releaseId: null,
            urgent: false,
            detail:
              'The periods read from the decision do not add up to the approved amount. The client sees the decision and the amount, but no table. Compare the rows with the decision and correct them.',
          }
        );
      else
        await db
          .update(payoutTasks)
          .set({
            status: 'done',
            resolvedAt: new Date(),
            resolutionNote: 'The periods add up',
          })
          .where(
            and(eq(payoutTasks.dedupeKey, key), eq(payoutTasks.status, 'open'))
          );
    } catch (error) {
      logger.error('Payout: periods check failed', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
  }

  /**
   * Admin verified a decision (typically a client upload) and publishes
   * it: it appears in the client account and the payout e-mails follow.
   */
  static async publishDecision(
    claimId: string,
    decisionId: string,
    input: {
      receivedAt?: IsoDate | null;
      atlaesReceivedAt?: IsoDate | null;
      reviewBy?: IsoDate | null;
      recipient?: DecisionRecipient | null;
      notificationDate?: IsoDate | null;
      objectionDeadline?: IsoDate | null;
    },
    actor: Actor
  ): Promise<DecisionView> {
    const claim = await this.getClaim(claimId);
    const [d] = await db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.id, decisionId),
          eq(payoutDecisions.claimId, claimId)
        )
      )
      .limit(1);
    if (!d) throw new PayoutFlowError('Decision not found', 404);
    if (d.publishedAt)
      throw new PayoutFlowError('The decision is already published', 409);
    const set: Partial<typeof payoutDecisions.$inferInsert> = {
      publishedAt: new Date(),
      publishedBy: actor.id,
      updatedAt: new Date(),
    };
    for (const [k, v] of [
      ['receivedAt', input.receivedAt],
      ['atlaesReceivedAt', input.atlaesReceivedAt],
      ['reviewBy', input.reviewBy],
    ] as const) {
      if (v && !isIsoDate(v)) throw new PayoutFlowError(`Invalid ${k}`);
    }
    if (input.receivedAt) {
      const dates = reviewDates(input.receivedAt);
      set.receivedAt = input.receivedAt;
      if (!hasFormalDeadline(claim))
        set.objectionDeadline = dates.objectionDeadline;
      set.clientReviewBy = dates.clientReviewBy;
    }
    const verified = verifiedDates(claim, input, actor);
    if (verified) {
      Object.assign(set, verified);
      set.clientReviewBy = capReviewDate(
        set.clientReviewBy ?? d.clientReviewBy,
        verified.objectionDeadline,
        todayBerlin()
      );
    }
    if (input.reviewBy) {
      set.clientReviewBy = input.reviewBy;
      set.reviewDueVerifiedAt = new Date();
    }
    set.atlaesReceivedAt =
      input.atlaesReceivedAt ?? d.atlaesReceivedAt ?? todayBerlin();
    if (input.recipient !== undefined) set.recipient = input.recipient;
    const [row] = await db
      .update(payoutDecisions)
      .set(set)
      .where(eq(payoutDecisions.id, decisionId))
      .returning();
    // The verification settles the client's upload task.
    const { PayoutEscrowService } = await import('./escrow');
    await PayoutEscrowService.resolveTasksByKind(
      claimId,
      ['decision_upload'],
      actor.id
    );
    await this.audit(actor, 'payout_decision_published', claimId, {
      decisionId,
      reviewBy: row.clientReviewBy,
      atlaesReceivedAt: row.atlaesReceivedAt,
      notificationDate: row.notificationDate,
      objectionDeadline: row.objectionDeadline,
      deadlineVerified: !!row.deadlineVerifiedAt,
    });
    await this.flagPeriods(claim, row);
    await this.onDecisionRecorded(
      claimId,
      { decisionId, receivedAt: row.receivedAt },
      actor
    );
    return decisionView(row, claim);
  }

  static async getAdminState(claimId: string) {
    const atlaesIban = await currentAtlaesIban();
    const claim = await this.getClaim(claimId);
    const [decisions, rows, inputs] = await Promise.all([
      db
        .select()
        .from(payoutDecisions)
        .where(eq(payoutDecisions.claimId, claimId))
        .orderBy(desc(payoutDecisions.createdAt)),
      this.releases(claimId),
      db
        .select()
        .from(payoutCustomerInputs)
        .where(
          and(
            eq(payoutCustomerInputs.claimId, claimId),
            ne(payoutCustomerInputs.status, 'draft')
          )
        )
        .orderBy(desc(payoutCustomerInputs.createdAt)),
    ]);
    return {
      claimId,
      /** Direct client submission: no escrow funds / release / ZE. */
      payoutRoute: isDirectDrvRefund(claim)
        ? ('direct_to_client' as const)
        : ('escrow' as const),
      flags: {
        smallRefund: claim.payoutSmallRefund ?? false,
        detailsReviewRequired: claim.payoutDetailsReviewRequired,
        amountMismatch: claim.payoutAmountMismatch,
        releasedAt: claim.payoutReleasedAt,
      },
      deregistrationSurcharge: deregistrationSurchargeView(claim, rows),
      decisions: decisions.map((d) => ({
        ...decisionView(d, claim),
        notificationDate: d.notificationDate ?? null,
        deadlineVerifiedAt: d.deadlineVerifiedAt,
        extraction: d.extraction,
        extractionError: d.extractionError,
      })),
      releases: await Promise.all(
        rows.map(async (r) => ({
          ...(await releaseView(claim, r, atlaesIban)),
          invoiceNumber: r.invoiceNumber,
          reviewReasons: r.reviewReasons,
          auditRecord: r.auditRecord,
        }))
      ),
      customerInputs: inputs,
    };
  }

  /**
   * ATLAES Admin: flag (or unflag) the EUR 50 deregistration surcharge for
   * a client without an Abmeldebestätigung. The amount is frozen at "funds
   * received", so the flag is locked once a live release exists; to change
   * it later, cancel the invoice and record the funds again.
   */
  static async setDeregistrationSurcharge(
    claimId: string,
    input: { enabled: boolean; reason?: string | null },
    actor: Actor
  ): Promise<DeregistrationSurchargeView> {
    const claim = await this.getClaim(claimId);
    // The German deregistration service belongs to the DRV refund fee
    // (drv-pack/fee.ts); VBL and bAV claims have no such line.
    if (resolveCaseType(claim) !== 'drv_refund')
      throw new PayoutFlowError(
        'The deregistration surcharge applies to DRV refund claims only'
      );
    const rows = await this.releases(claimId);
    if (deregistrationSurchargeView(claim, rows).locked)
      throw new PayoutFlowError(
        'Funds are already recorded for this case; the surcharge is fixed on the release',
        409
      );
    const reason = input.reason?.trim() || null;
    const [updated] = await db
      .update(claimsTable)
      .set({
        deregistrationSurcharge: input.enabled,
        deregistrationSurchargeReason: input.enabled ? reason : null,
        deregistrationSurchargeSetBy: actor.id,
        deregistrationSurchargeSetAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(claimsTable.id, claimId))
      .returning();
    await this.audit(actor, 'deregistration_surcharge_set', claimId, {
      enabled: input.enabled,
      previous: claim.deregistrationSurcharge,
      reason,
      amountEur: deregistrationSurchargeFor(true, payoutFeeConfig()),
    });
    return deregistrationSurchargeView(updated, rows);
  }

  /** Invoicing stream / admin: Lexoffice number, required before signing. */
  static async setInvoiceNumber(
    releaseId: string,
    invoiceNumber: string,
    actor: Actor | null = null
  ): Promise<void> {
    const [r] = await db
      .update(payoutReleases)
      .set({ invoiceNumber, updatedAt: new Date() })
      .where(
        and(eq(payoutReleases.id, releaseId), eq(payoutReleases.status, 'open'))
      )
      .returning();
    if (!r) throw new PayoutFlowError('Open release not found', 404);
    await this.audit(actor, 'payout_invoice_number_set', r.claimId, {
      releaseId,
      invoiceNumber,
    });
    // The invoice number can be what the release invitation (E1) waited
    // for; plan now instead of at the next daily run.
    await PayoutEmailService.run(r.claimId).catch((error) =>
      logger.error('Payout: e-mail run after invoice number failed', {
        claimId: r.claimId,
        ...toErrorMeta(error),
      })
    );
  }

  /** ATLAES Admin cleared "payout details need review". */
  static async clearReview(releaseId: string, actor: Actor): Promise<void> {
    const [r] = await db
      .update(payoutReleases)
      .set({
        reviewRequired: false,
        reviewClearedAt: new Date(),
        reviewClearedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(payoutReleases.id, releaseId))
      .returning();
    if (!r) throw new PayoutFlowError('Release not found', 404);
    const others = (await this.releases(r.claimId)).filter(
      (x) => x.id !== r.id && x.reviewRequired && x.status !== 'cancelled'
    );
    if (!others.length) {
      await db
        .update(claimsTable)
        .set({ payoutDetailsReviewRequired: false, updatedAt: new Date() })
        .where(eq(claimsTable.id, r.claimId));
    }
    await this.audit(actor, 'payout_review_cleared', r.claimId, { releaseId });
    // A release signed while the review was pending was not queued; queue
    // it now (no-op while another release of the case still needs review)
    // and let E3 go out.
    if (r.status === 'signed') {
      try {
        const { PayoutQueueService } = await import('../payout-queue');
        await PayoutQueueService.onReleased(r.id);
      } catch (error) {
        logger.error('Payout: queueing after review failed', {
          claimId: r.claimId,
          ...toErrorMeta(error),
        });
      }
      await PayoutEmailService.run(r.claimId);
    }
  }

  /**
   * Cancels a release the client has not signed yet, e.g. funds recorded
   * with a typo or against the wrong case. Its invoice gets a cancellation
   * (InvoicingService.cancel, no reissue); a statement line it came from
   * goes back to the reconciliation queue so it can be assigned again; the
   * funds can then be recorded afresh. A signed release has a ZE and
   * possibly payout lines and is refused here.
   */
  static async cancelRelease(
    releaseId: string,
    input: { reason: string },
    actor: Actor
  ): Promise<void> {
    const reason = input.reason.trim();
    if (!reason)
      throw new PayoutFlowError('Give a reason for the cancellation');
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!r) throw new PayoutFlowError('Release not found', 404);
    if (r.status !== 'open')
      throw new PayoutFlowError(
        r.status === 'signed'
          ? 'The client has already signed this release; it cannot be cancelled here'
          : 'The release is already cancelled',
        409
      );

    const [updated] = await db
      .update(payoutReleases)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(
        and(eq(payoutReleases.id, releaseId), eq(payoutReleases.status, 'open'))
      )
      .returning({ id: payoutReleases.id });
    if (!updated)
      throw new PayoutFlowError('The release changed meanwhile; reload', 409);

    const receipts = await db
      .select({
        id: fundsReceipts.id,
        statementLineId: fundsReceipts.statementLineId,
      })
      .from(fundsReceipts)
      .where(eq(fundsReceipts.payoutReleaseId, releaseId));
    const cancelledInvoices: string[] = [];
    const invoiceErrors: string[] = [];
    for (const receipt of receipts) {
      const linked = await db
        .select({ id: invoices.id, status: invoices.status })
        .from(invoices)
        .where(
          and(
            eq(invoices.fundsReceiptId, receipt.id),
            eq(invoices.kind, 'invoice')
          )
        );
      for (const inv of linked.filter((i) => i.status !== 'cancelled')) {
        try {
          const { InvoicingService } = await import('../invoicing');
          await InvoicingService.cancel(inv.id, {
            reissue: false,
            actorId: actor.id,
            reason: `Release cancelled: ${reason}`,
          });
          cancelledInvoices.push(inv.id);
        } catch (error) {
          // Already cancelled, or paid: ops handle it in the invoices list.
          invoiceErrors.push(
            error instanceof Error ? error.message : String(error)
          );
        }
      }
      if (receipt.statementLineId) {
        await db
          .update(fundsReceipts)
          .set({ statementLineId: null })
          .where(eq(fundsReceipts.id, receipt.id));
        await db
          .update(statementLines)
          .set({
            status: 'unmatched',
            claimId: null,
            resolvedBy: null,
            resolvedAt: null,
          })
          .where(eq(statementLines.id, receipt.statementLineId));
      }
    }

    await this.audit(actor, 'payout_release_cancelled', r.claimId, {
      releaseId,
      reason,
      amountReceivedEur: r.amountReceivedEur,
      valueDate: r.valueDate,
      cancelledInvoices,
      invoiceErrors,
      statementLinesReopened: receipts
        .map((x) => x.statementLineId)
        .filter(Boolean),
    });
    await PayoutEmailService.run(r.claimId);
  }

  static async listOpenCustomerInputs() {
    return (
      db
        .select()
        .from(payoutCustomerInputs)
        .where(eq(payoutCustomerInputs.status, 'open'))
        // No verified deadline first: it needs checking now.
        .orderBy(
          sql`${payoutCustomerInputs.objectionDeadline} asc nulls first`,
          asc(payoutCustomerInputs.createdAt)
        )
    );
  }

  // ---------------- client ----------------

  static async getClientState(userId: string): Promise<ClientPayoutState> {
    const atlaesIban = await currentAtlaesIban();
    const claim = await this.claimForUser(userId);
    const direct = isDirectDrvRefund(claim);
    const gated = !direct && readinessGated(claim);
    const allRows = await this.releases(claim.id);
    // Spec v1.5: a GPR release, and its decision, reach the client only once
    // matched; until then the payout is internal (no task, banner, screen).
    const rows = gated
      ? allRows.filter((r) => releaseOpenToClient(true, r))
      : allRows;
    // The direct route has no escrow release; a stale one (created before a
    // route change) is never offered for signing.
    const release = direct ? null : this.currentRelease(rows);
    // Only a published (admin-verified) decision is shown; under the gate
    // the one matched to the visible release.
    let decision: DecisionRow | null = null;
    if (!gated) decision = await this.latestDecision(claim.id, true);
    else if (release) {
      decision = release.decisionId
        ? await this.decisionById(release.decisionId)
        : await this.latestDecision(claim.id, true);
    }
    const { DecisionReportService } = await import('./decision-report');
    const report = await DecisionReportService.latest(claim.id);
    const reportDraft =
      decision && !decision.reviewOutcome
        ? await DecisionReportService.draft(decision.id)
        : null;

    const tasks: ClientPayoutTask[] = [];
    if (decision && !decision.reviewOutcome) {
      tasks.push({
        kind: 'review_decision',
        id: decision.id,
        title: 'Review your refund decision',
        dueDate: decision.clientReviewBy,
        // A started report is resumed where the client left it.
        href: reportDraft
          ? '/account/payout/review/missing'
          : '/account/payout/review',
      });
    }
    // Payout authorisation: decision published, funds matched, no hold.
    // Spec v1.5 (GPR): one journey, so the review comes first.
    if (
      release &&
      release.status === 'open' &&
      decision &&
      (!gated || decision.reviewOutcome) &&
      !claim.payoutHoldAt
    ) {
      tasks.push({
        kind: 'release_refund',
        id: release.id,
        title: 'Release your refund',
        dueDate: null,
        href: '/account/payout/release',
      });
    }
    const { PayoutEscrowService } = await import('./escrow');
    const extra = await PayoutEscrowService.clientExtras(
      claim,
      rows,
      !!decision,
      gated
    );
    tasks.push(...extra.tasks);
    return {
      claimId: claim.id,
      payoutRoute: direct ? 'direct_to_client' : 'escrow',
      zeApplicable: !direct,
      client: { firstName: claim.firstName, lastName: claim.lastName },
      tasks,
      decision: decision ? clientDecisionView(decision, claim) : null,
      release: release
        ? await releaseView(claim, release, atlaesIban, !!decision)
        : null,
      decisionRequest: extra.decisionRequest,
      transfer: direct ? null : extra.transfer,
      reportDraft,
      report,
    };
  }

  static async decisionDocumentUrl(
    userId: string,
    decisionId: string,
    download = false
  ): Promise<string | null> {
    const { decision } = await this.decisionForUser(userId, decisionId);
    if (!decision.documentId) return null;
    const [doc] = await db
      .select({ s3Key: documents.s3Key, fileName: documents.fileName })
      .from(documents)
      .where(eq(documents.id, decision.documentId))
      .limit(1);
    return doc
      ? getPresignedUrl(doc.s3Key, 900, download ? doc.fileName : undefined)
      : null;
  }

  /** "Everything looks right" → event "Bescheid confirmed". */
  static async confirmDecision(
    userId: string,
    decisionId: string
  ): Promise<void> {
    const { claim } = await this.decisionForUser(userId, decisionId);
    const [row] = await db
      .update(payoutDecisions)
      .set({
        reviewOutcome: 'confirmed',
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payoutDecisions.id, decisionId),
          isNull(payoutDecisions.reviewOutcome)
        )
      )
      .returning({ id: payoutDecisions.id });
    if (!row) throw new PayoutFlowError('This review is no longer open', 409);
    const { DecisionReportService } = await import('./decision-report');
    await DecisionReportService.discardDraft(decisionId);
    await this.audit({ id: userId }, 'payout_bescheid_confirmed', claim.id, {
      decisionId,
    });
    await PayoutEmailService.run(claim.id);
  }

  /**
   * Step 1: bank details. Validated for the route the currency implies
   * (EUR → A; otherwise the local fields for B, BIC checked again when C
   * is chosen). Flags "payout details need review" and notifies the
   * registered address on a change / third-party holder / country
   * mismatch.
   */
  static async saveBankDetails(
    userId: string,
    releaseId: string,
    input: BankDetailsInput
  ): Promise<{ validation: BankValidationResult; release: ReleaseView }> {
    const atlaesIban = await currentAtlaesIban();
    const { claim, release } = await this.releaseForUser(userId, releaseId);
    if (release.status !== 'open')
      throw new PayoutFlowError('This release is no longer open', 409);
    const currency = normaliseCurrency(input.currency);
    const route: PayoutRouteCode = currency === 'EUR' ? 'A' : 'B';
    const validation = validateBankDetails(input, route);
    if (!validation.ok || !validation.account) {
      return {
        validation,
        release: await releaseView(claim, release, atlaesIban),
      };
    }
    const account: PayoutAccount = validation.account;
    const reasons: PayoutReviewReason[] = reviewReasons(
      {
        accountHolder: account.accountHolder,
        country: account.country,
        iban: account.iban ?? null,
        accountNumber: account.accountNumber ?? null,
        bic: account.bic ?? null,
      },
      {
        accountHolderName: claim.accountHolderName,
        iban: claim.iban,
        accountNumber: claim.accountNumber,
        swiftBic: claim.swiftBic,
        bsb: claim.bsb,
        bankCountry: claim.bankCountry,
      },
      {
        firstName: claim.firstName,
        lastName: claim.lastName,
        residenceCountry: claim.currentCountry,
        nationality: claim.nationality,
      }
    );
    const prevReasons = (release.reviewReasons ?? []) as PayoutReviewReason[];
    // jsonb does not keep key order: compare with sorted keys.
    const changedFromLastSave =
      canonicalJson(release.account ?? null) !== canonicalJson(account);
    // ATLAES's review clearance covers the account it was given for: saving
    // the same account again keeps it, a different account needs a new
    // review (otherwise the stale clearance hides "Mark details reviewed"
    // while the claim flag holds the payout queue, or lets an unreviewed
    // account through).
    const keepClearance =
      !changedFromLastSave && release.reviewClearedAt !== null;
    const needsReview = reasons.length > 0 && !keepClearance;
    const [updated] = await db
      .update(payoutReleases)
      .set({
        account,
        accountConfirmedAt: new Date(),
        // EUR → SEPA without a choice; otherwise the route step decides.
        route: currency === 'EUR' ? 'A' : null,
        routeChoice: null,
        reviewRequired: needsReview,
        reviewReasons: reasons,
        reviewClearedAt: keepClearance ? release.reviewClearedAt : null,
        reviewClearedBy: keepClearance ? release.reviewClearedBy : null,
        updatedAt: new Date(),
      })
      .where(eq(payoutReleases.id, releaseId))
      .returning();
    // The claim flag covers every live release of the case (as in
    // clearReview), not just this one.
    const othersPending = (await this.releases(claim.id)).some(
      (x) =>
        x.id !== releaseId &&
        x.status !== 'cancelled' &&
        x.reviewRequired &&
        !x.reviewClearedAt
    );
    await db
      .update(claimsTable)
      .set({
        payoutDetailsReviewRequired: needsReview || othersPending,
        updatedAt: new Date(),
      })
      .where(eq(claimsTable.id, claim.id));
    await this.audit(
      { id: userId },
      'payout_bank_details_confirmed',
      claim.id,
      {
        releaseId,
        reviewReasons: reasons,
      }
    );
    if (reasons.length && (changedFromLastSave || !prevReasons.length)) {
      await this.notifyDetailsReview(claim, reasons).catch((error) =>
        logger.error('Payout: review notice failed', {
          claimId: claim.id,
          ...toErrorMeta(error),
        })
      );
    }
    return {
      validation,
      release: await releaseView(claim, updated, atlaesIban),
    };
  }

  private static async notifyDetailsReview(
    claim: ClaimRow,
    reasons: PayoutReviewReason[]
  ): Promise<void> {
    const [u] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, claim.userId))
      .limit(1);
    if (u?.email) {
      // Wording provisional (the brief names the notice but gives no text).
      await sendClientUpdateEmail({
        to: u.email,
        subject: 'Your payout details were updated',
        paragraphs: [
          `Hi ${claim.firstName || 'there'},`,
          'The bank details for your refund payout were just confirmed in your Germany Pension Refund account. Because they differ from the details we had on file, or the account is held by someone else or in another country, our team will review them before the transfer.',
          'If you did not make this change, please reply to this e-mail straight away.',
        ],
        fromName: 'Germany Pension Refund',
      });
    }
    await sendOpsLawFirmActivityEmail({
      brand: mailBrandForClaim(claim),
      subject: `Payout details need review: ${claimantName(claim)}`,
      summary: `Payout details for ${claimantName(claim)} need review before the payout queue.`,
      detailLines: reasons.map((r) => r.detail),
      claimUrl: adminCaseUrl(claim.id),
    }).catch(() => false);
  }

  /** Step 2 data: route options for the confirmed account (text F). */
  static async getRouteOptions(
    userId: string,
    releaseId: string
  ): Promise<RouteOptions> {
    const { release } = await this.releaseForUser(userId, releaseId);
    const account = release.account as PayoutAccount | null;
    if (!account)
      throw new PayoutFlowError('Confirm your bank details first', 409);
    const rate =
      account.currency === 'EUR'
        ? null
        : await ecbReferenceRate(account.currency);
    return buildRouteOptions({
      amountAvailableEur: Number(release.clientAmountEur),
      currency: account.currency,
      referenceRate: rate,
    });
  }

  /**
   * Step 2: the client's route choice, logged with what was displayed
   * (option, cost figure, estimate, reference rate + timestamp,
   * disclosure version). Option 1 for a non-EUR account means a separate
   * EUR account: the client re-enters it on step 1 (`needsEurAccount`).
   */
  static async chooseRoute(
    userId: string,
    releaseId: string,
    option: 1 | 2 | 3
  ): Promise<{
    release: ReleaseView;
    needsEurAccount: boolean;
    errors?: BankValidationResult['errors'];
  }> {
    const atlaesIban = await currentAtlaesIban();
    const { claim, release } = await this.releaseForUser(userId, releaseId);
    if (release.status !== 'open')
      throw new PayoutFlowError('This release is no longer open', 409);
    const account = release.account as PayoutAccount | null;
    if (!account)
      throw new PayoutFlowError('Confirm your bank details first', 409);
    const options = await this.getRouteOptions(userId, releaseId);
    const chosen = options.options.find((o) => o.option === option);
    if (!chosen || !chosen.available)
      throw new PayoutFlowError('This payout option is not available');
    const route = routeForOption(option);
    if (route === 'A' && account.currency !== 'EUR') {
      return {
        release: await releaseView(claim, release, atlaesIban),
        needsEurAccount: true,
      };
    }
    if (route === 'C') {
      const v = validateBankDetails(
        {
          ...account,
          iban: account.iban,
          accountNumber: account.accountNumber,
          routingNumber:
            account.routingLabel === 'Routing number'
              ? account.routingValue
              : null,
          ifsc: account.routingLabel === 'IFSC' ? account.routingValue : null,
          sortCode:
            account.routingLabel === 'Sort code' ? account.routingValue : null,
          bsb: account.routingLabel === 'BSB' ? account.routingValue : null,
          transitNumber:
            account.routingLabel === 'Transit/Institution'
              ? account.routingValue?.split('-')[0]
              : null,
          institutionNumber:
            account.routingLabel === 'Transit/Institution'
              ? account.routingValue?.split('-')[1]
              : null,
          clabe: account.country === 'MX' ? account.accountNumber : null,
        },
        'C'
      );
      if (!v.ok)
        return {
          release: await releaseView(claim, release, atlaesIban),
          needsEurAccount: false,
          errors: v.errors,
        };
    }
    const log: PayoutRouteChoiceLog = {
      option,
      route,
      currency: options.currency,
      amountAvailableEur: options.amountAvailableEur,
      costRate: chosen.costRate,
      costEur: chosen.costEur,
      estimatedTargetAmount: chosen.estimatedTargetAmount,
      referenceRate: options.referenceRate?.rate ?? null,
      referenceRateDate: options.referenceRate?.date ?? null,
      shownAt: new Date().toISOString(),
      disclosureVersion: ROUTE_DISCLOSURE_VERSION,
    };
    const [updated] = await db
      .update(payoutReleases)
      .set({ route, routeChoice: log, updatedAt: new Date() })
      .where(eq(payoutReleases.id, releaseId))
      .returning();
    await this.audit({ id: userId }, 'payout_route_chosen', claim.id, {
      releaseId,
      ...log,
    });
    return {
      release: await releaseView(claim, updated, atlaesIban),
      needsEurAccount: false,
    };
  }

  private static zeInput(
    claim: ClaimRow,
    release: ReleaseRow,
    now: Date,
    docNumber: string,
    atlaesIban: string | null
  ): ZahlungserklaerungInput {
    const account = release.account as PayoutAccount;
    return {
      firstName: claim.firstName ?? '',
      lastName: claim.lastName ?? '',
      aktenzeichen: claim.lawFirmRef ?? '[AZ]',
      amountReceivedEur: Number(release.amountReceivedEur),
      invoiceNumber: release.invoiceNumber ?? '[Rechnungsnummer]',
      atlaesIban: atlaesIban ?? '[ATLAES-IBAN]',
      route: (release.route as PayoutRouteCode) ?? 'A',
      account: {
        accountHolder: account.accountHolder,
        bank: account.bank,
        accountNumber: account.accountNumber || account.iban || '',
        bic: account.bic ?? null,
        routingLabel: account.routingLabel ?? null,
        routingValue: account.routingValue ?? null,
        currency: account.currency,
      },
      date: berlinWallClock(now),
      signedAt: berlinWallClock(now),
      documentId: docNumber,
      feeConfig: payoutFeeConfig(),
      deregistrationSurchargeEur: Number(
        release.deregistrationSurchargeEur ?? 0
      ),
    };
  }

  /** Screen 12 preview: the D + E text the client signs. */
  static async previewZe(
    userId: string,
    releaseId: string
  ): Promise<{ text: ZahlungserklaerungText; blockers: string[] }> {
    const atlaesIban = await currentAtlaesIban();
    const { claim, release } = await this.releaseForUser(userId, releaseId);
    if (!release.account)
      throw new PayoutFlowError('Confirm your bank details first', 409);
    const text = buildZahlungserklaerungText(
      this.zeInput(claim, release, new Date(), '[ID]', atlaesIban)
    );
    // Before signing the timestamp and signature do not exist yet; show the
    // template placeholders (Figma 12).
    const placeholder = (line: string): string =>
      line
        .replace(
          / am .+ · Dokument-ID \[ID\]$/,
          ' am [Zeitstempel] · Dokument-ID [ID]'
        )
        .replace(
          / on .+ · Document ID \[ID\]$/,
          ' on [timestamp] · Document ID [ID]'
        )
        .replace(/Unterschrift:$/, 'Unterschrift: [Unterschrift]')
        .replace(/Signature:$/, 'Signature: [signature]');
    const mapSections = (xs: typeof text.german) =>
      xs.map((sec) => ({ ...sec, lines: sec.lines.map(placeholder) }));
    return {
      text: {
        ...text,
        german: mapSections(text.german),
        english: mapSections(text.english),
      },
      blockers: await signingBlockers(
        claim,
        release,
        atlaesIban,
        !!(await this.latestDecision(claim.id, true))
      ),
    };
  }

  /**
   * Step 3: drawn signature → ZE PDF (D + E, one signature event), stored
   * immutably on the case with its audit record; event "ZE signed"; the
   * claim enters the payout queue (`payout_released_at`).
   */
  static async sign(
    userId: string,
    releaseId: string,
    input: { signatureDataUrl: string; ip: string | null }
  ): Promise<{ release: ReleaseView; url: string | null }> {
    const atlaesIban = await currentAtlaesIban();
    const { claim, release } = await this.releaseForUser(userId, releaseId);
    if (release.status !== 'open')
      throw new PayoutFlowError('This release is no longer open', 409);
    // Spec v1.5: confirming or reporting an issue comes before the payout.
    if (readinessGated(claim)) {
      const decision = release.decisionId
        ? await this.decisionById(release.decisionId)
        : await this.latestDecision(claim.id, true);
      if (decision && !decision.reviewOutcome)
        throw new PayoutFlowError(
          'Please review your refund decision first',
          409,
          'review_open'
        );
    }
    const blockers = await signingBlockers(
      claim,
      release,
      atlaesIban,
      !!(await this.latestDecision(claim.id, true))
    );
    if (blockers.length)
      throw new PayoutFlowError(
        'The payment instruction cannot be signed yet',
        409,
        blockers.join(',')
      );
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(
      input.signatureDataUrl || ''
    );
    if (!m) throw new PayoutFlowError('Please draw your signature');
    const png = Buffer.from(m[1], 'base64');
    if (png.length < 200 || png.length > 600 * 1024)
      throw new PayoutFlowError('Please draw your signature');

    const now = new Date();
    const docNumber = documentNumber(now);
    const zeInput = this.zeInput(claim, release, now, docNumber, atlaesIban);
    const pdf = await PDFDocument.create();
    pdf.setTitle(`Zahlungserklärung ${docNumber}`);
    const text = await renderZahlungserklaerung(
      pdf,
      zeInput,
      new Uint8Array(png)
    );
    const bytes = Buffer.from(await pdf.save());
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const fileName = `Zahlungserklaerung-${docNumber}.pdf`;
    const s3Key = `claims/${claim.id}/payout/ze/${docNumber}.pdf`;
    await uploadFile(s3Key, bytes, 'application/pdf');
    const [doc] = await db
      .insert(documents)
      .values({
        userId: claim.userId,
        fileName,
        fileType: 'application/pdf',
        fileSize: bytes.length,
        s3Key,
        documentType: 'zahlungserklaerung',
        status: 'completed',
      })
      .returning();
    await db.insert(claimDocuments).values({
      claimId: claim.id,
      documentId: doc.id,
      documentRole: 'zahlungserklaerung',
    });

    const account = release.account as PayoutAccount;
    const auditRecord = {
      ...((release.auditRecord as object) ?? {}),
      event: 'ZE signed',
      name: `${claim.firstName ?? ''} ${claim.lastName ?? ''}`.trim(),
      clientId: claim.userId,
      claimId: claim.id,
      timestamp: now.toISOString(),
      ip: input.ip,
      documentId: docNumber,
      documentSha256: sha256,
      route: release.route,
      figures: text.split,
      invoiceNumber: release.invoiceNumber,
      account,
      routeChoice: release.routeChoice,
      disclosureVersion:
        (release.routeChoice as PayoutRouteChoiceLog | null)
          ?.disclosureVersion ?? null,
    };
    const [updated] = await db
      .update(payoutReleases)
      .set({
        status: 'signed',
        zeDocumentNumber: docNumber,
        zeDocumentId: doc.id,
        zeS3Key: s3Key,
        zeSha256: sha256,
        signedAt: now,
        signerIp: input.ip,
        auditRecord,
        updatedAt: now,
      })
      .where(
        and(eq(payoutReleases.id, releaseId), eq(payoutReleases.status, 'open'))
      )
      .returning();
    if (!updated)
      throw new PayoutFlowError('This release is no longer open', 409);
    await db
      .update(claimsTable)
      .set({
        payoutReleasedAt: now,
        payoutReleaseId: releaseId,
        payoutZeDocumentId: doc.id,
        payoutZeS3Key: s3Key,
        updatedAt: now,
      })
      .where(eq(claimsTable.id, claim.id));
    await this.audit({ id: userId }, 'payout_ze_signed', claim.id, auditRecord);
    logger.info('Payout: ZE signed', {
      claimId: claim.id,
      releaseId,
      docNumber,
    });
    // Queue the transfer lines now, so E3 ("added to the payout queue")
    // goes out only once the payout really is queued.
    try {
      const { PayoutQueueService } = await import('../payout-queue');
      await PayoutQueueService.onReleased(releaseId);
    } catch (error) {
      logger.error('Payout: queueing after signing failed', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
    await PayoutEmailService.run(claim.id);
    return {
      release: await releaseView(claim, updated, atlaesIban),
      url: await getPresignedUrl(s3Key, 900),
    };
  }

  static async signedZeUrl(
    userId: string,
    releaseId: string
  ): Promise<string | null> {
    const { release } = await this.releaseForUser(userId, releaseId);
    return release.zeS3Key ? getPresignedUrl(release.zeS3Key, 900) : null;
  }

  /** Raw bytes of the signed ZE (download fallback without S3 presigning). */
  static async signedZeBytes(
    userId: string,
    releaseId: string
  ): Promise<Buffer> {
    const { release } = await this.releaseForUser(userId, releaseId);
    if (!release.zeS3Key) throw new PayoutFlowError('Not signed yet', 404);
    return downloadFile(release.zeS3Key);
  }

  /** Open payout tasks for a set of claims (admin dashboards). */
  static async openReleases(claimIds: string[]) {
    if (!claimIds.length) return [];
    return db
      .select()
      .from(payoutReleases)
      .where(
        and(
          inArray(payoutReleases.claimId, claimIds),
          eq(payoutReleases.status, 'open')
        )
      );
  }
}
