/**
 * Invoicing (platform brief Part 2 §1 and §6). On E1 the platform creates
 * the ATLAES invoice in Lexoffice; Lexoffice assigns the sequential
 * number, which is stored on the invoice row, on the claim
 * (`claims.invoice_number`) and on the client's release row
 * (`payout_releases.invoice_number`, read by the ZE). Invoice PDF stored
 * on the case. "Paid" when the ATLAES payout line is marked paid.
 * Corrections only by cancellation + new invoice, never by editing.
 */

import { and, desc, eq } from 'drizzle-orm';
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
import { invoicingConfig } from './config';
import { buildInvoiceInput } from './build';
import { LexofficeInvoiceProvider } from './lexoffice';
import { NoopInvoiceProvider } from './noop';
import { resolveLexofficeKey } from '../integration-settings';
import type {
  CreatedInvoice,
  CreateInvoiceInput,
  InvoiceProvider,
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

export class InvoicingService {
  /** Create (or return the existing) invoice for a funds receipt. */
  static async createForReceipt(
    receiptId: string,
    actorId: string | null = null
  ): Promise<InvoiceRow> {
    const [existing] = await db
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
    if (existing && existing.status !== 'cancelled') return existing;
    return this.issue(receiptId, actorId);
  }

  private static async issue(
    receiptId: string,
    actorId: string | null
  ): Promise<InvoiceRow> {
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.id, receiptId))
      .limit(1);
    if (!receipt) throw new Error('Funds receipt not found');
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, receipt.claimId))
      .limit(1);
    if (!claim) throw new Error('Claim not found');

    const cfg = invoicingConfig();
    const provider = await getInvoiceProvider();
    const voucherDate = todayIso();
    const input = buildInvoiceInput(
      claim,
      {
        fee: Number(receipt.fee),
        atlaesShare: Number(receipt.atlaesShare),
        valueDate: receipt.valueDate,
        deregistrationSurcharge: Number(receipt.deregistrationSurcharge ?? 0),
      },
      cfg,
      voucherDate
    );
    // Additional refund after the fee cap was used up: nothing to invoice.
    if (!(input.grossAmount > 0))
      throw new InvoicingError('This payout has no fee to invoice', 409);
    const contactError = await this.attachContact(
      provider,
      claim.userId,
      input
    );

    const [row] = await db
      .insert(invoices)
      .values({
        claimId: claim.id,
        fundsReceiptId: receipt.id,
        kind: 'invoice',
        provider: provider.name,
        status: 'pending',
        grossAmount: input.grossAmount.toFixed(2),
        taxRatePercent: input.taxRatePercent.toFixed(2),
        voucherDate,
      })
      .returning();

    let created: CreatedInvoice;
    try {
      created = await provider.createInvoice(input, {
        onCreated: (providerId) => this.recordProviderId(row.id, providerId),
      });
    } catch (error) {
      logger.error('[Invoicing] invoice creation failed', toErrorMeta(error));
      created = {
        status: 'pending',
        providerId: null,
        invoiceNumber: null,
        error:
          error instanceof Error ? error.message : 'Invoice creation failed',
      };
    }
    const updated = await this.applyCreated(row, created);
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
        invoiceNumber: updated.invoiceNumber,
        grossAmount: updated.grossAmount,
        error: updated.lastError,
        contactId: input.customer.contactId ?? null,
        ...(contactError ? { contactError } : {}),
      },
    });
    return updated;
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
      .set({ providerId })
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
   * cannot leave another pending row behind.
   */
  static async issueForRelease(
    releaseId: string,
    actorId: string | null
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
    const [latest] = await db
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.fundsReceiptId, receipt.id),
          eq(invoices.kind, 'invoice')
        )
      )
      .orderBy(desc(invoices.createdAt))
      .limit(1);
    if (latest && (latest.status === 'issued' || latest.status === 'paid')) {
      return latest;
    }
    if ((await getInvoiceProvider()).name !== 'lexoffice') {
      throw new InvoicingError(
        'Lexware is not connected. Add the API key under Settings, then create the invoice.',
        409
      );
    }
    return latest?.status === 'pending'
      ? this.retryPending(latest.id, actorId)
      : this.issue(receipt.id, actorId);
  }

  /**
   * Re-run a pending invoice (provider was down / key added later). One
   * that already exists in Lexware (its id is on the row; only reading its
   * number failed) is read again, never created a second time.
   */
  static async retryPending(
    invoiceId: string,
    actorId: string | null
  ): Promise<InvoiceRow> {
    const [row] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (!row) throw new Error('Invoice not found');
    if (
      row.status !== 'pending' ||
      row.kind !== 'invoice' ||
      !row.fundsReceiptId
    ) {
      throw new Error('Invalid state: only pending invoices can be retried');
    }
    if (row.providerId) return this.readBack(row, actorId);
    await db
      .update(invoices)
      .set({
        status: 'cancelled',
        cancelledAt: new Date(),
        lastError: 'superseded by retry',
      })
      .where(eq(invoices.id, row.id));
    return this.issue(row.fundsReceiptId, actorId);
  }

  /** Reads number and PDF of an invoice that already exists in Lexware. */
  private static async readBack(
    row: InvoiceRow,
    actorId: string | null
  ): Promise<InvoiceRow> {
    const provider = await getInvoiceProvider();
    const updated = await this.applyCreated(
      row,
      await provider.readInvoice(row.providerId as string)
    );
    if (updated.invoiceNumber && updated.fundsReceiptId) {
      const [receipt] = await db
        .select({ payoutReleaseId: fundsReceipts.payoutReleaseId })
        .from(fundsReceipts)
        .where(eq(fundsReceipts.id, updated.fundsReceiptId))
        .limit(1);
      await this.propagateNumber(
        updated,
        receipt?.payoutReleaseId ?? null,
        actorId
      );
    }
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'invoice_read_back',
      resource: 'claim',
      resourceId: row.claimId,
      details: {
        invoiceId: row.id,
        providerId: row.providerId,
        status: updated.status,
        invoiceNumber: updated.invoiceNumber,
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
   * invoice itself is never edited.
   */
  static async cancel(
    invoiceId: string,
    opts: { reissue: boolean; actorId: string | null; reason: string }
  ): Promise<{ cancellation: InvoiceRow; reissued: InvoiceRow | null }> {
    const [row] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .limit(1);
    if (!row) throw new Error('Invoice not found');
    if (row.kind !== 'invoice' || row.status === 'cancelled') {
      throw new Error('Invalid state: invoice is not cancellable');
    }
    if (row.status === 'paid') {
      throw new Error('Invalid state: a paid invoice cannot be cancelled here');
    }
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, row.claimId))
      .limit(1);
    if (!claim) throw new Error('Claim not found');

    // The credit note mirrors the invoice lines (surcharge line included).
    const [receipt] = row.fundsReceiptId
      ? await db
          .select({ surcharge: fundsReceipts.deregistrationSurcharge })
          .from(fundsReceipts)
          .where(eq(fundsReceipts.id, row.fundsReceiptId))
          .limit(1)
      : [];

    const cfg = invoicingConfig();
    const provider = await getInvoiceProvider();
    const voucherDate = todayIso();
    const input = {
      ...buildInvoiceInput(
        claim,
        {
          fee: Number(row.grossAmount),
          atlaesShare: Number(row.grossAmount),
          valueDate: voucherDate,
          deregistrationSurcharge: Number(receipt?.surcharge ?? 0),
        },
        cfg,
        voucherDate
      ),
      grossAmount: Number(row.grossAmount),
      taxRatePercent: Number(row.taxRatePercent),
    };
    if (row.providerId) {
      await this.attachContact(provider, claim.userId, input);
    }

    const [cancelRow] = await db
      .insert(invoices)
      .values({
        claimId: row.claimId,
        fundsReceiptId: row.fundsReceiptId,
        kind: 'cancellation',
        cancelsInvoiceId: row.id,
        provider: provider.name,
        status: 'pending',
        grossAmount: row.grossAmount,
        taxRatePercent: row.taxRatePercent,
        voucherDate,
      })
      .returning();

    let created: CreatedInvoice;
    if (row.providerId) {
      try {
        created = await provider.createCancellation(
          { providerId: row.providerId, invoiceNumber: row.invoiceNumber },
          input,
          {
            onCreated: (providerId) =>
              this.recordProviderId(cancelRow.id, providerId),
          }
        );
      } catch (error) {
        logger.error('[Invoicing] cancellation failed', toErrorMeta(error));
        created = {
          status: 'pending',
          providerId: null,
          invoiceNumber: null,
          error: error instanceof Error ? error.message : 'Cancellation failed',
        };
      }
    } else {
      // Never issued at the provider: nothing to cancel there.
      created = { status: 'issued', providerId: null, invoiceNumber: null };
    }
    const cancellation = await this.applyCreated(cancelRow, created);
    await db
      .update(invoices)
      .set({ status: 'cancelled', cancelledAt: new Date() })
      .where(eq(invoices.id, row.id));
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
    if (opts.reissue && row.fundsReceiptId) {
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
