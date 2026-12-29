/** Looking in Lexware for a voucher whose creation got no answer. */
import { describe, expect, it } from 'vitest';
import {
  LexofficeError,
  LexofficeInvoiceProvider,
  buildLexofficeVoucher,
  matchVouchers,
} from './lexoffice';
import { invoiceReference } from './build';
import { certainlyNotCreated } from './types';

const query = {
  customer: { name: 'Mei Tanaka', contactId: 'ct-1' },
  grossAmount: 211.5,
  since: new Date('2026-12-20T10:00:00Z'),
};
const voucher = (o: Record<string, unknown> = {}) => ({
  id: 'v1',
  voucherStatus: 'open',
  voucherNumber: 'RE-1',
  createdDate: '2026-12-20T11:00:05.000+01:00',
  contactId: 'ct-1',
  contactName: 'Mei Tanaka',
  totalAmount: 211.5,
  ...o,
});

const lexware = (answer: (url: URL) => Response) => {
  const urls: URL[] = [];
  const p = new LexofficeInvoiceProvider({
    apiKey: 'k',
    baseUrl: 'https://lx.test/v1',
    fetchImpl: (async (u: string) => {
      urls.push(new URL(u));
      return answer(new URL(u));
    }) as never,
  });
  return { p, urls };
};

describe('matchVouchers', () => {
  const certain = (o: Record<string, unknown>) =>
    matchVouchers([voucher(o)] as never, query).map((v) => v.certain);

  it('is certain about the same customer, amount and time', () => {
    expect(certain({})).toEqual([true]);
  });

  it('leaves everything unclear to staff', () => {
    expect(certain({ voucherStatus: 'voided' })).toEqual([false]);
    expect(certain({ totalAmount: undefined })).toEqual([false]);
  });

  it('counts every state of a voucher in force', () => {
    for (const s of ['paid', 'overdue', 'transferred', 'sepadebit'])
      expect(certain({ voucherStatus: s })).toEqual([true]);
    expect(certain({ voucherStatus: 'some-new-state' })).toEqual([false]);
  });

  it('never takes a namesake with another contact for certain', () => {
    expect(certain({ contactId: 'ct-2' })).toEqual([false]);
    expect(certain({ contactId: null })).toEqual([false]);
  });

  it('skips another amount', () => {
    expect(certain({ totalAmount: 211.51 })).toEqual([]);
  });
});

describe('findVouchers', () => {
  it('reads every page and every state, also ones added later', async () => {
    const { p, urls } = lexware((u) => {
      const last = u.searchParams.get('page') === '1';
      return Response.json({
        content: last
          ? [voucher({ voucherStatus: 'transferred' })]
          : [voucher({ id: 'other', totalAmount: 5 })],
        last,
      });
    });
    expect(await p.findVouchers('invoice', query)).toEqual([
      { providerId: 'v1', voucherNumber: 'RE-1', certain: true },
    ]);
    expect(urls).toHaveLength(2);
    expect(urls[0].pathname).toBe('/v1/voucherlist');
    expect(urls.map((u) => u.searchParams.get('voucherStatus'))).toEqual([
      'any',
      'any',
    ]);
    expect(urls[0].searchParams.get('voucherType')).toBe('invoice');
    expect(urls[0].searchParams.get('createdDateFrom')).toBe('2026-12-19');
  });

  it('tells our voucher from others by the reference it carries', async () => {
    const reference = invoiceReference('1a2b3c4d-5e6f-4000-8000-000000000000');
    expect(reference).toBe('R-1A2B3C4D5E6F');
    const sent = buildLexofficeVoucher({
      customer: { name: 'Mei Tanaka', countryCode: 'JP' },
      voucherDate: '2026-12-20',
      lineItemName: 'Service',
      grossAmount: 211.5,
      taxRatePercent: 19,
      reference,
    });
    expect(sent.lineItems[0].description).toBe('Referenz: R-1A2B3C4D5E6F');
    // Those would replace the organization's default texts.
    expect(sent).not.toHaveProperty('introduction');
    expect(sent).not.toHaveProperty('remark');

    const details: Record<string, string | undefined> = {
      ours: sent.lineItems[0].description,
      client2: 'Referenz: R-FFFFFFFFFFFF',
      old: undefined,
    };
    const { p, urls } = lexware((u) => {
      const id = u.pathname.split('/').pop()!;
      if (id !== 'voucherlist')
        return Response.json({ lineItems: [{ description: details[id] }] });
      return Response.json({
        content: [
          // Staff changed the contact in Lexware: still ours.
          voucher({ id: 'ours', contactId: 'ct-9', contactName: 'M. T.' }),
          voucher({ id: 'client2' }),
          voucher({ id: 'old', contactId: 'ct-2' }),
          voucher({ id: 'booked' }),
        ],
        last: true,
      });
    });
    const found = await p.findVouchers('invoice', {
      ...query,
      reference,
      exclude: ['booked'],
    });
    expect(found.map((v) => [v.providerId, v.certain])).toEqual([
      ['ours', true],
      ['old', false],
    ]);
    expect(urls.map((u) => u.pathname)).toContain('/v1/invoices/ours');
    expect(urls.map((u) => u.pathname)).not.toContain('/v1/invoices/booked');
  });

  it('never takes a refused or odd answer for "none"', async () => {
    for (const answer of [
      () => new Response('no', { status: 403 }),
      () => Response.json({}),
    ])
      await expect(
        lexware(answer).p.findVouchers('cancellation', query)
      ).rejects.toThrow();
  });
});

it('knows which failures mean that nothing was created', async () => {
  for (const [status, known] of [
    [400, true],
    [401, true],
    [429, true],
    [408, false],
    [500, false],
    [504, false],
  ] as const) {
    const error = await lexware(() => new Response('x', { status }))
      .p.findVouchers('invoice', query)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LexofficeError);
    expect(certainlyNotCreated(error)).toBe(known);
  }
  expect(certainlyNotCreated(new Error('fetch failed'))).toBe(false);
});
