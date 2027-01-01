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
    replaceState(s: unknown, _: string, url?: string) {
      entries[entries.length - 1] = s;
      goTo(url);
    },
    pushState(s: unknown, _: string, url?: string) {
      entries.push(s);
      goTo(url);
    },
    go(n: number) {
      entries.splice(n);
      onPop({ state: history.state });
    },
  };
  const location = {
    search,
    hash: '',
    pathname: '/check/3-step',
    hostname: 'gpr.test',
    host: 'gpr.test',
    origin: 'https://gpr.test',
  };
  const goTo = (url?: string) => {
    if (url) location.search = new URL(url, location.origin).search;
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

describe('US citizen in India: a second citizenship is asked for first', () => {
  const typed = () => {
    open('');
    act(() => check.updateFormData({ citizenship: 'US', residence: 'IN' }));
  };
  const named = { secondCitizenship: 'IN', showSecondCitizenship: true };
  beforeEach(() => {
    list.now = true;
  });

  it('typed or from a link: the same screen, no refusal yet', () => {
    open('?citizenship=US&residence=IN');
    expect(check.step).toBe('countries');
    expect(check.decision).toBeNull();
  });

  it('Indian as well: goes on, as with a link that names it', () => {
    typed();
    act(() => check.updateFormData(named));
    act(() => check.goToNextStep());
    expect(check.step).toBe('work');
    const answers = check.answers;
    act(() => root.unmount());
    open('?citizenship=US&residence=IN&second_citizenship=IN');
    expect(check.step).toBe('work');
    expect(check.answers).toEqual(answers);
  });

  it('none named, or another one: refused as before', () => {
    typed();
    act(() => check.goToNextStep());
    expect(check.decision?.blockReason).toBe('residence-india');
    act(() => check.goToPreviousStep());
    act(() => check.updateFormData({ ...named, secondCitizenship: 'PH' }));
    act(() => check.goToNextStep());
    expect(check.decision?.blockReason).toBe('residence-india');
  });
});

it('the answers leave the address once read; the campaign and mode stay', () => {
  list.now = true;
  open(
    '?mode=calc&citizenship=US&residence=US&second_citizenship=none' +
      '&last_month=2020-04&german_months=38&income=4000&utm_source=a%20b'
  );
  expect(window.location.search).toBe('?mode=calc&utm_source=a%20b');
  expect(check.step).toBe('work');
  expect(check.formData).toMatchObject({
    citizenship: 'US',
    lastContributionYear: '2020',
    salary: '4000',
  });
  act(() => check.goToPreviousStep());
  expect(window.location.search).toBe('?mode=calc&utm_source=a%20b');
});
