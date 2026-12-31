/** What the confirmation document says, and when it is not written. */
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  confirmationFacts,
  confirmationProblems,
  type ConfirmationInput,
} from './refund-confirmation-text';
import { renderConfirmationPdf } from './refund-confirmation';

const input = (over: Partial<ConfirmationInput> = {}): ConfirmationInput => ({
  origin: { kind: 'statutory', office: 'Deutsche Rentenversicherung Bund' },
  paidBy: 'law_firm',
  customer: 'Robin Example',
  recipient: 'Robin Example',
  grossEur: 10000,
  receivedOn: '2027-01-04',
  deductions: [{ label: 'Service fee (including VAT)', amount: 1178.5 }],
  netEur: 8821.5,
  transfer: { kind: 'direct', parts: [{ amount: 8821.5, on: '2027-01-06' }] },
  ...over,
});
const company: ConfirmationInput['origin'] = {
  kind: 'company',
  payer: 'Sample Pensionskasse AG',
  nature: 'Lump-sum settlement of a vested pension',
};
const conversion: ConfirmationInput['transfer'] = {
  kind: 'conversion',
  released: 8821.5,
  on: '2027-01-06',
};
const text = (c: ConfirmationInput) => JSON.stringify(confirmationFacts(c));

describe('confirmation: origin and transfer are independent', () => {
  it.each([
    ['statutory, direct', input()],
    ['statutory, converted', input({ transfer: conversion })],
    ['company, direct', input({ origin: company })],
    ['company, converted', input({ origin: company, transfer: conversion })],
  ])('%s', async (_name, c) => {
    const t = text(c);
    if (c.origin.kind === 'statutory') {
      expect(t).toContain('Deutsche Rentenversicherung Bund');
      expect(t).toContain('refund of statutory pension contributions');
    } else {
      expect(t).toContain('Sample Pensionskasse AG');
      expect(t).toContain('Lump-sum settlement of a vested pension');
      expect(t).not.toMatch(/Rentenversicherung|statutory|salary|tax/i);
    }
    if (c.transfer.kind === 'direct') {
      expect(t).toContain('sent EUR 8,821.50 on 6 January 2027');
      expect(t).not.toMatch(/conversion|Exchange/);
    } else {
      expect(t).toContain('released EUR 8,821.50 for conversion');
      expect(t).toContain('Exchange & Payment Summary');
      expect(t).not.toMatch(/sent EUR/);
    }
    // Nothing about an arrival or taxes; no account number, no provider.
    expect(t).toContain('does not confirm that the money has arrived');
    expect(t).not.toMatch(/withh|Steuer|IBAN|SummitFX|TransferMate/i);
    const pdf = await PDFDocument.load(
      await renderConfirmationPdf(confirmationFacts(c), '2027-01-20')
    );
    expect(pdf.getPageCount()).toBe(1);
  });

  it('names another account holder, and each part of a split', () => {
    const t = text(
      input({
        recipient: 'Kim Sample',
        transfer: {
          kind: 'direct',
          parts: [
            { amount: 5000, on: '2027-01-05' },
            { amount: 3821.5, on: '2027-01-06' },
          ],
        },
      })
    );
    expect(t).toContain(
      'in 2 transfers to the account of Kim Sample, designated in the payment instruction signed by Robin Example'
    );
    expect(t).toContain('EUR 5,000.00 on 5 January 2027');
    expect(t).toContain('EUR 3,821.50 on 6 January 2027');
  });

  it('names only the pension insurance when the office is not known', () => {
    const t = text(input({ origin: { kind: 'statutory', office: null } }));
    expect(t).toContain('from Deutsche Rentenversicherung for');
  });
});

describe('confirmation: not written', () => {
  it.each<[string, Partial<ConfirmationInput>, RegExp]>([
    ['paid by the provider itself', { paidBy: 'provider' }, /provider paid/],
    ['no account holder', { recipient: null }, /account holder/],
    ['no gross amount', { grossEur: 0 }, /received is missing/],
    ['no net amount', { netEur: null }, /for the client is missing/],
    ['no date of receipt', { receivedOn: null }, /day the money/],
    [
      'a fee without an amount',
      { deductions: [{ label: 'Fee', amount: null }] },
      /fees and deductions is missing/,
    ],
    ['a sum that does not add up', { deductions: [] }, /do not add up/],
    [
      'a part not sent yet',
      { transfer: { kind: 'direct', parts: [{ amount: 8821.5, on: null }] } },
      /no amount or date/,
    ],
    [
      'another amount sent',
      {
        transfer: {
          kind: 'direct',
          parts: [{ amount: 8000, on: '2027-01-06' }],
        },
      },
      /transfers do not add up/,
    ],
    [
      'another amount released',
      { transfer: { ...conversion, released: 8000 } },
      /released differs/,
    ],
    [
      'a company payer nobody named',
      { origin: { kind: 'company', payer: null, nature: null } },
      /payer is missing/,
    ],
  ])('%s', (_name, over, why) => {
    const c = input(over);
    expect(confirmationProblems(c).join(' ')).toMatch(why);
    expect(() => confirmationFacts(c)).toThrow();
  });
});
