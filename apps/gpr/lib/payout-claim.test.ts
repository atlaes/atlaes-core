import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimInQuery, withClaim } from './payout-claim';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('the refund of a link', () => {
  it('is read from the query and kept in the way back after a sign-in', () => {
    expect(claimInQuery(`?claim=${A}`)).toBe(A);
    expect(claimInQuery('?claim=1')).toBeNull();
    expect(claimInQuery('')).toBeNull();
    expect(withClaim('/account/payout/review', A)).toBe(
      `/account/payout/review?claim=${A}`
    );
    expect(withClaim('/x?a=1', A)).toBe(`/x?a=1&claim=${A}`);
    expect(withClaim('/account/payout', null)).toBe('/account/payout');
  });
});

describe('the refund shown in a tab', () => {
  const store = new Map<string, string>();
  const location = { search: '' };
  beforeEach(() => {
    vi.resetModules();
    store.clear();
    location.search = '';
    vi.stubGlobal('window', { location });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('stays the one of the link on the next screens, until another link', async () => {
    const m = await import('./payout-claim');
    expect(m.currentPayoutClaim()).toBeNull();
    location.search = `?claim=${A}`;
    expect(m.currentPayoutClaim()).toBe(A);
    location.search = '';
    expect(m.currentPayoutClaim()).toBe(A);
    location.search = `?claim=${B}`;
    expect(m.currentPayoutClaim()).toBe(B);
  });

  it('stays the one the server opened, until a link names another', async () => {
    const m = await import('./payout-claim');
    m.keepPayoutClaim(A);
    expect(m.currentPayoutClaim()).toBe(A);
    location.search = `?claim=${B}`;
    expect(m.currentPayoutClaim()).toBe(B);
  });

  it('is dropped when the server does not know it, link or not', async () => {
    const m = await import('./payout-claim');
    location.search = `?claim=${A}`;
    expect(m.currentPayoutClaim()).toBe(A);
    m.dropPayoutClaim(A);
    expect(m.currentPayoutClaim()).toBeNull();
    expect(store.size).toBe(0);
  });

  it('can be left for the refund of the account and opened again', async () => {
    const m = await import('./payout-claim');
    location.search = `?claim=${A}`;
    expect(m.currentPayoutClaim()).toBe(A);
    location.search = '';
    m.leavePayoutClaim(A);
    expect(m.currentPayoutClaim()).toBeNull();
    location.search = `?claim=${A}`;
    expect(m.currentPayoutClaim()).toBe(A);
  });
});
