import { describe, expect, it, vi } from 'vitest';
import { computeFeeSplit } from '../drv-pack/fee';
import { invoicingConfig } from './config';
import { buildInvoiceInput, invoiceAmount } from './build';
import {
  buildLexofficeContact,
  buildLexofficeVoucher,
  LexofficeInvoiceProvider,
} from './lexoffice';
import { NoopInvoiceProvider } from './noop';
import { toCountryCode } from './country';

const claim = {
  firstName: 'Anita',
  lastName: 'Sharma',
  currentAddressLine1: '12 MG Road',
  currentAddressLine2: 'Flat 4',
  currentPostalCode: '560001',
  currentCity: 'Bengaluru',
  currentCountry: 'India',
};

describe('invoice amounts (brief Part 2 §1 check figures)', () => {
  const cfg = invoicingConfig({});
  it.each([
    [3038.49, 296.25, 117.75],
    [29601.9, 2500, 2321.5],
    [3305.88, 322.32, 143.82],
  ])('%s → fee %s, ATLAES share %s invoiced', (amount, fee, share) => {
    const split = { ...computeFeeSplit(amount), valueDate: '2026-09-18' };
    expect(split.fee).toBe(fee);
    expect(split.atlaesShare).toBe(share);
    expect(invoiceAmount(split, cfg)).toBe(share);
    expect(invoiceAmount(split, { amountBasis: 'fee' })).toBe(fee);
  });

  it('small refund: ATLAES receives (and is invoiced) the full fee', () => {
    const split = { ...computeFeeSplit(1500), valueDate: '2026-09-18' };
    expect(split.smallRefund).toBe(true);
    expect(split.lawFirmFee).toBe(0);
    expect(invoiceAmount(split, cfg)).toBe(split.fee);
  });

  it('config defaults and overrides', () => {
    expect(invoicingConfig({})).toMatchObject({
      taxRatePercent: 19,
      amountBasis: 'atlaes_share',
      lexofficeApiKey: null,
      lineItemName: 'Servicedienstleistungen zur Beitragserstattung',
      // The api.lexoffice.io gateway was retired after the Lexware rebrand.
      lexofficeBaseUrl: 'https://api.lexware.io/v1',
    });
    expect(
      invoicingConfig({
        INVOICE_TAX_RATE_PERCENT: '0',
        INVOICE_AMOUNT_BASIS: 'fee',
        LEXOFFICE_API_KEY: ' k ',
      })
    ).toMatchObject({
      taxRatePercent: 0,
      amountBasis: 'fee',
      lexofficeApiKey: 'k',
    });
  });

  it('takes the key out of a whole Secrets Manager JSON value', () => {
    const cfg = (v: string) =>
      invoicingConfig({ LEXOFFICE_API_KEY: v }).lexofficeApiKey;
    expect(cfg(' {"LEXOFFICE_API_KEY":" abc123 "} ')).toBe('abc123');
    // Never sends the JSON itself, or a broken one, to Lexware as a key.
    expect(cfg('{"OTHER":"abc123"}')).toBeNull();
    expect(cfg('{"LEXOFFICE_API_KEY":')).toBeNull();
  });
});

describe('invoice input + Lexoffice voucher', () => {
  const split = computeFeeSplit(3038.49);
  const input = buildInvoiceInput(
    claim,
    { ...split, valueDate: '2026-09-18' },
    invoicingConfig({}),
    '2026-09-18'
  );

  it('client name and address from the case', () => {
    expect(input.customer).toEqual({
      name: 'Anita Sharma',
      firstName: 'Anita',
      lastName: 'Sharma',
      street: '12 MG Road, Flat 4',
      zip: '560001',
      city: 'Bengaluru',
      countryCode: 'IN',
    });
    expect(input.grossAmount).toBe(117.75);
  });

  it('voucher body (gross, finalize-ready)', () => {
    const v = buildLexofficeVoucher(input);
    expect(v.voucherDate).toBe('2026-09-18T00:00:00.000+01:00');
    expect(v.taxConditions).toEqual({ taxType: 'gross' });
    expect(v.lineItems[0]).toMatchObject({
      type: 'custom',
      quantity: 1,
      unitPrice: {
        currency: 'EUR',
        grossAmount: 117.75,
        taxRatePercentage: 19,
      },
    });
    expect(v.address.countryCode).toBe('IN');
  });

  it('deregistration surcharge is a separate 50 € gross line at 19 %', () => {
    const withSurcharge = computeFeeSplit(3038.49, undefined, {
      deregistrationSurchargeEur: 50,
    });
    const cfg = invoicingConfig({});
    const inv = buildInvoiceInput(
      claim,
      { ...withSurcharge, valueDate: '2026-09-18' },
      cfg,
      '2026-09-18'
    );
    // ATLAES share 117.75 + 50 = 167.75 invoiced in total.
    expect(inv.grossAmount).toBe(167.75);
    expect(inv.lines).toEqual([
      {
        name: 'Servicedienstleistungen zur Beitragserstattung',
        grossAmount: 117.75,
      },
      { name: 'Zusatzleistung: Abmeldung in Deutschland', grossAmount: 50 },
    ]);
    const v = buildLexofficeVoucher(inv);
    expect(v.lineItems).toHaveLength(2);
    expect(v.lineItems[1]).toMatchObject({
      type: 'custom',
      name: 'Zusatzleistung: Abmeldung in Deutschland',
      quantity: 1,
      unitPrice: { currency: 'EUR', grossAmount: 50, taxRatePercentage: 19 },
    });
    expect(
      v.lineItems.reduce((a, l) => a + l.unitPrice.grossAmount, 0)
    ).toBeCloseTo(inv.grossAmount, 2);
    // Fee basis: the full fee incl. the surcharge, same split.
    const feeBasis = buildInvoiceInput(
      claim,
      { ...withSurcharge, valueDate: '2026-09-18' },
      { ...cfg, amountBasis: 'fee' },
      '2026-09-18'
    );
    expect(feeBasis.grossAmount).toBe(346.25);
    expect(feeBasis.lines?.map((l) => l.grossAmount)).toEqual([296.25, 50]);
    // No surcharge: one line, as before.
    expect(input.lines).toBeUndefined();
    expect(buildLexofficeVoucher(input).lineItems).toHaveLength(1);
    expect(
      invoicingConfig({
        INVOICE_DEREGISTRATION_LINE_ITEM_NAME: ' Abmeldung ',
      }).deregistrationLineItemName
    ).toBe('Abmeldung');
  });

  it('creates, reads the number and the PDF via fetch', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.endsWith('/invoices?finalize=true'))
        return new Response(JSON.stringify({ id: 'lx-1' }), { status: 200 });
      if (url.endsWith('/invoices/lx-1'))
        return new Response(JSON.stringify({ voucherNumber: 'RE-2026-0412' }));
      if (url.endsWith('/invoices/lx-1/file'))
        return new Response(new Uint8Array([37, 80, 68, 70]));
      return new Response('nope', { status: 404 });
    });
    const p = new LexofficeInvoiceProvider({
      apiKey: 'secret',
      baseUrl: 'https://lx.test/v1',
      fetchImpl: fetchImpl as never,
    });
    const res = await p.createInvoice(input);
    expect(res).toMatchObject({
      status: 'issued',
      providerId: 'lx-1',
      invoiceNumber: 'RE-2026-0412',
    });
    expect(res.pdf?.toString()).toBe('%PDF');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://lx.test/v1/invoices?finalize=true',
    });
    const auth = (fetchImpl.mock.calls[0][1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(auth.Authorization).toBe('Bearer secret');
  });

  it('keeps the id when the invoice was created but cannot be read', async () => {
    const posts: string[] = [];
    const fetchImpl = async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        posts.push(url);
        return new Response(JSON.stringify({ id: 'lx-9' }));
      }
      return new Response('{"message":"Insufficient scope"}', {
        status: 403,
      });
    };
    const p = new LexofficeInvoiceProvider({
      apiKey: 'k',
      baseUrl: 'https://lx.test/v1',
      fetchImpl: fetchImpl as never,
    });
    const recorded: string[] = [];
    const res = await p.createInvoice(input, {
      onCreated: async (id) => {
        recorded.push(id);
      },
    });
    expect(recorded).toEqual(['lx-9']);
    expect(res).toMatchObject({
      status: 'pending',
      providerId: 'lx-9',
      invoiceNumber: null,
    });
    expect(res.error).toMatch(/Created in Lexware \(id lx-9\).*403/);
    expect(posts).toHaveLength(1);

    // Reading it again creates nothing.
    const again = await p.readInvoice('lx-9');
    expect(again).toMatchObject({ status: 'pending', providerId: 'lx-9' });
    expect(posts).toHaveLength(1);
  });

  it('a failing onCreated hook does not lose the created invoice', async () => {
    const fetchImpl = async (url: string, init: RequestInit) =>
      init.method === 'POST'
        ? new Response(JSON.stringify({ id: 'lx-7' }))
        : url.endsWith('/invoices/lx-7')
          ? new Response(JSON.stringify({ voucherNumber: 'RE-7' }))
          : new Response(new Uint8Array([37]));
    const p = new LexofficeInvoiceProvider({
      apiKey: 'k',
      fetchImpl: fetchImpl as never,
    });
    const res = await p.createInvoice(input, {
      onCreated: async () => {
        throw new Error('db down');
      },
    });
    expect(res).toMatchObject({
      status: 'issued',
      providerId: 'lx-7',
      invoiceNumber: 'RE-7',
    });
  });

  it('cancellation is a credit note linked to the invoice', async () => {
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      if (url.includes('/credit-notes?'))
        return new Response(JSON.stringify({ id: 'cn-1' }));
      if (url.endsWith('/credit-notes/cn-1'))
        return new Response(JSON.stringify({ voucherNumber: 'GS-0001' }));
      return new Response('', { status: 404 });
    };
    const p = new LexofficeInvoiceProvider({
      apiKey: 'k',
      baseUrl: 'https://lx.test/v1',
      fetchImpl: fetchImpl as never,
    });
    const res = await p.createCancellation(
      { providerId: 'lx-1', invoiceNumber: 'RE-1' },
      input
    );
    expect(res).toMatchObject({ status: 'issued', invoiceNumber: 'GS-0001' });
    expect(urls[0]).toBe(
      'https://lx.test/v1/credit-notes?finalize=true&precedingSalesVoucherId=lx-1'
    );
  });

  it('throws with the status on API errors', async () => {
    const p = new LexofficeInvoiceProvider({
      apiKey: 'k',
      fetchImpl: (async () => new Response('bad', { status: 400 })) as never,
    });
    await expect(p.createInvoice(input)).rejects.toThrow(/400/);
  });

  it('markPaid asks nothing of Lexware (payments are blocked on purpose)', async () => {
    const fetchImpl = vi.fn();
    const res = await new LexofficeInvoiceProvider({
      apiKey: 'k',
      fetchImpl: fetchImpl as never,
    }).markPaid('x', '2026-09-21');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.synced).toBe(false);
    expect(res.note).toMatch(/2026-09-21/);
  });

  it('creates the client as a person contact with the customer role', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fetchImpl = async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: 'ct-1', version: 1 }));
    };
    const p = new LexofficeInvoiceProvider({
      apiKey: 'k',
      baseUrl: 'https://lx.test/v1',
      fetchImpl: fetchImpl as never,
    });
    expect(await p.createContact(input.customer)).toBe('ct-1');
    expect(calls).toEqual([
      {
        url: 'https://lx.test/v1/contacts',
        body: {
          version: 0,
          roles: { customer: {} },
          person: { firstName: 'Anita', lastName: 'Sharma' },
          addresses: {
            billing: [
              {
                street: '12 MG Road, Flat 4',
                zip: '560001',
                city: 'Bengaluru',
                countryCode: 'IN',
              },
            ],
          },
        },
      },
    ]);
  });

  it('a contact without a last name uses the full name', () => {
    expect(
      buildLexofficeContact({ name: 'Unknown client', countryCode: 'DE' })
        .person
    ).toEqual({ lastName: 'Unknown client' });
  });

  it('a voucher references the contact and keeps its own address', () => {
    const v = buildLexofficeVoucher({
      ...input,
      customer: { ...input.customer, contactId: 'ct-1' },
    });
    expect(v.address).toEqual({
      contactId: 'ct-1',
      name: 'Anita Sharma',
      street: '12 MG Road, Flat 4',
      zip: '560001',
      city: 'Bengaluru',
      countryCode: 'IN',
    });
    expect(buildLexofficeVoucher(input).address).not.toHaveProperty(
      'contactId'
    );
  });

  it('no-op provider records a pending invoice', async () => {
    const res = await new NoopInvoiceProvider().createInvoice(input);
    expect(res).toMatchObject({
      status: 'pending',
      invoiceNumber: null,
      providerId: null,
    });
  });
});

describe('country codes', () => {
  it.each([
    ['India', 'IN'],
    ['Indien', 'IN'],
    ['United States', 'US'],
    ['USA', 'US'],
    ['Vereinigtes Königreich', 'GB'],
    ['de', 'DE'],
    ['Atlantis', null],
    [null, null],
  ])('%s → %s', (name, code) => {
    expect(toCountryCode(name)).toBe(code);
  });
});
