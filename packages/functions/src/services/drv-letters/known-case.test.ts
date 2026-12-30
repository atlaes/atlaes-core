import { describe, expect, it } from 'vitest';
import { extractLetterFields } from '../law-firm-letters/extract';
import { SPECIMEN_LETTERS } from '../law-firm-letters/specimens';
import { checkKnownCase } from './known-case';

const sharma = {
  claimId: 'sharma',
  firstName: 'Anita',
  lastName: 'Sharma',
  vsnr: '10 140388 S 501',
  svNummer: null,
  lawFirmRef: null,
  insured: null,
} as any;
const okafor = {
  ...sharma,
  claimId: 'okafor',
  firstName: 'Joseph',
  lastName: 'Okafor',
  vsnr: '45020790O213',
};
const check = (
  key: keyof typeof SPECIMEN_LETTERS,
  known: string,
  all = [sharma, okafor]
) => {
  const { text } = SPECIMEN_LETTERS[key];
  return checkKnownCase(text, extractLetterFields(text), known, all);
};

describe('a letter handed in for a case', () => {
  it('needs two details of that case in the letter', () => {
    expect(check('refundDecision', 'sharma')).toMatchObject({ ok: true });
    expect(check('nameOnly', 'sharma')).toMatchObject({
      ok: false,
      reason: 'name_only',
    });
    const numberOnly = checkKnownCase(
      `Versicherungsnummer: ${sharma.vsnr}`,
      extractLetterFields(`Versicherungsnummer: ${sharma.vsnr}`),
      'sharma',
      [sharma, okafor]
    );
    expect(numberOnly.ok).toBe(false);
  });

  it('is not confirmed by a name two clients share', () => {
    const namesake = {
      ...sharma,
      claimId: 'namesake',
      vsnr: '11 010190 S 999',
    };
    expect(check('nameOnly', 'sharma', [sharma, namesake]).ok).toBe(false);
  });

  it('is not confirmed by a letter that names nobody', () => {
    expect(check('other', 'sharma')).toMatchObject({
      ok: false,
      reason: 'known_case_unconfirmed',
    });
  });

  it('is refused when the letter belongs to somebody else', () => {
    const wrong = check('refundDecision', 'okafor');
    expect(wrong).toMatchObject({ ok: false, reason: 'conflict' });
    expect(wrong.candidates).toEqual(['sharma']);
    // Also when the other person has no case here.
    expect(check('refundDecision', 'okafor', [okafor]).ok).toBe(false);
  });

  it('is refused when the name fits and the number does not', () => {
    const other = { ...sharma, vsnr: '11 010190 S 999' };
    expect(check('refundDecision', 'sharma', [other]).ok).toBe(false);
  });
});
