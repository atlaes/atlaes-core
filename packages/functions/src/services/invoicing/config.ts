/**
 * Invoicing configuration (platform brief Part 2 §6). Environment values;
 * defaults are placeholders to confirm with the client:
 *
 *  - INVOICE_TAX_RATE_PERCENT: VAT rule (default 19; amounts are gross,
 *    "incl. VAT" per §1).
 *  - INVOICE_AMOUNT_BASIS: 'atlaes_share' (default — the amount ATLAES
 *    receives on payout line 1, paid against the invoice number; the
 *    law-firm fee is invoiced by the firm itself) or 'fee' (full fee).
 *  - INVOICE_LINE_ITEM_NAME: line text on the Lexoffice invoice.
 *  - INVOICE_DEREGISTRATION_LINE_ITEM_NAME: text of the separate line for
 *    the deregistration surcharge (drv-pack/fee.ts), same VAT rate.
 *  - LEXOFFICE_API_KEY / LEXOFFICE_API_BASE_URL. In production the key
 *    comes from the AWS Secrets Manager secret LEXOFFICE_API_KEY
 *    (resources/services/index.ts).
 */

/**
 * The key itself, also when the whole Secrets Manager value arrives
 * instead of its field: {"LEXOFFICE_API_KEY": "<key>"}.
 */
function lexofficeKey(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value) as Record<string, unknown>;
      const inner = parsed.LEXOFFICE_API_KEY;
      return typeof inner === 'string' && inner.trim() ? inner.trim() : null;
    } catch {
      return null;
    }
  }
  return value;
}

export type InvoiceAmountBasis = 'atlaes_share' | 'fee';

export interface InvoicingConfig {
  taxRatePercent: number;
  amountBasis: InvoiceAmountBasis;
  lineItemName: string;
  deregistrationLineItemName: string;
  lexofficeApiKey: string | null;
  lexofficeBaseUrl: string;
}

export function invoicingConfig(
  envVars: Record<string, string | undefined> = process.env
): InvoicingConfig {
  const rate = Number(envVars.INVOICE_TAX_RATE_PERCENT);
  return {
    taxRatePercent:
      envVars.INVOICE_TAX_RATE_PERCENT && Number.isFinite(rate) && rate >= 0
        ? rate
        : 19,
    amountBasis:
      envVars.INVOICE_AMOUNT_BASIS === 'fee' ? 'fee' : 'atlaes_share',
    // The owner's existing Lexoffice template for DRV refunds (20 Oct 2026).
    lineItemName:
      envVars.INVOICE_LINE_ITEM_NAME?.trim() ||
      'Servicedienstleistungen zur Beitragserstattung',
    deregistrationLineItemName:
      envVars.INVOICE_DEREGISTRATION_LINE_ITEM_NAME?.trim() ||
      'Zusatzleistung: Abmeldung in Deutschland',
    lexofficeApiKey: lexofficeKey(envVars.LEXOFFICE_API_KEY),
    lexofficeBaseUrl:
      envVars.LEXOFFICE_API_BASE_URL?.trim() || 'https://api.lexware.io/v1',
  };
}
