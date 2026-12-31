/** When a full second application waits because of paper originals. */
import { describe, expect, it } from 'vitest';
import {
  refusesFullApplication,
  type OriginalsAnswer,
} from './paper-originals';

const answer = (over: Partial<OriginalsAnswer>): OriginalsAnswer => ({
  need: 'normal',
  needed: false,
  lapsed: [],
  row: null,
  ...over,
});
const staff = (needed: boolean) => ({ source: 'staff' as const, needed });

describe('a full second application and paper originals', () => {
  it.each<[string, OriginalsAnswer | null, boolean]>([
    ['no claim for originals', null, false],
    ['another kind of claim', answer({ need: 'none', needed: true }), false],
    ['the usual route', answer({}), false],
    [
      'staff asked for them on the usual route',
      answer({ needed: true, row: staff(true) }),
      true,
    ],
    ['needed', answer({ need: 'required', needed: true }), true],
    [
      'Oldenburg-Bremen, ordered before the start day',
      answer({ need: 'required' }),
      true,
    ],
    [
      'Oldenburg-Bremen, whatever staff said',
      answer({ need: 'required', row: staff(false) }),
      true,
    ],
    ['to verify, nobody decided', answer({ need: 'check' }), true],
    [
      'to verify, the rule wrote "no"',
      answer({ need: 'check', row: { source: 'rule', needed: false } }),
      true,
    ],
    [
      'to verify, staff said no',
      answer({ need: 'check', row: staff(false) }),
      false,
    ],
    [
      'to verify, staff said no for other details',
      answer({ need: 'check', row: staff(false), lapsed: ['nationality'] }),
      true,
    ],
  ])('%s', (_, given, refused) => {
    expect(refusesFullApplication(given)).toBe(refused);
  });
});
