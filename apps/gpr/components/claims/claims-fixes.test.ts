import { describe, expect, it } from 'vitest';
import { resolveCurrency, searchCurrencies } from './CurrencyCombobox';
import { useClaimsStore } from '@/lib/stores/claims-store';
import { claimNumber } from '@/lib/claims-api';

describe('tester run 21 Dec 2026', () => {
  it('currency search by code or name; a full label resolves', () => {
    expect(searchCurrencies('aud')[0]).toBe('AUD');
    expect(searchCurrencies('austr')).toContain('AUD');
    expect(searchCurrencies('peso')).toContain('PHP');
    expect(searchCurrencies('').length).toBeGreaterThan(150);
    expect(resolveCurrency('php')).toBe('PHP');
    expect(resolveCurrency('AUD · Australian dollar')).toBe('AUD');
    expect(resolveCurrency('australian dollar')).toBe('AUD');
    expect(resolveCurrency('Austr')).toBeNull();
  });

  it('Edit on the review page returns there after the edited step', () => {
    const s = useClaimsStore.getState();
    s.goToStep('reviewInformation');
    s.editFromReview('currentAddress');
    expect(useClaimsStore.getState().currentStep).toBe('currentAddress');
    useClaimsStore.getState().goToNextStep();
    expect(useClaimsStore.getState().currentStep).toBe('reviewInformation');
    // Without Edit: the usual next step.
    useClaimsStore.getState().goToStep('currentAddress');
    useClaimsStore.getState().goToNextStep();
    expect(useClaimsStore.getState().currentStep).toBe('germanSocialInsurance');
  });

  it('claim number: the id’s first 8 characters', () => {
    expect(claimNumber('1a2b3c4d-0000-4000-8000-000000000000')).toBe(
      '1A2B3C4D'
    );
  });
});
