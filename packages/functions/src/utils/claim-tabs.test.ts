import { describe, expect, it } from 'vitest';
import {
  CLAIM_TABS,
  claimTabOf,
  claimTabQuery,
  payoutHref,
  releaseOfHash,
} from '../../../../apps/admin/lib/claim-tabs';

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
    expect(claimTabOf('internal-reviews', null)).toBe('overview');
    expect(claimTabOf('review', null)).toBe('documents');
    expect(claimTabOf('client-emails', null)).toBe('communication');
    expect(claimTabOf('payout', null)).toBe('payout');
    // Also when the address still names the tab of before.
    expect(claimTabOf('tasks', 'history')).toBe('overview');
  });

  it('a payout link opens Refund & payout at that payout', () => {
    const href = payoutHref('c1', 'r1');
    expect(href).toBe('/claims/c1?tab=payout#release-r1');
    expect(claimTabOf('release-r1', 'overview')).toBe('payout');
    expect(releaseOfHash('release-r1')).toBe('r1');
    expect(releaseOfHash('release-')).toBeNull();
    expect(releaseOfHash('payout')).toBeNull();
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
