import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The exclusion list: `now` = loaded before the page opens. */
const list = vi.hoisted(() => ({ now: true, arrive: () => {} }));
vi.mock('@/lib/service-exclusions', () => ({
  loadServiceExclusions: () => ({
    then: (done: () => void) => {
      if (list.now) done();
      else list.arrive = done;
    },
  }),
  recordServiceExclusion: () => {},
  useServiceExclusions: () => true,
}));

import {
  EligibilityProvider,
  useEligibilityCheck,
} from '@/hooks/useEligibilityCheck';

/** The provider renders no elements here, so React needs only these. */
function fakePage(search: string) {
  const events = { addEventListener() {}, removeEventListener() {} };
  const document = { ...events, nodeType: 9, cookie: '', referrer: '' };
  const entries: unknown[] = [null];
  let onPop = (_: { state: unknown }) => {};
  const history = {
    get state() {
      return entries[entries.length - 1];
    },
    replaceState(s: unknown) {
      entries[entries.length - 1] = s;
    },
    pushState(s: unknown) {
      entries.push(s);
    },
    go(n: number) {
      entries.splice(n);
      onPop({ state: history.state });
    },
  };
  const location = {
    search,
    pathname: '/check/3-step',
    hostname: 'gpr.test',
    host: 'gpr.test',
    origin: 'https://gpr.test',
  };
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', {
    ...events,
    addEventListener(type: string, f: typeof onPop) {
      if (type === 'popstate') onPop = f;
    },
    document,
    history,
    location,
    HTMLIFrameElement: class {},
  });
  return { ...events, nodeType: 1, tagName: 'DIV', ownerDocument: document };
}

let root: Root;
let check: ReturnType<typeof useEligibilityCheck>;
function Probe() {
  check = useEligibilityCheck();
  return null;
}
const open = (search: string, meanwhile?: () => void) => {
  const container = fakePage(search) as unknown as HTMLElement;
  act(() => {
    root = createRoot(container);
    root.render(
      React.createElement(EligibilityProvider, {
        flowType: '3-step',
        children: React.createElement(Probe),
      })
    );
  });
  if (meanwhile) act(meanwhile);
  if (!list.now) act(() => list.arrive());
};

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe.each([
  ['loaded before the page opens', true],
  ['arriving after it', false],
])('a link, with the exclusion list %s', (_, now) => {
  beforeEach(() => {
    list.now = now;
  });

  it('opens a refusal with its reason', () => {
    open('?citizenship=FR&residence=US');
    expect(check.step).toBe('result');
    expect(check.decision).toMatchObject({
      result: 'NOT_NOW',
      blockReason: 'citizenship',
    });
  });

  it('shows a second citizenship before it decides', () => {
    open(
      '?citizenship=US&residence=US&second_citizenship=IT&last_month=2020-04'
    );
    expect(check.step).toBe('work');
    expect(check.formData).toMatchObject({
      secondCitizenship: 'IT',
      showSecondCitizenship: true,
    });
    act(() => check.goToNextStep());
    expect(check.decision?.blockReason).toBe('citizenship');
  });

  it('a second citizenship without both countries decides nothing', () => {
    open('?citizenship=US&second_citizenship=IT');
    act(() => check.updateFormData({ residence: 'US' }));
    act(() => check.goToNextStep());
    expect(check.step).toBe('work');
    expect(check.decision).toBeNull();
    expect(check.answers.secondCitizenship).toBeNull();
  });
});

it('a country changed while the list loads: no unseen second citizenship', () => {
  list.now = false;
  const link = '?citizenship=US&residence=US&second_citizenship=IT';
  open(link, () => check.updateFormData({ residence: 'AR' }));
  expect(check.step).toBe('countries');
  act(() => check.goToNextStep());
  expect(check.step).toBe('work');
  expect(check.answers.secondCitizenship).toBeNull();
});

it('a changed answer clears the result', () => {
  list.now = true;
  open('?citizenship=FR&residence=US');
  act(() => check.goToPreviousStep());
  expect(check.step).toBe('countries');
  act(() => check.updateFormData({ citizenship: 'AR' }));
  expect(check.decision).toBeNull();
});
