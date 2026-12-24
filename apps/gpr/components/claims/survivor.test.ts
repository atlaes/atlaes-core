import { describe, expect, it } from 'vitest';
import { formatDayMonthYear, issueDateError } from '@/lib/survivor';
import { stepsFor } from '@/lib/stores/claims-store';

describe('surviving spouse wizard', () => {
  it('asks for the late spouse first and skips the own-route steps', () => {
    expect(stepsFor('surviving_spouse')).toEqual([
      'claimType',
      'lateSpouse',
      'passportUpload',
      'currentAddress',
      'marriageCertificate',
      'bankDetails',
      'signDocuments',
      'identityConfirmationForm',
      'reviewInformation',
      'finalConfirmation',
    ]);
    expect(stepsFor('own_refund')).toContain('lastAddressInGermany');
    expect(stepsFor(null)).toEqual(stepsFor('own_refund'));
  });

  it('needs a marriage certificate issued after the death', () => {
    expect(issueDateError('2025-12-01', '2025-11-03')).toBeNull();
    expect(issueDateError('', '2025-11-03')).toBeNull();
    const error = issueDateError('2025-11-03', '2025-11-03');
    expect(error).toContain('not your wedding date');
    expect(error).toContain('on or before 3 Nov 2025');
    expect(formatDayMonthYear('2025-08-12')).toBe('12 Aug 2025');
  });
});
