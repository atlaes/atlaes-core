/**
 * Invoice provider abstraction (platform brief Part 2 §6). Invoicing
 * stays in Lexoffice (Lexware); the platform creates invoices there via
 * the API and stores the number Lexoffice assigns. Corrections only by a
 * cancellation document + a new invoice, never by editing.
 */

export interface InvoiceCustomer {
  name: string;
  /** The person's names, for the Lexware contact (lastName is required there). */
  firstName?: string | null;
  lastName?: string | null;
  /**
   * The client's contact in the provider, when one is on record: the
   * invoice references it and still carries this invoice's address.
   */
  contactId?: string | null;
  street?: string | null;
  zip?: string | null;
  city?: string | null;
  /** ISO 3166-1 alpha-2. */
  countryCode: string;
}

export interface CreateInvoiceLine {
  name: string;
  description?: string | null;
  /** Gross amount incl. VAT, EUR. */
  grossAmount: number;
}

export interface CreateInvoiceInput {
  customer: InvoiceCustomer;
  /** Voucher date, YYYY-MM-DD. */
  voucherDate: string;
  lineItemName: string;
  lineItemDescription?: string | null;
  /** Gross amount incl. VAT, EUR (invoice total). */
  grossAmount: number;
  taxRatePercent: number;
  /**
   * Separate lines when the invoice has more than one (deregistration
   * surcharge); they sum to `grossAmount`. Absent = one line of
   * `lineItemName` over `grossAmount`.
   */
  lines?: CreateInvoiceLine[];
  /**
   * Our own mark for this receipt (invoiceReference), printed as a neutral
   * reference line: a voucher that carries it is certainly ours.
   */
  reference?: string | null;
}

export interface CreatedInvoice {
  /** 'issued' when the provider assigned a number; 'pending' otherwise. */
  status: 'issued' | 'pending';
  providerId: string | null;
  invoiceNumber: string | null;
  pdf?: Buffer | null;
  error?: string | null;
}

/**
 * Called as soon as the provider has created the voucher, before anything
 * else can fail, so its id is on record and a retry never creates a second
 * one.
 */
export interface CreateHooks {
  onCreated?: (providerId: string) => Promise<void>;
}

export type VoucherKind = 'invoice' | 'cancellation';

/** What a voucher whose creation got no reply must look like. */
export interface VoucherQuery {
  customer: Pick<InvoiceCustomer, 'name' | 'contactId'>;
  /** Gross total, EUR. */
  grossAmount: number;
  /** The first attempt to create it; anything older is another voucher. */
  since: Date;
  /** The mark the voucher carries when it was created with one. */
  reference?: string | null;
  /** Vouchers that already belong to another document of ours. */
  exclude?: string[];
}

/** A voucher in the provider that may be the one looked for. */
export interface FoundVoucher {
  providerId: string;
  voucherNumber: string | null;
  /**
   * Our reference, or (for vouchers without one) the same contact, with
   * the same amount and time, and a voucher in force. false: it only shares
   * some of that (or was voided), so staff have to look at it.
   */
  certain: boolean;
}

/**
 * Thrown by a create call when the provider certainly made no voucher (it
 * refused the request). Every other failure leaves the outcome unknown.
 */
export function certainlyNotCreated(error: unknown): boolean {
  return (error as { notCreated?: unknown } | null)?.notCreated === true;
}

export interface MarkPaidResult {
  /** True when the provider recorded the payment. */
  synced: boolean;
  note?: string;
}

export interface InvoiceProvider {
  readonly name: 'lexoffice' | 'none';
  /**
   * Creates the invoice. When it was created but reading it back failed,
   * resolves 'pending' with the providerId set (never throws then).
   */
  createInvoice(
    input: CreateInvoiceInput,
    hooks?: CreateHooks
  ): Promise<CreatedInvoice>;
  /** Number and PDF of an invoice created earlier; nothing is created. */
  readInvoice(providerId: string): Promise<CreatedInvoice>;
  /** Cancellation document (credit note) referencing an issued invoice. */
  createCancellation(
    original: { providerId: string; invoiceNumber: string | null },
    input: CreateInvoiceInput,
    hooks?: CreateHooks
  ): Promise<CreatedInvoice>;
  /** Number and PDF of a cancellation document created earlier. */
  readCancellation?(providerId: string): Promise<CreatedInvoice>;
  /**
   * Vouchers that may be the one a create call got no reply for. An empty
   * list is a statement that none exists: anything less than a complete
   * look throws. Absent when the provider cannot be searched.
   */
  findVouchers?(
    kind: VoucherKind,
    query: VoucherQuery
  ): Promise<FoundVoucher[]>;
  /**
   * Creates the client as a contact and returns its id, kept per client
   * and reused for later invoices. Absent when the provider has none.
   */
  createContact?(customer: InvoiceCustomer): Promise<string>;
  /**
   * Payments are not read from the provider: the platform knows "paid"
   * from escrow, and Lexware is not connected to the bank.
   */
  markPaid(providerId: string, paidOn: string): Promise<MarkPaidResult>;
}
