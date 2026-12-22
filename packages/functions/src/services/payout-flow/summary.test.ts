import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  effectiveRate,
  maskedAccount,
  renderSummaryPdf,
  summaryContent,
  summaryFileName,
  summaryLayout,
} from './summary';
import { payoutEmail } from '../payout-emails/templates';

const account = (over = {}) => ({
  accountHolder: 'Lea Becker',
  bank: 'Example Bank DE',
  country: 'DE',
  currency: 'EUR',
  iban: 'DE89 3704 0044 0532 0141 56',
  ...over,
});

const direct = (route: 'A' | 'C', parts: [number, string | null][]) =>
  summaryContent(
    {
      route,
      account: account(),
      clientAmountEur: '0',
      onwardAmount: null,
      onwardCurrency: null,
      onwardTransferDate: null,
      expectedArrivalDate: null,
    } as never,
    {
      total: parts.reduce((s, [a]) => s + a, 0),
      sent: parts.reduce((s, [a, d]) => s + (d ? a : 0), 0),
      completedOn: parts.every(([, d]) => d)
        ? parts[parts.length - 1][1]
        : null,
      parts: parts.map(([amount, paidOn], i) => ({
        id: `l${i}`,
        part: i + 1,
        amount,
        paidOn,
        reference: 'REF-SHOULD-NOT-APPEAR',
      })),
    }
  );

const flat = (l: ReturnType<typeof summaryLayout>) => JSON.stringify(l);

describe('payment summary (handover v1.6)', () => {
  it('Lea · SEPA: amount, general timing, IBAN last four only', () => {
    const c = direct('A', [[6768.32, '2026-12-18']])!;
    const l = summaryLayout(c);
    expect(l.title).toBe('Payment Summary');
    expect(l.subtitle).toBe('Lea Becker  |  18 December 2026');
    expect(l.highlight).toEqual([
      ['Amount sent', 'EUR 6,768.32'],
      ['Estimated arrival', 'Usually within one banking day'],
    ]);
    expect(l.sections[1].rows).toContainEqual(['IBAN', '•••• 4156']);
    const text = flat(l);
    expect(text).not.toContain('3704');
    expect(text).not.toContain('REF-SHOULD-NOT-APPEAR');
    expect(text).not.toContain('2026-12-22');
    expect(text).not.toMatch(/fee/i);
    expect(summaryFileName(c.kind, c.dispatchedOn)).toBe(
      'Payment-Summary-2026-12-18.pdf'
    );
  });

  it('Nadia · SWIFT: bank-fee caveat, no conversion fields', () => {
    const c = summaryContent(
      {
        route: 'C',
        account: account({
          accountHolder: 'Nadia Rahman',
          bank: 'Example Bank AE',
          country: 'AE',
          iban: 'AE07 0331 2345 6789 0123 6284',
        }),
        clientAmountEur: '0',
        onwardAmount: null,
        onwardCurrency: null,
        onwardTransferDate: null,
        expectedArrivalDate: null,
      } as never,
      {
        total: 3140.05,
        sent: 3140.05,
        completedOn: '2026-12-21',
        parts: [
          {
            id: 'l',
            part: 1,
            amount: 3140.05,
            paidOn: '2026-12-21',
            reference: 'x',
          },
        ],
      }
    )!;
    const l = summaryLayout(c);
    expect(l.highlight[1]).toEqual([
      'Estimated arrival',
      'Can take several banking days',
    ]);
    expect(l.sections[1].rows).toContainEqual([
      'Bank country',
      'United Arab Emirates',
    ]);
    expect(l.paragraphs.lines.join(' ')).toContain('may deduct fees');
    const text = flat(l);
    expect(text).not.toMatch(/exchange|\brate\b/i);
  });

  it('split direct: one summary after the final part, both dated amounts', () => {
    expect(
      direct('A', [
        [50000, '2026-12-21'],
        [28000, null],
      ])
    ).toBeNull();
    const c = direct('A', [
      [50000, '2026-12-21'],
      [28000, '2026-12-22'],
    ])!;
    const l = summaryLayout(c);
    expect(c.dispatchedOn).toBe('2026-12-22');
    expect(l.highlight[0]).toEqual(['Total sent', 'EUR 78,000.00']);
    expect(l.sections[0].rows.slice(0, 2)).toEqual([
      ['First transfer, 21 December 2026', 'EUR 50,000.00'],
      ['Second transfer, 22 December 2026', 'EUR 28,000.00'],
    ]);
    expect(l.paragraphs.lines[0]).toContain('may arrive separately');
  });

  it('FX: effective rate in decimal arithmetic, six places', () => {
    expect(effectiveRate(4096.44, 3835.62)).toBe('1.067999');
    expect(effectiveRate(100, 3)).toBe('33.333333');
    expect(effectiveRate(2, 3)).toBe('0.666667');
    const c = summaryContent(
      {
        route: 'B',
        account: account({
          accountHolder: 'James Miller',
          country: 'US',
          iban: null,
          accountNumber: '000123454152',
          currency: 'USD',
        }),
        clientAmountEur: '3835.62',
        onwardAmount: '4096.44',
        onwardCurrency: 'USD',
        onwardTransferDate: '2026-12-21',
        expectedArrivalDate: null,
      } as never,
      null
    )!;
    const l = summaryLayout(c);
    expect(l.title).toBe('Exchange & Payment Summary');
    expect(l.highlight).toEqual([['Amount sent', 'USD 4,096.44']]);
    expect(l.sections[0].rows).toContainEqual([
      'Effective exchange rate',
      '1 EUR = 1.067999 USD',
    ]);
    expect(l.sections[2].rows).toContainEqual(['Account number', '•••• 4152']);
    expect(summaryFileName(c.kind, c.dispatchedOn)).toBe(
      'Exchange-and-Payment-Summary-2026-12-21.pdf'
    );
  });

  it('masks short or missing numbers without leaking them', () => {
    expect(maskedAccount(null)).toEqual({
      label: 'Account number',
      ending: '••••',
    });
    expect(maskedAccount({ iban: 'AB1' } as never).ending).toBe('••••');
  });

  it('renders one page and survives names outside WinAnsi', async () => {
    const c = direct('A', [[10, '2026-12-18']])!;
    const bytes = await renderSummaryPdf({
      ...c,
      beneficiary: 'Łukasz 李 Ødegård',
    });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe('Payment Summary');
    expect(Buffer.from(bytes).toString('latin1')).not.toContain('DEMO');
  });
});

describe('E4S e-mail (handover v1.6 §3)', () => {
  const base = {
    product: 'gpr' as const,
    firstName: 'Lea',
    links: {
      review: 'r',
      payout: 'p',
      decisionUpload: 'd',
      receipt: 'https://x/payout/receipt',
    },
    sentOn: '18 December 2026',
  };
  const text = (v: object) =>
    payoutEmail('E4S', { ...base, ...v })
      .blocks.map((b) => ('text' in b ? b.text : 'label' in b ? b.label : ''))
      .join(' | ');

  it('SEPA, SWIFT, FX and split wording; no amounts', () => {
    const e = payoutEmail('E4S', { ...base, transferKind: 'sepa' });
    expect(e.subject).toBe('Your refund is on its way');
    const sepa = text({ transferKind: 'sepa' });
    expect(sepa).toContain('Your refund was sent on 18 December 2026.');
    expect(sepa).toContain('View payment summary');
    expect(sepa).toContain('usually arrive within one banking day');
    expect(sepa).not.toMatch(/EUR|€|IBAN/);
    expect(text({ transferKind: 'swift' })).toContain('several banking days');
    expect(text({ transferKind: 'fx' })).toContain(
      'exchange and payment summary'
    );
    expect(text({ transferKind: 'fx' })).not.toContain('We expect');
    expect(
      text({ transferKind: 'fx', expectedArrival: '23 December 2026' })
    ).toContain(
      'We expect the funds to reach your account by 23 December 2026.'
    );
    expect(text({ transferKind: 'sepa', splitTransfer: true })).toContain(
      'We sent your refund in two transfers. The final transfer was sent on 18 December 2026.'
    );
  });
});
