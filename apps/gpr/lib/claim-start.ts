'use client';

/**
 * What started a claim (Johannes, 30 Dec 2026): the button, calculator or
 * widget, where it sits, and the last content page before the claim flow.
 *
 * One listener in the root layout (`<ClaimStartCapture />`). It reads the
 * marks of the pages: `data-claim-start="button|calculator|eligibility|
 * widget"` on the control, `data-placement="…"` on the nearest block around
 * it. Without marks: a link into the claim flow, or the last control clicked
 * before the page changed to it, placed as `/page#nearest-id`.
 *
 * The record is part of the attribution record (`claimStart`,
 * lib/attribution.ts) and follows its consent rule: in memory for this page
 * view until the visitor accepts `targeting`, deleted on rejection or
 * withdrawal, sent only with consent. It holds paths and names of page
 * blocks: no query strings, no texts, no answers.
 */
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  getAttribution,
  storeClaimStart,
  widgetParams,
  type Attribution,
} from './attribution';
import {
  ATTRIBUTION_CATEGORY,
  consentGranted,
  onConsentChange,
} from './consent';
import { publicPath } from './public-paths';

export const CLAIM_START_KINDS = [
  'button',
  'calculator',
  'eligibility',
  'widget',
] as const;
export type ClaimStartKind = (typeof CLAIM_START_KINDS)[number];

export interface ClaimStart {
  /** ISO timestamp. */
  at: string;
  kind?: ClaimStartKind;
  /** `india-hero`, a partner widget's tag, or `/pricing#fees`. */
  placement?: string;
  /** Path of the last content page before the claim flow. */
  lastContentPage?: string;
}

/** Addresses that open the claim flow. */
const CLAIM_ENTRY = /^\/(check|get-your-refund|claims\/new)(\/|$)/;
/** Public, but the flow itself and no content. */
const CHECK = /^\/check\//;
/** Blocks of our own widgets that have no mark. */
const WIDGETS = '.mk-widget, .mk-flow-card';
/** How long a start belongs to the visit it began. */
const SAME_VISIT_MS = 24 * 60 * 60 * 1000;
/** A page change this soon after a click came from it. */
const AFTER_CLICK_MS = 10 * 1000;
/** How often and how long to look for a decision that was announced. */
const RETRY_MS = 250;
const RETRIES = 40;

export const isClaimEntry = (path: string) => CLAIM_ENTRY.test(path);

/** Pure: a page's path when it is a known content page, else undefined. */
export function contentPage(
  path: string | null | undefined
): string | undefined {
  const known = publicPath(path);
  return known && !CHECK.test(known) ? known : undefined;
}

/** The part of a DOM element this needs (tests use plain objects). */
export interface ElementLike {
  closest(selector: string): ElementLike | null;
  getAttribute(name: string): string | null;
  parentElement?: ElementLike | null;
}

const name = (v: string | null | undefined): string | undefined => {
  const s = (v || '').trim();
  return /^[\w\-./]{1,100}$/.test(s) ? s : undefined;
};

/** The nearest id a person wrote; React's own (`:r1:`) say nothing. */
function nearestId(from: ElementLike): string | undefined {
  let el = from.closest('[id]');
  while (el) {
    const id = name(el.getAttribute('id'));
    if (id) return id;
    el = el.parentElement ? el.parentElement.closest('[id]') : null;
  }
  return undefined;
}

/** Path of a link on this site, else null. */
function linkPath(el: ElementLike, origin: string): string | null {
  const href = el.closest('a[href]')?.getAttribute('href');
  if (!href) return null;
  try {
    const url = new URL(href, origin);
    return url.origin === origin ? url.pathname : null;
  } catch {
    return null;
  }
}

export interface ClickedControl {
  start: Pick<ClaimStart, 'kind' | 'placement'>;
  /** Certain to start the claim: marked, or a link into the flow. */
  sure: boolean;
}

/** Pure: what a click on `target` says, or null when it hit no control. */
export function readClick(
  target: ElementLike,
  page: { path: string; origin: string }
): ClickedControl | null {
  const mark = target.closest('[data-claim-start]');
  const control = mark || target.closest('a[href], button, [role="button"]');
  if (!control) return null;
  const marked = CLAIM_START_KINDS.find(
    (k) => k === mark?.getAttribute('data-claim-start')
  );
  const id = nearestId(control);
  // Never a path of the client's account: it can carry a case number.
  const where = publicPath(page.path) || '';
  return {
    start: {
      kind: marked || (control.closest(WIDGETS) ? 'widget' : 'button'),
      placement:
        name(
          control.closest('[data-placement]')?.getAttribute('data-placement')
        ) ||
        where + (id ? '#' + id : '') ||
        undefined,
    },
    sure: !!marked || isClaimEntry(linkPath(control, page.origin) || ''),
  };
}

/**
 * Pure: whether the stored start still counts for a step taken inside the
 * claim flow. The button that brought the visitor in started the claim, not
 * the flow's own buttons; a start from an earlier visit did not.
 */
export function startOfThisVisit(
  record: Pick<Attribution, 'claimStart' | 'touches'> | null,
  held: ClaimStart | null,
  now = Date.now()
): boolean {
  const start = held || record?.claimStart;
  const at = Date.parse(start?.at || '');
  if (Number.isNaN(at) || now - at > SAME_VISIT_MS) return false;
  const touches = record?.touches || [];
  const arrived = Date.parse(touches[touches.length - 1]?.at || '');
  return Number.isNaN(arrived) || at >= arrived;
}

// ------------------------------------------------- this page view, in memory

/** Noted before the visitor's consent can be read. */
let held: ClaimStart | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let clicked: { start: ClaimStart; time: number } | null = null;
let page = '';
let lastContent: string | undefined;

export function _resetClaimStartForTests(): void {
  forgetHeld();
  clicked = null;
  page = '';
  lastContent = undefined;
}

function forgetHeld(): void {
  held = null;
  clearTimeout(retry);
}

/** Writes the start as soon as the consent can be read; until then memory. */
function keep(start: ClaimStart): void {
  held = start;
  if (storeClaimStart(start)) forgetHeld();
}

const withPage = (
  start: Pick<ClaimStart, 'kind' | 'placement'>
): ClaimStart => ({
  at: new Date().toISOString(),
  ...start,
  ...(lastContent ? { lastContentPage: lastContent } : {}),
});

/** A click anywhere on the site. */
export function onClaimClick(target: ElementLike): void {
  const loc = window.location;
  const hit = readClick(target, { path: loc.pathname, origin: loc.origin });
  if (!hit) return;
  const start = withPage(hit.start);
  clicked = { start, time: Date.now() };
  if (!hit.sure) return;
  // Inside the flow only when nothing outside it started this claim.
  if (!contentPage(loc.pathname) && startOfThisVisit(getAttribution(), held))
    return;
  keep(start);
}

/** A page was opened: the first one of a load, or the next one. */
export function onClaimPage(path: string): void {
  const first = !page;
  const from = page;
  page = path;
  if (held) keep(held);
  const content = contentPage(path);
  if (content) {
    lastContent = content;
    return;
  }
  if (!isClaimEntry(path)) return;
  if (first) {
    // A partner's widget leads straight into the flow with its own tag.
    const placement = name(widgetParams(window.location.search).placement);
    if (placement) {
      keep(withPage({ kind: 'widget', placement }));
      return;
    }
    lastContent = referringPage();
  }
  if (!lastContent || (!first && !contentPage(from))) return;
  const click =
    clicked && Date.now() - clicked.time < AFTER_CLICK_MS ? clicked : null;
  const record = getAttribution();
  // The click that led here was noted already.
  const noted = held || record?.claimStart;
  if (click ? noted?.at === click.start.at : startOfThisVisit(record, held))
    return;
  keep(click ? click.start : withPage({}));
}

/** The content page of this site that a full page load came from. */
function referringPage(): string | undefined {
  try {
    const url = new URL(document.referrer);
    return url.origin === window.location.origin
      ? contentPage(url.pathname)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Mounted once, in the root layout; renders nothing. */
export function ClaimStartCapture(): null {
  const pathname = usePathname();
  useEffect(() => {
    onClaimPage(pathname || window.location.pathname);
  }, [pathname]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      // `auxclick` also reports the right button.
      if (e.button > 1 || !(e.target instanceof Element)) return;
      onClaimClick(e.target);
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    const off = onConsentChange(onClaimConsent);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
      off();
    };
  }, []);
  return null;
}

/**
 * A consent decision: store what was held back, or forget it. CookieScript
 * may announce an acceptance before its API or cookie shows it, so the start
 * waits in memory until the consent can be read. It is gone when the page is
 * left first.
 */
export function onClaimConsent(
  state: Parameters<Parameters<typeof onConsentChange>[0]>[0]
): void {
  if (!state || !state.action) return;
  if (!consentGranted(state, ATTRIBUTION_CATEGORY)) {
    forgetHeld();
    return;
  }
  clearTimeout(retry);
  const attempt = (left: number) => {
    if (!held) return;
    if (storeClaimStart(held)) forgetHeld();
    else if (left > 0) retry = setTimeout(attempt, RETRY_MS, left - 1);
  };
  attempt(RETRIES);
}
