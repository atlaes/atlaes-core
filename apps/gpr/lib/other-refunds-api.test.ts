import { describe, expect, it } from 'vitest';
import {
  checkLink,
  chipKind,
  homeSection,
  type OtherRefunds,
} from './other-refunds-api';

const data = (over: Partial<OtherRefunds> = {}) =>
  ({
    card: { title: 't', paragraphs: [] },
    later: false,
    checks: [],
    ...over,
  }) as unknown as OtherRefunds;
const account = {
  stage: 'submitted' as const,
  closed: false,
  stopped: false,
  updatesEnded: false,
};

describe('other refunds on the home page', () => {
  it('invites, then one line after "Maybe later"', () => {
    expect(homeSection(data(), account)).toBe('card');
    expect(homeSection(data({ later: true }), account)).toBe('later');
    expect(homeSection(null, account)).toBeNull();
    expect(homeSection(data({ card: null }), account)).toBeNull();
  });

  it('never invites beside a decision or a payout', () => {
    for (const stage of ['decision', 'payout'] as const) {
      expect(homeSection(data(), { ...account, stage })).toBeNull();
      expect(
        homeSection(data({ checks: [{}] as never }), { ...account, stage })
      ).toBe('checks');
    }
    expect(
      homeSection(data(), { ...account, stage: 'payout', updatesEnded: true })
    ).toBe('card');
    expect(homeSection(data(), { ...account, stopped: true })).toBeNull();
  });

  it('asks for documents only when some are missing', () => {
    expect(checkLink({ stage: 'more_information' })).toBe(
      'Upload additional documents'
    );
    expect(checkLink({ stage: 'waiting' })).toBe('View assessment');
    expect(chipKind('waiting')).toBe('info');
    expect(chipKind('available')).toBe('ok');
  });
});
