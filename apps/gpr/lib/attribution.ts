'use client';

/**
 * Attribution capture (Homepage Build Sheet rule 8; partner attribution,
 * Johannes 16 Dec 2026 § 1).
 *
 * Every arrival on the site is a "touch": the landing path (no query), the
 * route a partner link came in on (`gpr_entry` URL parameter from
 * middleware.ts),
 * the external referring hostname (no path or query), the partner landing
 * page, and the permitted utm values and click ids. The record keeps the
 * first touch at the top (what forms always sent) and up to 20 touches in
 * `touches`, in localStorage and a cookie, until 90 days after the last
 * arrival; an older record is deleted when it is read. The backend decides
 * the partner from the touches (packages/functions services/
 * partner-attribution.ts): the first partner introduction wins, a later ad
 * never replaces it.
 *
 * A partner widget's button (Johannes's gpr-refund-widget.html, served
 * from widgets.atlaes.de inside a partner's page) adds `placement` (the
 * embed's tag) and `embed_host` (the partner page's hostname): the browser
 * only reports the widget host, which is ours. Both stay in that touch.
 *
 * Internal navigation (same-site referrer, no params) is not a touch; a
 * reload of the same arrival within 30 minutes is not a new one.
 *
 * Consent (lawyer's review, 17 Dec 2026): nothing is written to the cookie
 * or localStorage until the visitor has accepted the CookieScript category
 * `targeting` (lib/consent.ts). Before that the touches of the current page
 * view are kept in memory only, and written when the visitor accepts on
 * that page. Rejection, or a later withdrawal in the banner's settings,
 * deletes the cookie and the localStorage entry; without consent
 * `getAttribution()` returns null, so forms send only the current URL's
 * parameters.
 * `<AttributionCapture />` runs on every page (root layout); partner pages
 * (`/creet`, `/refundsib`, `/phoebe`) mount it with `partner` as well.
 */
import { useEffect } from 'react';
import Cookies from 'js-cookie';
import {
  ATTRIBUTION_CATEGORY,
  consentGranted,
  hasConsent,
  onConsentChange,
  type ConsentState,
} from './consent';
import type { ClaimStart } from './claim-start';
import { isPrivatePath } from './public-paths';

export const ATTRIBUTION_KEY = 'gpr_attribution';
export const ATTRIBUTION_DAYS = 90;
/** Added by middleware.ts on a partner entry route (legacy-redirects.js). */
export const ENTRY_PARAM = 'gpr_entry';
/** The cookie that carried the entry route before 17 Dec 2026 (removed). */
const OLD_ENTRY_COOKIE = 'gpr_entry';
const MAX_TOUCHES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const SAME_ARRIVAL_MS = 30 * 60 * 1000;
const COOKIE_MAX = 3500;

export type PartnerId = 'creet' | 'refundsib' | 'phoebe';

interface AttributionFields {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  utmId?: string;
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  msclkid?: string;
  fbclid?: string;
  via?: string;
  /** Partner landing page the visit went through (`creet`, …). */
  partner?: string;
  /** External referring hostname (no path, no query). */
  referrer?: string;
  /** Path of the first page of the visit (no query). */
  landingPage?: string;
  /** Partner route the visit came in on (`/Simple_Germany`). */
  entryPath?: string;
  /** Widget placement the visit came through (touches only). */
  placement?: string;
}

export interface AttributionTouch extends AttributionFields {
  /** ISO timestamp of the arrival. */
  at: string;
}

/** First touch at the top; every arrival in `touches` (oldest first). */
export interface Attribution extends AttributionFields {
  /** ISO timestamp of the first capture. */
  capturedAt: string;
  touches?: AttributionTouch[];
  /** What last started a claim (lib/claim-start.ts). */
  claimStart?: ClaimStart;
}

/** utm values stored for a partner visit that carries no `utm_source`. */
export const PARTNER_UTM_DEFAULTS: Record<
  PartnerId,
  Pick<Attribution, 'utmSource' | 'utmMedium' | 'utmCampaign'> | null
> = {
  creet: { utmSource: 'creet', utmMedium: 'tool', utmCampaign: 'affiliates' },
  refundsib: null,
  phoebe: null,
};

/** Query-string key → attribution field (the permitted values only). */
const PARAM_FIELDS: Array<[string, keyof AttributionFields]> = [
  ['utm_source', 'utmSource'],
  ['utm_medium', 'utmMedium'],
  ['utm_campaign', 'utmCampaign'],
  ['utm_term', 'utmTerm'],
  ['utm_content', 'utmContent'],
  ['utm_id', 'utmId'],
  ['gclid', 'gclid'],
  ['gbraid', 'gbraid'],
  ['wbraid', 'wbraid'],
  ['msclkid', 'msclkid'],
  ['fbclid', 'fbclid'],
  ['via', 'via'],
];

/** The query keys that travel with in-site hand-offs (hero card → funnel). */
export const ATTRIBUTION_QUERY_KEYS: string[] = PARAM_FIELDS.map((p) => p[0]);

const MAX_PARAM = 255;
const MAX_PATH = 500;

/** Our own sites: a referrer from here is internal navigation. */
const OWN_HOST =
  /(^|\.)(germanypensionrefund\.com|atlaes\.de|companypension\.de|localhost)$/;

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** Pure: read the attribution params out of a query string. */
export function parseAttributionParams(
  search: string
): Partial<AttributionFields> {
  const params = new URLSearchParams(
    search.charAt(0) === '?' ? search.slice(1) : search
  );
  const out: Partial<AttributionFields> = {};
  PARAM_FIELDS.forEach(([key, field]) => {
    const v = params.get(key);
    if (v && v.trim()) out[field] = clip(v.trim(), MAX_PARAM);
  });
  return out;
}

/** Pure: the attribution params as query pairs (`utm_source=…`). */
export function attributionToQuery(
  a: Partial<Attribution> | null | undefined
): URLSearchParams {
  const params = new URLSearchParams();
  if (!a) return params;
  PARAM_FIELDS.forEach(([key, field]) => {
    const v = a[field];
    if (v) params.set(key, v);
  });
  return params;
}

const HOSTNAME =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Pure: the widget's `placement` and `embed_host` params (a partner page
 * that embeds our widget). Hostnames only; our own hosts are ignored.
 */
export function widgetParams(search: string): {
  placement?: string;
  embedHost?: string;
} {
  const params = new URLSearchParams(
    search.charAt(0) === '?' ? search.slice(1) : search
  );
  const out: { placement?: string; embedHost?: string } = {};
  const placement = (params.get('placement') || '').trim();
  if (placement) out.placement = clip(placement, 100);
  const host = (params.get('embed_host') || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '');
  if (
    host &&
    host.length <= 253 &&
    HOSTNAME.test(host) &&
    !OWN_HOST.test(host)
  ) {
    out.embedHost = host;
  }
  return out;
}

/** Pure: the referrer's hostname when it is another site, else ''. */
export function externalReferrerHost(
  referrer: string,
  currentHost: string
): string {
  if (!referrer) return '';
  let host = '';
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return '';
  }
  host = host.replace(/\.$/, '').replace(/^www\./, '');
  const current = currentHost.toLowerCase().replace(/^www\./, '');
  if (!host || host === current || OWN_HOST.test(host)) return '';
  return clip(host, MAX_PARAM);
}

/**
 * The page a visit came in on. Never one of the client's account or sign-in;
 * such a visit is kept without its page. An unknown public path stays: a
 * partner's page can be in the partner register.
 */
function landing(pathname: string): { landingPage?: string } {
  return isPrivatePath(pathname)
    ? {}
    : { landingPage: clip(pathname || '/', MAX_PATH) };
}

/**
 * Pure: the touch of one page load, or null when it is not an arrival
 * (internal navigation without params).
 */
export function touchFor(input: {
  pathname: string;
  search: string;
  referrer: string;
  host: string;
  entryPath?: string | null;
  partner?: PartnerId | null;
  now?: Date;
}): AttributionTouch | null {
  const params = parseAttributionParams(input.search);
  const widget = widgetParams(input.search);
  const referrer =
    widget.embedHost || externalReferrerHost(input.referrer, input.host);
  const entryPath = input.entryPath ? clip(input.entryPath, 200) : '';
  const partner = input.partner || null;
  const hasParams = Object.keys(params).length > 0 || !!widget.placement;
  if (!hasParams && !referrer && !entryPath && !partner) return null;
  const defaults =
    partner && !params.utmSource ? PARTNER_UTM_DEFAULTS[partner] : null;
  const touch: AttributionTouch = {
    at: (input.now || new Date()).toISOString(),
    ...landing(input.pathname),
    ...(defaults || {}),
    ...params,
  };
  if (referrer) touch.referrer = referrer;
  if (entryPath) touch.entryPath = entryPath;
  if (widget.placement) touch.placement = widget.placement;
  if (partner) touch.partner = partner;
  return touch;
}

const ARRIVAL_KEYS: Array<keyof AttributionFields> = [
  'landingPage',
  'entryPath',
  'referrer',
  'placement',
  ...PARAM_FIELDS.map((p) => p[1]),
];

function sameArrival(a: AttributionTouch, b: AttributionTouch): boolean {
  const close =
    Math.abs(new Date(b.at).getTime() - new Date(a.at).getTime()) <
    SAME_ARRIVAL_MS;
  return close && ARRIVAL_KEYS.every((k) => (a[k] || '') === (b[k] || ''));
}

function touchOf(a: Attribution): AttributionTouch {
  const {
    capturedAt,
    touches: _touches,
    claimStart: _claimStart,
    ...fields
  } = a;
  return { ...fields, at: capturedAt };
}

/**
 * Pure: the record after this page load's touch. The first touch stays at
 * the top; `partner` at the top is the first partner page seen.
 */
export function addTouch(
  existing: Attribution | null,
  touch: AttributionTouch | null,
  now: Date = new Date()
): Attribution {
  if (!existing) {
    const first: AttributionTouch = touch || {
      at: now.toISOString(),
      landingPage: '/',
    };
    // A widget placement stays in its touch: forms send their own.
    const { at, placement: _placement, ...fields } = first;
    return { ...fields, capturedAt: at, touches: [first] };
  }
  if (!touch) return existing;
  const touches = (
    existing.touches && existing.touches.length
      ? existing.touches
      : [touchOf(existing)]
  ).slice();
  const last = touches[touches.length - 1];
  if (sameArrival(last, touch)) {
    // The same arrival seen again (reload, or the page's partner mount
    // after the global one): only a partner page tag is added.
    if (touch.partner && !last.partner) {
      touches[touches.length - 1] = {
        ...touch,
        ...last,
        partner: touch.partner,
      };
    } else {
      return existing.touches ? existing : { ...existing, touches };
    }
  } else {
    touches.push(touch);
  }
  const kept =
    touches.length > MAX_TOUCHES
      ? [touches[0], ...touches.slice(touches.length - MAX_TOUCHES + 1)]
      : touches;
  const firstPartner = kept.find((t) => t.partner)?.partner;
  return {
    ...existing,
    ...(existing.partner || !firstPartner ? {} : { partner: firstPartner }),
    touches: kept,
  };
}

/** Pure: when a record ends, 90 days after its last arrival (ms). */
export function expiresAt(a: Attribution): number {
  const times = [a.capturedAt, ...(a.touches || []).map((t) => t.at)]
    .map((at) => Date.parse(at))
    .filter((t) => !Number.isNaN(t));
  return Math.max(...times) + ATTRIBUTION_DAYS * DAY_MS;
}

/** Pure: too old, without a usable date, or dated in the future. */
export function isExpired(a: Attribution, now: number = Date.now()): boolean {
  const left = expiresAt(a) - now;
  // A day of tolerance for a clock that was ahead.
  return !(left > 0 && left <= (ATTRIBUTION_DAYS + 1) * DAY_MS);
}

function parseStored(raw: string | null | undefined): Attribution | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Attribution;
    return parsed && typeof parsed === 'object' && parsed.capturedAt
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function readLocalStorage(): Attribution | null {
  try {
    return parseStored(window.localStorage.getItem(ATTRIBUTION_KEY));
  } catch {
    return null;
  }
}

function readCookie(): Attribution | null {
  try {
    return parseStored(Cookies.get(ATTRIBUTION_KEY));
  } catch {
    return null;
  }
}

/** Pure: a cookie-sized copy (first touch, partner touches, latest ones). */
export function cookieCopy(a: Attribution): Attribution {
  let copy = a;
  let keep = 4;
  while (JSON.stringify(copy).length > COOKIE_MAX && a.touches && keep >= 0) {
    const list = a.touches;
    const picked = list.filter(
      (t, i) =>
        i === 0 || !!t.partner || !!t.entryPath || i >= list.length - keep
    );
    copy = { ...a, touches: picked.slice(0, 1 + keep * 2) };
    keep -= 1;
  }
  return copy;
}

function persist(a: Attribution): void {
  try {
    window.localStorage.setItem(ATTRIBUTION_KEY, JSON.stringify(a));
  } catch {
    /* storage blocked — the cookie still carries it */
  }
  try {
    Cookies.set(ATTRIBUTION_KEY, JSON.stringify(cookieCopy(a)), {
      // The same end as the localStorage copy.
      expires: new Date(expiresAt(a)),
      sameSite: 'Lax',
      secure: window.location.protocol === 'https:',
      path: '/',
    });
  } catch {
    /* cookies blocked — localStorage still carries it */
  }
}

/** Call only with consent. Deletes what is older than 90 days. */
function readStored(): Attribution | null {
  const current = (a: Attribution | null) => (a && !isExpired(a) ? a : null);
  const found = { local: readLocalStorage(), cookie: readCookie() };
  const local = current(found.local);
  const cookie = current(found.cookie);
  if (!local && !cookie && (found.local || found.cookie))
    clearStoredAttribution();
  else if (found.local && !local) removeLocal();
  if (local && cookie) {
    // Keep whichever saw more arrivals (another tab may have written).
    return (cookie.touches?.length || 0) > (local.touches?.length || 0)
      ? cookie
      : local;
  }
  return local || cookie;
}

/** The stored record, or null before any capture or without consent. */
export function getAttribution(): Attribution | null {
  if (typeof window === 'undefined') return null;
  if (!hasConsent(ATTRIBUTION_CATEGORY)) return null;
  return readStored();
}

function removeLocal(): void {
  try {
    window.localStorage.removeItem(ATTRIBUTION_KEY);
  } catch {
    /* storage blocked: nothing stored */
  }
}

/** Deletes the cookie and the localStorage entry (no consent, or expired). */
export function clearStoredAttribution(): void {
  if (typeof window === 'undefined') return;
  removeLocal();
  try {
    if (Cookies.get(ATTRIBUTION_KEY) !== undefined)
      Cookies.remove(ATTRIBUTION_KEY, { path: '/' });
    if (Cookies.get(OLD_ENTRY_COOKIE) !== undefined)
      Cookies.remove(OLD_ENTRY_COOKIE, { path: '/' });
  } catch {
    /* cookies blocked: nothing stored */
  }
}

/** Pure: the partner entry route middleware.ts put in the query string. */
export function entryPathFrom(search: string): string | null {
  const v = new URLSearchParams(
    search.charAt(0) === '?' ? search.slice(1) : search
  ).get(ENTRY_PARAM);
  return v && v.trim() ? clip(v.trim(), 200) : null;
}

/**
 * Touches seen before consent, in memory only (this page view). `direct`:
 * the fallback touch of a visit with no source, which only starts a record.
 */
let pending: Array<{ touch: AttributionTouch; direct: boolean }> = [];

/** Writes the touches seen before consent; call only with consent. */
function flushPending(): Attribution | null {
  if (!pending.length) return readStored();
  let record = readStored();
  pending.forEach((p) => {
    if (p.direct && record) return;
    record = addTouch(record, p.touch);
  });
  pending = [];
  if (record) persist(record);
  return record;
}

/**
 * Adds what started the claim to the stored record (lib/claim-start.ts). The
 * visits stay as they are. Without consent nothing is written and the answer is
 * false.
 */
export function storeClaimStart(claimStart: ClaimStart): boolean {
  if (typeof window === 'undefined' || !hasConsent(ATTRIBUTION_CATEGORY))
    return false;
  const record =
    flushPending() ||
    addTouch(null, {
      at: new Date().toISOString(),
      ...landing(window.location.pathname),
    });
  persist({ ...record, claimStart });
  return true;
}

/** A consent decision: write what was held back, or delete what is stored. */
export function applyConsent(state: ConsentState | null): void {
  if (consentGranted(state, ATTRIBUTION_CATEGORY)) flushPending();
  else clearStoredAttribution();
}

let listening = false;
function listenForConsent(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  onConsentChange(applyConsent);
}

/**
 * Record this page load (see the header); returns the stored record, or
 * null while there is no consent (the touch is then held in memory).
 */
export function captureVisit(partner?: PartnerId): Attribution | null {
  if (typeof window === 'undefined') return null;
  listenForConsent();
  const loc = window.location;
  const touch = touchFor({
    pathname: loc.pathname,
    search: loc.search,
    referrer: typeof document !== 'undefined' ? document.referrer : '',
    host: loc.hostname,
    entryPath: entryPathFrom(loc.search),
    partner: partner || null,
  });
  // A direct first visit still starts the record, on its own page.
  const direct: AttributionTouch = {
    at: new Date().toISOString(),
    ...landing(loc.pathname),
  };
  if (!hasConsent(ATTRIBUTION_CATEGORY)) {
    clearStoredAttribution();
    pending.push(
      touch ? { touch, direct: false } : { touch: direct, direct: true }
    );
    if (pending.length > MAX_TOUCHES) pending = pending.slice(-MAX_TOUCHES);
    return null;
  }
  flushPending();
  const existing = readStored();
  const record = addTouch(existing, touch || (existing ? null : direct));
  persist(record);
  return record;
}

/** Test seam: forget the touches held in memory. */
export function _resetPendingForTests(): void {
  pending = [];
}

/** @deprecated Kept for callers of the first version: captureVisit(). */
export function captureAttribution(): Attribution | null {
  return captureVisit();
}

/** @deprecated Kept for callers of the first version: captureVisit(p). */
export function capturePartnerVisit(partner: PartnerId): Attribution | null {
  return captureVisit(partner);
}

/**
 * Attribution params for an in-site hand-off: the current URL's params win,
 * the stored first-touch record fills the gaps.
 */
export function handoffAttributionQuery(search: string): URLSearchParams {
  const current = parseAttributionParams(search);
  const stored = getAttribution();
  const merged: Partial<AttributionFields> = { ...(stored || {}), ...current };
  return attributionToQuery(merged);
}

/**
 * The fields a lead or claim payload carries: the first touch's values
 * and the touches. `extra` (this page's params) fills gaps at the top.
 */
export function attributionPayload(
  a: Attribution | null,
  extra: Partial<AttributionFields> = {}
): Partial<Attribution> {
  const base: Partial<Attribution> = { ...extra, ...(a || {}) };
  return Object.fromEntries(
    Object.entries(base).filter(([, v]) => v !== undefined && v !== '')
  ) as Partial<Attribution>;
}

/** Mount once per marketing page; renders nothing. */
export function AttributionCapture({
  partner,
}: { partner?: PartnerId } = {}): null {
  useEffect(() => {
    captureVisit(partner);
  }, [partner]);
  return null;
}
