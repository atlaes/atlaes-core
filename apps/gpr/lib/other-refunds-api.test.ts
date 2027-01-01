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
describe('other refunds on the home page', () => {
  it('invites, then one line after "Maybe later"', () => {
    expect(homeSection(data())).toBe('card');
    expect(homeSection(data({ later: true }))).toBe('later');
    expect(homeSection(null)).toBeNull();
    expect(homeSection(data({ card: null }))).toBeNull();
  });

  it('shows the checks alone when the server sends no card', () => {
    const checks = [{}] as never;
    expect(homeSection(data({ card: null, checks }))).toBe('checks');
    expect(homeSection(data({ card: null, later: true }))).toBeNull();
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
