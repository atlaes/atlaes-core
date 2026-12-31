import { describe, expect, it } from 'vitest';
import { blankBankDetails, BLANKED } from './bank-details';

// Only the example number of the IBAN standard, and changed forms of it.
describe('account numbers in free text', () => {
  it.each([
    'DE89370400440532013000',
    'DE89 3704 0044 0532 0130 00',
    'de89 3704 0044 0532 0130 00',
    'DE 89 3704 0044 0532 0130 00',
    'DE89-3704-0044-0532-0130-00',
    'DE89.3704.0044.0532.0130.00',
    // A wrong check digit, and one digit missing.
    'DE88 3704 0044 0532 0130 00',
    'DE89 3704 0044 0532 0130 0',
  ])('removes %s', (iban) => {
    expect(blankBankDetails(`paid to ${iban}`)).toBe(`paid to ${BLANKED}`);
    expect(blankBankDetails(`IBAN:${iban}, paid`)).toBe(
      `IBAN:${BLANKED}, paid`
    );
    expect(blankBankDetails(`${iban} paid in May`)).toBe(
      `${BLANKED} paid in May`
    );
  });

  it.each([
    'Old file 12, paid on 05.10.2026',
    'GP26 refund of 05.10.2026, 1.000,00 EUR',
    'AZ 06393-26 12 345678 A 123 paid',
    'AZ: 06393-26 12345678A123',
    'VSNR 12 345678 A 123',
    'am 05.10.2026 an die Kanzlei',
    '',
  ])('leaves %j', (text) => {
    expect(blankBankDetails(text)).toBe(text);
  });
});
