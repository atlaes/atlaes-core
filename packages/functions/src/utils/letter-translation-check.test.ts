import { describe, expect, it } from 'vitest';
import {
  amountsOf,
  datesOf,
  lostInTranslation,
  referencesOf,
} from './letter-translation-check';

describe('facts of a translated page', () => {
  it('reads dates in both spellings', () => {
    for (const s of [
      '01.02.2027',
      '1. Februar 2027',
      '1 February 2027',
      'February 1st, 2027',
      '2027-02-01',
    ])
      expect([...datesOf(s)]).toEqual(['2027-02-01']);
  });

  it('reads amounts in both spellings', () => {
    for (const s of ['1.234,56 EUR', 'EUR 1,234.56', '€1,234.56', '1 234,56 €'])
      expect([...amountsOf(s)]).toEqual([123456]);
    expect([...amountsOf('900 Euro')]).toEqual([90000]);
  });

  const original =
    'Bitte senden Sie den Vordruck V0900 im Original und unterschrieben bis zum 15.01.2027. Betrag 1.234,56 EUR. Versicherungsnummer 11 010190 Q 501.';
  const good =
    'Please send form V0900 as an original and signed by 15 January 2027. Amount EUR 1,234.56. Insurance number 11010190Q501.';

  it('accepts a complete translation', () => {
    expect(lostInTranslation(original, good)).toEqual([]);
  });

  it.each([
    ['15 January 2027', '16 January 2027', /date 2027-01-15/],
    ['1,234.56', '1,243.56', /amount EUR 1234.56/],
    ['V0900', 'V0901', /form number V0900/],
    ['Q501', 'Q502', /reference number/],
    [' and signed', '', /signature/],
    [' as an original', '', /original documents/],
  ])('finds what is lost: %s', (from, to, expected) => {
    const lost = lostInTranslation(original, good.replace(from, to));
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatch(expected);
  });

  it('never repeats a reference number in its message', () => {
    expect(referencesOf(original)).toContain('11010190Q501');
    expect(lostInTranslation(original, 'x').join()).not.toMatch(/0190/);
  });
});
