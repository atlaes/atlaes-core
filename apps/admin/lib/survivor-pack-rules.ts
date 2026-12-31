/** What a field of the DRV pack data means on a surviving-spouse claim. */
export interface PackDataWords {
  vsnr: string;
  leftGermany: string;
  street: string;
  /** Next to the number the client typed. */
  typed: string;
  notTyped: string;
  sex: string;
  months: string;
  /** Above the form; null: nothing to say. */
  note: string | null;
}

/** The late spouse is the insured person once the pack is built here. */
export const packDataWords = (lateSpouseIsInsured?: boolean): PackDataWords =>
  lateSpouseIsInsured
    ? {
        vsnr: 'Late spouse: insurance number (VSNR)',
        leftGermany: 'Late spouse: left Germany on',
        street: 'Late spouse: last German street',
        typed: 'Client typed for the late spouse',
        notTyped: 'The client did not give one for the late spouse',
        sex: 'Sex of the client (V0901 section 3)',
        months:
          'The late spouse’s. From 60 months a refund may not be possible: ask the law firm.',
        note: 'Surviving spouse: the late spouse is the insured person. The insurance number, the contribution time, the date of leaving Germany and the last German address are the late spouse’s; the sex is the client’s. What the client entered about themselves is never used here: an empty field is missing for the pack.',
      }
    : {
        vsnr: 'Insurance number (VSNR)',
        leftGermany: 'Left Germany on',
        street: 'Last German street',
        typed: 'Client typed',
        notTyped: 'The client did not give one',
        sex: 'Sex (V0901)',
        months:
          'From 60 months a Willenserklärung is added for non-agreement states.',
        note: null,
      };

/** The line above the late spouse's details. */
export const survivorPackLine = (byHand?: boolean): string =>
  byHand === false
    ? 'The survivor pack is built from these details: V0901 with 1.2 and sections 3 and 9, the late spouse as the insured person.'
    : 'The survivor pack is prepared by hand: V0901 with 1.2 and sections 3 and 9, the late spouse as the insured person.';

export type YesNo = '' | 'yes' | 'no';
export const toYesNo = (v: boolean | null): YesNo =>
  v === null ? '' : v ? 'yes' : 'no';
export const fromYesNo = (v: YesNo): boolean | null =>
  v === '' ? null : v === 'yes';
