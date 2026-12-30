import { logger } from '../../utils/logger';
import type {
  CreateInvoiceInput,
  CreatedInvoice,
  InvoiceProvider,
  MarkPaidResult,
} from './types';

/** Staff read this on the case, so no technical names. */
export const LEXWARE_NOT_CONNECTED =
  'Lexware is not connected, so no invoice can be created. A manager can enter the API key under Settings > Lexware Office.';

/** Rows written before that wording carry the name of the variable. */
export const invoiceErrorText = (error: string | null): string | null =>
  error?.includes('LEXOFFICE_API_KEY') ? LEXWARE_NOT_CONNECTED : error;

/**
 * Used when LEXOFFICE_API_KEY is not set: nothing is sent anywhere, the
 * invoice is recorded as "pending invoice" and the call is logged so ops
 * can issue it by hand (or re-run once the key is configured).
 */
export class NoopInvoiceProvider implements InvoiceProvider {
  readonly name = 'none' as const;

  async createInvoice(input: CreateInvoiceInput): Promise<CreatedInvoice> {
    logger.warn('[Invoicing] LEXOFFICE_API_KEY not set — invoice pending', {
      customer: input.customer.name,
      grossAmount: input.grossAmount,
      voucherDate: input.voucherDate,
    });
    return {
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
      error: LEXWARE_NOT_CONNECTED,
    };
  }

  async readInvoice(providerId: string): Promise<CreatedInvoice> {
    return {
      status: 'pending',
      providerId,
      invoiceNumber: null,
      error: LEXWARE_NOT_CONNECTED,
    };
  }

  async createCancellation(
    original: { providerId: string; invoiceNumber: string | null },
    input: CreateInvoiceInput
  ): Promise<CreatedInvoice> {
    logger.warn(
      '[Invoicing] LEXOFFICE_API_KEY not set — cancellation pending',
      {
        invoiceNumber: original.invoiceNumber,
        grossAmount: input.grossAmount,
      }
    );
    return {
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
      error: LEXWARE_NOT_CONNECTED,
    };
  }

  async markPaid(providerId: string, paidOn: string): Promise<MarkPaidResult> {
    logger.info('[Invoicing] invoice paid (no provider configured)', {
      providerId,
      paidOn,
    });
    return { synced: false, note: 'Lexware is not connected' };
  }
}
