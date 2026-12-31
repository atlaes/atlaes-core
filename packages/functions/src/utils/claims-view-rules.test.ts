/** Views and filters of the Claims page; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  CLAIMS_START_VIEW,
  CLAIM_TABS,
  OLD_VIEWS,
  changed,
  claimsPageUrl,
  claimsQuery,
  filterChips,
  otherCaseOwner,
  parseClaimsPage,
  sortOf,
  switchTab,
  toggleSort,
  waitingOnLabel,
} from '../../../../apps/admin/lib/claims-view-rules';
import { CLAIM_VIEWS } from '../services/claims-list/rule';

const page = (query = '') => parseClaimsPage(new URLSearchParams(query));
/** What is asked beside the page and the order. */
const asked = (query: string) => {
  const {
    page: _p,
    limit: _l,
    sort: _s,
    dir: _d,
    ...rest
  } = claimsQuery(page(query));
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v));
};

describe('Claims page', () => {
  it('has the seven views of the handover', () => {
    expect(CLAIM_TABS.map((t) => t.label)).toEqual([
      'All claims',
      'Preparation',
      'Waiting for eligibility',
      'With Vividius',
      'With DRV',
      'Payout',
      'Closed',
    ]);
  });

  it('opens on the work list staff always saw first', () => {
    expect(CLAIMS_START_VIEW).toBe('needs-ops');
    expect(page()).toEqual(page('view=needs-ops'));
    expect(asked('')).toEqual({ status: 'submitted' });
    // An unknown name too, as before; a filter alone is taken as it is.
    expect(asked('view=nonsense')).toEqual({ status: 'submitted' });
    expect(asked('view=constructor')).toEqual({ status: 'submitted' });
    expect(asked('product=bav_cashout')).toEqual({ caseType: 'bav_cashout' });
  });

  it('"All claims" stays open after a reload', () => {
    const all = switchTab(changed(page(), { status: '' }), 'all');
    expect(claimsPageUrl(all)).toBe('/claims?view=all');
    expect(asked('view=all')).toEqual({});
  });

  it('asks the server for views it knows', () => {
    for (const { key } of CLAIM_TABS)
      if (key !== 'all') expect(CLAIM_VIEWS).toContain(key);
    expect(asked('view=payout')).toEqual({ view: 'payout' });
  });

  it('old links find what they always found', () => {
    expect(asked('view=needs-ops')).toEqual({ status: 'submitted' });
    expect(asked('view=to-check')).toEqual({ reviewStatus: 'open' });
    expect(asked('view=on-hold')).toEqual({ submissionHold: 'any' });
    expect(asked('view=processing')).toEqual({ status: 'processing' });
    expect(asked('view=law-firm')).toEqual({ handlingRoute: 'law_firm' });
    expect(asked('view=bav')).toEqual({ caseType: 'bav_cashout' });
    expect(asked('view=drv')).toEqual({ caseType: 'drv_refund' });
    expect(asked('view=all')).toEqual({});
    // No old name means something new.
    for (const { key } of CLAIM_TABS) expect(OLD_VIEWS).not.toHaveProperty(key);
  });

  it('an old filter can be removed again', () => {
    const cleared = changed(page('view=needs-ops'), { status: '' });
    expect(claimsPageUrl(cleared)).toBe('/claims?view=all');
  });

  it('keeps its state in the address', () => {
    const state = page('view=office&office=bund&owner=none&q=a%20b&page=3');
    expect(state).toMatchObject({ view: 'office', office: 'bund', page: 3 });
    expect(page(claimsPageUrl(state).split('?')[1])).toEqual(state);
    expect(page('page=-2').page).toBe(1);
    expect(changed(state, { office: '' }).page).toBe(1);
  });

  it('takes the filters along to another view, not those of one view', () => {
    const next = switchTab(page('view=closed&closed=rejected&owner=x'), 'all');
    expect(next).toMatchObject({ view: 'all', closed: '', owner: 'x' });
    // Left in an address by hand: not sent for another view.
    expect(asked('view=payout&closed=rejected&intake=only')).toEqual({
      view: 'payout',
    });
  });

  it('tells the kinds of hold apart', () => {
    expect(asked('hold=payout')).toEqual({ hold: 'payout' });
    expect(asked('hold=correction')).toEqual({ hold: 'correction' });
    expect(asked('hold=awaiting_provider_data')).toEqual({
      submissionHold: 'awaiting_provider_data',
    });
  });

  it('sorts work by its next date', () => {
    expect(sortOf(page())).toEqual({ sort: 'createdAt', dir: 'desc' });
    expect(sortOf(page('view=payout'))).toEqual({ sort: 'next', dir: 'asc' });
    const once = toggleSort(page('view=payout'), 'updatedAt');
    expect(sortOf(once)).toEqual({ sort: 'updatedAt', dir: 'desc' });
    expect(sortOf(toggleSort(once, 'updatedAt')).dir).toBe('asc');
    expect(sortOf(toggleSort(page('view=payout'), 'next')).dir).toBe('desc');
  });

  it('names the filters in use', () => {
    const chips = filterChips(
      page('view=on-hold&office=bund&owner=none&closed=rejected'),
      {
        status: {},
        product: {},
        submissionHold: {},
        offices: [{ key: 'bund', label: 'DRV Bund' }],
        owners: [],
      }
    );
    expect(chips.map((c) => c.label)).toEqual([
      'DRV Bund',
      'Nobody assigned',
      'Any submission hold',
    ]);
    expect(chips[0].clear).toEqual({ office: '' });
  });

  it('says who has to act, in the words of the service', () => {
    const office = { waitingOn: 'office' as const };
    expect(waitingOnLabel(office, 'drv_refund')).toBe('Pension office');
    expect(waitingOnLabel(office, 'bav_cashout')).toBe('Provider');
    expect(waitingOnLabel({ waitingOn: null }, 'drv_refund')).toBeNull();
  });

  it('shows the case owner only when it is somebody else', () => {
    const a = { key: 'a', label: 'A' };
    const b = { key: 'b', label: 'B' };
    const next = {
      title: 'x',
      date: '2027-01-01',
      overdue: false,
      urgent: false,
      owner: a,
    };
    expect(otherCaseOwner({ next, caseOwner: a })).toBeNull();
    expect(otherCaseOwner({ next, caseOwner: b })).toBe('B');
    expect(otherCaseOwner({ next: null, caseOwner: b })).toBe('B');
  });
});
