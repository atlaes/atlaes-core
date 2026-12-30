import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, PDFPage } from 'pdf-lib';
import { payoutNotification, pickPayoutNotification } from './notifications';
import {
  buildZahlungserklaerungText,
  renderZahlungserklaerung,
  TRANSLATION_LABEL,
  type ZahlungserklaerungInput,
} from './zahlungserklaerung';

const base: ZahlungserklaerungInput = {
  firstName: 'Joseph',
  lastName: 'Okafor',
  aktenzeichen: '06153-26',
  amountReceivedEur: 29601.9,
  invoiceNumber: 'RE-2026-0415',
  atlaesIban: 'DE00 0000 0000 0000 0000 00',
  route: 'A',
  account: {
    accountHolder: 'Joseph Okafor',
    bank: 'Commerzbank',
    country: 'DE',
    accountNumber: 'DE89 3704 0044 0532 0130 00',
    bic: 'COBADEFFXXX',
    currency: 'EUR',
  },
  signature: {
    signedAt: new Date('2026-12-02T08:03:00Z'),
    documentId: 'ZE-2026-000123',
  },
};

const flat = (s: { lines: string[] }[]) => s.flatMap((x) => x.lines);

describe('buildZahlungserklaerungText', () => {
  it('SEPA: both languages with the same figures, no BIC', () => {
    const t = buildZahlungserklaerungText(base);
    expect(t.split).toMatchObject({
      fee: 2500,
      lawFirmFee: 178.5,
      atlaesShare: 2321.5,
      clientAmount: 27101.9,
    });
    const de = flat(t.german);
    expect(de).toContain('Joseph Okafor · Aktenzeichen Vividius 06153-26');
    expect(de).toContain('1. Überweisung an ATLAES GmbH · 2.321,50 EUR');
    expect(de).toContain(
      'IBAN DE00 0000 0000 0000 0000 00 · Verwendungszweck RE-2026-0415'
    );
    expect(de).toContain(
      '2. Vergütung Vividius Rechtsanwälte · 178,50 EUR einschließlich Umsatzsteuer'
    );
    expect(de).toContain('3. Auszahlung des Restbetrags · 27.101,90 EUR');
    expect(de).toContain(
      'Der Restbetrag ist in Euro per SEPA auf mein unten angegebenes Konto zu überweisen.'
    );
    expect(de).toContain('Joseph Okafor · Commerzbank · Deutschland');
    expect(de).toContain('DE89 3704 0044 0532 0130 00');
    const en = flat(t.english);
    expect(en).toContain('3. Payout of the remaining amount · €27,101.90');
    expect(en).toContain(
      'Transfer the remaining amount in euros by SEPA to my account below.'
    );
    expect(en).toContain('Joseph Okafor · Commerzbank · Germany');
    expect(de.concat(en).join()).not.toContain('COBADEFFXXX');
  });

  it('dates both signature lines in Berlin time with the time zone', () => {
    const t = buildZahlungserklaerungText(base);
    expect(flat(t.german)).toContain(
      'Elektronisch unterzeichnet im Kundenportal von Germany Pension Refund (ATLAES GmbH) am 02.12.2026, 09:03 MEZ · Dokument-ID ZE-2026-000123'
    );
    expect(flat(t.english)).toContain(
      'Signed electronically in the Germany Pension Refund client portal (ATLAES GmbH) on 2 Dec 2026, 09:03 CET · Document ID ZE-2026-000123'
    );
    const summer = buildZahlungserklaerungText({
      ...base,
      signature: {
        signedAt: new Date('2026-07-02T08:03:00Z'),
        documentId: 'x',
      },
    });
    expect(flat(summer.german).join()).toContain('02.07.2026, 10:03 MESZ');
    expect(flat(summer.english).join()).toContain('2 Jul 2026, 10:03 CEST');
  });

  it('an unsigned draft has no date, signature line or document ID', () => {
    const t = buildZahlungserklaerungText({ ...base, signature: null });
    const all = flat(t.german).concat(flat(t.english)).join('\n');
    expect(all).not.toMatch(/Unterschrift|Signature|Dokument-ID|Document ID/);
  });

  it('omits the Vividius line and renumbers in the small-refund variant', () => {
    const t = buildZahlungserklaerungText({ ...base, amountReceivedEur: 1500 });
    expect(t.split.smallRefund).toBe(true);
    const de = flat(t.german);
    expect(de).toContain('1. Überweisung an ATLAES GmbH · 146,25 EUR');
    expect(de.some((l) => l.startsWith('2. Vergütung'))).toBe(false);
    expect(de).toContain('2. Auszahlung des Restbetrags · 1.353,75 EUR');
  });

  it('shows the deregistration service inside the ATLAES transfer', () => {
    const t = buildZahlungserklaerungText({
      ...base,
      deregistrationSurchargeEur: 50,
    });
    expect(t.split).toMatchObject({
      fee: 2550,
      atlaesShare: 2371.5,
      clientAmount: 27051.9,
    });
    expect(flat(t.german)).toContain(
      'Darin enthalten: Deregistrierung in Deutschland · 50,00 EUR einschließlich Umsatzsteuer'
    );
    expect(flat(t.english)).toContain(
      'Including the German deregistration service · €50.00 including VAT'
    );
    expect(flat(buildZahlungserklaerungText(base).german).join()).not.toContain(
      'Deregistrierung'
    );
  });

  it('managed conversion: funding account holder, cost, estimate, founders', () => {
    const input: ZahlungserklaerungInput = {
      ...base,
      amountReceivedEur: 4250,
      route: 'B',
      account: {
        accountHolder: 'Mei Tanaka',
        bank: 'Example Bank',
        country: 'IN',
        currency: 'INR',
        accountNumber: '50100123456789',
        routingLabel: 'IFSC',
        routingValue: 'HDFC0001234',
        accountType: 'Resident',
      },
      conversion: {
        fundingAccountHolder: 'Example Payments Ltd',
        tier: 0.015,
        costEur: 57.53,
        illustration: {
          clientRate: 97.515,
          estimate: 374030.48,
          rateDate: '2026-12-01',
          quotedAt: new Date('2026-12-02T08:00:00Z'),
        },
      },
    };
    const t = buildZahlungserklaerungText(input);
    const de = flat(t.german).join('\n');
    expect(de).toContain('Kontoinhaber ist Example Payments Ltd.');
    expect(de).toContain(
      'Die vereinbarten Umrechnungskosten von 1,5 % (57,53 EUR) sind im Wechselkurs enthalten. Der endgültige Auszahlungsbetrag richtet sich nach dem Wechselkurs zum Zeitpunkt der Umrechnung.'
    );
    expect(de).toContain(
      'Unverbindliche Schätzung · 374.030,48 INR · Geschätzter Kurs 1 EUR = 97,5150 INR · Referenzkurs der Europäischen Zentralbank vom 01.12.2026, berechnet am 02.12.2026, 09:00 MEZ'
    );
    expect(de).toContain('Minderheitsgesellschafter von SummitFX');
    expect(de).toContain('Mei Tanaka · Example Bank · Indien');
    expect(de).toContain('50100123456789 · IFSC HDFC0001234 · INR · Resident');
    const en = flat(t.english).join('\n');
    expect(en).toContain('held by Example Payments Ltd.');
    expect(en).toContain(
      'The agreed conversion cost of 1.5% (€57.53) is included in the exchange rate. The final payout amount depends on the exchange rate at the time of conversion.'
    );
    expect(en).toContain(
      'Estimate for illustration · INR 374,030.48 · Estimated rate €1 = 97.5150 INR · European Central Bank reference rate of'
    );
    expect(en).toContain(
      'Germany Pension Refund’s founders are also minority shareholders in SummitFX.'
    );
    // Nothing about an estimate the client never saw.
    const plain = buildZahlungserklaerungText({
      ...input,
      conversion: { ...input.conversion!, illustration: null },
    });
    for (const [lang, all] of [
      [plain.german, de],
      [plain.english, en],
    ] as const) {
      const text = flat(lang).join('\n');
      expect(text).toContain('57');
      expect(text).not.toMatch(/Schätzung|Estimate|Zentralbank|Central Bank/);
      expect(text.split('\n')).toHaveLength(all.split('\n').length - 1);
    }
    // Never a document with a gap in it.
    expect(() =>
      buildZahlungserklaerungText({ ...input, conversion: null })
    ).toThrow(/funding account/);
  });

  it('SWIFT: full bank address, no local code, own bank sets the rate', () => {
    const swift: ZahlungserklaerungInput = {
      ...base,
      amountReceivedEur: 4250,
      route: 'C',
      account: {
        accountHolder: 'Mei Tanaka',
        bank: 'Example Bank',
        country: 'IN',
        currency: 'INR',
        accountNumber: '50100123456789',
        bic: 'HDFCINBB',
        bankAddress: {
          street: '12 Example Road',
          city: 'Chennai',
          postalCode: '600001',
          region: 'Tamil Nadu',
        },
      },
    };
    const de = flat(buildZahlungserklaerungText(swift).german);
    expect(de).toContain(
      'Ich weise Vividius an, 3.835,62 EUR per SWIFT in Euro auf mein unten angegebenes Konto zu überweisen. Mein Konto kann Euro empfangen. Die beteiligten Banken können Gebühren erheben.'
    );
    expect(de).toContain('Meine Bank bestimmt den Wechselkurs.');
    expect(de).toContain('50100123456789 · BIC HDFCINBB');
    expect(de).toContain(
      'Anschrift der Bank: 12 Example Road, 600001 Chennai, Tamil Nadu'
    );
    const eur = flat(
      buildZahlungserklaerungText({
        ...swift,
        account: { ...swift.account, currency: 'EUR' },
      }).english
    );
    expect(eur).not.toContain('My bank sets the exchange rate.');
  });

  it('says when the payout is sent in two transfers', () => {
    const t = buildZahlungserklaerungText({
      ...base,
      amountReceivedEur: 62500,
      twoTransfers: true,
    });
    expect(flat(t.german)).toContain(
      'Die Auszahlung erfolgt in zwei Teilüberweisungen über insgesamt 60.000,00 EUR.'
    );
    expect(flat(t.english)).toContain(
      'The payout will be sent in two transfers totalling €60,000.00.'
    );
  });
});

describe('renderZahlungserklaerung', () => {
  it('keeps a long Aktenzeichen inside the margins, in full', async () => {
    const draw = vi.spyOn(PDFPage.prototype, 'drawText');
    try {
      const aktenzeichen = '1234567890'.repeat(10);
      const doc = await PDFDocument.create();
      await renderZahlungserklaerung(doc, { ...base, aktenzeichen });
      let all = '';
      for (const [text, o] of draw.mock.calls) {
        all += text;
        expect(
          o!.x! + o!.font!.widthOfTextAtSize(text, o!.size!)
        ).toBeLessThanOrEqual(595.28 - 52);
      }
      expect(all.split(aktenzeichen)).toHaveLength(3); // German + English
    } finally {
      draw.mockRestore();
    }
  });

  it('renders German then English with the translation label', async () => {
    const doc = await PDFDocument.create();
    await renderZahlungserklaerung(doc, base);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(doc.getPageCount()).toBeLessThanOrEqual(2);
    expect(TRANSLATION_LABEL).toMatch(/German version is authoritative/);
    const draft = await PDFDocument.create();
    await renderZahlungserklaerung(draft, { ...base, signature: null });
    expect(draft.getPageCount()).toBeGreaterThanOrEqual(1);
  });
});

describe('payout notifications', () => {
  it('picks the e-mail by what arrived', () => {
    const d = new Date('2026-09-21T09:00:00Z');
    expect(
      pickPayoutNotification({ fundsReceivedAt: d, decisionReceivedAt: null })
    ).toBe('A1');
    expect(
      pickPayoutNotification({ fundsReceivedAt: null, decisionReceivedAt: d })
    ).toBe('A2');
    expect(
      pickPayoutNotification({
        fundsReceivedAt: d,
        decisionReceivedAt: new Date('2026-09-21T16:00:00Z'),
      })
    ).toBe('A3');
    expect(
      pickPayoutNotification({
        fundsReceivedAt: d,
        decisionReceivedAt: new Date('2026-09-23T16:00:00Z'),
      })
    ).toBeNull();
  });

  it('fills amounts, dates and the button link', () => {
    const m = payoutNotification('A2', {
      firstName: 'Joseph',
      amountEur: 29601.9,
      reviewBy: new Date(2026, 9, 14),
      portalUrl: 'https://app.example/decision',
    });
    expect(m.subject).toBe(
      'Your refund decision is in – please review it by 14 Oct 2026'
    );
    expect(m.text).toContain('€29,601.90');
    expect(m.text).toContain(
      'Review my decision: https://app.example/decision'
    );
    expect(m.text).not.toContain('[');
    const a1 = payoutNotification('A1', {
      firstName: 'Anita',
      amountEur: 3038.49,
      portalUrl: 'x',
    });
    expect(a1.subject).toContain('please authorise your payout');
  });
});
