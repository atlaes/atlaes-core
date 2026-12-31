import { describe, expect, it } from 'vitest';
import { blankBankDetails, BLANKED, withoutBankDetails } from './bank-details';

// Only the example number of the IBAN standard, and changed forms of it.
describe('account numbers in free text', () => {
  it.each([
    'DE89370400440532013000',
    'DE89 3704 0044 0532 0130 00',
    'de89 3704 0044 0532 0130 00',
    'DE 89 3704 0044 0532 0130 00',
    'DE89-3704-0044-0532-0130-00',
    'DE89.3704.0044.0532.0130.00',
    'DE89_3704_0044_0532_0130_00',
    'D E 8 9 3 7 0 4 0 0 4 4 0 5 3 2 0 1 3 0 0 0',
    // The example of the registry for Malta: a long run of letters.
    'MT84MALT011000012345MTLCAST001S',
    'mt84 malt 0110 0001 2345 mtlc ast0 01s',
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

  it('removes one that is glued to a word', () => {
    expect(blankBankDetails('IBANDE89370400440532013000')).toBe(
      `IBAN${BLANKED}`
    );
    expect(blankBankDetails('DE89370400440532013000Anderson paid')).toBe(
      `${BLANKED}Anderson paid`
    );
    expect(blankBankDetails('ibande88 3704 0044 0532 0130 00 paid')).toBe(
      `iban${BLANKED} paid`
    );
  });

  it.each([
    ['Konto 1234567890 BLZ 37040044', `Konto ${BLANKED} BLZ ${BLANKED}`],
    ['Kto.-Nr.: 532 013 000, paid', `Kto.-Nr.: ${BLANKED}, paid`],
    ['account no. 0532013000 closed', `account no. ${BLANKED} closed`],
    ['IBAN: 89 3704 0044 0532 0130 00', `IBAN: ${BLANKED}`],
  ])('removes the announced number of %s', (text, clean) => {
    expect(blankBankDetails(text)).toBe(clean);
    expect(blankBankDetails(clean)).toBe(clean);
  });

  it('leaves the rest of a field for a number, or nothing', () => {
    const iban = 'DE89 3704 0044 0532 0130 00';
    expect(withoutBankDetails('06393-26')).toBe('06393-26');
    expect(withoutBankDetails(iban)).toBeNull();
    expect(withoutBankDetails(`IBAN: ${iban}`)).toBeNull();
    expect(withoutBankDetails(`06393-26 ${iban}`)).toBe('06393-26');
    // Cut off by the length of the field.
    expect(withoutBankDetails('DE89370400440532013')).toBeNull();
  });

  it.each([
    'account checked on 05.10.2026',
    'Konto 12.345,67 EUR',
    'Refund to the account 12 345678 A 123',
    'case 12 345678 A 123',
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
