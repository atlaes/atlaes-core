/**
 * Filter rules of the staff admin's Eligibility leads screen
 * (apps/admin/lib/eligibility-leads-filters.ts; that app has no runner).
 */
import { describe, expect, it } from 'vitest';
import {
  changeQuery,
  changeTab,
  NO_FILTERS,
  signupCountsNote,
} from '../../../../../apps/admin/lib/eligibility-leads-filters';

const query = {
  type: 'review' as const,
  search: 'sharma',
  from: '2026-06-01',
  to: '2026-06-30',
  source: 'partner:creet',
  status: 'open',
  page: 4,
};

describe('eligibility leads screen', () => {
  it('starts at page 1 after any change but the page', () => {
    expect(changeQuery(query, { source: '' })).toEqual({
      ...query,
      source: '',
      page: 1,
    });
    expect(changeQuery(query, { page: 5 })).toEqual({ ...query, page: 5 });
    expect(changeQuery(query, NO_FILTERS)).toEqual({
      type: 'review',
      ...NO_FILTERS,
    });
  });

  it('carries search, dates and source to another tab, not the status', () => {
    expect(changeTab(query, 'signup')).toEqual({
      ...query,
      type: 'signup',
      status: '',
      page: 1,
    });
  });

  it('says what the sign-up numbers count and what is only under All', () => {
    const base = signupCountsNote({ registered: 2, order_placed: 1 });
    expect(base).toContain('“Order placed” counts orders');
    expect(base).toContain('sign-up records');
    expect(base).not.toContain('Only under All');
    expect(signupCountsNote({ no_account: 3 })).toMatch(
      /Only under All: 3 did not open the sign-in link yet\.$/
    );
    expect(signupCountsNote({ no_account: 3, ended: 1 })).toMatch(
      /sign-in link yet, 1 stopped before an order\.$/
    );
  });
});
