import type {
  EligibilityLeadKind,
  EligibilityLeadQuery,
} from './eligibility-leads-api';

/**
 * Filter rules of the Eligibility leads screen, without React. Tested from
 * packages/functions (eligibility-leads-filters.test.ts); this app has no
 * test runner.
 */

export const NO_FILTERS: Omit<EligibilityLeadQuery, 'type'> = {
  search: '',
  from: '',
  to: '',
  source: '',
  status: '',
  page: 1,
};

/** Any change but the page itself starts at page 1 again. */
export const changeQuery = (
  query: EligibilityLeadQuery,
  change: Partial<EligibilityLeadQuery>
): EligibilityLeadQuery => ({ ...query, page: 1, ...change });

/** Search, dates and source carry over; a status belongs to its tab. */
export const changeTab = (
  query: EligibilityLeadQuery,
  type: EligibilityLeadKind
): EligibilityLeadQuery => changeQuery(query, { type, status: '' });

/**
 * What the numbers on the sign-up filters count, and the records under
 * "All" that none of the four statuses describes.
 */
export function signupCountsNote(counts: Record<string, number>): string {
  const other = [
    counts.no_account
      ? `${counts.no_account} did not open the sign-in link yet`
      : null,
    counts.ended ? `${counts.ended} stopped before an order` : null,
  ].filter(Boolean);
  return [
    '“Order placed” counts orders. The other numbers count sign-up records, so one person can be counted more than once.',
    other.length ? `Only under All: ${other.join(', ')}.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}
