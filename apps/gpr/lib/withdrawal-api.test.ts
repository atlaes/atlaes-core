import { describe, expect, it } from 'vitest';
import {
  apiErrorMessage,
  declarationParagraphs,
  formatContractDate,
  pickWithdrawalClaim,
} from './withdrawal-api';
import { FOOTER_LEGAL } from '@/content/site';

describe('pickWithdrawalClaim', () => {
  it('takes the newest DRV refund claim, ignoring other case types', () => {
    expect(
      pickWithdrawalClaim([
        {
          id: 'old',
          caseType: 'drv_refund',
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'bav',
          caseType: 'bav_cashout',
          createdAt: '2026-11-01T00:00:00Z',
        },
        {
          id: 'new',
          caseType: 'drv_refund',
          createdAt: '2026-06-01T00:00:00Z',
        },
      ])
    ).toBe('new');
  });

  it('counts a claim without a case type as GPR, and returns null for none', () => {
    expect(
      pickWithdrawalClaim([{ id: 'legacy', createdAt: '2025-05-05T00:00:00Z' }])
    ).toBe('legacy');
    expect(
      pickWithdrawalClaim([
        {
          id: 'vbl',
          caseType: 'vbl_refund',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ])
    ).toBeNull();
    expect(pickWithdrawalClaim([])).toBeNull();
  });
});

describe('withdrawal screen helpers', () => {
  it('splits the stored declaration into its paragraphs', () => {
    expect(
      declarationParagraphs('I hereby withdraw.\n\nSecond part.\n\n')
    ).toEqual(['I hereby withdraw.', 'Second part.']);
  });

  it('formats the contract date in Berlin time, or a dash', () => {
    expect(formatContractDate('2026-03-11T23:30:00Z')).toBe('12 Mar 2026');
    expect(formatContractDate(null)).toBe('—');
    expect(formatContractDate('not a date')).toBe('—');
  });

  it('reads the API error message', () => {
    expect(
      apiErrorMessage({ response: { data: { error: 'Already withdrawn' } } })
    ).toBe('Already withdrawn');
    expect(apiErrorMessage(new Error('network'))).toBe('');
  });

  it('links the withdrawal page from the footer', () => {
    expect(FOOTER_LEGAL).toContainEqual({
      label: 'Withdraw from contract here',
      href: '/withdraw-contract',
    });
  });
});
