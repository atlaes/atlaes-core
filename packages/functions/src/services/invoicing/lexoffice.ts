/**
 * Lexoffice (Lexware Office) public API client — fetch only, no SDK.
 * Docs: https://developers.lexware.io/docs/ (the old api.lexoffice.io
 * gateway was retired after December 2025)
 *
 *  - Invoice: POST /v1/invoices?finalize=true → { id }; GET /v1/invoices/{id}
 *    → voucherNumber (the sequential number Lexoffice assigns);
 *    GET /v1/invoices/{id}/file (Accept: any type, as documented) → PDF.
 *    The id is handed to the caller right after the POST: when the read
 *    fails (a key that may create but not read, Lexware down) the invoice
 *    stays 'pending' with its id, and a retry only reads it again.
 *  - Cancellation: POST /v1/credit-notes?finalize=true&precedingSalesVoucherId={id}
 *    (a credit note linked to the invoice; Lexoffice's cancellation path).
 *  - Contact: POST /v1/contacts creates the client as a customer once; the
 *    id is stored per client and reused (the key may not search contacts).
 *    A voucher references it with address.contactId and still sends this
 *    invoice's name and address, which Lexware keeps for that voucher only.
 *  - Payment status: never read from Lexware (GET /v1/payments is blocked
 *    for the key on purpose). The platform knows "paid" from escrow, and
 *    ATLAES's Lexware is not connected to the bank, so it would always
 *    show the invoice as open.
 *
 * Rate limit: 2 requests/second — one retry after 1 s on HTTP 429.
 */

import type {
  CreateHooks,
  CreateInvoiceInput,
  CreatedInvoice,
  InvoiceCustomer,
  InvoiceProvider,
  MarkPaidResult,
} from './types';

export interface LexofficeOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Unit name on the line item ("Stück" in Lexoffice's defaults). */
  unitName?: string;
}

/** Lexoffice wants RFC 3339 with milliseconds and an offset. */
export function lexofficeDate(isoDate: string): string {
  return `${isoDate}T00:00:00.000+01:00`;
}

export function buildLexofficeVoucher(
  input: CreateInvoiceInput,
  unitName = 'Stück'
) {
  const { customer } = input;
  const lines = input.lines?.length
    ? input.lines
    : [
        {
          name: input.lineItemName,
          description: input.lineItemDescription,
          grossAmount: input.grossAmount,
        },
      ];
  return {
    archived: false,
    voucherDate: lexofficeDate(input.voucherDate),
    address: {
      ...(customer.contactId ? { contactId: customer.contactId } : {}),
      name: customer.name,
      ...(customer.street ? { street: customer.street } : {}),
      ...(customer.zip ? { zip: customer.zip } : {}),
      ...(customer.city ? { city: customer.city } : {}),
      countryCode: customer.countryCode,
    },
    lineItems: lines.map((line) => ({
      type: 'custom',
      name: line.name,
      ...(line.description ? { description: line.description } : {}),
      quantity: 1,
      unitName,
      unitPrice: {
        currency: 'EUR',
        grossAmount: Math.round(line.grossAmount * 100) / 100,
        taxRatePercentage: input.taxRatePercent,
      },
    })),
    totalPrice: { currency: 'EUR' },
    taxConditions: { taxType: 'gross' },
    shippingConditions: {
      shippingDate: lexofficeDate(input.voucherDate),
      shippingType: 'service',
    },
  };
}

/** POST /v1/contacts body: the client as a person with the customer role. */
export function buildLexofficeContact(customer: InvoiceCustomer) {
  const lastName = customer.lastName?.trim() || customer.name;
  const firstName = customer.lastName?.trim()
    ? customer.firstName?.trim() || null
    : null;
  return {
    version: 0,
    roles: { customer: {} },
    person: { ...(firstName ? { firstName } : {}), lastName },
    addresses: {
      billing: [
        {
          ...(customer.street ? { street: customer.street } : {}),
          ...(customer.zip ? { zip: customer.zip } : {}),
          ...(customer.city ? { city: customer.city } : {}),
          countryCode: customer.countryCode,
        },
      ],
    },
  };
}

export class LexofficeError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export interface LexofficeProfile {
  organizationId: string | null;
  companyName: string | null;
  subscriptionStatus: string | null;
  taxType: string | null;
  smallBusiness: boolean | null;
}

export class LexofficeInvoiceProvider implements InvoiceProvider {
  readonly name = 'lexoffice' as const;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: LexofficeOptions) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.lexware.io/v1').replace(
      /\/$/,
      ''
    );
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request(
    path: string,
    init: { method?: string; body?: unknown; accept?: string } = {}
  ): Promise<Response> {
    const doFetch = () =>
      this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          Accept: init.accept ?? 'application/json',
          ...(init.body !== undefined
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
    let res = await doFetch();
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 1000));
      res = await doFetch();
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new LexofficeError(
        `Lexoffice ${init.method ?? 'GET'} ${path} failed: ${res.status} ${text.slice(0, 300)}`,
        res.status
      );
    }
    return res;
  }

  private async json<T>(
    path: string,
    init?: { method?: string; body?: unknown }
  ) {
    const res = await this.request(path, init);
    return (await res.json()) as T;
  }

  /**
   * GET /v1/profile — the cheapest call that proves the key works; the
   * admin uses it as the connection check before storing a key.
   */
  async profile(): Promise<LexofficeProfile> {
    const p = await this.json<{
      organizationId?: string;
      companyName?: string;
      subscriptionStatus?: string;
      taxType?: string;
      smallBusiness?: boolean;
    }>('/profile');
    return {
      organizationId: p.organizationId ?? null,
      companyName: p.companyName ?? null,
      subscriptionStatus: p.subscriptionStatus ?? null,
      taxType: p.taxType ?? null,
      smallBusiness: p.smallBusiness ?? null,
    };
  }

  private async pdf(path: string): Promise<Buffer | null> {
    try {
      const res = await this.request(path, { accept: '*/*' });
      return Buffer.from(await res.arrayBuffer());
    } catch {
      return null;
    }
  }

  /**
   * Reads number and PDF of a voucher that exists in Lexoffice. A failed
   * read resolves 'pending' with the id kept, so the caller can read again
   * later instead of creating another voucher.
   */
  private async readBack(
    resource: 'invoices' | 'credit-notes',
    id: string
  ): Promise<CreatedInvoice> {
    try {
      const voucher = await this.json<{ voucherNumber?: string }>(
        `/${resource}/${id}`
      );
      return {
        status: voucher.voucherNumber ? 'issued' : 'pending',
        providerId: id,
        invoiceNumber: voucher.voucherNumber ?? null,
        pdf: await this.pdf(`/${resource}/${id}/file`),
        ...(voucher.voucherNumber
          ? {}
          : { error: 'Lexoffice has not assigned a number yet' }),
      };
    } catch (error) {
      return {
        status: 'pending',
        providerId: id,
        invoiceNumber: null,
        error: `Created in Lexware (id ${id}), but reading its number failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  /** Records the new id; a failure there must not lose the voucher. */
  private async created(id: string, hooks?: CreateHooks): Promise<void> {
    try {
      await hooks?.onCreated?.(id);
    } catch {
      // The id is still returned to the caller with the result.
    }
  }

  async createInvoice(
    input: CreateInvoiceInput,
    hooks?: CreateHooks
  ): Promise<CreatedInvoice> {
    const created = await this.json<{ id: string }>('/invoices?finalize=true', {
      method: 'POST',
      body: buildLexofficeVoucher(input, this.opts.unitName),
    });
    await this.created(created.id, hooks);
    return this.readBack('invoices', created.id);
  }

  async readInvoice(providerId: string): Promise<CreatedInvoice> {
    return this.readBack('invoices', providerId);
  }

  async createCancellation(
    original: { providerId: string; invoiceNumber: string | null },
    input: CreateInvoiceInput,
    hooks?: CreateHooks
  ): Promise<CreatedInvoice> {
    const created = await this.json<{ id: string }>(
      `/credit-notes?finalize=true&precedingSalesVoucherId=${encodeURIComponent(original.providerId)}`,
      { method: 'POST', body: buildLexofficeVoucher(input, this.opts.unitName) }
    );
    await this.created(created.id, hooks);
    return this.readBack('credit-notes', created.id);
  }

  async createContact(customer: InvoiceCustomer): Promise<string> {
    const created = await this.json<{ id: string }>('/contacts', {
      method: 'POST',
      body: buildLexofficeContact(customer),
    });
    return created.id;
  }

  /** Nothing is asked of Lexware: see "Payment status" above. */
  async markPaid(_providerId: string, paidOn: string): Promise<MarkPaidResult> {
    return {
      synced: false,
      note: `Paid ${paidOn} on the platform (escrow); payments are not synced to Lexware`,
    };
  }
}
