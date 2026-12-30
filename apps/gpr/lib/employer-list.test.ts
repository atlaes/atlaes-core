import { describe, expect, it } from 'vitest';
import {
  MAX_EMPLOYERS,
  canAddRow,
  employerRows,
  filledRows,
  removeRow,
  setRow,
} from './employer-list';

describe('employer question', () => {
  it('starts with one row, or with what the claim has', () => {
    expect(employerRows(undefined)).toEqual(['']);
    expect(employerRows({ employerNames: [], employerName: null })).toEqual([
      '',
    ]);
    expect(employerRows({ employerName: 'SAP SE' })).toEqual(['SAP SE']);
    expect(
      employerRows({ employerNames: ['A', 'B'], employerName: 'A' })
    ).toEqual(['A', 'B']);
  });

  it('changes and removes one row, keeping one to type in', () => {
    expect(setRow(['A', 'B'], 1, 'C')).toEqual(['A', 'C']);
    expect(removeRow(['A', 'B'], 0)).toEqual(['B']);
    expect(removeRow(['A'], 0)).toEqual(['']);
  });

  it('offers another row when the others are filled, up to the limit', () => {
    expect(canAddRow([''])).toBe(false);
    expect(canAddRow(['A', ' '])).toBe(false);
    expect(canAddRow(['A'])).toBe(true);
    expect(canAddRow(Array(MAX_EMPLOYERS).fill('A'))).toBe(false);
  });

  it('saves the filled rows only; none is a valid answer', () => {
    expect(filledRows([' A ', '', 'B'])).toEqual(['A', 'B']);
    expect(filledRows([''])).toEqual([]);
  });
});
