import { describe, expect, it } from 'vitest';
import {
  CLAIM_TABS,
  claimTabOf,
  claimTabQuery,
  panelId,
  releaseOfHash,
  tabOfElement,
} from '../../../../apps/admin/lib/claim-tabs';
import { payoutHref } from '../../../../apps/admin/lib/payout-detail-rules';

describe('tabs of the claim page', () => {
  it('are the six of the handover, Overview first', () => {
    expect(CLAIM_TABS.map((t) => t.label)).toEqual([
      'Overview',
      'Client details',
      'Documents & application',
      'Communication',
      'Refund & payout',
      'History',
    ]);
    expect(claimTabOf('', null)).toBe('overview');
    expect(claimTabOf('', 'unknown')).toBe('overview');
    expect(claimTabOf('constructor', null)).toBe('overview');
    expect(claimTabOf('', 'history')).toBe('history');
  });

  it('a link to a section opens the tab the section is on', () => {
    expect(claimTabOf('tasks', null)).toBe('overview');
    expect(claimTabOf('dates', null)).toBe('overview');
    // Also with ?askLetter=<letter id>, which is no tab.
    expect(claimTabOf('client-requests', null)).toBe('documents');
    expect(claimTabOf('forwarded', null)).toBe('documents');
    expect(claimTabOf('client-files', null)).toBe('communication');
    expect(claimTabOf('internal-reviews', null)).toBe('overview');
    expect(claimTabOf('privacy', null)).toBe('client');
    expect(claimTabOf('review', null)).toBe('documents');
    expect(claimTabOf('eligibility', null)).toBe('documents');
    expect(claimTabOf('order', null)).toBe('documents');
    expect(claimTabOf('pack-versions', null)).toBe('documents');
    expect(claimTabOf('client-emails', null)).toBe('communication');
    expect(claimTabOf('payout', null)).toBe('payout');
    // Also when the address still names the tab of before.
    expect(claimTabOf('tasks', 'history')).toBe('overview');
  });

  it('the row of a payout is on Refund & payout', () => {
    expect(claimTabOf('release-r1', 'overview')).toBe('payout');
    expect(releaseOfHash('release-r1')).toBe('r1');
    expect(releaseOfHash('release-')).toBeNull();
    expect(releaseOfHash('payout')).toBeNull();
  });

  it('the link of the payout list opens Refund & payout', () => {
    const href = payoutHref({ claimId: 'c1', releaseId: 'r1' });
    expect(claimTabOf(href.split('#')[1], null)).toBe('payout');
    expect(claimTabOf('payout-r1', null)).toBe('payout');
    expect(claimTabOf('payout-r1', 'history')).toBe('payout');
    expect(releaseOfHash('payout-r1')).toBe('r1');
    expect(claimTabOf('payout-', null)).toBe('overview');
  });

  it('any other section opens the tab it is found on', () => {
    // A section inside the panel of a tab, as the browser would answer.
    const inside = (id: string | null) => ({
      closest: (selector: string) => {
        expect(selector).toBe('[id^="claim-panel-"]');
        return id === null ? null : ({ id } as Element);
      },
    });
    expect(tabOfElement(inside(panelId('communication')))).toBe(
      'communication'
    );
    expect(tabOfElement(inside(null))).toBeNull();
    expect(tabOfElement(inside('claim-panel-other'))).toBeNull();
    expect(tabOfElement(null)).toBeNull();

    // Not on the page yet: ?tab= counts. Found: the section counts.
    expect(claimTabOf('call-log', 'history')).toBe('history');
    expect(claimTabOf('call-log', 'history', 'communication')).toBe(
      'communication'
    );
  });

  it('keeps the task of "Save and next" when another tab is selected', () => {
    const q = new URLSearchParams(
      claimTabQuery('task=t1&from=tab%3Dteam&tab=overview', 'payout')
    );
    expect(Object.fromEntries(q)).toEqual({
      task: 't1',
      from: 'tab=team',
      tab: 'payout',
    });
  });
});
