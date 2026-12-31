/**
 * One payout in the admin (launch handover ch. 08 "ATLAES payout overview
 * and detail"): everything about one release in one answer, bank data
 * masked. The complete beneficiary comes only through `bankDetails`, always
 * from the signed instruction itself: never from the profile, another
 * release or the SummitFX collection account. Every look is logged.
 */

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { getPresignedUrl } from '../../utils/s3';
import { resolveCaseType } from '../../drizzle/schema/claims';
import { documents } from '../../drizzle/schema/shared';
import {
  payoutDecisions,
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutInstructions } from '../../drizzle/schema/payout-holds';
import {
  payoutEmailLog,
  payoutTasks,
  type PayoutTaskKind,
} from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { maskNumber } from '../closed-cases';
import { payoutFeeConfig } from '../payout-queue/config';
import { PAYOUT_TASK_LABELS } from '../payout-emails';
import { BankChangeService } from './bank-change';
import { clientDueEur } from './due';
import { payoutMethodName } from './method-names';
import { PayoutMissingService } from './missing-payment';
import { PayoutOverviewService } from './overview';
import { readinessGated } from './readiness';
import { buildRefundBreakdown } from './refund-breakdown';
import { ReturnedPaymentService } from './returned-payments';
import { PayoutSummaryService, countryName, maskedAccount } from './summary';
import { PayoutFlowError, PayoutFlowService, releaseFigures } from '.';

type Actor = { id: string; email?: string };

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** What the detail shows without a click. */
export function maskedBeneficiary(a: PayoutAccount | null) {
  if (!a) return null;
  const { label, ending } = maskedAccount(a);
  return {
    holder: a.accountHolder,
    bank: a.bank,
    country: countryName(a.country),
    currency: a.currency,
    accountLabel: label,
    accountEnding: ending,
  };
}

/** The complete beneficiary, as signed; empty fields are left out. */
export function beneficiaryRows(
  a: PayoutAccount
): { label: string; value: string }[] {
  const address = a.bankAddress
    ? [
        a.bankAddress.street,
        [a.bankAddress.postalCode, a.bankAddress.city]
          .filter(Boolean)
          .join(' '),
        a.bankAddress.region,
      ]
        .filter(Boolean)
        .join(', ')
    : null;
  const rows: [string, string | null | undefined][] = [
    ['Account holder', a.accountHolder],
    ['Bank', a.bank],
    ['Bank country', countryName(a.country)],
    ['Currency', a.currency],
    ['IBAN', a.iban],
    ['Account number', a.accountNumber],
    ['BIC / SWIFT', a.bic],
    [a.routingLabel || 'Routing number', a.routingValue],
    ['Account type', a.accountType],
    ['Bank address', address],
    ['Region', a.region],
    ['Postal code', a.postalCode],
    ['Tax ID', a.taxId],
    ['Phone', a.phone],
  ];
  return rows.flatMap(([label, value]) =>
    value?.trim() ? [{ label, value: value.trim() }] : []
  );
}

const ENDING = new Set(['iban', 'accountNumber']);
const HIDDEN = new Set(['bic', 'routingValue', 'taxId']);

/** Bank data anywhere in an answer: numbers keep their ending. */
export function withMaskedAccounts<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object' || v instanceof Date) return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => {
        if (typeof x === 'string' && x && ENDING.has(k))
          return [k, `•••• ${x.replace(/\s+/g, '').slice(-4)}`];
        if (typeof x === 'string' && x && HIDDEN.has(k)) return [k, '••••'];
        return [k, walk(x)];
      })
    );
  };
  return walk(value) as T;
}

async function urlOf(documentId: string | null | undefined) {
  if (!documentId) return null;
  const [doc] = await db
    .select({ s3Key: documents.s3Key })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  return doc ? getPresignedUrl(doc.s3Key, 900) : null;
}

/** Own bank data of a claim (the payout profile), as an admin answer. */
const CLAIM_HIDDEN = ['bsb', 'swiftBic', 'bankRoutingCode'] as const;

/**
 * A GPR claim in an admin answer: numbers keep their ending. In full, bank
 * data is only shown through "Show bank details" of a signed payout. Other
 * services are unchanged.
 */
export function withMaskedClaimBank<
  T extends {
    caseType?: string | null;
    pensionType?: string | null;
    applicationId?: string | null;
  } | null,
>(claim: T): T {
  if (!claim || resolveCaseType(claim) !== 'drv_refund') return claim;
  const out: Record<string, unknown> = { ...claim };
  for (const k of ENDING) {
    const v = out[k];
    if (typeof v === 'string' && v) out[k] = maskNumber(v);
  }
  for (const k of CLAIM_HIDDEN) if (out[k]) out[k] = '••••';
  return out as T;
}

export class PayoutReleaseDetailService {
  /** The release of a GPR claim; any other id is "not found". */
  private static async release(claimId: string, releaseId: string) {
    const claim = await PayoutFlowService.getClaim(claimId);
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.id, releaseId),
          eq(payoutReleases.claimId, claimId)
        )
      )
      .limit(1);
    if (!r || !readinessGated(claim))
      throw new PayoutFlowError('Payout not found', 404);
    return { claim, r };
  }

  static async get(claimId: string, releaseId: string) {
    const { claim, r } = await this.release(claimId, releaseId);
    const [
      overview,
      changes,
      [decision],
      lines,
      superseded,
      emails,
      tasks,
      summaries,
      investigations,
      returned,
    ] = await Promise.all([
      PayoutOverviewService.list(undefined, claimId),
      BankChangeService.views(claimId),
      r.decisionId
        ? db
            .select()
            .from(payoutDecisions)
            .where(eq(payoutDecisions.id, r.decisionId))
            .limit(1)
        : Promise.resolve([]),
      db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, releaseId))
        .orderBy(payoutLines.kind, payoutLines.part),
      db
        .select()
        .from(payoutInstructions)
        .where(eq(payoutInstructions.releaseId, releaseId))
        .orderBy(desc(payoutInstructions.version)),
      db
        .select()
        .from(payoutEmailLog)
        .where(
          and(
            eq(payoutEmailLog.claimId, claimId),
            eq(payoutEmailLog.releaseId, releaseId)
          )
        )
        .orderBy(desc(payoutEmailLog.createdAt)),
      db
        .select()
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.claimId, claimId),
            eq(payoutTasks.releaseId, releaseId)
          )
        )
        .orderBy(desc(payoutTasks.createdAt)),
      PayoutSummaryService.history(releaseId),
      PayoutMissingService.forReleases(claimId, [releaseId]),
      ReturnedPaymentService.views(claimId),
    ]);
    const signed = r.status === 'signed';
    // Unsigned, the account is a draft the client may still change.
    const account = signed
      ? ((r.account as PayoutAccount | null) ?? null)
      : null;
    return {
      claimId,
      releaseId,
      payoutId: r.id.slice(0, 8),
      /** The row of the Payouts list; null before the first signature. */
      state: overview.rows.find((x) => x.releaseId === releaseId) ?? null,
      claimHold: claim.payoutHoldAt
        ? { reason: claim.payoutHoldReason, at: iso(claim.payoutHoldAt) }
        : null,
      bankChange: changes[releaseId] ?? null,
      returned: returned[releaseId] ?? null,
      instruction: {
        version: r.instructionVersion,
        signedAt: iso(r.signedAt),
        documentNumber: r.zeDocumentNumber ?? null,
        /** Opened through `instructionFile` only: it shows the account. */
        hasDocument: signed && !!r.zeS3Key,
        method: signed ? payoutMethodName(r.route) : null,
        beneficiary: maskedBeneficiary(account),
      },
      superseded: superseded.map((i) => ({
        version: i.version,
        signedAt: iso(i.signedAt),
        supersededAt: iso(i.supersededAt),
        documentNumber: i.zeDocumentNumber,
        hasDocument: !!i.zeS3Key,
        method: payoutMethodName(i.route),
        beneficiary: maskedBeneficiary(i.account ?? null),
      })),
      decision: decision
        ? {
            date: decision.decisionDate,
            office: decision.office,
            refundAmountEur:
              decision.refundAmountEur === null
                ? null
                : Number(decision.refundAmountEur),
            url: await urlOf(decision.documentId),
          }
        : null,
      figures: {
        grossEur: Number(r.amountReceivedEur),
        netEur: clientDueEur(r),
        receivedOn: r.valueDate,
        breakdown: buildRefundBreakdown(releaseFigures(r), payoutFeeConfig()),
        invoiceNumber: r.invoiceNumber ?? null,
      },
      transfers: lines.map((l) => ({
        id: l.id,
        kind: l.kind,
        part: l.part,
        parts: l.parts,
        amountEur: Number(l.amount),
        plannedOn: l.plannedOn,
        paidOn: l.status === 'paid' ? l.paidOn : null,
      })),
      dispatch:
        r.route === 'B' && r.onwardTransferDate
          ? {
              on: r.onwardTransferDate,
              amount: r.onwardAmount === null ? null : Number(r.onwardAmount),
              currency: r.onwardCurrency,
            }
          : null,
      expectedArrival: r.expectedArrivalDate ?? null,
      receipt: r.receiptStatus
        ? { status: r.receiptStatus, at: iso(r.receiptStatusAt) }
        : null,
      completion: r.completedAt
        ? { at: iso(r.completedAt), reason: r.completionReason }
        : null,
      investigation: investigations.get(releaseId) ?? null,
      messages: emails
        .filter((e) => e.template !== 'mark' && e.status !== 'settled')
        .map((e) => ({
          id: e.id,
          template: e.template,
          status: e.status,
          at: iso(e.sentAt ?? e.createdAt),
        })),
      tasks: tasks.map((t) => ({
        id: t.id,
        label: PAYOUT_TASK_LABELS[t.kind as PayoutTaskKind] ?? t.kind,
        detail: t.detail,
        open: t.status === 'open',
        at: iso(t.createdAt),
      })),
      summaries: await Promise.all(
        summaries.map(async (s) => ({
          id: s.id,
          version: s.version,
          status: s.status,
          url: await urlOf(s.documentId),
        }))
      ),
    };
  }

  /** A signed instruction: the one in force or a replaced one. */
  private static async signedVersion(
    claimId: string,
    releaseId: string,
    version: number
  ) {
    const { r } = await this.release(claimId, releaseId);
    if (r.status === 'signed' && r.instructionVersion === version) return r;
    const [old] = await db
      .select()
      .from(payoutInstructions)
      .where(
        and(
          eq(payoutInstructions.releaseId, releaseId),
          eq(payoutInstructions.version, version)
        )
      )
      .limit(1);
    return old ?? null;
  }

  /** Link to the signed PDF, logged first: it shows the full account. */
  static async instructionFile(
    claimId: string,
    releaseId: string,
    version: number,
    actor: Actor
  ): Promise<{ url: string | null }> {
    const signed = await this.signedVersion(claimId, releaseId, version);
    if (!signed?.zeS3Key)
      throw new PayoutFlowError(
        'There is no signed payment instruction with this version.',
        404
      );
    await PayoutFlowService.audit(actor, 'payout_instruction_opened', claimId, {
      releaseId,
      instructionVersion: version,
    });
    return { url: await getPresignedUrl(signed.zeS3Key, 900) };
  }

  /**
   * "Show bank details" of one signed version. The log entry is written
   * first: without it nothing is shown. It never holds the data itself.
   */
  static async bankDetails(
    claimId: string,
    releaseId: string,
    version: number,
    actor: Actor
  ) {
    const signed = await this.signedVersion(claimId, releaseId, version);
    const account = (signed?.account as PayoutAccount | null) ?? null;
    if (!account)
      throw new PayoutFlowError(
        'There is no signed payment instruction with this version.',
        404
      );
    await PayoutFlowService.audit(actor, 'payout_bank_details_shown', claimId, {
      releaseId,
      instructionVersion: version,
    });
    return {
      version,
      method: payoutMethodName(signed!.route),
      rows: beneficiaryRows(account),
    };
  }
}
