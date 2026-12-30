import { describe, expect, it } from 'vitest';
import { lastCompletedStep } from './signup-status';

describe('lastCompletedStep', () => {
  it('is the furthest step of the wizard, not the last key saved', () => {
    expect(
      lastCompletedStep('own_refund', {
        bankDetails: true,
        claimType: true,
        passportUpload: true,
      })
    ).toEqual({ key: 'bankDetails', label: 'Bank details' });
  });

  it('follows the order of the surviving-spouse intake', () => {
    expect(
      lastCompletedStep('surviving_spouse', {
        claimType: true,
        currentAddress: true,
        marriageCertificate: true,
      })?.label
    ).toBe('Marriage certificate');
  });

  it('ignores steps marked incomplete again', () => {
    expect(
      lastCompletedStep('own_refund', { claimType: true, bankDetails: false })
        ?.key
    ).toBe('claimType');
    expect(lastCompletedStep(null, {})).toBeNull();
    expect(lastCompletedStep(null, null)).toBeNull();
  });
});
