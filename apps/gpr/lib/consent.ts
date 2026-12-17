/**
 * Consent from the CookieScript banner (lib/third-party.ts, root layout).
 *
 * Anything that stores data in the visitor's browser or loads a third-party
 * service that needs consent asks here first (lawyer's review, 17 Dec 2026):
 * - the attribution record (`gpr_attribution` cookie and localStorage,
 *   lib/attribution.ts): category `targeting`;
 * - the ProvenExpert seal (components/third-party/ProvenExpertSeal.tsx):
 *   category `functionality`.
 * The categories have to match the ones these cookies and scripts are filed
 * under in the CookieScript dashboard.
 *
 * The state is read from CookieScript's API once its script has run, and
 * from its consent cookie before that. No decision yet means no consent.
 * `onConsentChange` reports every decision: acceptance, rejection, and a
 * later change in the banner's settings (withdrawal).
 */
import { useEffect, useState } from 'react';
import Cookies from 'js-cookie';

export type ConsentCategory =
  | 'strict'
  | 'performance'
  | 'targeting'
  | 'functionality'
  | 'unclassified';

export const CONSENT_COOKIE = 'CookieScriptConsent';
export const ATTRIBUTION_CATEGORY: ConsentCategory = 'targeting';
export const PROVENEXPERT_CATEGORY: ConsentCategory = 'functionality';

export interface ConsentState {
  /** 'accept' or 'reject'; null while the visitor has not decided. */
  action: 'accept' | 'reject' | null;
  categories: string[];
}

/** Events CookieScript dispatches on `window`. */
export const CONSENT_EVENTS = [
  'CookieScriptLoaded',
  'CookieScriptAccept',
  'CookieScriptAcceptAll',
  'CookieScriptReject',
] as const;

const ALL_CATEGORIES: ConsentCategory[] = [
  'strict',
  'performance',
  'targeting',
  'functionality',
  'unclassified',
];

function categoryList(value: unknown): string[] {
  let v = value;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v)
    ? v.filter((c): c is string => typeof c === 'string')
    : [];
}

function actionOf(value: unknown): ConsentState['action'] {
  return value === 'accept' || value === 'reject' ? value : null;
}

/** Pure: CookieScript's state object (`currentState()`) as ConsentState. */
export function normaliseState(raw: unknown): ConsentState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { action?: unknown; categories?: unknown };
  return { action: actionOf(r.action), categories: categoryList(r.categories) };
}

/**
 * Pure: the `CookieScriptConsent` cookie (JSON; `categories` is itself a
 * JSON string in it), or null when absent or unreadable.
 */
export function parseConsentCookie(
  raw: string | null | undefined
): ConsentState | null {
  if (!raw) return null;
  try {
    return normaliseState(JSON.parse(raw));
  } catch {
    try {
      return normaliseState(JSON.parse(decodeURIComponent(raw)));
    } catch {
      return null;
    }
  }
}

/** Pure: may `category` be used under `state`? Strict always may. */
export function consentGranted(
  state: ConsentState | null,
  category: ConsentCategory
): boolean {
  if (category === 'strict') return true;
  if (!state || state.action !== 'accept') return false;
  return state.categories.indexOf(category) !== -1;
}

interface CookieScriptApi {
  instance?: { currentState?: () => unknown };
}

declare global {
  interface Window {
    CookieScript?: CookieScriptApi;
  }
}

/** The visitor's decision now (API first, then the consent cookie). */
export function currentConsent(): ConsentState | null {
  if (typeof window === 'undefined') return null;
  try {
    const api = window.CookieScript?.instance?.currentState;
    if (typeof api === 'function') {
      const state = normaliseState(api());
      if (state && state.action) return state;
    }
  } catch {
    /* fall back to the cookie */
  }
  try {
    return parseConsentCookie(Cookies.get(CONSENT_COOKIE));
  } catch {
    return null;
  }
}

export function hasConsent(category: ConsentCategory): boolean {
  return consentGranted(currentConsent(), category);
}

/** Pure: the state one CookieScript event reports (null: read it again). */
export function stateFromEvent(
  type: string,
  detail: unknown
): ConsentState | null {
  if (type === 'CookieScriptReject')
    return { action: 'reject', categories: [] };
  if (type === 'CookieScriptAcceptAll')
    return { action: 'accept', categories: ALL_CATEGORIES.slice() };
  if (type === 'CookieScriptAccept' && detail && typeof detail === 'object') {
    const d = detail as { categories?: unknown };
    if (d.categories !== undefined)
      return { action: 'accept', categories: categoryList(d.categories) };
  }
  return null;
}

/**
 * Calls `listener` with the new state on every CookieScript decision.
 * Returns the unsubscribe function.
 */
export function onConsentChange(
  listener: (state: ConsentState | null) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (e: Event) => {
    const fromEvent = stateFromEvent(
      e.type,
      (e as CustomEvent).detail as unknown
    );
    if (fromEvent) listener(fromEvent);
    // No state in the event (loaded, or no detail): read it once CookieScript
    // has finished handling the event.
    else setTimeout(() => listener(currentConsent()), 0);
  };
  CONSENT_EVENTS.forEach((t) => window.addEventListener(t, handler));
  return () =>
    CONSENT_EVENTS.forEach((t) => window.removeEventListener(t, handler));
}

/** React: whether `category` is consented to, kept up to date. */
export function useConsent(category: ConsentCategory): boolean {
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    setGranted(hasConsent(category));
    return onConsentChange((state) =>
      setGranted(consentGranted(state, category))
    );
  }, [category]);
  return granted;
}
