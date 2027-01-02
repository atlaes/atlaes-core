/**
 * The browser's Back and the page's Back with same-page links (`#…`) above
 * the flow, as in the guide: one press goes one step back.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/service-exclusions', () => ({
  loadServiceExclusions: () => ({ then: (done: () => void) => done() }),
  recordServiceExclusion: () => {},
  useServiceExclusions: () => true,
}));

import {
  EligibilityProvider,
  useEligibilityCheck,
  type EligibilityFlowType,
} from '@/hooks/useEligibilityCheck';

/** A tab: entries with their state and fragment, as a browser keeps them. */
function fakeTab() {
  const events = { addEventListener() {}, removeEventListener() {} };
  const document = { ...events, nodeType: 9, cookie: '', referrer: '' };
  const location = {
    search: '',
    hash: '',
    pathname: '/some-page',
    hostname: 'gpr.test',
    host: 'gpr.test',
    origin: 'https://gpr.test',
  };
  let entries: Array<{ state: unknown; hash: string }> = [
    { state: null, hash: '' },
  ];
  let at = 0;
  let onPop = (_: { state: unknown }) => {};
  const write = (state: unknown, url?: string) => {
    if (url) location.hash = new URL(url, location.origin).hash;
    return { state, hash: location.hash };
  };
  const history = {
    get state() {
      return entries[at].state;
    },
    replaceState(s: unknown, _: string, url?: string) {
      entries[at] = write(s, url);
    },
    pushState(s: unknown, _: string, url?: string) {
      entries = [...entries.slice(0, at + 1), write(s, url)];
      at++;
    },
    go(n: number) {
      if (at + n < 0) throw new Error('left the page');
      at += n;
      location.hash = entries[at].hash;
      onPop({ state: entries[at].state });
    },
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
  return {
    container: {
      ...events,
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: document,
    },
    back: () => act(() => history.go(-1)),
    forward: () => act(() => history.go(1)),
    /** A click on a same-page link; `silent`: the router reports nothing. */
    link: (hash: string, silent = false) =>
      act(() => {
        if (hash === location.hash) entries[at] = { state: null, hash };
        else {
          entries = [...entries.slice(0, at + 1), { state: null, hash }];
          at++;
        }
        location.hash = hash;
        if (!silent) onPop({ state: null });
      }),
    position: () => at,
  };
}

let root: Root;
let tab: ReturnType<typeof fakeTab>;
let check: ReturnType<typeof useEligibilityCheck>;
function Probe() {
  check = useEligibilityCheck();
  return null;
}
const next = () => act(() => check.goToNextStep());

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe.each<EligibilityFlowType>(['calc', '3-step'])('%s', (flowType) => {
  beforeEach(() => {
    tab = fakeTab();
    act(() => {
      root = createRoot(tab.container as unknown as HTMLElement);
      root.render(
        React.createElement(EligibilityProvider, {
          flowType,
          children: React.createElement(Probe),
        })
      );
    });
    act(() => check.updateFormData({ citizenship: 'IN', residence: 'IN' }));
  });

  const toWork = () => {
    next();
    expect(check.step).toBe('work');
  };

  it('no shortcut: one Back, one step', () => {
    toWork();
    tab.back();
    expect(check.step).toBe('countries');
  });

  it.each([
    ['one', ['#a']],
    ['two', ['#a', '#b']],
    ['the same twice', ['#a', '#a']],
  ])('after %s: one Back, one step; Forward returns', (_, links) => {
    links.forEach((l) => tab.link(l));
    expect(check.step).toBe('countries');
    toWork();
    tab.back();
    expect(check.step).toBe('countries');
    tab.forward();
    expect(check.step).toBe('work');
    expect(check.formData.citizenship).toBe('IN');
  });

  it('a link the router follows without telling the page', () => {
    tab.link('#a', true);
    toWork();
    tab.back();
    expect(check.step).toBe('countries');
  });

  it('a shortcut inside a step: the step stays, the page Back goes on', () => {
    toWork();
    tab.link('#a');
    expect(check.step).toBe('work');
    act(() => check.goToPreviousStep());
    expect(check.step).toBe('countries');
    expect(tab.position()).toBe(0);
  });

  it('"Change my answers" returns to the first entry, not past it', () => {
    tab.link('#a');
    tab.link('#a');
    toWork();
    tab.link('#b');
    tab.link('#b');
    act(() => check.editAnswers());
    expect(check.step).toBe('countries');
    expect(tab.position()).toBe(0);
  });
});
