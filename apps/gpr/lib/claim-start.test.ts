import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetPendingForTests,
  applyConsent,
  attributionPayload,
  captureVisit,
  getAttribution,
  ATTRIBUTION_KEY,
  type Attribution,
} from './attribution';
import {
  _resetClaimStartForTests,
  contentPage,
  onClaimClick,
  onClaimConsent,
  onClaimPage,
  readClick,
  type ElementLike,
} from './claim-start';
import type { ConsentState } from './consent';
import { GENERATED_COUNTRY_SLUGS } from '../content/registries/countries';
import { isPrivatePath, publicPath } from './public-paths';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

const ORIGIN = 'https://www.germanypensionrefund.com';
const ACCEPT: ConsentState = { action: 'accept', categories: ['targeting'] };
const REJECT: ConsentState = { action: 'reject', categories: [] };

/** A page element with just the selectors the module uses. */
class El implements ElementLike {
  constructor(
    private tag: string,
    private attrs: Record<string, string>,
    public parentElement: El | null = null
  ) {}
  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }
  private matches(selector: string): boolean {
    return selector.split(',').some((s) => {
      const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[([\w-]+)(?:="(.+)")?\])?$/.exec(
        s.trim()
      );
      if (!m) throw new Error('selector ' + s);
      const [, tag, cls, attr, value] = m;
      return (
        (!tag || tag === this.tag) &&
        (!cls || (this.attrs.class || '').split(' ').includes(cls)) &&
        (!attr ||
          (attr in this.attrs &&
            (value === undefined || this.attrs[attr] === value)))
      );
    });
  }
  closest(selector: string): El | null {
    return this.matches(selector)
      ? this
      : (this.parentElement?.closest(selector) ?? null);
  }
}

/** One visitor's browser; `load` is a full page load, `go` a link inside. */
function browser() {
  const jar = new Map<string, string>();
  const store = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  const win = {
    location: {} as Record<string, string>,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const doc = {
    referrer: '',
    get cookie() {
      return Array.from(jar, ([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(v: string) {
      const [pair, ...attrs] = v.split(';').map((x) => x.trim());
      const i = pair.indexOf('=');
      const expires = attrs.find((a) => /^expires=/i.test(a));
      if (expires && Date.parse(expires.slice(8)) < Date.now())
        jar.delete(pair.slice(0, i));
      else jar.set(pair.slice(0, i), pair.slice(i + 1));
    },
  };
  g.window = win;
  g.document = doc;
  const at = (path: string) => {
    const u = new URL(path, ORIGIN);
    Object.assign(win.location, {
      pathname: u.pathname,
      search: u.search,
      hostname: u.hostname,
      protocol: u.protocol,
      origin: u.origin,
    });
    return u.pathname;
  };
  return {
    store,
    jar,
    load(path: string, referrer = '') {
      _resetPendingForTests();
      _resetClaimStartForTests();
      doc.referrer = referrer;
      const p = at(path);
      captureVisit();
      onClaimPage(p);
    },
    go(path: string) {
      onClaimPage(at(path));
    },
    /** The decision becomes readable (CookieScript's cookie). */
    write(state: ConsentState) {
      jar.set(
        'CookieScriptConsent',
        encodeURIComponent(
          JSON.stringify({
            action: state.action,
            categories: JSON.stringify(state.categories),
          })
        )
      );
    },
    /** CookieScript's event. */
    announce(state: ConsentState) {
      applyConsent(state);
      onClaimConsent(state);
    },
    decide(state: ConsentState) {
      this.write(state);
      this.announce(state);
    },
  };
}

const section = (attrs: Record<string, string>) => new El('section', attrs);
const link = (parent: El, attrs: Record<string, string> = {}) =>
  new El('a', { href: '/get-your-refund', ...attrs }, parent);

beforeEach(() => {
  _resetPendingForTests();
  _resetClaimStartForTests();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-04T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  const g = globalThis as Record<string, unknown>;
  delete g.window;
  delete g.document;
});

describe('what was clicked', () => {
  const page = { path: '/india', origin: ORIGIN };

  it('reads the marks, also from an element inside the control', () => {
    const a = link(section({ id: 'top', 'data-placement': 'india-hero' }), {
      'data-claim-start': 'button',
    });
    expect(readClick(new El('span', {}, a), page)).toEqual({
      start: { kind: 'button', placement: 'india-hero' },
      sure: true,
    });
  });

  it('without marks: the page and the nearest id a person wrote', () => {
    const inner = new El('div', { id: ':r1:' }, section({ id: 'fees' }));
    expect(readClick(link(inner), page)).toEqual({
      start: { kind: 'button', placement: '/india#fees' },
      sure: true,
    });
    expect(readClick(link(section({})), page)?.start.placement).toBe('/india');
  });

  it('a control in one of our widgets is a widget', () => {
    const widget = section({ class: 'mk-widget mk-widget-waiting' });
    expect(readClick(link(widget), page)?.start.kind).toBe('widget');
  });

  it('other links and plain text start nothing', () => {
    expect(readClick(link(section({}), { href: '/pricing' }), page)?.sure).toBe(
      false
    );
    expect(
      readClick(link(section({}), { href: 'https://x.test/check' }), page)?.sure
    ).toBe(false);
    expect(readClick(section({}), page)).toBeNull();
  });

  it('never keeps an account path, an address or a sentence', () => {
    const account = { path: '/claims/4711', origin: ORIGIN };
    expect(
      readClick(link(section({}), { href: '/claims/new' }), account)?.start
        .placement
    ).toBeUndefined();
    expect(contentPage('/claims/4711')).toBeUndefined();
    expect(contentPage('/x/a@b.test')).toBeUndefined();
    expect(contentPage('/x/a%40b.test')).toBeUndefined();
    expect(contentPage('/india?email=x#y')).toBe('/india');
    expect(
      readClick(link(section({ 'data-placement': 'my salary is 5' })), page)
        ?.start.placement
    ).toBe('/india');
  });
});

describe('entry routes, with consent', () => {
  const hero = section({ 'data-placement': 'india-hero' });
  const start = link(hero, { 'data-claim-start': 'button' });

  it('direct visit', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/india');
    onClaimClick(start);
    b.go('/check/3-step');
    expect(getAttribution()).toMatchObject({
      landingPage: '/india',
      claimStart: {
        kind: 'button',
        placement: 'india-hero',
        lastContentPage: '/india',
      },
    });
    expect(getAttribution()?.referrer).toBeUndefined();
  });

  it.each([
    [
      'search or referring site',
      '/india',
      'https://www.google.com/search?q=private',
      { referrer: 'google.com', landingPage: '/india' },
    ],
    [
      'campaign link',
      '/india?utm_source=google&utm_medium=cpc&gclid=G1&email=a@b.test',
      '',
      { utmSource: 'google', utmMedium: 'cpc', landingPage: '/india' },
    ],
    [
      'partner link',
      '/check/3-step?utm_source=simplegermany&gpr_entry=%2FSimple_Germany',
      '',
      { utmSource: 'simplegermany', entryPath: '/Simple_Germany' },
    ],
  ])('%s', (_name, url, referrer, want) => {
    const b = browser();
    b.decide(ACCEPT);
    b.load(url, referrer);
    expect(getAttribution()).toMatchObject(want);
    const stored = b.store.get(ATTRIBUTION_KEY)!;
    expect(stored).not.toContain('private');
    expect(stored).not.toContain('a@b.test');
  });

  it('partner widget: its own tag starts the claim', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load(
      '/check/3-step?placement=allaboutberlin&embed_host=allaboutberlin.com',
      'https://widgets.atlaes.de/refund'
    );
    const a = getAttribution()!;
    expect(a.claimStart).toEqual({
      at: expect.any(String),
      kind: 'widget',
      placement: 'allaboutberlin',
    });
    expect(a.touches![0]).toMatchObject({
      placement: 'allaboutberlin',
      referrer: 'allaboutberlin.com',
    });
  });

  it('returning visitor: the first source stays, the new start is kept', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/post/brexit', 'https://www.bing.com/');
    vi.advanceTimersByTime(40 * 24 * 3600 * 1000);
    b.load('/pricing?utm_source=google&gclid=G2');
    onClaimClick(link(section({ id: 'fees' })));
    b.go('/check/3-step');
    const a = getAttribution()!;
    expect(a).toMatchObject({
      landingPage: '/post/brexit',
      referrer: 'bing.com',
    });
    expect(a.utmSource).toBeUndefined();
    expect(a.touches).toHaveLength(2);
    expect(a.claimStart).toMatchObject({
      placement: '/pricing#fees',
      lastContentPage: '/pricing',
    });
    // What every form sends.
    expect(attributionPayload(a).claimStart).toEqual(a.claimStart);
  });

  it("the flow's own buttons do not replace what brought the visitor in", () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/india');
    onClaimClick(start);
    b.go('/check/3-step');
    const own = new El(
      'button',
      { 'data-claim-start': 'eligibility' },
      section({ id: 'result' })
    );
    vi.advanceTimersByTime(60_000);
    onClaimClick(own);
    expect(getAttribution()?.claimStart?.placement).toBe('india-hero');

    // A visitor who came straight to the check: then the check started it.
    const c = browser();
    c.decide(ACCEPT);
    c.load('/check/3-step');
    onClaimClick(own);
    expect(getAttribution()?.claimStart).toEqual({
      at: expect.any(String),
      kind: 'eligibility',
      placement: '/check/3-step#result',
    });
  });

  it('a start from an earlier visit gives way inside the flow', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/india');
    onClaimClick(start);
    vi.advanceTimersByTime(3 * 24 * 3600 * 1000);
    b.load('/check/3-step');
    onClaimClick(
      new El('button', { 'data-claim-start': 'eligibility' }, section({}))
    );
    expect(getAttribution()?.claimStart?.kind).toBe('eligibility');
  });

  it('a calculator on a content page', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/refund-calculator');
    onClaimClick(
      new El(
        'button',
        { 'data-claim-start': 'calculator' },
        section({ 'data-placement': 'cornerstone' })
      )
    );
    expect(getAttribution()?.claimStart).toMatchObject({
      kind: 'calculator',
      placement: 'cornerstone',
      lastContentPage: '/refund-calculator',
    });
  });

  it('a form that opens the flow (the start card) counts when it does', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/');
    const card = new El(
      'form',
      { class: 'mk-flow-card' },
      section({ id: 'top' })
    );
    onClaimClick(new El('button', { type: 'submit' }, card));
    expect(getAttribution()?.claimStart).toBeUndefined();
    b.go('/check/3-step');
    expect(getAttribution()?.claimStart).toMatchObject({
      kind: 'widget',
      placement: '/#top',
      lastContentPage: '/',
    });
  });

  it('a full page load into the flow still knows the page before', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/check/3-step', ORIGIN + '/pricing?x=1');
    expect(getAttribution()?.claimStart).toEqual({
      at: expect.any(String),
      lastContentPage: '/pricing',
    });
  });
});

describe('consent', () => {
  const start = link(section({ 'data-placement': 'india-hero' }), {
    'data-claim-start': 'button',
  });
  const nothingKept = (b: ReturnType<typeof browser>) => {
    expect(b.store.size).toBe(0);
    expect(b.jar.has(ATTRIBUTION_KEY)).toBe(false);
    expect(getAttribution()).toBeNull();
  };

  it('no decision: nothing stored or sent; accepting keeps it', () => {
    const b = browser();
    b.load('/india', 'https://www.google.com/');
    onClaimClick(start);
    b.go('/check/3-step');
    nothingKept(b);
    b.decide(ACCEPT);
    expect(getAttribution()).toMatchObject({
      landingPage: '/india',
      referrer: 'google.com',
      claimStart: { placement: 'india-hero', lastContentPage: '/india' },
    });
  });

  it.each([
    ['rejection', REJECT],
    [
      'other categories only',
      { action: 'accept', categories: ['performance'] } as ConsentState,
    ],
  ])('%s: nothing stored or sent', (_name, state) => {
    const b = browser();
    b.load('/india');
    onClaimClick(start);
    b.decide(state);
    onClaimClick(start);
    b.go('/check/3-step');
    nothingKept(b);
  });

  it('withdrawal deletes the source and the start', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/india');
    onClaimClick(start);
    expect(
      (JSON.parse(b.store.get(ATTRIBUTION_KEY)!) as Attribution).claimStart
    ).toBeDefined();
    b.decide(REJECT);
    nothingKept(b);
  });

  const want = { placement: 'india-hero', lastContentPage: '/india' };

  it('event first, readable later: the start waits in memory', () => {
    const b = browser();
    b.load('/india');
    onClaimClick(start);
    b.go('/check/3-step');
    b.announce(ACCEPT);
    vi.advanceTimersByTime(600);
    expect(b.store.get(ATTRIBUTION_KEY) ?? '').not.toContain('india-hero');
    expect(getAttribution()).toBeNull();
    b.write(ACCEPT);
    vi.advanceTimersByTime(300);
    expect(getAttribution()?.claimStart).toMatchObject(want);
  });

  it('readable long after the event: stored at the next page', () => {
    const b = browser();
    b.load('/india');
    onClaimClick(start);
    b.announce(ACCEPT);
    vi.advanceTimersByTime(60_000);
    expect(vi.getTimerCount()).toBe(0);
    b.write(ACCEPT);
    b.go('/check/3-step');
    expect(getAttribution()?.claimStart).toMatchObject(want);
  });

  it('refused, or left, while it waits: dropped', () => {
    const b = browser();
    b.load('/india');
    onClaimClick(start);
    b.announce(ACCEPT);
    b.announce(REJECT);
    b.write(ACCEPT);
    vi.advanceTimersByTime(60_000);
    expect(getAttribution()?.claimStart).toBeUndefined();

    const c = browser();
    c.load('/india');
    onClaimClick(start);
    c.announce(ACCEPT);
    c.load('/pricing');
    c.write(ACCEPT);
    vi.advanceTimersByTime(60_000);
    expect(getAttribution()?.claimStart).toBeUndefined();
  });
});

describe('pages that are never kept', () => {
  it.each([
    '/claims/0b7c1f0e-1111-4222-8333-444455556666',
    '/claims/new',
    '/account/tasks/4711',
    '/auth/magic-link?token=secret',
    '/auth',
    '/dashboard',
    '/staff-view',
    '/check/3-step/0b7c1f0e-1111-4222-8333-444455556666',
  ])('%s is no landing page', (path) => {
    const b = browser();
    b.decide(ACCEPT);
    b.load(path);
    expect(getAttribution()).not.toBeNull();
    expect(getAttribution()?.landingPage).toBeUndefined();
    expect(getAttribution()?.touches?.[0].landingPage).toBeUndefined();
    // With a source: the source is kept, the page is not.
    const c = browser();
    c.decide(ACCEPT);
    c.load(path, 'https://www.google.com/');
    expect(getAttribution()).toMatchObject({ referrer: 'google.com' });
    expect(c.store.get(ATTRIBUTION_KEY)).not.toMatch(/landingPage|secret/);
    expect(contentPage(path)).toBeUndefined();
  });

  it('an unknown page is no last content page', () => {
    const b = browser();
    b.decide(ACCEPT);
    b.load('/john-smith');
    onClaimClick(link(section({})));
    expect(getAttribution()?.claimStart).toEqual({
      at: expect.any(String),
      kind: 'button',
    });
  });
});

describe('the list of public pages', () => {
  const app = path.join(__dirname, '../app');
  const pagesIn = (dir: string, url = ''): string[] =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((e) =>
        e.isDirectory()
          ? pagesIn(
              path.join(dir, e.name),
              e.name.startsWith('(') ? url : `${url}/${e.name}`
            )
          : e.name === 'page.tsx'
            ? [url || '/']
            : []
      );

  it('has every page of the site and no private one', () => {
    for (const page of pagesIn(path.join(app, '(marketing)')))
      if (!page.includes('[')) expect(publicPath(page), page).toBe(page);
    for (const slug of GENERATED_COUNTRY_SLUGS)
      expect(publicPath('/' + slug), slug).toBe('/' + slug);
    for (const area of ['account', 'auth', 'claims', 'dashboard', 'staff-view'])
      for (const page of pagesIn(path.join(app, area), '/' + area)) {
        expect(publicPath(page), page).toBeNull();
        expect(isPrivatePath(page), page).toBe(true);
      }
    expect(publicPath('/post/a-new-article/')).toBe('/post/a-new-article');
    expect(publicPath('/post/0b7c1f0e-1111-4222-8333-444455556666')).toBeNull();
  });

  it('is the same on the server', () => {
    const copy = fs.readFileSync(
      path.join(__dirname, 'public-paths.ts'),
      'utf8'
    );
    const original = fs.readFileSync(
      path.join(
        __dirname,
        '../../../packages/functions/src/utils/public-paths.ts'
      ),
      'utf8'
    );
    expect(copy.split('\n').slice(2).join('\n')).toBe(original);
  });
});
