import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const form = vi.hoisted(() => ({ now: {} as Record<string, unknown> }));
vi.mock('@/hooks/useEligibilityCheck', () => ({
  useEligibilityCheck: () => ({
    formData: form.now,
    answers: form.now,
    updateFormData: () => {},
    flowType: '3-step',
    geoCountry: null,
    step: 'countries',
    currentStep: 0,
    canProceed: () => true,
    goToNextStep: () => {},
    goToPreviousStep: () => {},
  }),
}));
import CitizenshipStep from './CitizenshipStep';

// The test build needs React in scope; Next.js adds it by itself.
vi.stubGlobal('React', React);

const asks = (now: Record<string, unknown>) => {
  form.now = { secondCitizenship: '', showSecondCitizenship: false, ...now };
  return renderToStaticMarkup(React.createElement(CitizenshipStep)).includes(
    'Second citizenship'
  );
};

it('asks for a second citizenship only where it can change the refusal', () => {
  expect(asks({ citizenship: 'US', residence: 'IN' })).toBe(true);
  expect(asks({ citizenship: 'IN', residence: 'IN' })).toBe(false);
  expect(asks({ citizenship: 'FR', residence: 'IN' })).toBe(false);
  expect(asks({ citizenship: 'US', residence: 'US' })).toBe(false);
  expect(asks({ citizenship: '', residence: 'IN' })).toBe(false);
});

it('keeps showing one that was given: nothing unseen decides', () => {
  const given = { secondCitizenship: 'IN', showSecondCitizenship: true };
  expect(asks({ citizenship: 'US', residence: 'IN', ...given })).toBe(true);
  expect(asks({ citizenship: 'US', residence: 'US', ...given })).toBe(true);
});
