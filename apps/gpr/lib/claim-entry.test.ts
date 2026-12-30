import { describe, expect, it } from 'vitest';
import { claimEntry, newClaimPath, signInPath } from './claim-entry';

describe('where a claim start came from', () => {
  it('reads the two known values only', () => {
    expect(claimEntry('?from=email')).toBe('email');
    expect(claimEntry('?from=account&x=1')).toBe('account');
    expect(claimEntry('?from=staff')).toBeUndefined();
    expect(claimEntry('')).toBeUndefined();
  });

  it('the button of the claims page says account, or e-mail after its link', () => {
    expect(newClaimPath('')).toBe('/claims/new?from=account');
    expect(newClaimPath('?utm_source=x')).toBe('/claims/new?from=account');
    expect(newClaimPath('?from=email')).toBe('/claims/new?from=email');
  });

  it('is kept through the sign-in', () => {
    expect(signInPath('/claims', '?from=email')).toBe(
      '/auth?redirect=%2Fclaims%3Ffrom%3Demail'
    );
    expect(signInPath('/claims/new', '')).toBe(
      '/auth?redirect=%2Fclaims%2Fnew'
    );
  });
});
