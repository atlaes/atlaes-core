import { describe, expect, it } from 'vitest';
import {
  afterProblem,
  originalsApply,
  originalsNeed,
  originalsState,
  outdated,
  papersToPost,
  readReference,
} from './paper-originals-rules';

const facts = {
  applies: true,
  carrier: 'NI',
  citizenship: 'IN',
  residence: 'IN',
  vsnrPrefix: 65,
};

describe('who needs paper originals', () => {
  it('Oldenburg-Bremen always, whatever the nationality', () => {
    expect(originalsNeed({ ...facts, carrier: 'OLB' })).toBe('required');
    expect(originalsNeed(facts)).toBe('normal');
    expect(originalsNeed({ ...facts, carrier: 'OLB', applies: false })).toBe(
      'none'
    );
  });
  it('Australia or prefix 28 with another office is a check, no answer', () => {
    for (const f of [
      { carrier: 'BUND', citizenship: 'AU' },
      { carrier: 'KBS', residence: 'AU' },
      { carrier: null, vsnrPrefix: 28 },
    ])
      expect(originalsNeed({ ...facts, ...f })).toBe('check');
    expect(originalsNeed({ ...facts, carrier: 'BUND' })).toBe('normal');
  });

  const c = {
    decision: null,
    need: 'required' as const,
    orderedOn: '2027-02-02',
    startsOn: '2027-02-01',
  };
  it('counts for orders from the start day on only', () => {
    expect(originalsApply(c)).toBe(true);
    expect(originalsApply({ ...c, orderedOn: '2027-01-31' })).toBe(false);
    expect(originalsApply({ ...c, startsOn: null })).toBe(false);
    expect(originalsApply({ ...c, orderedOn: null })).toBe(false);
    expect(originalsApply({ ...c, need: 'check' })).toBe(false);
  });
  it('a decision counts before the rule', () => {
    expect(originalsApply({ ...c, decision: false })).toBe(false);
    expect(
      originalsApply({ ...c, need: 'normal', startsOn: null, decision: true })
    ).toBe(true);
    expect(originalsApply({ ...c, need: 'none', decision: true })).toBe(false);
  });
});

describe('where the papers stand', () => {
  it('one paper is never both', () => {
    expect(originalsState({ poa: 'awaited', payment: 'awaited' })).toBe(
      'awaited'
    );
    expect(originalsState({ poa: 'received', payment: 'awaited' })).toBe(
      'incomplete'
    );
    expect(originalsState({ poa: 'received', payment: 'problem' })).toBe(
      'incomplete'
    );
    expect(originalsState({ poa: 'received', payment: 'received' })).toBe(
      'received'
    );
  });
  it('keeps the usable paper when the other one is reported', () => {
    const after = afterProblem({ poa: 'awaited', payment: 'awaited' }, [
      'payment',
    ]);
    expect(after).toEqual({ poa: 'received', payment: 'problem' });
    expect(papersToPost(after)).toEqual([]);
    expect(papersToPost({ ...after, payment: 'awaited' })).toEqual(['payment']);
  });
  it('an original from before a correction does not count', () => {
    expect(outdated('2027-02-01', '2027-02-01')).toBe(true);
    expect(outdated('2027-02-02', '2027-02-01')).toBe(false);
    expect(outdated('2027-02-02', null)).toBe(false);
  });
  it('reads a reference as typed from an envelope', () => {
    expect(readReference(' ab12-CD34 ')).toBe('AB12CD34');
    expect(readReference('Smith')).toBeNull();
  });
});
