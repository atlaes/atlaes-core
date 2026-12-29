/** Looking in Lexware for a voucher whose creation got no answer. */
import { describe, expect, it } from 'vitest';
import {
  LexofficeError,
  LexofficeInvoiceProvider,
  matchVouchers,
} from './lexoffice';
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

  it('skips another amount', () => {
    expect(certain({ totalAmount: 211.51 })).toEqual([]);
  });
});

describe('findVouchers', () => {
  it('reads every page, overdue vouchers included', async () => {
    const { p, urls } = lexware((u) => {
      const overdue = u.searchParams.get('voucherStatus') === 'overdue';
      return Response.json({
        content: overdue
          ? [voucher({ voucherStatus: 'overdue' })]
          : [voucher({ id: 'other', totalAmount: 5 })],
        last: overdue || u.searchParams.get('page') === '1',
      });
    });
    expect(await p.findVouchers('invoice', query)).toEqual([
      { providerId: 'v1', voucherNumber: 'RE-1', certain: true },
    ]);
    expect(urls).toHaveLength(3);
    expect(urls[0].pathname).toBe('/v1/voucherlist');
    expect(urls[0].searchParams.get('voucherType')).toBe('invoice');
    expect(urls[0].searchParams.get('createdDateFrom')).toBe('2026-12-19');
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
