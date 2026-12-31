import { describe, expect, it } from 'vitest';
import { suggest, wantsPrefill } from './claim-prefill';

describe('suggestions in the claim form', () => {
  it('fill an empty field and nothing else', () => {
    const form = { country: '', city: 'Manila' };
    expect(suggest(form, 'country', 'PH', false)).toEqual({
      country: 'PH',
      city: 'Manila',
    });
    const saved = { country: 'US', city: '' };
    expect(suggest(saved, 'country', 'PH', false)).toBe(saved);
    expect(suggest(form, 'country', undefined, false)).toBe(form);
    // The client emptied it, or a reloaded claim did: theirs to fill.
    expect(suggest(form, 'country', 'PH', true)).toBe(form);
  });

  it('are for a draft refund of the client’s own contributions', () => {
    const claim = {
      id: 'c',
      status: 'draft',
      claimType: 'own_refund',
    } as const;
    expect(wantsPrefill(claim)).toBe(true);
    expect(wantsPrefill({ ...claim, claimType: 'surviving_spouse' })).toBe(
      false
    );
    expect(wantsPrefill({ ...claim, status: 'submitted' })).toBe(false);
    expect(wantsPrefill(undefined)).toBe(false);
  });
});
