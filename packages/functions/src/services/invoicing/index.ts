/**
 * Invoicing (platform brief Part 2 §1 and §6). Once the funds are matched
 * to the published decision (handover v1.2, ch. 07 "Reconcile before
 * invoicing"; cases without that match: once the funds are booked) the
 * platform creates the ATLAES invoice in Lexoffice; Lexoffice assigns the
 * sequential number, which is stored on the invoice row, on the claim
 * (`claims.invoice_number`) and on the client's release row
 * (`payout_releases.invoice_number`, read by the ZE). Invoice PDF stored
 * on the case. "Paid" when the ATLAES payout line is marked paid.
 * Corrections only by cancellation + new invoice, never by editing.
 *
 * One document per receipt: the row is claimed under a lock before the
 * provider is called, and a call without a reply leaves `create_outcome`
 * 'unknown'. Such a row is looked up in the provider before anything is
 * created again; when that proves nothing, staff decide.
 */

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { uploadFile } from '../../utils/s3';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoiceContacts,
  invoices,
  type InvoiceRow,
} from '../../drizzle/schema/payout-queue';
import { claimPayoutColumns } from '../payout-queue/claim-columns';
import { setReleaseInvoiceNumber } from '../payout-queue/hooks';
import { readinessGated } from '../payout-flow/readiness';
import { sendOpsClaimAttentionEmail } from '../email';
import { mailBrandForClaim } from '../mail-brand';
import { todayBerlin } from '../payout-flow/deadlines';
import { invoicingConfig } from './config';
import { buildInvoiceInput, invoiceReference } from './build';
import { LexofficeInvoiceProvider } from './lexoffice';
import { NoopInvoiceProvider } from './noop';
import { resolveLexofficeKey } from '../integration-settings';
import {
  certainlyNotCreated,
  type CreatedInvoice,
  type CreateInvoiceInput,
  type InvoiceProvider,
  type VoucherKind,
} from './types';

export * from './types';
export { invoicingConfig } from './config';
export { buildInvoiceInput, invoiceAmount } from './build';

let providerOverride: InvoiceProvider | null = null;

/**
 * Lexoffice when a key is configured (set in the admin, else the
 * LEXOFFICE_API_KEY env secret); otherwise the no-op provider.
 */
export async function getInvoiceProvider(): Promise<InvoiceProvider> {
  if (providerOverride) return providerOverride;
  const { key } = await resolveLexofficeKey();
  return key
    ? new LexofficeInvoiceProvider({
        apiKey: key,
        baseUrl: invoicingConfig().lexofficeBaseUrl,
      })
    : new NoopInvoiceProvider();
}

/** Tests only. */
export function setInvoiceProviderForTests(p: InvoiceProvider | null): void {
  providerOverride = p;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export class InvoicingError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409
  ) {
    super(message);
    this.name = 'InvoicingError';
  }
}

/**
 * How long a create call without an answer is left alone: it may still be
 * running, and a new voucher takes a moment to show up in Lexware's list.
 */
const SETTLE_MS = 5 * 60_000;

export interface RetryOptions {
  /** Staff looked in Lexware themselves: the document is not there. */
  confirmedAbsent?: boolean;
}

type ClaimRow = typeof claimsTable.$inferSelect;
type ReceiptRow = typeof fundsReceipts.$inferSelect;

const UNCERTAIN = 'It is not certain whether';

/** A create call for this row is running: its outcome is not written yet. */
const inFlight = (row: InvoiceRow) =>
  row.createOutcome === 'unknown' &&
  !row.lastError &&
  !!row.createAttemptedAt &&
  Date.now() - row.createAttemptedAt.getTime() < SETTLE_MS;

/** The provider certainly holds no voucher for this pending row. */
const neverCreated = (row: InvoiceRow) =>
  !row.providerId &&
  (row.provider === 'none' || row.createOutcome === 'not_created');

const documentName = (kind: string) =>
  kind === 'cancellation' ? 'cancellation document' : 'invoice';

export class InvoicingService {
  /**
   * The automatic step: the release may be invoiced now (funds booked and,
   * where the case needs it, matched to the decision). Null when there is
   * nothing to do yet. Safe to call from every path that can complete the
   * match, also at the same moment; ops hear of an invoice that failed.
   */
  static async createForRelease(
    releaseId: string,
    actorId: string | null = null,
    opts: { onlyFirst?: boolean } = {}
  ): Promise<InvoiceRow | null> {
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.payoutReleaseId, releaseId))
      .orderBy(desc(fundsReceipts.createdAt))
      .limit(1);
    if (!receipt) return null;
    const { claim, input } = await this.receiptInput(receipt);
    if (!(input.grossAmount > 0)) return null;
    if (await this.releaseProblem(db, claim, releaseId)) return null;
    const typed = await this.handTypedNumber(releaseId);
    if (typed) {
      await this.alertMissing(releaseId, this.handTypedNote(typed), true);
      return null;
    }
    const [any] = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.fundsReceiptId, receipt.id))
      .limit(1);
    if (any && opts.onlyFirst) return null;
    const existing = await this.liveInvoice(db, receipt.id);
    if (existing && existing.status !== 'pending') return existing;
    if (existing && (await getInvoiceProvider()).name === 'none') {
      if (readinessGated(claim)) await this.alertPending(claim, existing.id);
      return existing;
    }
    let created: InvoiceRow;
    try {
      // A pending one from before the match: retried the safe way.
      created = existing
        ? await this.retryPending(existing.id, actorId)
        : await this.issue(receipt.id, actorId);
    } catch (error) {
      if (!existing || !(error instanceof InvoicingError)) throw error;
      created = (await this.liveInvoice(db, receipt.id)) ?? existing;
    }
    // CompanyPension without a connection stays as it is (no mail).
    if (
      created.status === 'pending' &&
      (created.provider !== 'none' || readinessGated(claim))
    )
      await this.alertPending(claim, created.id);
    return created;
  }

  /** The release has an invoice that Lexware confirmed. */
  static async hasInvoice(releaseId: string): Promise<boolean> {
    const [row] = await db
      .select({ id: invoices.id })
      .from(invoices)
      .innerJoin(fundsReceipts, eq(fundsReceipts.id, invoices.fundsReceiptId))
      .where(
        and(
          eq(fundsReceipts.payoutReleaseId, releaseId),
          eq(invoices.kind, 'invoice'),
          inArray(invoices.status, ['issued', 'paid'])
        )
      )
      .limit(1);
    return !!row;
  }

  /**
   * An invoice number on the release or its case that no Lexware document of
   * ours has: typed by hand before the platform created invoices. That
   * invoice exists, so nothing may create another one or replace the number
   * until staff looked in Lexware. GPR only: CompanyPension keeps
   * replacing such a number.
   */
  static async handTypedNumber(releaseId: string): Promise<string | null> {
    const [r] = await db
      .select({
        claimId: payoutReleases.claimId,
        own: payoutReleases.invoiceNumber,
        onCase: claimPayoutColumns.invoiceNumber,
      })
      .from(payoutReleases)
      .innerJoin(
        claimPayoutColumns,
        eq(claimPayoutColumns.id, payoutReleases.claimId)
      )
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    const number = r?.own?.trim() || r?.onCase?.trim();
    if (!number) return null;
    if (!readinessGated(await this.claimOf(r.claimId))) return null;
    const [ours] = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        and(
          eq(invoices.claimId, r.claimId),
          eq(invoices.invoiceNumber, number),
          isNotNull(invoices.providerId)
        )
      )
      .limit(1);
    if (ours) return null;
    if (!r.own?.trim()) {
      // The number of an earlier payout of the case.
      const [earlier] = await db
        .select({ id: payoutReleases.id })
        .from(payoutReleases)
        .where(
          and(
            eq(payoutReleases.claimId, r.claimId),
            eq(payoutReleases.invoiceNumber, number),
            ne(payoutReleases.id, releaseId)
          )
        )
        .limit(1);
      if (earlier) return null;
    }
    return number;
  }

  static handTypedNote(number: string): string {
    return `Needs a decision: invoice number entered by hand (${number}): check Lexware.`;
  }

  /** The way on for staff who looked: a manager confirms it is not there. */
  private static async refuseHandTyped(
    releaseId: string | null,
    opts: RetryOptions
  ): Promise<void> {
    if (!releaseId || opts.confirmedAbsent) return;
    const typed = await this.handTypedNumber(releaseId);
    if (typed)
      throw new InvoicingError(
        `The invoice number ${typed} was entered by hand, so no invoice was created. Look it up in Lexware. If it is not there, a manager can confirm that and create it.`,
        409
      );
  }

  private static async liveInvoice(
    tx: any,
    receiptId: string
  ): Promise<InvoiceRow | null> {
    const [row] = await tx
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.fundsReceiptId, receiptId),
          eq(invoices.kind, 'invoice'),
          ne(invoices.status, 'cancelled')
        )
      )
      .orderBy(desc(invoices.createdAt))
      .limit(1);
    return row ?? null;
  }

  /**
   * Why a release must not be invoiced, or null. The row is share-locked,
   * so a cancellation at the same moment either waits for the invoice row
   * or is seen here.
   */
  private static async releaseProblem(
    tx: any,
    claim: ClaimRow,
    releaseId: string | null
  ): Promise<string | null> {
    if (!releaseId) return null;
    const [release] = await tx
      .select({
        status: payoutReleases.status,
        matchedAt: payoutReleases.matchedAt,
        stoppedAt: payoutReleases.assignmentStoppedAt,
      })
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1)
      .for('share');
    if (!release) return null;
    if (release.status === 'cancelled') return 'The release was cancelled';
    if (release.stoppedAt)
      return 'The payout is stopped until a manager has decided whether the payment belongs to this case';
    if (
      release.status === 'open' &&
      !release.matchedAt &&
      readinessGated(claim)
    )
      return 'Match the published decision to these funds first; the invoice is then created automatically';
    return null;
  }

  private static async receiptInput(receipt: ReceiptRow): Promise<{
    claim: ClaimRow;
    input: CreateInvoiceInput;
  }> {
    const claim = await this.claimOf(receipt.claimId);
    return {
      claim,
      input: {
        ...buildInvoiceInput(
          claim,
          {
            fee: Number(receipt.fee),
            atlaesShare: Number(receipt.atlaesShare),
            valueDate: receipt.valueDate,
            deregistrationSurcharge: Number(
              receipt.deregistrationSurcharge ?? 0
            ),
          },
          invoicingConfig(),
          todayIso()
        ),
        reference: invoiceReference(receipt.id),
      },
    };
  }

  private static async claimOf(claimId: string): Promise<ClaimRow> {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim) throw new Error('Claim not found');
    return claim;
  }

  private static async receiptById(id: string): Promise<ReceiptRow> {
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.id, id))
      .limit(1);
    if (!receipt) throw new Error('Funds receipt not found');
    return receipt;
  }

  private static async issue(
    receiptId: string,
    actorId: string | null
  ): Promise<InvoiceRow> {
    const receipt = await this.receiptById(receiptId);
    const { claim, input } = await this.receiptInput(receipt);
    // Additional refund after the fee cap was used up: nothing to invoice.
    if (!(input.grossAmount > 0))
      throw new InvoicingError('This payout has no fee to invoice', 409);
    const provider = await getInvoiceProvider();

    // One live invoice per receipt: whoever gets the lock second is given
    // the row of the first.
    const claimed = await db.transaction(async (tx: any) => {
      await tx
        .select({ id: fundsReceipts.id })
        .from(fundsReceipts)
        .where(eq(fundsReceipts.id, receipt.id))
        .for('update');
      const live = await this.liveInvoice(tx, receipt.id);
      if (live) return { row: live, mine: false };
      const problem = await this.releaseProblem(
        tx,
        claim,
        receipt.payoutReleaseId
      );
      if (problem) throw new InvoicingError(problem, 409);
      const [row] = await tx
        .insert(invoices)
        .values({
          claimId: claim.id,
          fundsReceiptId: receipt.id,
          kind: 'invoice',
          provider: provider.name,
          status: 'pending',
          grossAmount: input.grossAmount.toFixed(2),
          taxRatePercent: input.taxRatePercent.toFixed(2),
          voucherDate: input.voucherDate,
          createOutcome: 'unknown',
          createAttemptedAt: new Date(),
        })
        .returning();
      return { row: row as InvoiceRow, mine: true };
    });
    if (!claimed.mine) return claimed.row;
    return this.createInvoice(claimed.row, claim, receipt, input, actorId);
  }

  /** Creates the voucher for a row this call has claimed. */
  private static async createInvoice(
    row: InvoiceRow,
    claim: ClaimRow,
    receipt: ReceiptRow,
    input: CreateInvoiceInput,
    actorId: string | null
  ): Promise<InvoiceRow> {
    const provider = await getInvoiceProvider();
    const contactError = await this.attachContact(
      provider,
      claim.userId,
      input
    );
    const updated = await this.applyCreated(
      row,
      await this.attempt(row, (onCreated) =>
        provider.createInvoice(input, { onCreated })
      )
    );
    if (updated.invoiceNumber) {
      await this.propagateNumber(updated, receipt.payoutReleaseId, actorId);
    }
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'invoice_created',
      resource: 'claim',
      resourceId: claim.id,
      details: {
        invoiceId: updated.id,
        provider: updated.provider,
        status: updated.status,
        outcome: updated.createOutcome,
        invoiceNumber: updated.invoiceNumber,
        grossAmount: updated.grossAmount,
        error: updated.lastError,
        contactId: input.customer.contactId ?? null,
        ...(contactError ? { contactError } : {}),
      },
    });
    return updated;
  }

  /** Runs a create call and records what is known about its outcome. */
  private static async attempt(
    row: InvoiceRow,
    create: (
      onCreated: (providerId: string) => Promise<void>
    ) => Promise<CreatedInvoice>
  ): Promise<CreatedInvoice> {
    let created: CreatedInvoice;
    let notCreated = false;
    try {
      created = await create((id) => this.recordProviderId(row.id, id));
      notCreated = !created.providerId && row.provider === 'none';
    } catch (error) {
      logger.error('[Invoicing] creation failed', {
        invoiceId: row.id,
        kind: row.kind,
        ...toErrorMeta(error),
      });
      notCreated = certainlyNotCreated(error);
      const reason = error instanceof Error ? error.message : 'Creation failed';
      created = {
        status: 'pending',
        providerId: null,
        invoiceNumber: null,
        error: notCreated
          ? reason
          : `No answer from Lexware, so the ${documentName(row.kind)} may exist there. It is looked up in Lexware before another one is created. (${reason})`,
      };
    }
    await db
      .update(invoices)
      .set({
        createOutcome: created.providerId
          ? 'created'
          : notCreated
            ? 'not_created'
            : 'unknown',
      })
      .where(and(eq(invoices.id, row.id), isNull(invoices.providerId)));
    return created;
  }

  /**
   * Tells ops about a document that stayed pending. The row is read again
   * first: another caller may have completed it, or is creating it now and
   * reports the outcome itself.
   */
  private static async alertPending(
    claim: ClaimRow,
    invoiceId: string
  ): Promise<void> {
    const [row] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (row?.status === 'pending' && !inFlight(row))
      await this.alertOps(claim, row, row.lastError);
  }

  /**
   * The invoice step of a release failed, maybe before there was a row.
   * Never throws.
   */
  static async alertMissing(
    releaseId: string,
    reason: string,
    /** Nothing is created before staff decided. */
    decision = false
  ): Promise<void> {
    try {
      const [receipt] = await db
        .select()
        .from(fundsReceipts)
        .where(eq(fundsReceipts.payoutReleaseId, releaseId))
        .orderBy(desc(fundsReceipts.createdAt))
        .limit(1);
      if (!receipt) return;
      // The case and the notice must go out even when the invoices cannot
      // be read (that may be the very reason).
      const row = await this.liveInvoice(db, receipt.id).catch(() => null);
      if (row && (row.status !== 'pending' || inFlight(row))) return;
      await this.alertOps(
        await this.claimOf(receipt.claimId),
        row,
        reason,
        decision
      );
    } catch (error) {
      logger.error('[Invoicing] ops notice failed', {
        releaseId,
        ...toErrorMeta(error),
      });
    }
  }

  /** What staff have to do, or that the daily check does it. */
  private static async nextStep(
    claim: ClaimRow,
    row: InvoiceRow | null
  ): Promise<string> {
    if ((await getInvoiceProvider()).name === 'none')
      return 'Needs a click: Lexware is not connected here. Save the API key in admin Settings, then open the case, Escrow payout, and create the invoice.';
    if (row?.lastError?.startsWith(UNCERTAIN))
      return 'Needs a click: look for the document in Lexware, then open the case, Escrow payout, and follow the note there.';
    // The daily check covers invoices of matched releases only.
    if (!readinessGated(claim) || row?.kind === 'cancellation')
      return 'Needs a click: it is not repeated automatically. Open the case, Escrow payout, and create it there.';
    return 'No click needed: the daily check tries again. If Lexware refused the API key, save a working one in admin Settings first. You can also create the invoice now on the case, under Escrow payout.';
  }

  /**
   * Internal notice: nobody is looking when an automatic invoice fails. At
   * most one per case, day and kind of document.
   */
  private static async alertOps(
    claim: ClaimRow,
    row: InvoiceRow | null,
    reason: string | null,
    decision = false
  ): Promise<void> {
    const kind = row?.kind ?? 'invoice';
    const day = todayBerlin();
    try {
      const next = decision
        ? 'Nothing is created automatically and the client is not invited. Look in Lexware, then open the case, Escrow payout, and decide there.'
        : await this.nextStep(claim, row);
      const mine: string | null = await db.transaction(async (tx: any) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-alert:${claim.id}`}, 0))`
        );
        const [sent] = await tx
          .select({ id: auditLogs.id })
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.resourceId, claim.id),
              eq(auditLogs.action, 'invoice_alert'),
              sql`${auditLogs.details}->>'day' = ${day}`,
              sql`${auditLogs.details}->>'kind' = ${kind}`,
              sql`${auditLogs.details}->>'sent' is distinct from 'false'`
            )
          )
          .limit(1);
        if (sent) return null;
        const [log] = await tx
          .insert(auditLogs)
          .values({
            action: 'invoice_alert',
            resource: 'claim',
            resourceId: claim.id,
            details: { day, kind, invoiceId: row?.id ?? null },
          })
          .returning({ id: auditLogs.id });
        return log.id;
      });
      if (!mine) return;
      const name =
        [claim.firstName, claim.lastName].filter(Boolean).join(' ') || claim.id;
      const { adminCaseUrl } = await import('../client-updates');
      const sent = await sendOpsClaimAttentionEmail({
        brand: mailBrandForClaim(claim),
        subject: decision
          ? `Invoice needs a decision: ${name}`
          : row
            ? `Lexware ${documentName(kind)} not confirmed: ${name}`
            : `Invoice missing: ${name}`,
        summary: row
          ? `The Lexware ${documentName(kind)} for ${name} could not be completed.`
          : `The funds of ${name} are booked, but the Lexware invoice was not created.`,
        detailLines: [
          (reason ?? 'Lexware has not confirmed it.').slice(0, 500),
          'The payout waits for it.',
          next,
        ],
        claimUrl: adminCaseUrl(claim.id),
      }).catch((error: unknown) => {
        logger.error('[Invoicing] ops notice failed', toErrorMeta(error));
        return false;
      });
      // Not sent: the next failure of the day may try again.
      if (!sent)
        await db
          .update(auditLogs)
          .set({
            details: { day, kind, invoiceId: row?.id ?? null, sent: false },
          })
          .where(eq(auditLogs.id, mine));
    } catch (error) {
      logger.error('[Invoicing] ops notice failed', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
  }

  /**
   * The first attempt for the same document that may have left a voucher in
   * Lexware. Retries used to cancel the row and write a new one ("superseded
   * by retry"), so the row at hand can be a later attempt.
   */
  private static async earlierAttempt(
    row: InvoiceRow
  ): Promise<InvoiceRow | null> {
    const document =
      row.kind === 'cancellation'
        ? row.cancelsInvoiceId &&
          eq(invoices.cancelsInvoiceId, row.cancelsInvoiceId)
        : row.fundsReceiptId && eq(invoices.fundsReceiptId, row.fundsReceiptId);
    if (!document || !row.createdAt) return null;
    const [earlier] = await db
      .select()
      .from(invoices)
      .where(
        and(
          document,
          eq(invoices.kind, row.kind),
          ne(invoices.id, row.id),
          ne(invoices.provider, 'none'),
          isNull(invoices.providerId),
          sql`${invoices.createOutcome} is distinct from 'not_created'`,
          lte(invoices.createdAt, row.createdAt)
        )
      )
      .orderBy(asc(invoices.createdAt))
      .limit(1);
    return earlier ?? null;
  }

  /**
   * A pending row whose create call got no answer: finds out whether the
   * voucher exists. Found: its id is put on the row, which is returned.
   * Null: it certainly does not exist (or staff confirmed so). Anything
   * less throws, with the reason kept on the row for staff.
   */
  private static async reconcile(
    row: InvoiceRow,
    actorId: string | null,
    opts: RetryOptions
  ): Promise<InvoiceRow | null> {
    if (row.providerId) return row;
    const earlier = await this.earlierAttempt(row);
    if (neverCreated(row) && !earlier) return null;
    const name = documentName(row.kind);
    const attempted = row.createAttemptedAt ?? row.createdAt;
    if (
      attempted &&
      !neverCreated(row) &&
      Date.now() - attempted.getTime() < SETTLE_MS
    )
      throw new InvoicingError(
        `Lexware was asked for this ${name} a moment ago and has not confirmed it. Try again in a few minutes; it is looked up first, so no second one is created.`,
        409
      );

    const claim = await this.claimOf(row.claimId);
    const provider = await getInvoiceProvider();
    let doubt: string;
    try {
      if (!provider.findVouchers)
        throw new Error('Lexware is not connected or cannot be searched');
      const input = buildInvoiceInput(
        claim,
        {
          fee: Number(row.grossAmount),
          atlaesShare: Number(row.grossAmount),
          valueDate: row.voucherDate,
        },
        invoicingConfig(),
        row.voucherDate
      );
      const recorded = (
        await db
          .select({ id: invoices.providerId })
          .from(invoices)
          .where(
            and(
              isNotNull(invoices.providerId),
              eq(invoices.grossAmount, row.grossAmount)
            )
          )
      ).map((r) => r.id as string);
      const found = await provider.findVouchers(row.kind as VoucherKind, {
        customer: {
          name: input.customer.name,
          contactId: await this.knownContact(
            provider,
            claim.userId,
            input.customer.name
          ),
        },
        grossAmount: Number(row.grossAmount),
        since: earlier?.createdAt ?? row.createdAt ?? attempted ?? new Date(0),
        reference: row.fundsReceiptId
          ? invoiceReference(row.fundsReceiptId)
          : null,
        exclude: recorded,
      });
      const open = found.filter((v) => !recorded.includes(v.providerId));
      if (!open.length) {
        await this.auditReconciled(row, actorId, 'absent');
        return null;
      }
      const certain = open.filter((v) => v.certain);
      if (certain.length === 1) {
        const adopted = await this.adopt(row, certain[0].providerId);
        if (adopted) {
          await this.auditReconciled(row, actorId, 'found', {
            providerId: adopted.providerId,
          });
          return adopted;
        }
      }
      doubt = `Lexware holds ${open.length === 1 ? 'a document' : `${open.length} documents`} that may be this ${name}: ${open
        .map((v) => v.voucherNumber ?? v.providerId)
        .join(', ')}.`;
    } catch (error) {
      doubt = `Lexware could not be checked (${error instanceof Error ? error.message : 'error'}).`;
    }
    if (opts.confirmedAbsent) {
      await this.auditReconciled(row, actorId, 'confirmed_absent', { doubt });
      return null;
    }
    const message = `${UNCERTAIN} this ${name} exists in Lexware, so no second one was created. ${doubt} Look it up in Lexware.`;
    await db
      .update(invoices)
      .set({ lastError: message })
      .where(and(eq(invoices.id, row.id), eq(invoices.status, 'pending')));
    await this.auditReconciled(row, actorId, 'uncertain', { doubt });
    throw new InvoicingError(message, 409);
  }

  private static async auditReconciled(
    row: InvoiceRow,
    actorId: string | null,
    result: 'found' | 'absent' | 'uncertain' | 'confirmed_absent',
    details: Record<string, unknown> = {}
  ): Promise<void> {
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'invoice_reconciled',
      resource: 'claim',
      resourceId: row.claimId,
      details: { invoiceId: row.id, kind: row.kind, result, ...details },
    });
  }

  /** Puts a found voucher on the row; null when another row has it. */
  private static async adopt(
    row: InvoiceRow,
    providerId: string
  ): Promise<InvoiceRow | null> {
    return db.transaction(async (tx: any) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-voucher:${providerId}`}, 0))`
      );
      const [taken] = await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.providerId, providerId))
        .limit(1);
      if (taken) return null;
      const [updated] = await tx
        .update(invoices)
        .set({ providerId, createOutcome: 'created' })
        .where(
          and(
            eq(invoices.id, row.id),
            eq(invoices.status, 'pending'),
            isNull(invoices.providerId)
          )
        )
        .returning();
      return updated ?? null;
    });
  }

  /**
   * Claims a pending row for one more create call. Only one of several
   * callers gets it: the others saw an attempt that is no longer the last.
   */
  private static async claimAttempt(
    row: InvoiceRow,
    provider: InvoiceProvider,
    input: CreateInvoiceInput
  ): Promise<InvoiceRow> {
    const [claimed] = await db
      .update(invoices)
      .set({
        provider: provider.name,
        voucherDate: input.voucherDate,
        grossAmount: input.grossAmount.toFixed(2),
        taxRatePercent: input.taxRatePercent.toFixed(2),
        createOutcome: 'unknown',
        createAttemptedAt: new Date(),
        lastError: null,
      })
      .where(
        and(
          eq(invoices.id, row.id),
          eq(invoices.status, 'pending'),
          isNull(invoices.providerId),
          row.createAttemptedAt
            ? eq(invoices.createAttemptedAt, row.createAttemptedAt)
            : isNull(invoices.createAttemptedAt)
        )
      )
      .returning();
    if (!claimed)
      throw new InvoicingError(
        'This document is being created right now; reload in a moment',
        409
      );
    return claimed;
  }

  private static async knownContact(
    provider: InvoiceProvider,
    userId: string,
    name: string
  ): Promise<string | null> {
    const [known] = await db
      .select({ id: invoiceContacts.providerContactId })
      .from(invoiceContacts)
      .where(
        and(
          eq(invoiceContacts.userId, userId),
          eq(invoiceContacts.provider, provider.name),
          eq(
            invoiceContacts.customerKey,
            name.trim().toLowerCase().slice(0, 255)
          )
        )
      )
      .limit(1);
    return known?.id ?? null;
  }

  /**
   * The client's contact in the provider: the stored one, else created
   * now and stored, so every later voucher of the client references the
   * same contact. When creating it fails the voucher still goes out with
   * its own address (no contact); the error is returned for the audit log.
   */
  private static async attachContact(
    provider: InvoiceProvider,
    userId: string,
    input: CreateInvoiceInput
  ): Promise<string | null> {
    if (!provider.createContact) return null;
    const customerKey = input.customer.name.trim().toLowerCase().slice(0, 255);
    const where = and(
      eq(invoiceContacts.userId, userId),
      eq(invoiceContacts.provider, provider.name),
      eq(invoiceContacts.customerKey, customerKey)
    );
    const [known] = await db
      .select({ id: invoiceContacts.providerContactId })
      .from(invoiceContacts)
      .where(where)
      .limit(1);
    if (known) {
      input.customer.contactId = known.id;
      return null;
    }
    let contactId: string;
    try {
      contactId = await provider.createContact(input.customer);
    } catch (error) {
      logger.error('[Invoicing] contact creation failed', toErrorMeta(error));
      return error instanceof Error ? error.message : 'Contact creation failed';
    }
    await db
      .insert(invoiceContacts)
      .values({
        userId,
        provider: provider.name,
        customerKey,
        providerContactId: contactId,
      })
      .onConflictDoNothing();
    // Another request may have stored one first: use the stored contact.
    const [stored] = await db
      .select({ id: invoiceContacts.providerContactId })
      .from(invoiceContacts)
      .where(where)
      .limit(1);
    input.customer.contactId = stored?.id ?? contactId;
    return null;
  }

  /**
   * The provider created the voucher: keep its id on the row at once, so a
   * later retry reads that voucher instead of creating a second one.
   */
  private static async recordProviderId(
    invoiceId: string,
    providerId: string
  ): Promise<void> {
    await db
      .update(invoices)
      .set({ providerId, createOutcome: 'created' })
      .where(eq(invoices.id, invoiceId));
  }

  private static async applyCreated(
    row: InvoiceRow,
    created: CreatedInvoice
  ): Promise<InvoiceRow> {
    let pdfS3Key: string | null = null;
    if (created.pdf && created.pdf.length) {
      pdfS3Key = `claims/${row.claimId}/invoices/${row.id}.pdf`;
      try {
        await uploadFile(pdfS3Key, created.pdf, 'application/pdf');
      } catch (error) {
        logger.error('[Invoicing] PDF upload failed', toErrorMeta(error));
        pdfS3Key = null;
      }
    }
    const [updated] = await db
      .update(invoices)
      .set({
        status: created.status,
        // Never clear an id recorded when the provider created the voucher.
        ...(created.providerId ? { providerId: created.providerId } : {}),
        invoiceNumber: created.invoiceNumber,
        pdfS3Key,
        lastError: created.error ?? null,
        issuedAt: created.status === 'issued' ? new Date() : null,
      })
      .where(eq(invoices.id, row.id))
      .returning();
    return updated;
  }

  /** Write the number onto the claim and the client's release row. */
  static async propagateNumber(
    invoice: InvoiceRow,
    payoutReleaseId: string | null,
    actorId: string | null = null
  ): Promise<void> {
    await db
      .update(claimPayoutColumns)
      .set({ invoiceNumber: invoice.invoiceNumber, updatedAt: new Date() })
      .where(eq(claimPayoutColumns.id, invoice.claimId));
    if (payoutReleaseId && invoice.invoiceNumber) {
      try {
        await setReleaseInvoiceNumber(
          payoutReleaseId,
          invoice.invoiceNumber,
          actorId
        );
      } catch (error) {
        // Release already signed: the ZE carries the earlier number; ops
        // must handle the correction with the client.
        logger.warn('[Invoicing] release invoice number not updated', {
          payoutReleaseId,
          invoiceNumber: invoice.invoiceNumber,
          ...toErrorMeta(error),
        });
      }
    }
  }

  /**
   * Admin "Create invoice in Lexware" on a release: issues the invoice for
   * the release's funds receipt, or re-runs one that stayed pending (no key
   * at the time, Lexware down). The number always comes from Lexware; ops
   * never type one. Refused while Lexware is not connected, so the click
   * cannot leave another pending row behind, and while the release still
   * waits for its decision.
   */
  static async issueForRelease(
    releaseId: string,
    actorId: string | null,
    opts: RetryOptions = {}
  ): Promise<InvoiceRow> {
    const [receipt] = await db
      .select({ id: fundsReceipts.id })
      .from(fundsReceipts)
      .where(eq(fundsReceipts.payoutReleaseId, releaseId))
      .orderBy(desc(fundsReceipts.createdAt))
      .limit(1);
    if (!receipt) {
      throw new InvoicingError('No funds receipt for this release', 404);
    }
    const latest = await this.liveInvoice(db, receipt.id);
    if (latest && latest.status !== 'pending') return latest;
    if ((await getInvoiceProvider()).name !== 'lexoffice') {
      throw new InvoicingError(
        'Lexware is not connected. Add the API key under Settings, then create the invoice.',
        409
      );
    }
    await this.refuseHandTyped(releaseId, opts);
    return latest
      ? this.retryPending(latest.id, actorId, opts)
      : this.issue(receipt.id, actorId);
  }

  /**
   * Re-run a pending invoice or cancellation document (provider was down /
   * key added later). One that already exists in Lexware (its id is on the
   * row; only reading its number failed) is read again. One whose creation
   * got no answer is looked up first, and created again only when it
   * certainly does not exist.
   */
  static async retryPending(
    invoiceId: string,
    actorId: string | null,
    opts: RetryOptions = {}
  ): Promise<InvoiceRow> {
    const [row] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (!row) throw new Error('Invoice not found');
    if (
      row.status !== 'pending' ||
      (row.kind === 'invoice' ? !row.fundsReceiptId : !row.cancelsInvoiceId)
    ) {
      throw new Error('Invalid state: only pending invoices can be retried');
    }
    // One with an id is only read: its document exists.
    if (row.fundsReceiptId && !row.providerId)
      await this.refuseHandTyped(
        (await this.receiptById(row.fundsReceiptId)).payoutReleaseId,
        opts
      );
    const existing = await this.reconcile(row, actorId, opts);
    if (existing) return this.readBack(existing, actorId);
    if (row.kind === 'cancellation')
      return this.createCancellationDocument(row, actorId);

    const receipt = await this.receiptById(row.fundsReceiptId as string);
    const { claim, input } = await this.receiptInput(receipt);
    const problem = await this.releaseProblem(
      db,
      claim,
      receipt.payoutReleaseId
    );
    if (problem) throw new InvoicingError(problem, 409);
    const claimed = await this.claimAttempt(
      row,
      await getInvoiceProvider(),
      input
    );
    return this.createInvoice(claimed, claim, receipt, input, actorId);
  }

  /** Reads number and PDF of a document that already exists in Lexware. */
  private static async readBack(
    row: InvoiceRow,
    actorId: string | null,
    /** false: about to be cancelled, so nothing may start from its number. */
    propagate = true
  ): Promise<InvoiceRow> {
    const provider = await getInvoiceProvider();
    const cancellation = row.kind === 'cancellation';
    if (cancellation && !provider.readCancellation)
      throw new InvoicingError('Lexware is not connected', 409);
    const updated = await this.applyCreated(
      row,
      await (cancellation
        ? provider.readCancellation!(row.providerId as string)
        : provider.readInvoice(row.providerId as string))
    );
    if (
      propagate &&
      !cancellation &&
      updated.invoiceNumber &&
      updated.fundsReceiptId
    ) {
      const receipt = await this.receiptById(updated.fundsReceiptId);
      await this.propagateNumber(updated, receipt.payoutReleaseId, actorId);
    }
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'invoice_read_back',
      resource: 'claim',
      resourceId: row.claimId,
      details: {
        invoiceId: row.id,
        kind: row.kind,
        providerId: row.providerId,
        status: updated.status,
        invoiceNumber: updated.invoiceNumber,
        error: updated.lastError,
      },
    });
    return updated;
  }

  /** What a cancellation document says: it mirrors the invoice lines. */
  private static async cancellationInput(
    invoice: InvoiceRow,
    claim: ClaimRow
  ): Promise<CreateInvoiceInput> {
    const receipt = invoice.fundsReceiptId
      ? await this.receiptById(invoice.fundsReceiptId)
      : null;
    const voucherDate = todayIso();
    return {
      ...buildInvoiceInput(
        claim,
        {
          fee: Number(invoice.grossAmount),
          atlaesShare: Number(invoice.grossAmount),
          valueDate: voucherDate,
          deregistrationSurcharge: Number(
            receipt?.deregistrationSurcharge ?? 0
          ),
        },
        invoicingConfig(),
        voucherDate
      ),
      grossAmount: Number(invoice.grossAmount),
      taxRatePercent: Number(invoice.taxRatePercent),
      reference: receipt ? invoiceReference(receipt.id) : null,
    };
  }

  /** Creates the document of a pending cancellation row (again). */
  private static async createCancellationDocument(
    row: InvoiceRow,
    actorId: string | null
  ): Promise<InvoiceRow> {
    const [original] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, row.cancelsInvoiceId as string))
      .limit(1);
    if (!original?.providerId)
      throw new Error('Invalid state: the cancelled invoice has no document');
    const provider = await getInvoiceProvider();
    const claim = await this.claimOf(row.claimId);
    const input = await this.cancellationInput(original, claim);
    const claimed = await this.claimAttempt(row, provider, input);
    await this.attachContact(provider, claim.userId, input);
    const updated = await this.applyCreated(
      claimed,
      await this.attempt(claimed, (onCreated) =>
        provider.createCancellation(
          {
            providerId: original.providerId as string,
            invoiceNumber: original.invoiceNumber,
          },
          input,
          { onCreated }
        )
      )
    );
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'invoice_cancellation_created',
      resource: 'claim',
      resourceId: row.claimId,
      details: {
        invoiceId: original.id,
        cancellationId: updated.id,
        status: updated.status,
        outcome: updated.createOutcome,
        cancellationNumber: updated.invoiceNumber,
        error: updated.lastError,
      },
    });
    return updated;
  }

  /** ATLAES payout line marked paid → invoice paid. */
  static async markPaid(
    invoiceId: string,
    paidOn: string,
    actorId: string | null
  ): Promise<InvoiceRow> {
    const [row] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (!row) throw new Error('Invoice not found');
    if (row.status === 'paid') return row;
    let syncedAt: Date | null = null;
    let note: string | undefined;
    if (row.providerId) {
      const res = await (await getInvoiceProvider())
        .markPaid(row.providerId, paidOn)
        .catch((e: unknown) => ({
          synced: false,
          note: e instanceof Error ? e.message : 'markPaid failed',
        }));
      if (res.synced) syncedAt = new Date();
      note = res.note;
    }
    const [updated] = await db
      .update(invoices)
      .set({
        status: 'paid',
        paidOn,
        paidAt: new Date(),
        providerPaidSyncedAt: syncedAt,
      })
      .where(eq(invoices.id, row.id))
      .returning();
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'invoice_paid',
      resource: 'claim',
      resourceId: row.claimId,
      details: {
        invoiceId: row.id,
        invoiceNumber: row.invoiceNumber,
        paidOn,
        providerSynced: !!syncedAt,
        note,
      },
    });
    return updated;
  }

  /**
   * Correction (brief §6): cancellation document for the issued invoice,
   * optionally followed by a new invoice for the same receipt. The issued
   * invoice itself is never edited. A pending invoice whose creation got
   * no answer is looked up first: if it exists it needs a cancellation.
   */
  static async cancel(
    invoiceId: string,
    opts: {
      reissue: boolean;
      actorId: string | null;
      reason: string;
    } & RetryOptions
  ): Promise<{ cancellation: InvoiceRow; reissued: InvoiceRow | null }> {
    const [stored] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (!stored) throw new Error('Invoice not found');
    if (stored.kind !== 'invoice' || stored.status === 'cancelled') {
      throw new Error('Invalid state: invoice is not cancellable');
    }
    if (stored.status === 'paid') {
      throw new Error('Invalid state: a paid invoice cannot be cancelled here');
    }
    let row = stored;
    if (stored.status === 'pending') {
      const existing = await this.reconcile(stored, opts.actorId, opts);
      // Its number is what the correction refers to.
      if (existing) row = await this.readBack(existing, opts.actorId, false);
    }

    // The invoice is taken out of use and its cancellation row written in
    // one step, so two cancellations never make two documents.
    const provider = await getInvoiceProvider();
    const cancelRow = await db.transaction(async (tx: any) => {
      const [taken] = await tx
        .update(invoices)
        .set({
          status: 'cancelled',
          cancelledAt: new Date(),
          // Looked up above: there is no such voucher.
          ...(row.providerId ? {} : { createOutcome: 'not_created' }),
        })
        .where(
          and(
            eq(invoices.id, row.id),
            inArray(invoices.status, ['pending', 'issued']),
            row.providerId
              ? eq(invoices.providerId, row.providerId)
              : and(
                  isNull(invoices.providerId),
                  row.createAttemptedAt
                    ? eq(invoices.createAttemptedAt, row.createAttemptedAt)
                    : isNull(invoices.createAttemptedAt)
                )
          )
        )
        .returning();
      if (!taken)
        throw new InvoicingError('The invoice changed meanwhile; reload', 409);
      const [created] = await tx
        .insert(invoices)
        .values({
          claimId: row.claimId,
          fundsReceiptId: row.fundsReceiptId,
          kind: 'cancellation',
          cancelsInvoiceId: row.id,
          provider: provider.name,
          // Never issued at the provider: nothing to cancel there.
          ...(row.providerId
            ? { status: 'pending', createOutcome: 'not_created' }
            : { status: 'issued', issuedAt: new Date() }),
          grossAmount: row.grossAmount,
          taxRatePercent: row.taxRatePercent,
          voucherDate: todayIso(),
        })
        .returning();
      return created as InvoiceRow;
    });
    const cancellation = row.providerId
      ? await this.createCancellationDocument(cancelRow, opts.actorId)
      : cancelRow;
    if (cancellation.status === 'pending' && cancellation.provider !== 'none')
      await this.alertPending(await this.claimOf(row.claimId), cancellation.id);
    await db.insert(auditLogs).values({
      userId: opts.actorId,
      action: 'invoice_cancelled',
      resource: 'claim',
      resourceId: row.claimId,
      details: {
        invoiceId: row.id,
        invoiceNumber: row.invoiceNumber,
        cancellationId: cancellation.id,
        cancellationNumber: cancellation.invoiceNumber,
        reason: opts.reason,
      },
    });

    // An open release must not have the client sign for this invoice. A
    // signed one keeps the number its instruction names.
    if (row.invoiceNumber)
      await db
        .update(payoutReleases)
        .set({ invoiceNumber: null, updatedAt: new Date() })
        .where(
          and(
            eq(payoutReleases.claimId, row.claimId),
            eq(payoutReleases.invoiceNumber, row.invoiceNumber),
            eq(payoutReleases.status, 'open')
          )
        );

    let reissued: InvoiceRow | null = null;
    const receipt = row.fundsReceiptId
      ? await this.receiptById(row.fundsReceiptId)
      : null;
    // Not matched to the decision yet: the new invoice follows the match.
    if (
      opts.reissue &&
      row.fundsReceiptId &&
      !(await this.releaseProblem(
        db,
        await this.claimOf(row.claimId),
        receipt?.payoutReleaseId ?? null
      ))
    ) {
      reissued = await this.issue(row.fundsReceiptId, opts.actorId);
    } else {
      await db
        .update(claimPayoutColumns)
        .set({ invoiceNumber: null, updatedAt: new Date() })
        .where(eq(claimPayoutColumns.id, row.claimId));
    }
    return { cancellation, reissued };
  }

  static async listForClaim(claimId: string): Promise<InvoiceRow[]> {
    return db
      .select()
      .from(invoices)
      .where(eq(invoices.claimId, claimId))
      .orderBy(desc(invoices.createdAt));
  }
}
