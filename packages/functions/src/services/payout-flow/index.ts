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
  or,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  sql,
} from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import {
  currentCustomerView,
  onlyViewedClaim,
} from '../../utils/customer-view-context';
import { logger, toErrorMeta } from '../../utils/logger';
import { getPresignedUrl, uploadFile, downloadFile } from '../../utils/s3';
import { forbiddenMessage } from '../../utils/staff-roles';
import { StaffRolesService } from '../staff-roles';
import {
  NEWER_AMOUNT,
  differingReleases,
  isMatchHeld,
  matchHeldNote,
  rematchPending,
} from './match-hold';
import {
  latestFirst,
  latestPublished,
  matchChoices,
  outdatedMatch,
  suggestedDecision,
} from './decision-order';
import { holdForNewerDecision, newerReason } from './newer-decision';
import { decisionHold } from './decision-hold';
import { REPORT_OPEN, clearHeldAt, openTransferReports } from './release-holds';
import {
  arrivedAfterMatch,
  newerUncheckedDecision,
  noNewerUnchecked,
  UNCHECKED_NOTE,
  type UncheckedDecision,
} from '../unchecked-decisions';
import {
  payableCents,
  paymentPosition,
  syncMissingRest,
} from '../partial-payment';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  payoutCustomerInputs,
  payoutDecisions,
  payoutReleases,
  UPLOAD_REJECTED,
  type DecisionRecipient,
  type PayoutAccount,
  type PayoutDecisionPeriod,
  type PayoutQuote,
  type PayoutReviewReason,
  type PayoutRouteChoiceLog,
  type PayoutRouting,
} from '../../drizzle/schema/payout';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import {
  fundsReceipts,
  invoices,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import {
  computeFeeSplit,
  deregistrationSurchargeFor,
  type FeeSplit,
} from '../drv-pack/fee';
import { invoiceAmount } from '../invoicing/build';
import { invoicingConfig } from '../invoicing/config';
import {
  checkDecisionType,
  logDecisionEvent,
  typeAudit,
} from './decision-type';
import {
  caseFile,
  caseFileDay,
  dayReceived,
  findingsFor,
  mustBeChecked,
  refuseSecondWaiting,
  reopenLetter,
  requireFindingsSettled,
} from './decision-check';
import { hasRejectionWording } from '../law-firm-letters/extract';
import { DIRECT_ROUTE_NO_ESCROW, isDirectDrvRefund } from '../drv-pack/route';
import { extractDrvRefundDecisionDetails } from '../drv-refund-decision-extraction';
import {
  buildZahlungserklaerungText,
  renderZahlungserklaerung,
  type ZahlungserklaerungInput,
  type ZahlungserklaerungText,
} from '../gpr-payout/zahlungserklaerung';
import { PayoutEmailService } from '../payout-emails';
import {
  causesToDecide,
  endedCauses,
  inviteAnywayKey,
} from '../payout-emails/ended-claim';
import { endedText } from '../payout-emails/planner';
import { PAYOUT_TEMPLATE_VERSION } from '../payout-emails/templates';
import {
  sendOpsClaimAttentionEmail,
  sendOpsLawFirmActivityEmail,
} from '../email';
import { mailBrandForClaim } from '../mail-brand';
import { PayoutAccountsService } from '../payout-accounts';
import { dailyTransferLimitEur } from '../payout-queue/config';
import { lockClaimWithReleases } from '../payout-queue/transfer-lock';
import { adminCaseUrl } from '../client-updates';
import { payoutFeeConfig, ROUTE_DISCLOSURE_VERSION } from './config';
import { addPrior, type BookingTerms } from '../payout-customers/terms';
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
  payoutCasesOf,
  uninvitedCases,
  type PayoutCaseView,
} from './client-cases';
import {
  companyPayoutFirst,
  otherPayoutOf,
  withOpenPayout,
  type OtherPayoutView,
} from '../service-scope';
import { clientDueEur } from './due';
import {
  buildRefundBreakdown,
  figureProblems,
  SMALL_REFUND_FLAG,
  type RefundBreakdown,
  type ReleaseFigures,
} from './refund-breakdown';
import {
  AWARD_BASES,
  awardFigures,
  awardState,
  isAdditionalRefund,
  priorFeesOf,
  type AwardBasis,
  type AwardFigures,
  type PriorFees,
  suggestedPriorAward,
  wasInstructed,
} from './additional-award';
import { activeDelay, type PayoutDelay } from './confirmations';
import type { ClientTransferView } from './transfer-view';
import { sendCanContinue, sendDetailsUpdated } from './client-notices';
import type { PayoutRouteCode } from './providers';
import { ecbReferenceRate } from './ecb';
import { buildQuote, illustrationDiffers, termsDiffer } from './quote';
import { routingLabelFor } from './intake-profiles';
import {
  lastFour,
  planMethods,
  validateReleaseBank,
  type Destination,
  type MethodPlan,
  type ReleaseBankInput,
  type ReleaseBankResult,
} from './release-methods';
import { normaliseCurrency } from './currency-routing';
import { OpsSettingsService } from '../ops-settings';
import { sinceUpdate, updateStart } from '../update-start';
import { StaffTaskSources } from '../staff-tasks/sources';
import { isRejectionDocument } from '../drv-rejections/lookup';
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
  countryName,
  isValidIban,
  SEPA_COUNTRIES,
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
  /** Further decision: earlier award, new total and the difference. */
  award: AwardFigures | null;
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
  /** An additional refund, after an earlier payout of the same case. */
  additional: boolean;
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
  /** Told to the client in place of the usual estimate. */
  delay: PayoutDelay | null;
}

/** Screen 3: where the refund can go and how (spec v1.5). */
export interface PayoutOptionsView extends MethodPlan {
  amountEur: number;
  /** null: ask for bank country and currency first. */
  destination: Destination | null;
  /** The saved account at that destination, for the summary line. */
  saved: { bank: string; lastFour: string | null } | null;
  /** Managed conversion; null when no current estimate can be shown. */
  quote: PayoutQuote | null;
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
    /** Staff rejected the last upload: not the refund decision. */
    rejectedAt: string | null;
    notReceivedAt: string | null;
  };
  /** GPR: spec v1.5 of 18 Dec 2026. CompanyPension keeps the 30 Oct flow. */
  gated: boolean;
  /** After signing: where the payout stands. */
  transfer: ClientTransferView | null;
  /** Every payout of the case, once there is more than one. */
  history: RefundHistoryEntry[];
  /** The refunds of an account that has more than one (client-cases). */
  cases: PayoutCaseView[];
  /** Nothing says which one is meant: the client chooses first. */
  choose: boolean;
  /** Another claim of the account with a payout; the open one first. */
  otherPayout: OtherPayoutView | null;
}

export interface RefundHistoryEntry {
  releaseId: string;
  additional: boolean;
  decisionDate: IsoDate | null;
  /** Payout amount; null while staff check the figures. */
  amountEur: number | null;
  /** The next step of an open payout; null once it is signed. */
  open: 'review' | 'release' | null;
  /** Signed payouts: their own transfer and confirmations. */
  transfer: ClientTransferView | null;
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
  claim: Pick<ClaimRow, 'caseType' | 'pensionType' | 'applicationId'>,
  input: VerifiedDatesInput,
  actor: Actor,
  /** GPR: nobody is notified before the decision is made. */
  decisionDate: IsoDate | null = null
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
    todayBerlin(),
    resolveCaseType(claim) === 'drv_refund' ? decisionDate : null
  );
  if (problem) throw new PayoutFlowError(problem, 400, 'deadline_invalid');
  return {
    notificationDate,
    objectionDeadline,
    deadlineVerifiedAt: new Date(),
    deadlineVerifiedBy: actor.id,
  };
}

/** GPR: stored dates that cannot be right are not published. */
function refuseStoredDates(
  claim: Pick<ClaimRow, 'caseType' | 'pensionType' | 'applicationId'>,
  d: Pick<
    DecisionRow,
    'notificationDate' | 'objectionDeadline' | 'decisionDate'
  >
): void {
  if (resolveCaseType(claim) !== 'drv_refund') return;
  const problem = verifiedDatesProblem(
    d.notificationDate,
    d.objectionDeadline,
    todayBerlin(),
    d.decisionDate
  );
  if (problem)
    throw new PayoutFlowError(
      `The dates on file cannot be right. ${problem}. Correct them before publishing.`,
      400,
      'deadline_invalid'
    );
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
    award: awardFigures(d),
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
    accountType: c.bankAccountType ?? null,
    postalCode: c.currentPostalCode ?? null,
    ...intakeRouting(c),
  };
}

/**
 * Bank country and currency of the payout: as chosen on screen 3, else the
 * confirmed account, else the intake. The currency asked for at intake
 * counts, also where the intake proposed euros instead.
 */
function destinationOf(c: ClaimRow, r: ReleaseRow): Destination | null {
  const chosen = (r.routing as PayoutRouting | null)?.destination;
  if (chosen) return chosen;
  const a = r.account as PayoutAccount | null;
  const d = a ?? {
    country: countryCode(c.bankCountry) ?? '',
    currency:
      c.requestedCurrency || c.preferredCurrency || (c.iban ? 'EUR' : ''),
  };
  const currency = normaliseCurrency(d.currency);
  return /^[A-Z]{2}$/.test(d.country) && /^[A-Z]{3}$/.test(currency)
    ? { country: d.country, currency }
    : null;
}

function managedCleared(r: ReleaseRow, d: Destination): boolean {
  const x = (r.routing as PayoutRouting | null)?.cleared;
  return !!x && x.country === d.country && x.currency === d.currency;
}

function planFor(c: ClaimRow, r: ReleaseRow, d: Destination): MethodPlan {
  // A payout hold stops every release action; no workaround is offered.
  if (c.payoutHoldAt)
    return { restricted: true, unsupportedCurrency: null, methods: [] };
  return planMethods(d, managedCleared(r, d));
}

/** For the admin: what the client asked for and what still needs staff. */
export function payoutMethodView(c: ClaimRow, r: ReleaseRow) {
  const destination = destinationOf(c, r);
  const plan = destination ? planFor(c, r, destination) : null;
  return {
    route: (r.route as PayoutRouteCode | null) ?? null,
    destination,
    restricted: plan?.restricted ?? false,
    /** The client waits for `clearDestination` on the managed conversion. */
    needsClearance:
      r.status === 'open' &&
      !!plan?.methods.some((m) => m.route === 'B' && m.state === 'check'),
    estimate: r.route === 'B' ? quoteOf(r) : null,
  };
}

const quoteOf = (r: ReleaseRow): PayoutQuote | null =>
  (r.routeChoice as PayoutRouteChoiceLog | null)?.quote ?? null;

/** The route choice with this quote, and the log fields that go with it. */
function withQuote(
  choice: PayoutRouteChoiceLog,
  quote: PayoutQuote | null
): PayoutRouteChoiceLog {
  const { earlierQuotes: _, ...rest } = choice;
  return {
    ...rest,
    quote,
    costRate: quote?.tier ?? null,
    costEur: quote?.costEur ?? null,
    estimatedTargetAmount: quote?.estimate ?? null,
    referenceRate: quote?.referenceRate ?? null,
    referenceRateDate: quote?.rateDate ?? null,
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

export function releaseFigures(r: ReleaseRow): ReleaseFigures {
  return {
    amountReceived: Number(r.amountReceivedEur),
    fee: Number(r.feeEur),
    deregistration: Number(r.deregistrationSurchargeEur ?? 0),
    lawFirmFee: Number(r.lawFirmFeeEur),
    atlaesShare: Number(r.atlaesShareEur),
    clientAmount: Number(r.clientAmountEur),
    capped: r.feeCapped,
    smallRefund: r.smallRefund,
    additional: isAdditionalRefund(r),
    prior: r.priorFees ?? null,
    notReturned: Number(r.returnShortfallEur ?? 0),
  };
}

/** Rate and cap this release was booked with, else the standard terms. */
export const feeConfigOf = (r: Pick<ReleaseRow, 'feeConfig'>) => ({
  ...payoutFeeConfig(),
  ...r.feeConfig,
});

/**
 * Fee split of newly received funds. GPR, after an earlier payout of the
 * case: reconciled with the cap already used, the law firm's retention and
 * the deregistration service (spec v1.5, "Additional award").
 */
export function splitReceivedFunds(
  claim: Pick<ClaimRow, 'deregistrationSurcharge'> &
    Parameters<typeof readinessGated>[0],
  releases: ReleaseRow[],
  amountEur: number,
  /** Checked terms of a mandate from before the platform. */
  terms: BookingTerms | null = null
): { split: FeeSplit; prior: PriorFees | null; previousId: string | null } {
  const cfg = { ...payoutFeeConfig(), ...terms?.config };
  const prior = readinessGated(claim)
    ? addPrior(priorFeesOf(releases), terms?.prior ?? null)
    : null;
  const previous = prior
    ? releases
        .filter(wasInstructed)
        .sort(
          (a, b) => (b.signedAt?.getTime() ?? 0) - (a.signedAt?.getTime() ?? 0)
        )[0]
    : null;
  return {
    split: computeFeeSplit(amountEur, cfg, {
      deregistrationSurchargeEur: deregistrationSurchargeFor(
        terms ? terms.deregistration : claim.deregistrationSurcharge,
        cfg
      ),
      prior,
    }),
    prior,
    previousId: previous?.id ?? null,
  };
}

/** Once the cap is used up there is nothing to invoice. */
export const needsInvoice = (r: ReleaseRow): boolean =>
  invoiceAmount(
    { ...releaseFigures(r), valueDate: r.valueDate },
    invoicingConfig()
  ) > 0;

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
    feeConfigOf(r),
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

/** The payment instruction must not name an invoice that was cancelled. */
async function invoiceCancelled(r: ReleaseRow): Promise<boolean> {
  if (!r.invoiceNumber) return false;
  const rows = await db
    .select({ cancelledAt: invoices.cancelledAt })
    .from(invoices)
    .where(
      and(
        eq(invoices.claimId, r.claimId),
        eq(invoices.invoiceNumber, r.invoiceNumber),
        eq(invoices.kind, 'invoice')
      )
    );
  return rows.length > 0 && rows.every((i) => i.cancelledAt);
}

/**
 * The saved account can take the refund by SEPA without a method choice:
 * the client's own EUR account with a valid IBAN from a SEPA country, and
 * nothing that staff would have to check first.
 */
function sepaReady(c: ClaimRow, r: ReleaseRow): boolean {
  const a = (r.account as PayoutAccount | null) ?? intakeAccount(c);
  const d = destinationOf(c, r);
  return (
    d?.currency === 'EUR' &&
    SEPA_COUNTRIES.has(d.country) &&
    !c.payoutHoldAt &&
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

/**
 * The claim ended and no manager decided "Invite anyway": the client cannot
 * take the payout further. Same condition as the `ended_claim` blocker.
 */
async function refuseEnded(c: ClaimRow, releaseId: string): Promise<void> {
  if ((await endedCauses(c, releaseId)).length)
    throw new PayoutFlowError(
      'Your payout cannot be continued at the moment. If you have any questions, please contact us.',
      409,
      'ended_claim'
    );
}

async function returnUnchecked(releaseId: string): Promise<boolean> {
  const [open] = await db
    .select({ at: payoutReturns.checkedAt, where: payoutReturns.location })
    .from(payoutReturns)
    .where(
      and(
        eq(payoutReturns.releaseId, releaseId),
        isNull(payoutReturns.closedAt)
      )
    )
    .limit(1);
  return !!open && (!open.at || open.where === 'unknown');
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
  // A newer decision with another amount ends that match.
  if (readinessGated(c) && (!r.matchedAt || rematchPending(r)))
    out.push('not_matched');
  if (c.payoutHoldAt) out.push('payout_hold');
  // A payment that came back: how much is paid out has to be known first.
  if (await returnUnchecked(r.id)) out.push('return_check');
  if (r.assignmentStoppedAt) out.push('assignment_stopped');
  // Rejected or withdrawn, and no manager decided "Invite anyway".
  if ((await endedCauses(c, r.id)).length) out.push('ended_claim');
  if (await OpsSettingsService.signingPaused()) out.push('signing_paused');
  const account = r.account as PayoutAccount | null;
  // A SWIFT transfer needs the bank's address (releases before v1.5 lack it).
  if (!account || (r.route === 'C' && !account.bankAddress))
    out.push('bank_details_missing');
  if (!r.route) out.push('route_missing');
  // Spec v1.5, 3a: a changed account, another holder or an unexpected
  // country waits for staff before the client can sign.
  if (r.reviewRequired) out.push('details_review');
  if (r.route === 'B') {
    if (!quoteOf(r)) out.push('conversion_cost_missing');
    const funding = await PayoutAccountsService.get('summitfx_collection');
    if (!funding) out.push('funding_account_missing');
    // The instruction names the holder: a saved account alone is not proof.
    else if (!funding.holderVerifiedAt) out.push('funding_holder_unverified');
  }
  if (needsInvoice(r) && (!r.invoiceNumber || (await invoiceCancelled(r))))
    out.push('invoice_missing');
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
    additional: isAdditionalRefund(r),
    breakdown: blockers.includes('figures_check')
      ? null
      : buildRefundBreakdown(releaseFigures(r), feeConfigOf(r)),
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
    delay: activeDelay(r),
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

/** The daily invoice check starts no further try with less time left. */
const SWEEP_MIN_LEFT_MS = 120_000;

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
    confirmSeparatePayment?: boolean;
  }
): {
  id: string;
  status: string;
  amountReceivedEur: string;
  valueDate: string;
  sameReference: boolean;
} | null {
  if (input.confirmSeparatePayment) return null;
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
   * claim of the same account; among several, the one with an open payout,
   * then one that has a payout decision, then the most recently updated.
   *
   * A VBL or bAV claim comes first while only it has a payout: the links
   * sent before the refund was submitted name no claim (service-scope.ts).
   *
   * `claimId`: the case the client chose or was invited to; it has to be
   * theirs, and may be a CompanyPension claim: the links of its payout
   * e-mails name it, and these are its only payout screens. With a payout
   * customer's case in the account, see client-cases.
   */
  static async claimForUser(
    userId: string,
    claimId: string | null = null
  ): Promise<ClaimRow> {
    const submitted = await this.submittedClaims(userId);
    if (claimId) {
      const own = submitted.find((r) => r.id === claimId);
      if (!own) throw new PayoutFlowError('No application found', 404);
      return own;
    }
    const company = await companyPayoutFirst(submitted);
    if (company) return company;
    const cases = await payoutCasesOf(submitted);
    if (cases?.length) return cases[0].claim;
    const drv = submitted.filter((r) => resolveCaseType(r) === 'drv_refund');
    let row: ClaimRow | undefined = drv[0];
    if (drv.length > 1) {
      const withDecision = await db
        .select({ claimId: payoutDecisions.claimId })
        .from(payoutDecisions)
        .where(
          and(
            inArray(
              payoutDecisions.claimId,
              drv.map((r) => r.id)
            ),
            ne(payoutDecisions.source, UPLOAD_REJECTED)
          )
        );
      const ids = new Set(withDecision.map((d) => d.claimId));
      row =
        (await withOpenPayout(drv)) ?? drv.find((r) => ids.has(r.id)) ?? drv[0];
    }
    row = row ?? submitted[0];
    if (!row) throw new PayoutFlowError('No application found', 404);
    return row;
  }

  /** Without a payout customer's case nobody has invited yet. */
  private static async submittedClaims(userId: string): Promise<ClaimRow[]> {
    const rows: ClaimRow[] = await db
      .select()
      .from(claimsTable)
      .where(
        and(eq(claimsTable.userId, userId), onlyViewedClaim(claimsTable.id))
      )
      .orderBy(desc(claimsTable.updatedAt));
    const hidden = await uninvitedCases(rows);
    return rows.filter((r) => r.status !== 'draft' && !hidden.has(r.id));
  }

  /**
   * The case a decision, payout or report belongs to, when it is this
   * client's: an account can have two. Anything else ends as before, in
   * "not found" on the client's own case.
   */
  static async claimOfItem(
    userId: string,
    table:
      | typeof payoutDecisions
      | typeof payoutReleases
      | typeof payoutCustomerInputs,
    id: string
  ): Promise<ClaimRow> {
    const [item] = await db
      .select({ claimId: table.claimId })
      .from(table)
      .where(eq(table.id, id))
      .limit(1);
    const own =
      item &&
      (await this.submittedClaims(userId)).find((c) => c.id === item.claimId);
    return own ?? this.claimForUser(userId);
  }

  /**
   * GPR: by the date on the decision (decision-order.ts). `byStorage`: the
   * one recorded last, for what does not decide where a payout belongs and
   * for payouts signed before they were linked to a decision.
   */
  private static async latestDecision(
    claimId: string,
    publishedOnly = false,
    byStorage = false
  ): Promise<DecisionRow | null> {
    const rows = await this.decisionsOf(claimId, publishedOnly);
    if (!byStorage && rows.length > 1)
      if (readinessGated(await this.getClaim(claimId)))
        return latestFirst(rows)[0];
    return rows[0] ?? null;
  }

  /** Not the rejected ones; recorded last, first. */
  private static async decisionsOf(
    claimId: string,
    publishedOnly = false,
    exec: any = db
  ): Promise<DecisionRow[]> {
    return exec
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claimId),
          ne(payoutDecisions.source, UPLOAD_REJECTED),
          publishedOnly ? isNotNull(payoutDecisions.publishedAt) : undefined
        )
      )
      .orderBy(desc(payoutDecisions.createdAt));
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
    return (await this.openClientUploads(claimId))[0] ?? null;
  }

  private static async openClientUploads(
    claimId: string
  ): Promise<DecisionRow[]> {
    return db
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claimId),
          eq(payoutDecisions.source, 'client_upload'),
          isNull(payoutDecisions.publishedAt),
          // Closed in the letter queue as a copy of a published decision.
          // As JSON: before migration 0079 the column does not exist.
          sql`not exists (
            select 1 from claims.law_firm_letters l
            where l.claim_id = ${claimId}
              and l.next_step_status = 'done'
              and to_jsonb(l)->>'source_id' = ${payoutDecisions.id}::text
          )`,
          // bAV uploads have no letter in the queue: a later published
          // decision settles them.
          sql`not exists (
            select 1 from claims.payout_decisions p
            join claims.claims c on c.id = p.claim_id
            where p.claim_id = ${claimId}
              and c.case_type = 'bav_cashout'
              and p.published_at > ${payoutDecisions.createdAt}
          )`
        )
      )
      .orderBy(desc(payoutDecisions.createdAt));
  }

  /** Recorded last. */
  static async publishedDecision(claimId: string): Promise<DecisionRow | null> {
    return this.latestDecision(claimId, true, true);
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

  /** The amounts agree, but a manager has to match them: why. */
  static async managerMatchNote(claimId: string): Promise<string | null> {
    if (!readinessGated(await this.getClaim(claimId))) return null;
    const target = autoMatchTarget(
      await this.latestDecision(claimId, true),
      await this.releases(claimId)
    );
    if (target && (await newerUncheckedDecision(claimId)))
      return UNCHECKED_NOTE;
    return target && isMatchHeld(target) ? matchHeldNote(target) : null;
  }

  /** Its releases, the claim, then its decision (see transfer-lock.ts). */
  private static lockClaim(tx: any, claimId: string): Promise<void> {
    return lockClaimWithReleases(tx, claimId);
  }

  /**
   * Writes a difference between the published decision and the waiting
   * funds to the release, where it stays for a manager. Runs after every
   * event (matchReleases) and, with `tx`, in the transaction of a staff
   * correction before it is saved, so a failed later run hides nothing.
   */
  private static async holdDifferences(
    claim: ClaimRow,
    actor: Actor | null,
    /** Set while the case still has to be saved. */
    tx?: any,
    /** Why everything waiting is held, whatever the decision says. */
    always?: string | null
  ): Promise<void> {
    if (!readinessGated(claim)) return;
    const run: typeof db = tx ?? db;
    // Funds recorded at the same moment come before or after, not between.
    if (tx) await this.lockClaim(tx, claim.id);
    const releases: ReleaseRow[] = await run
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claim.id))
      .orderBy(asc(payoutReleases.createdAt));
    const decisions: DecisionRow[] = await run
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.claimId, claim.id))
      .orderBy(desc(payoutDecisions.createdAt));
    const decision = latestPublished(decisions);
    const differing = differingReleases(
      decision,
      releases,
      suggestedPriorAward(decisions, releases)
    );
    if (always && !differing.length)
      for (const release of releases)
        if (release.status === 'open' && !release.matchedAt)
          differing.push({ release, reason: always });
    for (const { release, reason } of differing) {
      if (release.matchHeldAt) continue;
      const [row] = await run
        .update(payoutReleases)
        .set({
          matchHeldAt: new Date(),
          matchHeldBy: actor?.id ?? null,
          matchHeldReason: reason,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(payoutReleases.id, release.id),
            isNull(payoutReleases.matchedAt),
            isNull(payoutReleases.matchHeldAt)
          )
        )
        .returning({ id: payoutReleases.id });
      if (row)
        await this.audit(
          actor,
          'payout_match_held',
          claim.id,
          { releaseId: release.id, decisionId: decision?.id, reason },
          run
        );
    }
  }

  /**
   * The waiting credit fits an older decision, and a later one names another
   * amount: held for a manager like a payout whose match was ended by it.
   */
  private static async holdOutdated(
    tx: any,
    claim: ClaimRow,
    actor: Actor | null
  ): Promise<void> {
    const found = outdatedMatch(
      await this.decisionsOf(claim.id, true, tx),
      await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, claim.id))
    );
    if (!found || found.release.matchHeldAt) return;
    const { release, older, newer } = found;
    const reason = newerReason(
      NEWER_AMOUNT,
      payableCents(newer),
      payableCents(older),
      release,
      'nothing_sent'
    );
    await tx
      .update(payoutReleases)
      .set({
        matchHeldAt: new Date(),
        matchHeldBy: actor?.id ?? null,
        matchHeldReason: reason,
        updatedAt: new Date(),
      })
      .where(eq(payoutReleases.id, release.id));
    await this.audit(
      actor,
      'payout_match_held',
      claim.id,
      {
        releaseId: release.id,
        decisionId: newer.id,
        olderDecisionId: older.id,
        reason,
        newerDecision: true,
      },
      tx
    );
  }

  /**
   * A published decision with another amount than the one a payout is
   * matched to stops that payout (newer-decision.ts). In the transaction
   * that publishes or corrects it.
   */
  private static async holdForNewer(
    tx: any,
    claim: ClaimRow,
    decisionId: string,
    actor: Actor,
    before: DecisionRow | null = null
  ): Promise<void> {
    for (const held of await holdForNewerDecision(
      tx,
      claim,
      decisionId,
      actor.id,
      before
    ))
      await this.audit(
        actor,
        'payout_match_held',
        claim.id,
        { ...held, decisionId, newerDecision: true },
        tx
      );
  }

  static async releaseForUser(
    userId: string,
    releaseId: string
  ): Promise<{ claim: ClaimRow; release: ReleaseRow }> {
    // By the release, not by `claimForUser`: an account can have two claims.
    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    const [claim] = release
      ? await db
          .select()
          .from(claimsTable)
          .where(
            and(
              eq(claimsTable.id, release.claimId),
              eq(claimsTable.userId, userId),
              onlyViewedClaim(claimsTable.id)
            )
          )
          .limit(1)
      : [];
    if (
      !release ||
      !claim ||
      claim.status === 'draft' ||
      (await uninvitedCases([claim])).has(claim.id)
    )
      throw new PayoutFlowError('Release not found', 404);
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
    const claim = await this.claimOfItem(userId, payoutDecisions, decisionId);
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
    details: Record<string, unknown>,
    executor: any = db
  ): Promise<void> {
    await executor.insert(auditLogs).values({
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
    const { decisionForChecks } = await import('../service-checks/tasks');
    await decisionForChecks(claimId, actor?.id ?? null);
    await this.checkAmountMismatch(claimId).catch((error) =>
      logger.error('Payout: amount check failed', {
        claimId,
        ...toErrorMeta(error),
      })
    );
    await syncMissingRest(db, claimId, actor?.id ?? null);
    await this.matchReleases(claimId, actor).catch((error) =>
      logger.error('Payout: release match failed', {
        claimId,
        ...toErrorMeta(error),
      })
    );
    await PayoutEmailService.run(claimId);
    await this.recheckCredits(claimId, actor);
  }

  /** A credit that waits for a case may have waited for this decision. */
  private static async recheckCredits(
    claimId: string,
    actor: Actor | null
  ): Promise<void> {
    try {
      const claim = await this.getClaim(claimId);
      if (!claim.lawFirmId || !readinessGated(claim)) return;
      const { StatementImportService } = await import('../statement-import');
      await StatementImportService.recheckOpenLines(
        claim.lawFirmId,
        actor?.id ?? null,
        claimId
      );
    } catch (error) {
      logger.error('Payout: open credits not checked again', {
        claimId,
        ...toErrorMeta(error),
      });
    }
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
      /** Also with the same reference: staff decided on this very credit. */
      confirmSeparatePayment?: boolean;
      /** A credit of an account statement, not typed in by hand. */
      fromStatement?: boolean;
      terms?: BookingTerms | null;
      /** Written with the release or not at all (funds receipt, line). */
      beforeBooking?: (tx: any) => Promise<void>;
      onBooked?: (tx: any, releaseId: string) => Promise<void>;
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
    // The claim row is locked from the checks to the insert, so that two
    // records of the same money at the same moment cannot both pass.
    const recorded = await db.transaction(async (tx: any) => {
      // The releases too: the new one refers to an earlier one.
      await this.lockClaim(tx, claimId);
      await input.beforeBooking?.(tx);
      const inserted = await this.insertRelease(tx, claim, input);
      await input.onBooked?.(tx, inserted.release.id);
      return inserted;
    });
    const { release, split, prior, previousId } = recorded;
    await this.audit(actor, 'payout_funds_recorded', claimId, {
      releaseId: release.id,
      valueDate: input.valueDate,
      ...split,
      previousReleaseId: previousId,
      priorFees: prior,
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

  private static async insertRelease(
    tx: any,
    claim: ClaimRow,
    input: {
      amountEur: number;
      valueDate: IsoDate;
      statementReference?: string | null;
      confirmAdditionalPayment?: boolean;
      confirmSeparatePayment?: boolean;
      fromStatement?: boolean;
      terms?: BookingTerms | null;
    }
  ): Promise<{
    release: ReleaseRow;
    split: FeeSplit;
    prior: PriorFees | null;
    previousId: string | null;
    smallRefund: boolean;
  }> {
    const claimId = claim.id;
    // One open release per case: funds recorded by ops and again by the
    // statement import (or twice by ops) must not produce two releases,
    // two invoices and two ZEs. Cancel the open one first to re-record.
    const existing: ReleaseRow[] = await tx
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId))
      .orderBy(asc(payoutReleases.createdAt));
    const open = existing.find((r) => r.status === 'open');
    if (open) {
      throw new PayoutFlowError(
        input.fromStatement
          ? `This looks like a second payment to the same case: EUR ${open.amountReceivedEur}, value date ${open.valueDate}, is recorded and waits for the client's signature. A second payment can be assigned once the client has signed the first payout. If it is the same money, dismiss this line`
          : `Funds are already recorded for this case (open release ${open.id}); cancel it before recording again`,
        409,
        input.fromStatement ? 'second_payment_waits' : undefined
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
    const { split, prior, previousId } = splitReceivedFunds(
      claim,
      existing,
      input.amountEur,
      input.terms
    );
    const [release] = await tx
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
        previousReleaseId: previousId,
        priorFees: prior,
        feeConfig: input.terms?.config ?? null,
      })
      .returning();
    // The annual settlement still covers an earlier small refund.
    const smallRefund =
      split.smallRefund ||
      (!!prior && existing.some((r) => wasInstructed(r) && r.smallRefund));
    await tx
      .update(claimsTable)
      .set({ payoutSmallRefund: smallRefund, updatedAt: new Date() })
      .where(eq(claimsTable.id, claimId));
    return { release, split, prior, previousId, smallRefund };
  }

  /** OCR amount ≠ received amount → non-blocking admin flag. */
  static async checkAmountMismatch(claimId: string): Promise<void> {
    const decision = await this.latestDecision(claimId);
    const rows = (await this.releases(claimId)).filter(
      (r) => r.status !== 'cancelled'
    );
    if (!decision || !rows.length || decision.refundAmountEur === null) return;
    const claim = await this.getClaim(claimId);
    const award = readinessGated(claim) ? awardState(decision, rows) : null;
    let received = rows.reduce((s, r) => s + Number(r.amountReceivedEur), 0);
    let expected = Number(decision.refundAmountEur);
    if (award && award.kind !== 'first') {
      // Additional refund: the new credit against what is newly payable.
      // Without either there is nothing to compare; the list of
      // outstanding documents follows up on the missing side.
      const open = rows.find((r) => r.status === 'open');
      if (!open || award.payableEur === null) return;
      received = Number(open.amountReceivedEur);
      expected = award.payableEur;
    }
    const mismatch = Math.abs(received - expected) >= 0.005;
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
          `Decision (OCR/admin): €${expected.toFixed(2)}.`,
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
   *
   * Every route that records funds or a decision ends here, so this is the
   * one place that keeps a known difference for a manager: it is written to
   * the release when seen, and afterwards only a manager's approval with a
   * reason (matchRelease) opens it, never this run, whoever started it.
   */
  static async matchReleases(
    claimId: string,
    actor: Actor | null = null,
    /** False: the daily check creates the invoice and invites. */
    withInvoice = true
  ): Promise<string | null> {
    const claim = await this.getClaim(claimId);
    if (!readinessGated(claim)) return null;
    // Locked: a decision published at this moment comes before or after.
    const row: ReleaseRow | null = await db.transaction(async (tx: any) => {
      await this.lockClaim(tx, claimId);
      await this.holdOutdated(tx, claim, actor);
      await this.holdDifferences(claim, actor, tx);
      const decision = latestPublished(
        await this.decisionsOf(claimId, true, tx)
      );
      const releases: ReleaseRow[] = await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, claimId))
        .orderBy(asc(payoutReleases.createdAt));
      const target = autoMatchTarget(decision, releases);
      if (!decision || !target || isMatchHeld(target)) return null;
      // A further award never takes over the first payout.
      if (decision.awardApprovedBy && !releases.some(wasInstructed))
        return null;
      // A newer decision waits for its check: a person decides first.
      const [matched] = await tx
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
            isNull(payoutReleases.matchedAt),
            isNull(payoutReleases.matchHeldAt),
            isNull(payoutReleases.assignmentStoppedAt),
            noNewerUnchecked(claimId)
          )
        )
        .returning();
      if (!matched) return null;
      await this.audit(
        actor,
        'payout_release_matched',
        claimId,
        {
          releaseId: matched.id,
          decisionId: decision.id,
          amountEur: matched.amountReceivedEur,
          matchedBy: 'auto',
        },
        tx
      );
      return matched;
    });
    if (!row) return null;
    if (withInvoice) await this.invoiceMatched(row.id, actor);
    return row.id;
  }

  /**
   * Decision and funds belong together now, whichever came first: create
   * the invoice before the client is invited (handover v1.2, ch. 07). A
   * failure keeps the match; signing and the invitation wait for the
   * number (`invoice_missing`), and ops are told, because nothing else
   * shows it when no invoice row was written.
   */
  private static async invoiceMatched(
    releaseId: string,
    actor: Actor | null,
    opts: { onlyFirst?: boolean } = {}
  ): Promise<void> {
    const { InvoicingService } = await import('../invoicing');
    try {
      await InvoicingService.createForRelease(
        releaseId,
        actor?.id ?? null,
        opts
      );
    } catch (error) {
      logger.error('Payout: invoice after the match failed', {
        releaseId,
        ...toErrorMeta(error),
      });
      // Refused for a reason staff see on the release (cancelled meanwhile).
      if ((error as Error)?.name === 'InvoicingError') return;
      await InvoicingService.alertMissing(
        releaseId,
        error instanceof Error ? error.message : 'error'
      );
    }
  }

  /**
   * Daily check: open releases that are matched but have no invoice Lexware
   * confirmed: none at all, or a pending one (no connection at the time,
   * refused, no answer, process ended). Tried again the safe way, which
   * looks a doubtful one up first; ops hear of each that is still missing.
   * No new try starts once `timeLeftMs` is short: a Lexware that does not
   * answer can hold one release for about two minutes. Cases that staff
   * have to look at first (closed, withdrawn, number typed by hand) are
   * only listed for ops: no invoice, no invitation. A payout hold stops the
   * invitation and the payout, not the invoice. Matched before the update:
   * left to staff as it was (services/move-check lists them), because an
   * invoice made here would also invite the client.
   */
  static async sweepMissingInvoices(
    opts: { now?: Date; timeLeftMs?: () => number } = {}
  ): Promise<{ found: number; missing: number; skipped: number }> {
    // Younger ones may still be under way.
    const before = new Date((opts.now ?? new Date()).getTime() - 10 * 60_000);
    const rows = await db
      .select({
        id: payoutReleases.id,
        claimId: payoutReleases.claimId,
        matchedAt: payoutReleases.matchedAt,
        fee: fundsReceipts.fee,
        atlaesShare: fundsReceipts.atlaesShare,
        valueDate: fundsReceipts.valueDate,
      })
      .from(payoutReleases)
      .innerJoin(
        fundsReceipts,
        eq(fundsReceipts.payoutReleaseId, payoutReleases.id)
      )
      .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
      .where(
        and(
          eq(payoutReleases.status, 'open'),
          // Under match hold = not matched: never in here.
          lt(payoutReleases.matchedAt, before),
          isNull(payoutReleases.assignmentStoppedAt),
          notExists(
            db
              .select({ id: invoices.id })
              .from(invoices)
              .where(
                and(
                  eq(invoices.fundsReceiptId, fundsReceipts.id),
                  eq(invoices.kind, 'invoice'),
                  ne(invoices.status, 'cancelled'),
                  or(
                    ne(invoices.status, 'pending'),
                    gte(invoices.createAttemptedAt, before)
                  )
                )
              )
          )
        )
      )
      // Not always the same ones first when the time does not suffice.
      .orderBy(sql`random()`);
    const cfg = invoicingConfig();
    const start = await updateStart();
    const due = new Map(
      rows
        .filter(
          (r) =>
            // Unknown moment: no invoice, since it would invite the client.
            !!start &&
            sinceUpdate(start, r.matchedAt) &&
            invoiceAmount(
              {
                fee: Number(r.fee),
                atlaesShare: Number(r.atlaesShare),
                valueDate: r.valueDate,
              },
              cfg
            ) > 0
        )
        .map((r) => [r.id, r])
    );
    let missing = 0;
    let skipped = 0;
    const { InvoicingService, getInvoiceProvider } =
      await import('../invoicing');
    for (const [id, row] of due) {
      const { claimId } = row;
      const forStaff = await this.invoiceForStaff(row);
      if (forStaff) {
        await InvoicingService.alertMissing(id, forStaff, true);
        skipped++;
        missing++;
        continue;
      }
      const late = (opts.timeLeftMs?.() ?? Infinity) < SWEEP_MIN_LEFT_MS;
      // Without a connection a retry would only leave an empty row behind.
      if (late || (await getInvoiceProvider()).name === 'none') {
        await InvoicingService.alertMissing(
          id,
          late
            ? 'The daily check ran out of time before this invoice'
            : 'Lexware is not connected for the daily check'
        );
        if (late) skipped++;
        missing++;
        continue;
      }
      await this.invoiceMatched(id, null);
      // The client can be invited now.
      if (await InvoicingService.hasInvoice(id))
        await PayoutEmailService.run(claimId).catch((error: unknown) =>
          logger.error('Payout: e-mails after the invoice failed', {
            claimId,
            ...toErrorMeta(error),
          })
        );
      else missing++;
    }
    if (due.size)
      logger.warn('Payout: matched releases without invoice', {
        found: due.size,
        missing,
        skipped,
      });
    return { found: due.size, missing, skipped };
  }

  /** Why the daily check must not create the invoice itself, or null. */
  private static async invoiceForStaff(r: {
    id: string;
    claimId: string;
    matchedAt: Date | null;
  }): Promise<string | null> {
    const claim = await this.getClaim(r.claimId);
    if (claim.status === 'completed')
      return 'Needs a decision: the claim is completed, but a matched payout is still open.';
    const ended = await endedCauses(claim, r.id);
    if (ended.length)
      return `Needs a decision: ${endedText(ended)}, but a matched payout is still open.`;
    const unchecked = await newerUncheckedDecision(r.claimId);
    if (arrivedAfterMatch(unchecked, r.matchedAt))
      return 'Needs a decision: a newer refund decision arrived after the match and waits for its check.';
    const { InvoicingService } = await import('../invoicing');
    const typed = await InvoicingService.handTypedNumber(r.id);
    return typed ? InvoicingService.handTypedNote(typed) : null;
  }

  /**
   * Finishes what an interrupted booking left out: the match, the first
   * invoice and the e-mails of the open release. Repeats nothing.
   */
  static async recheckOpenRelease(
    claimId: string,
    actor: Actor | null = null
  ): Promise<void> {
    const open = (await this.releases(claimId)).find(
      (r) => r.status === 'open'
    );
    if (!open) return;
    await this.matchReleases(claimId, actor);
    const unchecked = readinessGated(await this.getClaim(claimId))
      ? await newerUncheckedDecision(claimId)
      : null;
    if (!arrivedAfterMatch(unchecked, open.matchedAt))
      await this.invoiceMatched(open.id, actor, { onlyFirst: true });
    await PayoutEmailService.run(claimId);
  }

  /**
   * ATLAES Admin: staff confirm that the open release pays out the latest
   * published decision (amounts differ, the decision has no amount, or a
   * further payment). Opens the payout to the client; the invitation goes
   * out once.
   */
  static async matchRelease(
    releaseId: string,
    input: {
      /** Why; required for a difference and for a held release. */
      note?: string | null;
      /** A document of the case that supports it. */
      evidenceDocumentId?: string | null;
      /** The decision it belongs to; else `suggestedDecision`. */
      decisionId?: string | null;
      /** False: only an exact match; a difference needs a manager. */
      mayApproveDifference?: boolean;
    },
    actor: Actor
  ): Promise<void> {
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!r) throw new PayoutFlowError('Release not found', 404);
    // Signed for an older decision, and held since a newer one came.
    const again = r.status !== 'cancelled' && rematchPending(r);
    if (r.status !== 'open' && !again)
      throw new PayoutFlowError('This release is no longer open', 409);
    if (r.matchedAt && !again)
      throw new PayoutFlowError('This release is already matched', 409);
    if (r.assignmentStoppedAt)
      throw new PayoutFlowError(
        'This payout is stopped until a manager has decided whether the payment belongs to this case',
        409,
        'assignment_stopped'
      );
    const gated = readinessGated(await this.getClaim(r.claimId));
    const latest = await this.latestDecision(r.claimId, true);
    if (!latest)
      throw new PayoutFlowError(
        'Publish the decision before matching it to the funds',
        409,
        'decision_missing'
      );
    const releases = await this.releases(r.claimId);
    const published = await this.decisionsOf(r.claimId, true);
    let decision = published.find((d) => d.id === latest.id) ?? latest;
    if (gated && !again) {
      if (input.decisionId) {
        const picked = matchChoices(published, releases, r.id).find(
          (d) => d.id === input.decisionId
        );
        if (!picked)
          throw new PayoutFlowError(
            published.some((d) => d.id === input.decisionId)
              ? 'This decision is a further award, and nothing was paid out on this case yet. Match the payment to the first decision'
              : 'Choose a published decision of this claim',
            409,
            'decision_not_possible'
          );
        decision = picked;
      } else decision = suggestedDecision(published, releases, r) ?? latest;
    }
    const gap = readinessGap(decision, r, releases);
    // The client is told the earlier award, the new total and the
    // difference, so a reason alone is not enough here.
    if (!again && awardState(decision, releases).kind === 'unclear')
      throw new PayoutFlowError(
        'Record the refund amount first, and whether it is the additional amount or the revised total',
        409,
        'award_unclear'
      );
    const note = input.note?.trim() || null;
    if (gap && input.mayApproveDifference === false)
      throw new PayoutFlowError(
        `The decision and the funds do not match to the cent. ${forbiddenMessage('money.approve_difference')}`,
        403,
        'role_forbidden'
      );
    // Not the latest one: a manager's decision, like a held match.
    const held = isMatchHeld(r) || again || decision.id !== latest.id;
    if (input.mayApproveDifference === false && held)
      throw new PayoutFlowError(matchHeldNote(r), 403, 'role_forbidden');
    const unchecked = gated ? await newerUncheckedDecision(r.claimId) : null;
    if (unchecked && (input.mayApproveDifference === false || !note))
      throw new PayoutFlowError(
        UNCHECKED_NOTE,
        input.mayApproveDifference === false ? 403 : 400,
        input.mayApproveDifference === false
          ? 'role_forbidden'
          : 'reason_required'
      );
    if ((gap || held) && !note)
      throw new PayoutFlowError(
        gap
          ? 'Explain why the decision and the funds belong together (the amounts do not match to the cent)'
          : `Give the reason for approving this match. ${r.matchHeldReason ?? ''}`.trim(),
        400,
        'reason_required'
      );
    const evidenceDocumentId = input.evidenceDocumentId ?? null;
    if (evidenceDocumentId) {
      const [linked] = await db
        .select({ id: claimDocuments.id })
        .from(claimDocuments)
        .where(
          and(
            eq(claimDocuments.claimId, r.claimId),
            eq(claimDocuments.documentId, evidenceDocumentId)
          )
        )
        .limit(1);
      if (!linked)
        throw new PayoutFlowError(
          'The evidence has to be a document of this case'
        );
    }
    if (again) {
      await this.matchSignedAgain(
        r,
        decision,
        note!,
        evidenceDocumentId,
        actor
      );
      return;
    }
    const row: ReleaseRow | undefined = await db.transaction(
      async (tx: any) => {
        await this.lockClaim(tx, r.claimId);
        // All the choice was based on, read again under the lock.
        const facts = (rows: DecisionRow[]) =>
          JSON.stringify(
            rows.map((d) => [
              d.id,
              payableCents(d),
              d.decisionDate,
              d.awardApprovedBy,
            ])
          );
        if (
          facts(await this.decisionsOf(r.claimId, true, tx)) !==
          facts(published)
        )
          throw new PayoutFlowError(
            'A decision was published or corrected since; reload the page',
            409
          );
        const [matched] = await tx
          .update(payoutReleases)
          .set({
            decisionId: decision.id,
            matchedAt: new Date(),
            matchedBy: actor.id,
            matchNote: note,
            matchEvidenceDocumentId: evidenceDocumentId,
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
        return matched;
      }
    );
    if (!row) throw new PayoutFlowError('This release is already matched', 409);
    await this.audit(actor, 'payout_release_matched', r.claimId, {
      releaseId,
      decisionId: decision.id,
      amountEur: r.amountReceivedEur,
      decisionAmountEur: decision.refundAmountEur,
      payableEur: awardState(decision, releases).payableEur,
      gap,
      ...(decision.id !== latest.id ? { latestDecisionId: latest.id } : {}),
      note,
      evidenceDocumentId,
      matchedBy: 'staff',
      ...paymentPosition(decision, releases, row),
      ...(isMatchHeld(r) ? { heldFor: r.matchHeldReason } : {}),
      ...(unchecked ? { uncheckedDecisionId: unchecked.id } : {}),
    });
    await syncMissingRest(db, r.claimId, actor.id, releaseId);
    await this.invoiceMatched(releaseId, actor);
    await PayoutEmailService.run(r.claimId);
  }

  /**
   * A manager confirms a signed payout although a newer decision names
   * another amount. It stays with the decision the client signed for; the
   * hold ends and the transfer goes on as after any other hold.
   */
  private static async matchSignedAgain(
    r: ReleaseRow,
    newer: DecisionRow,
    note: string,
    evidenceDocumentId: string | null,
    actor: Actor
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      await this.lockClaim(tx, r.claimId);
      const [now]: ReleaseRow[] = await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, r.id))
        .for('update');
      if (now.status === 'cancelled' || !rematchPending(now))
        throw new PayoutFlowError('This release is already matched', 409);
      if (now.matchHeldAt!.getTime() !== r.matchHeldAt!.getTime())
        throw new PayoutFlowError(
          'Another decision was published since; reload the page',
          409
        );
      if (now.assignmentStoppedAt)
        throw new PayoutFlowError(
          'This payout is stopped until a manager has decided whether the payment belongs to this case',
          409,
          'assignment_stopped'
        );
      if ((await openTransferReports([r.id], tx)).length)
        throw new PayoutFlowError(REPORT_OPEN, 409, 'transfer_reported');
      await tx
        .update(payoutReleases)
        .set({
          matchedAt: new Date(
            Math.max(Date.now(), now.matchHeldAt!.getTime() + 1)
          ),
          matchedBy: actor.id,
          matchNote: note,
          matchEvidenceDocumentId: evidenceDocumentId,
        })
        .where(eq(payoutReleases.id, r.id));
      // Another hold keeps it stopped.
      await clearHeldAt(tx, r.id);
      await this.audit(
        actor,
        'payout_release_matched',
        r.claimId,
        {
          releaseId: r.id,
          decisionId: now.decisionId,
          newerDecisionId: newer.id,
          newerDecisionAmountEur: newer.refundAmountEur,
          amountEur: now.amountReceivedEur,
          note,
          evidenceDocumentId,
          matchedBy: 'staff',
          heldFor: now.matchHeldReason,
        },
        tx
      );
    });
    if (r.status === 'signed')
      try {
        const { PayoutQueueService } = await import('../payout-queue');
        // Checks every other block itself and never adds a line twice.
        await PayoutQueueService.onReleased(r.id);
      } catch (error) {
        logger.error('Payout: queueing after the new match failed', {
          claimId: r.claimId,
          releaseId: r.id,
          ...toErrorMeta(error),
        });
      }
    await PayoutEmailService.run(r.claimId);
  }

  /**
   * ATLAES Admin (manager): the claim is rejected or withdrawn, and the
   * client is to be invited to this matched payout all the same. From here
   * on invitation, reminders and the unsigned follow-up run as usual.
   *
   * Also for a signed payout that the withdrawal stopped, and for
   * CompanyPension, where only a withdrawal stops the payout: the firm gets
   * the transfer (back).
   */
  static async inviteAnyway(
    releaseId: string,
    input: { reason: string },
    actor: Actor
  ): Promise<void> {
    const reason = input.reason.trim();
    if (!reason)
      throw new PayoutFlowError(
        'Give the reason for inviting the client',
        400,
        'reason_required'
      );
    const [found] = await db
      .select({ claimId: payoutReleases.claimId })
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    if (!found) throw new PayoutFlowError('Release not found', 404);
    const { claimId } = found;
    const claim = await this.getClaim(claimId);
    const gated = readinessGated(claim);
    const causes = await causesToDecide(claim, releaseId);
    if (!causes.length)
      throw new PayoutFlowError(
        'Nothing to decide: the claim is not rejected or withdrawn, or this was decided already',
        409
      );
    const now = new Date();
    const signed: boolean = await db.transaction(async (tx: any) => {
      // Release before claim, as every transfer does (transfer-lock.ts).
      await this.lockClaim(tx, claimId);
      const [r] = await tx
        .select({
          status: payoutReleases.status,
          matchedAt: payoutReleases.matchedAt,
          matchHeldAt: payoutReleases.matchHeldAt,
          matchHeldReason: payoutReleases.matchHeldReason,
        })
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId));
      if (r?.status !== 'open' && r?.status !== 'signed')
        throw new PayoutFlowError('This release is no longer open', 409);
      // The money may have left: that is settled before the payout goes on.
      if ((await openTransferReports([releaseId], tx)).length)
        throw new PayoutFlowError(REPORT_OPEN, 409, 'transfer_reported');
      // This decides on the rejection or withdrawal, not on the amount.
      const newer = await decisionHold(claim, r, tx);
      if (newer) throw new PayoutFlowError(newer, 409, 'newer_decision');
      if (gated && r.status === 'open' && !r.matchedAt)
        throw new PayoutFlowError(
          'Match the decision to these funds first',
          409,
          'not_matched'
        );
      const marked = await tx
        .insert(payoutEmailLog)
        .values(
          causes.map((cause) => ({
            claimId,
            releaseId,
            template: 'mark',
            eventKey: inviteAnywayKey(releaseId, cause),
            templateVersion: PAYOUT_TEMPLATE_VERSION,
            recipient: '',
            status: 'settled',
            sentAt: now,
          }))
        )
        .onConflictDoNothing({ target: payoutEmailLog.eventKey })
        .returning({ id: payoutEmailLog.id });
      if (!marked.length)
        throw new PayoutFlowError('This was decided already', 409);
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'payout_invite_anyway',
        resource: 'claim',
        resourceId: claimId,
        details: { releaseId, causes, reason },
      });
      await tx
        .update(payoutTasks)
        .set({
          status: 'done',
          resolvedAt: now,
          resolvedBy: actor.id,
          resolutionNote: `Invite anyway: ${reason}`,
        })
        .where(
          and(
            eq(payoutTasks.releaseId, releaseId),
            eq(payoutTasks.kind, 'ended_claim_payout'),
            eq(payoutTasks.status, 'open')
          )
        );
      await StaffTaskSources.payoutAlertsChanged(tx, claimId);
      return r.status === 'signed';
    });
    if (signed) {
      // Signed or stopped before the firm got its transfers.
      const { PayoutQueueService } = await import('../payout-queue');
      await PayoutQueueService.onReleased(releaseId).catch((error) =>
        // The firm's queue creates them when it is opened next.
        logger.error('Payout: queueing after "Invite anyway" failed', {
          claimId,
          releaseId,
          ...toErrorMeta(error),
        })
      );
    } else if (gated) await this.invoiceMatched(releaseId, actor);
    await PayoutEmailService.run(claimId);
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
      /** Staff read the letter: it grants the refund. */
      confirmRefundDecision?: boolean;
      /** "This is a refund decision after all": the written reason. */
      decisionTypeOverride?: string | null;
      /** Class of the DRV letter this comes from. */
      letterType?: string | null;
      /** A client's pages merged into one PDF may exceed the 10MB limit. */
      maxBytes?: number;
      /** `file` is this document of the case: it is linked, not copied. */
      documentId?: string | null;
      /** GPR: stays internal until "Verify and publish" (decision-check). */
      verifyFirst?: boolean;
    },
    actor: Actor
  ): Promise<DecisionView> {
    const claim = await this.getClaim(claimId);
    const internal =
      !!input.verifyFirst && input.source !== 'client_upload'
        ? mustBeChecked(claim)
        : false;
    if (internal) await refuseSecondWaiting(claimId);
    checkUpload(input.file, input.maxBytes);
    const verified = verifiedDates(claim, input, actor, input.decisionDate);
    const bytes = Buffer.from(await input.file.arrayBuffer());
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
          rejectionWording: hasRejectionWording(res.rawText ?? ''),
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
      isRefundDecision?: boolean | null;
    };
    // Nobody typed the day of the decision: the one that was read counts.
    if (verified && !input.decisionDate && isIsoDate(details.decisionDate))
      verifiedDates(claim, input, actor, details.decisionDate);
    const source = input.source ?? 'admin';
    // Before anything is stored: a refused file leaves no document behind.
    // A client's own upload is checked when staff publish it.
    const evidence = {
      letterType: input.letterType,
      read: details.isRefundDecision,
      confirmed: input.confirmRefundDecision,
      overrideReason: input.decisionTypeOverride,
    };
    const overridden =
      source === 'admin' &&
      (await checkDecisionType(claim, evidence, actor)).overridden;
    // The role puts a file among the case documents (client account, law
    // firm); an internal one gets it when it is published.
    const documentId =
      input.documentId ??
      (await this.storeFile(
        claim,
        'bescheid',
        { name: input.file.name, type: input.file.type, bytes },
        'drv_refund_decision',
        internal ? null : 'drv_refund_decision'
      ));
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
    const publish = source === 'admin' && input.publish !== false && !internal;
    const atlaesReceivedAt =
      input.atlaesReceivedAt && isIsoDate(input.atlaesReceivedAt)
        ? input.atlaesReceivedAt
        : source === 'admin'
          ? todayBerlin()
          : null;
    const amount =
      input.refundAmountEur ??
      (details.refundAmount ? Number(details.refundAmount) : null);

    const values = {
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
    };
    // The decision and its log stand or fall together. Only `tx` in here.
    const row: DecisionRow = await db
      .transaction(async (tx: any) => {
        if (internal) {
          await this.lockClaim(tx, claimId);
          await refuseSecondWaiting(claimId, tx);
        }
        await this.holdDifferences(claim, actor, tx);
        const [created] = await tx
          .insert(payoutDecisions)
          .values(values)
          .returning();
        await this.audit(
          actor,
          'payout_decision_recorded',
          claimId,
          {
            decisionId: created.id,
            documentId,
            receivedAt,
            atlaesReceivedAt,
            source,
            published: publish,
            clientReviewBy: created.clientReviewBy,
            notificationDate: created.notificationDate,
            objectionDeadline: created.objectionDeadline,
            deadlineVerified: !!created.deadlineVerifiedAt,
            extractionError,
            extractionSkipped: input.runExtraction === false,
            ...typeAudit(evidence, overridden),
          },
          tx
        );
        if (overridden)
          await logDecisionEvent(
            tx,
            claim,
            'decision_type_overridden',
            input.decisionTypeOverride!.trim(),
            actor,
            {
              decisionId: created.id,
              letterType: input.letterType ?? null,
              isRefundDecision: details.isRefundDecision ?? null,
            }
          );
        if (publish) await this.holdForNewer(tx, claim, created.id, actor);
        return created;
      })
      .catch(async (error: unknown) => {
        // Not recorded: the file must not pass for the decision later.
        if (input.documentId) throw error;
        try {
          await db
            .delete(claimDocuments)
            .where(eq(claimDocuments.documentId, documentId));
        } catch (unlinkError) {
          logger.error('Payout: file of a failed recording is still linked', {
            claimId,
            documentId,
            ...toErrorMeta(unlinkError),
          });
        }
        throw error;
      });
    if (internal) {
      await PayoutEmailService.openTask(
        { claim, managerEmail: null },
        {
          task: 'decision_upload',
          key: `decision_upload:${row.id}`,
          releaseId: null,
          urgent: false,
          detail:
            'A refund decision was recorded and is internal so far. Check client, decision type, dates and amount against the file, then verify and publish it, or reject it.',
          inAppOnly: true,
        }
      );
      // The objection deadline does not wait for the check.
      await PayoutEmailService.run(claimId);
    }
    // An unpublished decision is not a client-facing event yet.
    if (!publish) return decisionView(row, claim);
    // The client may have uploaded the same letter before.
    await this.settleUploadTask(claimId, actor);
    await this.flagPeriods(claim, row);
    await this.onDecisionRecorded(
      claimId,
      { decisionId: row.id, receivedAt },
      actor
    );
    return decisionView(row, claim);
  }

  /** The same, from a file that is already on the case. */
  static async recordDecisionFromFile(
    claimId: string,
    documentId: string,
    input: Omit<
      Parameters<typeof PayoutFlowService.recordDecision>[1],
      'file' | 'documentId' | 'source'
    >,
    actor: Actor
  ): Promise<DecisionView> {
    return this.recordDecision(
      claimId,
      {
        ...input,
        // On the case since then, whenever somebody records it.
        atlaesReceivedAt:
          input.atlaesReceivedAt ?? (await caseFileDay(claimId, documentId)),
        file: await caseFile(claimId, documentId),
        documentId,
      },
      actor
    );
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
      /** Further decision: what its amount stands for; null = not one. */
      awardBasis?: AwardBasis | null;
      priorAwardEur?: number | null;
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
    if (d.source === UPLOAD_REJECTED)
      throw new PayoutFlowError('This upload was rejected', 409);
    if (
      patch.decisionDate === null &&
      d.decisionDate &&
      d.publishedAt &&
      hasFormalDeadline(claim)
    )
      throw new PayoutFlowError(
        'The decision is published and needs its date: enter the date on the decision',
        409,
        'decision_date_missing'
      );
    // Nothing is awaited for such an award any more: the claim can be
    // completed without its money (missing-awards.ts).
    if (
      d.publishedAt &&
      hasFormalDeadline(claim) &&
      patch.refundAmountEur != null &&
      Number(patch.refundAmountEur.toFixed(2)) === 0 &&
      (d.refundAmountEur === null || Number(d.refundAmountEur) !== 0) &&
      !(await StaffRolesService.staffCan(actor.id, 'money.approve_difference'))
    )
      throw new PayoutFlowError(
        `Setting the amount of a published decision to 0.00 ends the wait for its money. ${forbiddenMessage('money.approve_difference')}`,
        403,
        'role_forbidden'
      );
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
    const decisionDate = patch.decisionDate ?? d.decisionDate;
    if (!deadlineTouched && patch.decisionDate && d.deadlineVerifiedAt)
      verifiedDates(claim, d, actor, decisionDate);
    if (deadlineTouched) {
      const verified = verifiedDates(claim, patch, actor, decisionDate);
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
    const awardTouched =
      patch.awardBasis !== undefined || patch.priorAwardEur !== undefined;
    if (awardTouched) {
      set.awardBasis = patch.awardBasis ?? null;
      set.priorAwardEur =
        patch.awardBasis && patch.priorAwardEur
          ? patch.priorAwardEur.toFixed(2)
          : null;
    }
    if (awardTouched || patch.refundAmountEur !== undefined)
      await this.checkAward(
        claim,
        { ...d, ...set } as DecisionRow,
        awardTouched
      );
    if (patch.periods !== undefined) set.periods = patch.periods;
    // A further award whose amount nobody explained: whoever may not approve
    // a difference must not explain it away while the funds wait.
    const changesAward =
      readinessGated(claim) &&
      (awardTouched ||
        (patch.refundAmountEur !== undefined && d.refundAmountEur !== null));
    // The approval covered the amount it was given for.
    const voidsApproval =
      !!d.awardApprovedBy &&
      set.refundAmountEur !== undefined &&
      set.refundAmountEur !== d.refundAmountEur;
    const mayApprove =
      (changesAward || voidsApproval) &&
      (await StaffRolesService.staffCan(actor.id, 'money.approve_difference'));
    if (awardTouched)
      set.awardApprovedBy = mayApprove && set.awardBasis ? actor.id : null;
    else if (voidsApproval && !mayApprove) set.awardApprovedBy = null;
    const explainsAward =
      changesAward &&
      !mayApprove &&
      awardState(d, await this.releases(claimId)).kind === 'unclear';
    // Handover v1.2 ch. 07: keep the source and the former values.
    const former = Object.fromEntries(
      (Object.keys(set) as (keyof typeof set & keyof DecisionRow)[])
        .filter((k) => !['correctedBy', 'correctedAt', 'updatedAt'].includes(k))
        .map((k) => [k, d[k] ?? null])
    );
    const row: DecisionRow = await db.transaction(async (tx: any) => {
      await this.holdDifferences(
        claim,
        actor,
        tx,
        explainsAward
          ? 'It was not yet recorded what the amount of the further decision stands for when the funds arrived.'
          : null
      );
      const [updated] = await tx
        .update(payoutDecisions)
        .set(set)
        .where(eq(payoutDecisions.id, decisionId))
        .returning();
      await this.holdForNewer(tx, claim, decisionId, actor, d);
      // With the change, or not at all: completing the claim reads it.
      await this.audit(
        actor,
        'payout_decision_corrected',
        claimId,
        {
          decisionId,
          source: d.source,
          documentId: d.documentId,
          former,
          patch,
        },
        tx
      );
      return updated;
    });
    if (awardTouched || patch.refundAmountEur !== undefined) {
      await syncMissingRest(db, claimId, actor.id);
      await this.checkAmountMismatch(claimId).catch(() => undefined);
      // A corrected amount can be what the match waited for.
      if (row.publishedAt)
        await this.matchReleases(claimId, actor).catch(() => null);
    }
    if (row.publishedAt) {
      await this.flagPeriods(claim, row);
      await PayoutEmailService.run(claimId);
      if (awardTouched || patch.refundAmountEur !== undefined)
        await this.recheckCredits(claimId, actor);
    }
    return decisionView(row, claim);
  }

  /**
   * Amount and award basis have to make sense together. The basis stays as
   * it is once the client signed a payout for this decision.
   */
  private static async checkAward(
    claim: ClaimRow,
    d: DecisionRow,
    basisTouched: boolean
  ): Promise<void> {
    if (!readinessGated(claim)) {
      if (d.awardBasis)
        throw new PayoutFlowError('Additional awards apply to GPR cases only');
      return;
    }
    const signed = (await this.releases(claim.id)).filter(wasInstructed);
    if (basisTouched && signed.some((r) => r.decisionId === d.id))
      throw new PayoutFlowError(
        'The client already signed the payout for this decision; this can no longer change',
        409,
        'decision_paid'
      );
    if (!d.awardBasis || signed.some((r) => r.decisionId === d.id)) return;
    if (!AWARD_BASES.includes(d.awardBasis as AwardBasis))
      throw new PayoutFlowError('Unknown award basis');
    if (!signed.length)
      throw new PayoutFlowError(
        'Nothing was paid out on this case yet, so this is not an additional award',
        409
      );
    if (d.refundAmountEur !== null && !awardFigures(d))
      throw new PayoutFlowError(
        d.awardBasis === 'cumulative'
          ? 'The revised total has to be higher than the amount awarded before'
          : 'Enter the additional amount and the amount awarded before'
      );
    if (!d.priorAwardEur)
      throw new PayoutFlowError('Enter the amount awarded before');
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
      await StaffTaskSources.payoutAlertsChanged(db, claim.id);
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
      /** As printed on the letter, when it was not recorded or read. */
      decisionDate?: IsoDate | null;
      atlaesReceivedAt?: IsoDate | null;
      reviewBy?: IsoDate | null;
      recipient?: DecisionRecipient | null;
      notificationDate?: IsoDate | null;
      objectionDeadline?: IsoDate | null;
      /** Staff read the letter: it grants the refund. */
      confirmRefundDecision?: boolean;
      /** "This is a refund decision after all": the written reason. */
      decisionTypeOverride?: string | null;
      /** Why it is right although something does not fit the case. */
      conflictReason?: string | null;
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
    if (d.source === UPLOAD_REJECTED)
      throw new PayoutFlowError('This upload was rejected', 409);
    const read = (
      d.extraction as {
        details?: { isRefundDecision?: boolean | null };
      } | null
    )?.details?.isRefundDecision;
    const evidence = {
      read,
      confirmed: input.confirmRefundDecision,
      overrideReason: input.decisionTypeOverride,
    };
    const { overridden } = await checkDecisionType(claim, evidence, actor);
    const set: Partial<typeof payoutDecisions.$inferInsert> = {
      publishedAt: new Date(),
      publishedBy: actor.id,
      updatedAt: new Date(),
    };
    for (const [k, v] of [
      ['receivedAt', input.receivedAt],
      ['decisionDate', input.decisionDate],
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
    const decisionDate = input.decisionDate || d.decisionDate;
    if (input.decisionDate) set.decisionDate = input.decisionDate;
    const verified = verifiedDates(claim, input, actor, decisionDate);
    // Dates on file from before this was checked.
    if (!verified && d.notificationDate)
      refuseStoredDates(claim, { ...d, decisionDate });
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
    set.atlaesReceivedAt = input.atlaesReceivedAt ?? dayReceived(d);
    if (input.recipient !== undefined) set.recipient = input.recipient;
    const findings = await findingsFor(
      claim,
      { ...d, ...set } as DecisionRow,
      await this.releases(claimId)
    );
    await requireFindingsSettled(findings, input.conflictReason, actor);
    // The decision and its log stand or fall together. Only `tx` in here.
    const row: DecisionRow = await db.transaction(async (tx: any) => {
      await this.lockClaim(tx, claimId);
      await this.holdDifferences(claim, actor, tx);
      const [published] = await tx
        .update(payoutDecisions)
        .set(set)
        .where(
          and(
            eq(payoutDecisions.id, decisionId),
            isNull(payoutDecisions.publishedAt),
            ne(payoutDecisions.source, UPLOAD_REJECTED)
          )
        )
        .returning();
      if (!published)
        throw new PayoutFlowError(
          'Someone else has just published or rejected this upload; reload the page',
          409
        );
      if (published.documentId) {
        const [linked] = await tx
          .select({ id: claimDocuments.id })
          .from(claimDocuments)
          .where(
            and(
              eq(claimDocuments.claimId, claimId),
              eq(claimDocuments.documentId, published.documentId),
              eq(claimDocuments.documentRole, 'drv_refund_decision')
            )
          )
          .limit(1);
        if (!linked)
          await tx.insert(claimDocuments).values({
            claimId,
            documentId: published.documentId,
            documentRole: 'drv_refund_decision',
          });
      }
      await this.audit(
        actor,
        'payout_decision_published',
        claimId,
        {
          decisionId,
          decisionDate: published.decisionDate,
          reviewBy: published.clientReviewBy,
          atlaesReceivedAt: published.atlaesReceivedAt,
          notificationDate: published.notificationDate,
          objectionDeadline: published.objectionDeadline,
          deadlineVerified: !!published.deadlineVerifiedAt,
          ...typeAudit(evidence, overridden),
          findings: findings.map((f) => f.code),
          conflictReason: input.conflictReason?.trim() || null,
        },
        tx
      );
      if (overridden)
        await logDecisionEvent(
          tx,
          claim,
          'decision_type_overridden',
          input.decisionTypeOverride!.trim(),
          actor,
          { decisionId, letterType: null, isRefundDecision: read ?? null }
        );
      await this.holdForNewer(tx, claim, decisionId, actor);
      return published;
    });
    // The verification settles the task of this file.
    await this.settleUploadTask(claimId, actor);
    await this.flagPeriods(claim, row);
    await this.onDecisionRecorded(
      claimId,
      { decisionId, receivedAt: row.receivedAt },
      actor
    );
    return decisionView(row, claim);
  }

  /**
   * The client uploaded something else: it leaves the pending state, so the
   * client can upload again and is asked to in the account. The row and the
   * file stay for the record. No e-mail goes out.
   */
  static async rejectUpload(
    claimId: string,
    decisionId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    const claim = await this.getClaim(claimId);
    const before = await newerUncheckedDecision(claimId);
    await db.transaction(async (tx: any) => {
      await this.lockClaim(tx, claimId);
      const [row] = await tx
        .update(payoutDecisions)
        .set({ source: UPLOAD_REJECTED, updatedAt: new Date() })
        .where(
          and(
            eq(payoutDecisions.id, decisionId),
            eq(payoutDecisions.claimId, claimId),
            mustBeChecked(claim)
              ? ne(payoutDecisions.source, UPLOAD_REJECTED)
              : eq(payoutDecisions.source, 'client_upload'),
            isNull(payoutDecisions.publishedAt)
          )
        )
        .returning();
      if (!row)
        throw new PayoutFlowError(
          'There is no client upload waiting to be checked',
          409
        );
      if (row.documentId) await reopenLetter(tx, row.documentId, actor);
      await logDecisionEvent(
        tx,
        claim,
        'decision_upload_rejected',
        reason,
        actor,
        {
          decisionId,
          documentId: row.documentId,
          byStaff: row.createdBy !== claim.userId,
        }
      );
    });
    await this.settleUploadTask(claimId, actor);
    await this.uncheckedSettled(claimId, actor, before);
    // A deadline alert of what is no decision ends with it. GPR: nothing
    // goes to the client because something was rejected.
    await PayoutEmailService.run(
      claimId,
      undefined,
      false,
      resolveCaseType(claim) === 'drv_refund'
    );
  }

  /**
   * A decision that waited for its check is gone (rejected, or a copy). A
   * payment that waited for exactly that is matched to the published one.
   * Nothing else: no invoice and no e-mail start here, whatever the payout
   * is missing. The daily check (sweepMissingInvoices) creates the invoice
   * and invites, with its own checks. Credits that are not booked yet stay
   * with staff. Never throws.
   */
  static async uncheckedSettled(
    claimId: string,
    actor: Actor | null,
    /** The newer decision that waited before; null = nothing did. */
    before: UncheckedDecision | null
  ): Promise<void> {
    try {
      if (!before || !readinessGated(await this.getClaim(claimId))) return;
      if (await newerUncheckedDecision(claimId)) return;
      const waiting = (await this.releases(claimId)).find(
        (r) => r.status === 'open' && !r.matchedAt
      );
      if (!waiting || (await this.invoiceForStaff(waiting))) return;
      // An invoice would also invite the client (setInvoiceNumber).
      await this.matchReleases(claimId, actor, false);
    } catch (error) {
      logger.error('Payout: release match failed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
  }

  /** After the commit; a failure here must not stop the steps that follow. */
  private static async settleUploadTask(
    claimId: string,
    actor: Actor
  ): Promise<void> {
    try {
      const { decisionLettersSettled } = await import('../drv-letters/intake');
      await decisionLettersSettled(claimId, actor.id);
    } catch (error) {
      logger.error('Payout: letters of the decision not closed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
    try {
      // An upload that may be another decision keeps its alert, and so does
      // one of staff that still waits for its own check.
      const internal: { id: string }[] = await db
        .select({ id: payoutDecisions.id })
        .from(payoutDecisions)
        .where(
          and(
            eq(payoutDecisions.claimId, claimId),
            eq(payoutDecisions.source, 'admin'),
            isNull(payoutDecisions.publishedAt)
          )
        );
      const open = [...(await this.openClientUploads(claimId)), ...internal];
      const { PayoutEscrowService } = await import('./escrow');
      await PayoutEscrowService.resolveTasksByKind(
        claimId,
        ['decision_upload'],
        actor.id,
        open.map((d) => `decision_upload:${d.id}`)
      );
    } catch (error) {
      logger.error('Payout: upload task not closed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
  }

  /** The client's last upload when staff rejected it and nothing followed. */
  static async rejectedClientUpload(
    claimId: string
  ): Promise<DecisionRow | null> {
    const rows: { d: DecisionRow; userId: string }[] = await db
      .select({ d: payoutDecisions, userId: claimsTable.userId })
      .from(payoutDecisions)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutDecisions.claimId))
      .where(eq(payoutDecisions.claimId, claimId))
      .orderBy(desc(payoutDecisions.createdAt));
    // A file staff recorded and rejected is nothing the client sent.
    // Another decision waits for its check: no second copy is needed.
    if (rows.some(({ d }) => d.source !== UPLOAD_REJECTED && !d.publishedAt))
      return null;
    const last = rows.find(
      ({ d, userId }) =>
        d.source !== UPLOAD_REJECTED || !d.createdBy || d.createdBy === userId
    )?.d;
    // Recorded as the pension office's rejection: no new copy is needed.
    if (last && (await isRejectionDocument(last.documentId))) return null;
    return last?.source === UPLOAD_REJECTED ? last : null;
  }

  static async getAdminState(claimId: string) {
    const atlaesIban = await currentAtlaesIban();
    const claim = await this.getClaim(claimId);
    const [decisions, rows, inputs] = await Promise.all([
      db
        .select()
        .from(payoutDecisions)
        .where(
          and(
            eq(payoutDecisions.claimId, claimId),
            ne(payoutDecisions.source, UPLOAD_REJECTED)
          )
        )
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

  /**
   * ATLAES Admin cleared "payout details need review". `seen` is the time
   * the account shown to staff was saved: a clearance never covers an
   * account the client saved after the page was loaded.
   */
  static async clearReview(
    releaseId: string,
    actor: Actor,
    seen?: string | null
  ): Promise<void> {
    /** When the reviewed account was saved; null: no review was open. */
    let reviewed: Date | null = null;
    const r: ReleaseRow = await db.transaction(async (tx: any) => {
      const [row] = await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId))
        .for('update');
      if (!row) throw new PayoutFlowError('Release not found', 404);
      if (row.reviewRequired)
        reviewed = row.accountConfirmedAt ?? row.updatedAt;
      if (
        seen !== undefined &&
        (row.accountConfirmedAt?.toISOString() ?? null) !== seen
      )
        throw new PayoutFlowError(
          'The client has changed the bank details since you opened this page. Reload it and check the new details.',
          409,
          'details_changed'
        );
      // The client would be told to continue, and could not.
      if (row.reviewRequired && row.status === 'open') {
        const newer = await decisionHold(
          await this.getClaim(row.claimId),
          row,
          tx
        );
        if (newer) throw new PayoutFlowError(newer, 409, 'newer_decision');
      }
      const [cleared] = await tx
        .update(payoutReleases)
        .set({
          reviewRequired: false,
          reviewClearedAt: new Date(),
          reviewClearedBy: actor.id,
          updatedAt: new Date(),
        })
        .where(eq(payoutReleases.id, releaseId))
        .returning();
      return cleared;
    });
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
    } else if (r.status === 'open' && reviewed) {
      await this.notifyCanContinue(
        r.claimId,
        r.id,
        `review:${(reviewed as Date).toISOString()}`
      );
    }
  }

  /** See client-notices.ts; `event` as there. */
  static notifyCanContinue(
    claimId: string,
    releaseId: string,
    event: string
  ): Promise<void> {
    return sendCanContinue(claimId, releaseId, event, returnUnchecked);
  }

  /**
   * Staff verified that managed conversion reaches the client's bank
   * country and currency and which fields it needs (spec v1.5, screen 3).
   */
  static async clearDestination(
    releaseId: string,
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
    const claim = await this.getClaim(r.claimId);
    const destination = destinationOf(claim, r);
    if (
      !destination ||
      !planFor(claim, r, destination).methods.some(
        (m) => m.route === 'B' && m.state === 'check'
      )
    )
      throw new PayoutFlowError('There is nothing to confirm here', 409);
    // As in clearReview.
    const newer = await decisionHold(claim, r);
    if (newer) throw new PayoutFlowError(newer, 409, 'newer_decision');
    await this.updateOpenRelease(r, {
      routing: {
        destination,
        cleared: {
          ...destination,
          by: actor.id,
          at: new Date().toISOString(),
        },
      },
    });
    await db
      .update(payoutTasks)
      .set({
        status: 'done',
        resolvedAt: new Date(),
        resolvedBy: actor.id,
        resolutionNote: 'Managed conversion confirmed for this account',
      })
      .where(
        and(
          eq(payoutTasks.releaseId, releaseId),
          eq(payoutTasks.kind, 'payout_options_check'),
          eq(payoutTasks.status, 'open')
        )
      );
    await StaffTaskSources.payoutAlertsChanged(db, r.claimId);
    await this.audit(actor, 'payout_destination_cleared', r.claimId, {
      releaseId,
      ...destination,
    });
    // `updatedAt` as read before the save: two presses at once are one.
    await this.notifyCanContinue(
      r.claimId,
      releaseId,
      `destination:${r.updatedAt?.toISOString()}`
    );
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
    if (r.instructionVersion > 1)
      throw new PayoutFlowError(
        'The client signed this payout before and is giving a new account; it cannot be cancelled here',
        409
      );
    if (readinessGated(await this.getClaim(r.claimId))) {
      const { WrongAssignmentService } = await import('./wrong-assignment');
      const { undone } = await WrongAssignmentService.undo(
        r.claimId,
        releaseId,
        { reason },
        actor
      );
      if (!undone)
        throw new PayoutFlowError('The release changed meanwhile; reload', 409);
      return;
    }

    const [updated] = await db
      .update(payoutReleases)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.status, 'open'),
          eq(payoutReleases.instructionVersion, 1)
        )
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
          // An invoice that may exist in Lexware stays pending and is
          // listed on the case until staff settle it.
          invoiceErrors.push(
            error instanceof Error ? error.message : String(error)
          );
        }
      }
      if (receipt.statementLineId) {
        const lineId = receipt.statementLineId;
        await db.transaction(async (tx: any) => {
          await tx
            .update(fundsReceipts)
            .set({ statementLineId: null })
            .where(eq(fundsReceipts.id, receipt.id));
          await tx
            .update(statementLines)
            .set({
              status: 'unmatched',
              // No case: a repeated upload must not book it again by itself.
              claimId: null,
              resolvedBy: null,
              resolvedAt: null,
            })
            .where(eq(statementLines.id, lineId));
        });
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
    if (invoiceErrors.length) {
      const claim = await this.getClaim(r.claimId);
      await sendOpsClaimAttentionEmail({
        brand: mailBrandForClaim(claim),
        subject: `Invoice of a cancelled release is open: ${claimantName(claim)}`,
        summary: `The release for ${claimantName(claim)} was cancelled, but its invoice was not.`,
        detailLines: invoiceErrors,
        claimUrl: adminCaseUrl(r.claimId),
      }).catch(() => false);
    }
    await syncMissingRest(db, r.claimId, actor.id);
    // With this credit gone the decision can agree with what still waits,
    // or differ from it.
    await this.matchReleases(r.claimId, actor).catch((error) =>
      logger.error('Payout: release match failed', {
        claimId: r.claimId,
        ...toErrorMeta(error),
      })
    );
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

  static async getClientState(
    userId: string,
    claimId: string | null = null
  ): Promise<ClientPayoutState> {
    const atlaesIban = await currentAtlaesIban();
    const claim = await this.claimForUser(userId, claimId);
    const cases = await this.clientCases(userId);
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
        : await this.latestDecision(claim.id, true, wasInstructed(release));
    }
    const { DecisionReportService } = await import('./decision-report');
    const report = await DecisionReportService.latest(claim.id);
    const reportDraft =
      decision && !decision.reviewOutcome
        ? await DecisionReportService.draft(decision.id)
        : null;

    // The claim ended and no manager decided to go on: nothing to review or
    // to authorise, also for a client who was invited before.
    const ended =
      release?.status === 'open' &&
      (await endedCauses(claim, release.id)).length > 0;

    const tasks: ClientPayoutTask[] = [];
    const additional = gated && !!release && isAdditionalRefund(release);
    if (decision && !decision.reviewOutcome && !ended) {
      tasks.push({
        kind: 'review_decision',
        id: decision.id,
        title: additional
          ? 'Review additional refund'
          : 'Review your refund decision',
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
      !ended &&
      !claim.payoutHoldAt &&
      !(await OpsSettingsService.signingPaused())
    ) {
      tasks.push({
        kind: 'release_refund',
        id: release.id,
        title: additional
          ? 'Release your additional refund'
          : 'Release your refund',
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
      gated,
      transfer: direct ? null : extra.transfer,
      reportDraft,
      report,
      history: gated ? await this.refundHistory(claim, rows) : [],
      cases,
      choose:
        !claimId &&
        cases.length > 1 &&
        cases.some((c) => c.claimId === claim.id),
      otherPayout: await otherPayoutOf(
        claim.id,
        await this.submittedClaims(userId)
      ),
    };
  }

  /** More than one refund to choose from, else empty. */
  private static async clientCases(userId: string): Promise<PayoutCaseView[]> {
    const cases = await payoutCasesOf(await this.submittedClaims(userId));
    if (!cases || cases.length < 2) return [];
    return Promise.all(
      cases.map(async ({ claim, release: r }) => ({
        claimId: claim.id,
        name: claimantName(claim),
        insuredName:
          [claim.lateSpouse?.firstName, claim.lateSpouse?.lastName]
            .filter(Boolean)
            .join(' ') || null,
        receivedOn: r.valueDate,
        amountEur:
          r.status === 'signed' || !(await releaseFigureProblems(r)).length
            ? clientDueEur(r)
            : null,
        open: r.status === 'open',
      }))
    );
  }

  /** Earlier payouts keep their own instruction and confirmation. */
  private static async refundHistory(
    claim: ClaimRow,
    rows: ReleaseRow[]
  ): Promise<RefundHistoryEntry[]> {
    const live = rows.filter((r) => r.status !== 'cancelled');
    if (live.length < 2) return [];
    const { clientTransferView } = await import('./transfer-view');
    const log = await PayoutEmailService.log(claim.id);
    return Promise.all(
      live.map(async (r) => {
        const d = r.decisionId ? await this.decisionById(r.decisionId) : null;
        const signed = r.status === 'signed';
        return {
          releaseId: r.id,
          additional: isAdditionalRefund(r),
          decisionDate: d?.decisionDate ?? null,
          amountEur:
            signed || !(await releaseFigureProblems(r)).length
              ? clientDueEur(r)
              : null,
          open:
            signed || (await endedCauses(claim, r.id)).length
              ? null
              : d && !d.reviewOutcome
                ? 'review'
                : 'release',
          transfer: signed
            ? await clientTransferView(
                claim,
                r,
                true,
                log.some((l) => l.template === 'E4B' && l.releaseId === r.id)
              )
            : null,
        } satisfies RefundHistoryEntry;
      })
    );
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
    for (const r of await this.releases(claim.id))
      if (r.status === 'open' && r.decisionId === decisionId)
        await refuseEnded(claim, r.id);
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

  private static async openRelease(
    userId: string,
    releaseId: string
  ): Promise<{ claim: ClaimRow; release: ReleaseRow }> {
    const row = await this.releaseForUser(userId, releaseId);
    if (row.release.status !== 'open')
      throw new PayoutFlowError('This release is no longer open', 409);
    return row;
  }

  /**
   * Changes an open release only as it was read: never one that was signed,
   * cancelled or changed elsewhere in the meantime. The signed instruction
   * and the account the law firm pays to must stay the same.
   */
  private static async updateOpenRelease(
    read: ReleaseRow,
    set: Partial<typeof payoutReleases.$inferInsert>
  ): Promise<ReleaseRow> {
    return db.transaction(async (tx: any) => {
      const [row] = await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, read.id))
        .for('update');
      if (row?.status !== 'open')
        throw new PayoutFlowError('This release is no longer open', 409);
      if (row.updatedAt?.getTime() !== read.updatedAt?.getTime())
        throw new PayoutFlowError(
          'Your payout has changed in the meantime. Please reload the page and try again.',
          409,
          'release_changed'
        );
      const [updated] = await tx
        .update(payoutReleases)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(payoutReleases.id, read.id))
        .returning();
      return updated;
    });
  }

  /** Screen 3: destination, the methods for it and the current estimate. */
  static async payoutOptions(
    userId: string,
    releaseId: string
  ): Promise<PayoutOptionsView> {
    const { claim, release } = await this.openRelease(userId, releaseId);
    const amountEur = clientDueEur(release);
    const destination = destinationOf(claim, release);
    if (!destination)
      return {
        amountEur,
        destination: null,
        saved: null,
        quote: null,
        restricted: !!claim.payoutHoldAt,
        unsupportedCurrency: null,
        methods: [],
      };
    const plan = planFor(claim, release, destination);
    const uncertain = plan.methods.some((m) => m.state === 'check');
    if ((plan.restricted && !claim.payoutHoldAt) || uncertain)
      await this.askStaffToCheck(claim, release, destination, plan);
    const account =
      (release.account as PayoutAccount | null) ?? intakeAccount(claim);
    const last4 =
      account.country === destination.country ? lastFour(account) : null;
    return {
      ...plan,
      amountEur,
      destination,
      saved: last4 ? { bank: account.bank, lastFour: last4 } : null,
      quote: plan.methods.some((m) => m.route === 'B' && m.state === 'ready')
        ? buildQuote(
            amountEur,
            destination.currency,
            await ecbReferenceRate(destination.currency)
          )
        : null,
    };
  }

  private static async askStaffToCheck(
    claim: ClaimRow,
    release: ReleaseRow,
    d: Destination,
    plan: MethodPlan
  ): Promise<void> {
    // Staff looking at the account is no question from the client.
    if (currentCustomerView()) return;
    const where = `${d.currency} to an account in ${countryName(d.country) || d.country}`;
    await PayoutEmailService.openTask(
      { claim, managerEmail: null },
      {
        task: 'payout_options_check',
        key: `payout_options:${release.id}:${d.country}:${d.currency}`,
        releaseId: release.id,
        urgent: true,
        detail: plan.restricted
          ? `The client asked for ${where}. The country is on our review list, so no payout method is offered. Check the case before anyone suggests another account.`
          : `The client asked for ${where}. Check with SummitFX whether this works and which bank details they need. ${
              plan.methods.some((m) => m.route === 'B')
                ? 'Then choose "Allow managed conversion" on the release; other methods stay open to the client.'
                : 'A SWIFT transfer in euros to this country is not confirmed; a SEPA account stays open to the client.'
            }`,
      }
    ).catch(() => false);
  }

  /** "Where is your bank account?" and "Change bank account". */
  static async chooseDestination(
    userId: string,
    releaseId: string,
    input: Destination
  ): Promise<PayoutOptionsView> {
    const { claim, release } = await this.openRelease(userId, releaseId);
    await refuseEnded(claim, release.id);
    const destination = {
      country: input.country.trim().toUpperCase(),
      currency: normaliseCurrency(input.currency),
    };
    if (countryName(destination.country) === destination.country)
      throw new PayoutFlowError('Choose the country of your bank');
    await this.updateOpenRelease(release, {
      routing: {
        ...((release.routing as PayoutRouting | null) ?? {}),
        destination,
      },
    });
    await this.audit({ id: userId }, 'payout_destination_chosen', claim.id, {
      releaseId,
      ...destination,
    });
    return this.payoutOptions(userId, releaseId);
  }

  /**
   * Screen 3a: the chosen method with the bank details it needs. Replaces
   * whatever was saved before, so nothing of another method survives.
   * Flags "payout details need review" and notifies the registered address
   * on a change / third-party holder / country mismatch.
   */
  static async saveBankDetails(
    userId: string,
    releaseId: string,
    route: PayoutRouteCode,
    input: ReleaseBankInput
  ): Promise<{ validation: ReleaseBankResult; release: ReleaseView }> {
    const atlaesIban = await currentAtlaesIban();
    const { claim, release } = await this.openRelease(userId, releaseId);
    await refuseEnded(claim, release.id);
    const destination = destinationOf(claim, release);
    if (!destination)
      throw new PayoutFlowError(
        'Tell us where your bank account is first',
        409,
        'destination_missing'
      );
    const offer = planFor(claim, release, destination).methods.find(
      (m) => m.route === route
    );
    if (offer?.state !== 'ready')
      throw new PayoutFlowError(
        'This payout method is not available for your account',
        409,
        'method_unavailable'
      );
    const validation = validateReleaseBank(route, destination, input);
    if (!validation.ok || !validation.account) {
      return {
        validation,
        release: await releaseView(claim, release, atlaesIban),
      };
    }
    const amountEur = clientDueEur(release);
    const quote =
      route === 'B'
        ? buildQuote(
            amountEur,
            destination.currency,
            await ecbReferenceRate(destination.currency)
          )
        : null;
    if (route === 'B' && !quote)
      throw new PayoutFlowError(
        'We can’t confirm the conversion cost at the moment. Please contact us.',
        409,
        'conversion_cost_missing'
      );
    const now = new Date();
    const routeChoice: PayoutRouteChoiceLog = {
      option: route === 'A' ? 1 : route === 'B' ? 2 : 3,
      route,
      currency: validation.account.currency,
      amountAvailableEur: amountEur,
      costRate: quote?.tier ?? null,
      costEur: quote?.costEur ?? null,
      estimatedTargetAmount: quote?.estimate ?? null,
      referenceRate: quote?.referenceRate ?? null,
      referenceRateDate: quote?.rateDate ?? null,
      shownAt: now.toISOString(),
      disclosureVersion: ROUTE_DISCLOSURE_VERSION,
      quote,
      eurReceiptConfirmedAt: route === 'C' ? now.toISOString() : null,
    };
    const account: PayoutAccount = validation.account;
    const reasons: PayoutReviewReason[] = reviewReasons(
      {
        accountHolder: account.accountHolder,
        country: account.country,
        iban: account.iban ?? null,
        accountNumber: account.accountNumber ?? null,
        bic: account.bic ?? null,
        routing: account.routingValue ?? null,
      },
      {
        accountHolderName: claim.accountHolderName,
        iban: claim.iban,
        accountNumber: claim.accountNumber,
        swiftBic: claim.swiftBic,
        routing: claim.bankRoutingCode || claim.bsb,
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
    // The rate lookup above takes time: the release may be signed by now.
    const updated = await this.updateOpenRelease(release, {
      account,
      accountConfirmedAt: now,
      route,
      routeChoice,
      // Keep what the client asked for: a SEPA account in another
      // country does not change the preference.
      routing: {
        ...((release.routing as PayoutRouting | null) ?? {}),
        destination,
      },
      reviewRequired: needsReview,
      reviewReasons: reasons,
      reviewClearedAt: keepClearance ? release.reviewClearedAt : null,
      reviewClearedBy: keepClearance ? release.reviewClearedBy : null,
    });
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
        route,
        quote,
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
    await sendDetailsUpdated(claim);
    await sendOpsLawFirmActivityEmail({
      brand: mailBrandForClaim(claim),
      subject: `Payout details need review: ${claimantName(claim)}`,
      summary: `Payout details for ${claimantName(claim)} need review before the payout queue.`,
      detailLines: reasons.map((r) => r.detail),
      claimUrl: adminCaseUrl(claim.id),
    }).catch(() => false);
  }

  /**
   * Opening the review: the latest illustration. `termsChanged`: the agreed
   * cost is another one, so the client has to review and sign again; a new
   * rate alone never causes that.
   */
  private static async freshQuote(
    read: ReleaseRow
  ): Promise<{ release: ReleaseRow; termsChanged: boolean }> {
    const choice = read.routeChoice as PayoutRouteChoiceLog | null;
    if (read.route !== 'B' || !choice)
      return { release: read, termsChanged: false };
    const old = choice.quote ?? null;
    const currency = (read.account as PayoutAccount | null)?.currency ?? '';
    const quote = buildQuote(
      clientDueEur(read),
      currency,
      await ecbReferenceRate(currency)
    );
    const termsChanged = !old || !quote || termsDiffer(old, quote);
    if (!termsChanged && !illustrationDiffers(old, quote))
      return { release: read, termsChanged: false };
    const next = withQuote(choice, quote);
    if (!termsChanged)
      next.earlierQuotes = [old, ...(choice.earlierQuotes ?? [])].slice(0, 20);
    // Staff looking at the account: shown, not stored.
    if (currentCustomerView())
      return { release: { ...read, routeChoice: next }, termsChanged };
    // On the row as it is now: another request may have changed it since.
    const release = await db.transaction(async (tx: any) => {
      const [row] = await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, read.id))
        .for('update');
      if (
        row?.status !== 'open' ||
        row.updatedAt?.getTime() !== read.updatedAt?.getTime()
      )
        return (row ?? read) as ReleaseRow;
      const [updated] = await tx
        .update(payoutReleases)
        .set({
          routeChoice: next,
          // A new rate is no change of the release: a signature that is
          // being submitted from another tab stays valid.
          ...(termsChanged ? { updatedAt: new Date() } : {}),
        })
        .where(eq(payoutReleases.id, read.id))
        .returning();
      return updated as ReleaseRow;
    });
    return { release, termsChanged };
  }

  /**
   * The release with the quotes a client may have in front of them, newest
   * first. No rate is looked up: signing never waits for one.
   */
  private static reviewedVersions(row: ReleaseRow): ReleaseRow[] {
    const choice = row.routeChoice as PayoutRouteChoiceLog | null;
    if (row.route !== 'B' || !choice) return [row];
    const terms = buildQuote(
      clientDueEur(row),
      (row.account as PayoutAccount | null)?.currency ?? '',
      null
    );
    return [choice.quote, ...(choice.earlierQuotes ?? [])]
      .filter((q): q is PayoutQuote => !!q && !!terms && !termsDiffer(q, terms))
      .map((q) => ({ ...row, routeChoice: withQuote(choice, q) }));
  }

  private static async zeInput(
    claim: ClaimRow,
    release: ReleaseRow,
    signature: ZahlungserklaerungInput['signature'],
    atlaesIban: string | null
  ): Promise<ZahlungserklaerungInput> {
    const account = release.account as PayoutAccount;
    const route = (release.route as PayoutRouteCode) ?? 'A';
    const quote = quoteOf(release);
    const funding =
      route === 'B'
        ? await PayoutAccountsService.get('summitfx_collection')
        : null;
    const sent = clientDueEur(release);
    const limit = dailyTransferLimitEur();
    return {
      firstName: claim.firstName ?? '',
      lastName: claim.lastName ?? '',
      aktenzeichen: claim.lawFirmRef ?? '',
      amountReceivedEur: Number(release.amountReceivedEur),
      invoiceNumber: release.invoiceNumber ?? '',
      atlaesIban: atlaesIban ?? '',
      route,
      account: {
        accountHolder: account.accountHolder,
        bank: account.bank,
        country: account.country,
        accountNumber: account.iban || account.accountNumber || '',
        bic: account.bic ?? null,
        routingLabel: account.routingLabel ?? null,
        routingValue: account.routingValue ?? null,
        accountType: account.accountType ?? null,
        bankAddress: account.bankAddress ?? null,
        currency: account.currency,
      },
      conversion:
        quote && funding
          ? {
              fundingAccountHolder: funding.holder,
              tier: quote.tier,
              costEur: quote.costEur,
              illustration:
                quote.estimate !== null &&
                quote.clientRate !== null &&
                quote.rateDate !== null
                  ? {
                      clientRate: quote.clientRate,
                      estimate: quote.estimate,
                      rateDate: quote.rateDate,
                      quotedAt: new Date(quote.quotedAt),
                    }
                  : null,
            }
          : null,
      // For managed conversion two funding transfers say nothing about how
      // often the client is credited, so the document does not mention them.
      twoTransfers: route !== 'B' && sent > limit && sent <= 2 * limit,
      signature,
      feeConfig: feeConfigOf(release),
      deregistrationSurchargeEur: Number(
        release.deregistrationSurchargeEur ?? 0
      ),
      priorFees: release.priorFees ?? null,
      notReturnedEur: Number(release.returnShortfallEur ?? 0),
    };
  }

  /**
   * What the client is about to sign, or why it is not ready. The document
   * is only built once nothing is missing, so it never has placeholders.
   * `version` identifies the exact text: the signature is refused for any
   * other one (outdated tab, changed account or cost).
   *
   * `reviewed`: the version the client has in front of them. It is rebuilt
   * with the estimate it was shown with, even if there is a newer rate.
   */
  private static async draftZe(
    claim: ClaimRow,
    row: ReleaseRow,
    reviewed?: string
  ) {
    const atlaesIban = await currentAtlaesIban();
    const shown =
      reviewed === undefined ? [] : PayoutFlowService.reviewedVersions(row);
    // Not reviewed yet, or the agreed cost has changed since.
    const { release, termsChanged } = shown.length
      ? { release: shown[0], termsChanged: false }
      : await this.freshQuote(row);
    const blockers = await signingBlockers(
      claim,
      release,
      atlaesIban,
      !!(await this.latestDecision(claim.id, true))
    );
    if (blockers.length)
      return {
        release,
        termsChanged,
        blockers,
        atlaesIban,
        text: null,
        version: null,
      };
    const build = async (r: ReleaseRow) => {
      const text = buildZahlungserklaerungText(
        await this.zeInput(claim, r, null, atlaesIban)
      );
      const version = createHash('sha256')
        .update(JSON.stringify([r.route, text.german, text.english]))
        .digest('hex')
        .slice(0, 32);
      return { release: r, termsChanged, blockers, atlaesIban, text, version };
    };
    for (const r of shown.slice(1)) {
      const d = await build(r);
      if (d.version === reviewed) return d;
    }
    return build(release);
  }

  /** Step 4: the document inline, before signing. */
  static async previewZe(
    userId: string,
    releaseId: string
  ): Promise<{
    text: ZahlungserklaerungText | null;
    version: string | null;
    blockers: string[];
    /** The agreed conversion cost is another one than before. */
    termsChanged: boolean;
    quote: PayoutQuote | null;
    twoTransfers: boolean;
  }> {
    const { claim, release } = await this.releaseForUser(userId, releaseId);
    const d = await this.draftZe(claim, release);
    const sent = clientDueEur(release);
    const limit = dailyTransferLimitEur();
    return {
      text: d.text,
      version: d.version,
      blockers: d.blockers,
      termsChanged: d.termsChanged,
      quote: quoteOf(d.release),
      twoTransfers:
        d.release.route !== 'B' && sent > limit && sent <= 2 * limit,
    };
  }

  /** "Open full document" / "Download PDF" before signing. */
  static async draftZePdf(
    userId: string,
    releaseId: string,
    version?: string
  ): Promise<Buffer> {
    const { claim, release } = await this.openRelease(userId, releaseId);
    const d = await this.draftZe(claim, release, version);
    if (!d.text)
      throw new PayoutFlowError(
        'The payment instruction is not ready yet',
        409,
        d.blockers.join(',')
      );
    const pdf = await PDFDocument.create();
    pdf.setTitle('Zahlungserklärung (Entwurf)');
    await renderZahlungserklaerung(
      pdf,
      await this.zeInput(claim, d.release, null, d.atlaesIban)
    );
    return Buffer.from(await pdf.save());
  }

  /**
   * Drawn signature → ZE PDF (both languages, one signature event), stored
   * immutably on the case with its audit record; the claim enters the
   * payout queue (`payout_released_at`). Signing twice (double click, a
   * retry after a lost answer) returns the instruction signed first.
   */
  static async sign(
    userId: string,
    releaseId: string,
    input: { signatureDataUrl: string; ip: string | null; version: string }
  ): Promise<{ release: ReleaseView; url: string | null }> {
    const { claim, release: current } = await this.releaseForUser(
      userId,
      releaseId
    );
    if (current.status === 'signed') return this.signedResult(claim, current);
    if (current.status !== 'open')
      throw new PayoutFlowError('This release is no longer open', 409);
    // Spec v1.5: confirming or reporting an issue comes before the payout.
    if (readinessGated(claim)) {
      const decision = current.decisionId
        ? await this.decisionById(current.decisionId)
        : await this.latestDecision(claim.id, true, wasInstructed(current));
      if (decision && !decision.reviewOutcome)
        throw new PayoutFlowError(
          'Please review your refund decision first',
          409,
          'review_open'
        );
    }
    // Reloads the setting, which draftZe then checks.
    await OpsSettingsService.signingPaused({ fresh: true });
    const { release, blockers, atlaesIban, version } = await this.draftZe(
      claim,
      current,
      input.version
    );
    if (blockers.length)
      throw new PayoutFlowError(
        'The payment instruction cannot be signed yet',
        409,
        blockers.join(',')
      );
    if (version !== input.version)
      throw new PayoutFlowError(
        'Your payment instruction has changed. Please review it and sign again.',
        409,
        'instruction_changed'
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
    const pdf = await PDFDocument.create();
    pdf.setTitle(`Zahlungserklärung ${docNumber}`);
    const text = await renderZahlungserklaerung(
      pdf,
      await this.zeInput(
        claim,
        release,
        { signedAt: now, documentId: docNumber },
        atlaesIban
      ),
      new Uint8Array(png)
    );
    const bytes = Buffer.from(await pdf.save());
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const fileName = `Zahlungserklaerung-${docNumber}.pdf`;
    const s3Key = `claims/${claim.id}/payout/ze/${docNumber}.pdf`;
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
      documentVersion: version,
      route: release.route,
      figures: text.split,
      // Differs from the split after a payment that came back short.
      payoutEur: clientDueEur(release),
      invoiceNumber: release.invoiceNumber,
      decisionId: release.decisionId,
      matchedAt: release.matchedAt,
      previousReleaseId: release.previousReleaseId,
      priorFees: release.priorFees,
      account: release.account,
      routeChoice: release.routeChoice,
      ...(release.route === 'B'
        ? { estimateShown: quoteOf(release)?.estimate != null }
        : {}),
      acknowledged:
        release.route === 'B' ? 'instruction+conversion' : 'instruction',
      disclosureVersion:
        (release.routeChoice as PayoutRouteChoiceLog | null)
          ?.disclosureVersion ?? null,
    };
    const updated: ReleaseRow | null = await db.transaction(async (tx: any) => {
      // One signature per release, and only on the row that was reviewed.
      const [row] = await tx
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, releaseId))
        .for('update');
      if (
        row?.status !== 'open' ||
        row.updatedAt?.getTime() !== release.updatedAt?.getTime()
      )
        return null;
      await uploadFile(s3Key, bytes, 'application/pdf');
      const [doc] = await tx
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
      await tx.insert(claimDocuments).values({
        claimId: claim.id,
        documentId: doc.id,
        documentRole: 'zahlungserklaerung',
      });
      const [signed] = await tx
        .update(payoutReleases)
        .set({
          status: 'signed',
          zeDocumentNumber: docNumber,
          zeDocumentId: doc.id,
          zeS3Key: s3Key,
          zeSha256: sha256,
          signedAt: now,
          signerIp: input.ip,
          // The estimate of the version that was signed, or that none was.
          routeChoice: release.routeChoice,
          auditRecord,
          updatedAt: now,
        })
        .where(eq(payoutReleases.id, releaseId))
        .returning();
      await tx
        .update(claimsTable)
        .set({
          payoutReleasedAt: now,
          payoutReleaseId: releaseId,
          payoutZeDocumentId: doc.id,
          payoutZeS3Key: s3Key,
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claim.id));
      return signed as ReleaseRow;
    });
    if (!updated) {
      const { release: other } = await this.releaseForUser(userId, releaseId);
      if (other.status === 'signed') return this.signedResult(claim, other);
      throw new PayoutFlowError(
        'Your payment instruction has changed. Please review it and sign again.',
        409,
        'instruction_changed'
      );
    }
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
    return this.signedResult(claim, updated);
  }

  private static async signedResult(
    claim: ClaimRow,
    release: ReleaseRow
  ): Promise<{ release: ReleaseView; url: string | null }> {
    return {
      release: await releaseView(claim, release, await currentAtlaesIban()),
      url: release.zeS3Key ? await getPresignedUrl(release.zeS3Key, 900) : null,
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
