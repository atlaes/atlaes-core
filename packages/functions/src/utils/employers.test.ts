import { describe, expect, it } from 'vitest';
import { cleanNames, employerPatch, employersOf } from './employers';

const gpr = (...employerNames: string[]) => ({
  caseType: 'drv_refund',
  employerNames,
});

describe('employers of a claim', () => {
  it('keeps the text and the order, without blanks and repeats', () => {
    expect(
      cleanNames(['  Muster  GmbH ', '', 'Amazon', 'muster gmbh', ' '])
    ).toEqual(['Muster GmbH', 'Amazon']);
  });

  it('puts the first name in the single field', () => {
    expect(
      employerPatch(gpr(), { employerNames: ['Randstad', 'SAP SE'] })
    ).toEqual({
      employerNames: ['Randstad', 'SAP SE'],
      employerName: 'Randstad',
    });
  });

  it('clears both when the question is left empty', () => {
    expect(employerPatch(gpr('SAP SE'), { employerNames: [''] })).toEqual({
      employerNames: [],
      employerName: null,
    });
  });

  it('a save of the single field replaces the first name only', () => {
    expect(
      employerPatch(gpr('SAP SE', 'Adecco'), { employerName: 'Zolar' })
    ).toEqual({ employerNames: ['Zolar', 'Adecco'], employerName: 'Zolar' });
  });

  it('leaves company pension claims and other saves alone', () => {
    expect(
      employerPatch(
        { caseType: 'bav_cashout', employerNames: [] },
        { employerName: 'SAP SE' }
      )
    ).toEqual({});
    expect(employerPatch(gpr('SAP SE'), {})).toEqual({});
  });

  it('shows the single field of an older claim', () => {
    expect(employersOf({ employerName: 'SAP SE', employerNames: [] })).toEqual([
      'SAP SE',
    ]);
    expect(employersOf({ employerName: null, employerNames: null })).toEqual(
      []
    );
  });
});
