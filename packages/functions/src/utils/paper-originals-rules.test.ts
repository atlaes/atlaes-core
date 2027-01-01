import { describe, expect, it } from 'vitest';
import {
  afterProblem,
  factsChanged,
  originalsApply,
  originalsNeed,
  releaseWaitsForOriginals,
  originalsState,
  outdated,
  papersToPost,
  readReference,
  sameText,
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
  it('a decision of staff counts before the rule, for its own details', () => {
    const staff = (needed: boolean, lapsed = false) => ({
      needed,
      lapsed,
      source: 'staff' as const,
    });
    expect(originalsApply({ ...c, decision: staff(false) })).toBe(false);
    // Lapsed at Oldenburg-Bremen: needed, however old the order.
    const old = { ...c, orderedOn: '2027-01-01' };
    expect(originalsApply(old)).toBe(false);
    expect(originalsApply({ ...old, decision: staff(false) })).toBe(false);
    expect(originalsApply({ ...old, decision: staff(false, true) })).toBe(true);
    expect(
      originalsApply({ ...old, need: 'check', decision: staff(false, true) })
    ).toBe(false);
    const normal = { ...c, need: 'normal' as const, startsOn: null };
    expect(originalsApply({ ...normal, decision: staff(true) })).toBe(true);
    expect(originalsApply({ ...c, need: 'none', decision: staff(true) })).toBe(
      false
    );
    // "Not needed" lapsed: the rule again.
    expect(originalsApply({ ...c, decision: staff(false, true) })).toBe(true);
    // "Needed" stays until staff decide again.
    expect(originalsApply({ ...normal, decision: staff(true, true) })).toBe(
      true
    );
  });
  it('what the rule needed stays needed for as long as the office does', () => {
    const decision = { needed: true, source: 'rule' as const, lapsed: false };
    expect(originalsApply({ ...c, startsOn: null, decision })).toBe(true);
    expect(originalsApply({ ...c, need: 'normal', decision })).toBe(false);
  });
  it('names what changed since a decision', () => {
    const { applies: _a, ...made } = facts;
    expect(factsChanged(made, made, false)).toEqual([]);
    for (const needed of [true, false])
      expect(factsChanged(made, { ...made, carrier: 'OLB' }, needed)).toEqual([
        'pension office',
      ]);
    // "Needed" is for the office, wherever the client lives.
    const moved = { ...made, residence: 'NZ' };
    expect(factsChanged(made, moved, true)).toEqual([]);
    expect(factsChanged(made, moved, false)).toEqual(['country of residence']);
    expect(factsChanged(null, made, false)).toHaveLength(4);
  });
});

describe('releaseWaitsForOriginals', () => {
  const at = (
    need: 'required' | 'check' | 'normal',
    needed: boolean,
    state: 'awaited' | 'incomplete' | 'received'
  ) => releaseWaitsForOriginals({ need, needed, state });

  it('holds only Oldenburg-Bremen off the paper route, until both are here', () => {
    expect(at('required', false, 'awaited')).toBe(true);
    expect(at('required', false, 'incomplete')).toBe(true);
    expect(at('required', false, 'received')).toBe(false);
    // On the paper route the originals may still be in the post.
    expect(at('required', true, 'awaited')).toBe(false);
    expect(at('check', false, 'awaited')).toBe(false);
    expect(at('normal', false, 'awaited')).toBe(false);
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
  it('a report about one paper never changes the other', () => {
    for (const other of ['awaited', 'received', 'problem'] as const)
      expect(
        afterProblem({ poa: other, payment: 'awaited' }, ['payment'])
      ).toEqual({ poa: other, payment: 'problem' });
    expect(papersToPost({ poa: 'received', payment: 'awaited' })).toEqual([
      'payment',
    ]);
  });
  it('an original from before a correction does not count', () => {
    expect(outdated('2027-02-01', '2027-02-01')).toBe(true);
    expect(outdated('2027-02-02', '2027-02-01')).toBe(false);
    expect(outdated('2027-02-02', null)).toBe(false);
  });
  it('capitals and spaces are no change of what a paper prints', () => {
    expect(sameText('DE  Specimen', 'de Specimen ')).toBe(true);
    expect(sameText('Specimen', 'Speciman')).toBe(false);
    expect(sameText(null, 'x')).toBe(false);
  });
  it('reads a reference as typed from an envelope', () => {
    expect(readReference(' ab12-CD34 ')).toBe('AB12CD34');
    expect(readReference('Smith')).toBeNull();
  });
});
