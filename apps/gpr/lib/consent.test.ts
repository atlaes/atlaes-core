import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  consentGranted,
  parseConsentCookie,
  stateFromEvent,
  type ConsentState,
} from './consent';
import {
  ATTRIBUTION_KEY,
  _resetPendingForTests,
  applyConsent,
  captureVisit,
  entryPathFrom,
  getAttribution,
  type Attribution,
} from './attribution';
import { isGoogleFontNode } from '../hooks/useGooglePlacesAutocomplete';

// CookieScript's consent cookie: JSON, with `categories` as a JSON string.
const consentCookie = (action: string, categories: string[]) =>
  JSON.stringify({
    bannershown: 1,
    action,
    consenttime: 1797500000,
    categories: JSON.stringify(categories),
    key: 'k',
  });

describe('CookieScript consent', () => {
  it('reads the consent cookie, plain or URL-encoded', () => {
    const raw = consentCookie('accept', ['performance', 'targeting']);
    const want: ConsentState = {
      action: 'accept',
      categories: ['performance', 'targeting'],
    };
    expect(parseConsentCookie(raw)).toEqual(want);
    expect(parseConsentCookie(encodeURIComponent(raw))).toEqual(want);
    expect(parseConsentCookie('{"action":"reject","categories":"[]"}')).toEqual(
      { action: 'reject', categories: [] }
    );
    expect(parseConsentCookie(undefined)).toBeNull();
    expect(parseConsentCookie('nonsense')).toBeNull();
  });

  it('grants a category only on acceptance that includes it', () => {
    expect(consentGranted(null, 'targeting')).toBe(false);
    expect(
      consentGranted({ action: null, categories: ['targeting'] }, 'targeting')
    ).toBe(false);
    expect(
      consentGranted({ action: 'reject', categories: [] }, 'targeting')
    ).toBe(false);
    expect(
      consentGranted(
        { action: 'accept', categories: ['performance'] },
        'targeting'
      )
    ).toBe(false);
    expect(
      consentGranted(
        { action: 'accept', categories: ['targeting'] },
        'targeting'
      )
    ).toBe(true);
    expect(consentGranted(null, 'strict')).toBe(true);
  });

  it('reads the state CookieScript events carry', () => {
    expect(stateFromEvent('CookieScriptReject', undefined)).toEqual({
      action: 'reject',
      categories: [],
    });
    expect(
      stateFromEvent('CookieScriptAcceptAll', undefined)?.categories
    ).toContain('targeting');
    expect(
      stateFromEvent('CookieScriptAccept', { categories: ['performance'] })
    ).toEqual({ action: 'accept', categories: ['performance'] });
    expect(stateFromEvent('CookieScriptLoaded', undefined)).toBeNull();
  });
});

// A browser just big enough for js-cookie and localStorage.
function fakeBrowser(url: string, referrer = '') {
  const jar = new Map<string, string>();
  const store = new Map<string, string>();
  const u = new URL(url);
  const doc = {
    referrer,
    get cookie() {
      return Array.from(jar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    set cookie(v: string) {
      const [pair, ...attrs] = v.split(';').map((x) => x.trim());
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const expires = attrs.find((a) => /^expires=/i.test(a));
      if (expires && Date.parse(expires.slice(8)) < Date.now())
        jar.delete(name);
      else jar.set(name, pair.slice(i + 1));
    },
  };
  const win = {
    location: {
      pathname: u.pathname,
      search: u.search,
      hostname: u.hostname,
      protocol: u.protocol,
    },
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.document = doc;
  return {
    jar,
    store,
    consent(action: string, categories: string[]) {
      jar.set(
        'CookieScriptConsent',
        encodeURIComponent(consentCookie(action, categories))
      );
    },
  };
}

const ACCEPT = { action: 'accept' as const, categories: ['targeting'] };
const REJECT = { action: 'reject' as const, categories: [] };

describe('attribution and consent', () => {
  beforeEach(() => _resetPendingForTests());
  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    delete g.window;
    delete g.document;
  });

  it('stores nothing before a decision', () => {
    const b = fakeBrowser(
      'https://new.germanypensionrefund.com/?utm_source=google&gpr_entry=%2Fvg',
      'https://www.google.com/'
    );
    expect(captureVisit()).toBeNull();
    expect(b.store.size).toBe(0);
    expect(b.jar.has(ATTRIBUTION_KEY)).toBe(false);
    expect(getAttribution()).toBeNull();
  });

  it('writes the visit once the visitor accepts on that page', () => {
    const b = fakeBrowser(
      'https://new.germanypensionrefund.com/?utm_source=google&gpr_entry=%2Fvg',
      'https://www.google.com/'
    );
    captureVisit();
    b.consent('accept', ['targeting']);
    applyConsent(ACCEPT);
    const stored = JSON.parse(b.store.get(ATTRIBUTION_KEY)!) as Attribution;
    expect(stored).toMatchObject({
      utmSource: 'google',
      referrer: 'google.com',
      entryPath: '/vg',
      landingPage: '/',
    });
    expect(b.jar.has(ATTRIBUTION_KEY)).toBe(true);
    expect(getAttribution()?.utmSource).toBe('google');
  });

  it('keeps nothing after a rejection and deletes an older record', () => {
    const b = fakeBrowser('https://new.germanypensionrefund.com/faqs');
    b.store.set(ATTRIBUTION_KEY, JSON.stringify({ capturedAt: 'x' }));
    b.jar.set(ATTRIBUTION_KEY, '%7B%7D');
    b.jar.set('gpr_entry', '%2Fvg');
    b.consent('reject', []);
    expect(captureVisit()).toBeNull();
    applyConsent(REJECT);
    expect(b.store.size).toBe(0);
    expect(b.jar.has(ATTRIBUTION_KEY)).toBe(false);
    expect(b.jar.has('gpr_entry')).toBe(false);
  });

  it('deletes the record when consent is withdrawn', () => {
    const b = fakeBrowser(
      'https://new.germanypensionrefund.com/?utm_source=partner'
    );
    b.consent('accept', ['targeting']);
    expect(captureVisit()?.utmSource).toBe('partner');
    expect(b.store.has(ATTRIBUTION_KEY)).toBe(true);
    // Settings changed in the banner: targeting switched off.
    b.consent('accept', ['performance']);
    applyConsent({ action: 'accept', categories: ['performance'] });
    expect(b.store.size).toBe(0);
    expect(b.jar.has(ATTRIBUTION_KEY)).toBe(false);
    expect(captureVisit()).toBeNull();
    expect(b.store.size).toBe(0);
  });

  it('reads the partner entry route from the URL', () => {
    expect(entryPathFrom('?utm_source=x&gpr_entry=%2FSimple_Germany')).toBe(
      '/Simple_Germany'
    );
    expect(entryPathFrom('?utm_source=x')).toBeNull();
  });
});

describe('Google Maps font guard', () => {
  it('drops only stylesheets from Google Fonts', () => {
    expect(
      isGoogleFontNode({
        tagName: 'LINK',
        href: 'https://fonts.googleapis.com/css?family=Roboto:300,400,500,700',
      })
    ).toBe(true);
    expect(
      isGoogleFontNode({
        tagName: 'STYLE',
        textContent: '@font-face{src:url(https://fonts.gstatic.com/s/x.woff2)}',
      })
    ).toBe(true);
    expect(
      isGoogleFontNode({
        tagName: 'LINK',
        href: 'https://maps.googleapis.com/maps-api-v3/api/js/x/common.css',
      })
    ).toBe(false);
    expect(
      isGoogleFontNode({
        tagName: 'SCRIPT',
        href: 'https://fonts.googleapis.com/',
      })
    ).toBe(false);
  });
});
