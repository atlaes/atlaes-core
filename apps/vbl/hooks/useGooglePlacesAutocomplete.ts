'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { parsePlace, type ParsedPlace } from '@/lib/places-address';

export type { ParsedPlace };

// Keep this hook identical in apps/vbl and apps/gpr (the apps share no
// package). Field mapping lives in lib/places-address.ts (tested).
//
// Client #13: Google Places Autocomplete integration for the address step.
// Lazy-loads the Google Maps JS SDK once per session. If the API key is
// missing or the script fails to load, the hook is a no-op and the plain
// text input continues to work unchanged — no hard dependency.
//
// Privacy (GPR lawyer's review, 17 Dec 2026): nothing is loaded from Google
// until the customer focuses or taps the address field, and the stylesheet
// the Maps script adds from fonts.googleapis.com is dropped, so no font is
// fetched from Google (the suggestion list uses the page font).
//
// Task 11 (item 17): the attach effect used to run once, keyed off the
// *identity* of the RefObject passed in. A plain `useRef` never changes
// identity, so if the underlying <input> DOM node wasn't attached yet at
// the moment this effect first ran (e.g. a slower mount path, or the input
// briefly not present while a parent re-renders), the hook would silently
// no-op forever for that mount — nothing ever re-triggered the effect once
// the node actually appeared. This is now driven by a callback ref (state)
// instead of a RefObject, so the attach effect re-runs whenever the node
// itself appears/changes/disappears, and re-attaches after the async SDK
// script load resolves regardless of mount timing.

interface Options {
  onPlaceSelected: (place: ParsedPlace) => void;
  /** ISO 3166-1 alpha-2: only suggest addresses in this country. Read once
   * when the widget attaches. */
  country?: string;
}

// Hoist loader state so multiple mounts share a single script tag.
let loaderPromise: Promise<void> | null = null;

const GOOGLE_FONTS_URL = /^https?:\/\/fonts\.(googleapis|gstatic)\.com\//i;
const GOOGLE_FONTS_CSS = /fonts\.(googleapis|gstatic)\.com/i;

/** A <link> or <style> that would load a font from Google. */
export const isGoogleFontNode = (node: unknown): boolean => {
  if (!node || typeof node !== 'object') return false;
  const el = node as { tagName?: string; href?: string; textContent?: string };
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'LINK') return GOOGLE_FONTS_URL.test(el.href || '');
  if (tag === 'STYLE') return GOOGLE_FONTS_CSS.test(el.textContent || '');
  return false;
};

let fontGuarded = false;

// The Maps script inserts its font stylesheet into <head>; skip that node.
const guardGoogleFonts = () => {
  if (fontGuarded || typeof document === 'undefined') return;
  fontGuarded = true;
  const head = document.head;
  const insertBefore = head.insertBefore;
  const appendChild = head.appendChild;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (head as any).insertBefore = function (node: Node, child: Node | null) {
    if (isGoogleFontNode(node)) return node;
    return insertBefore.call(this, node, child);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (head as any).appendChild = function (node: Node) {
    if (isGoogleFontNode(node)) return node;
    return appendChild.call(this, node);
  };
};

const loadGoogleMapsSdk = (apiKey: string): Promise<void> => {
  if (typeof window === 'undefined') return Promise.reject(new Error('SSR'));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if ((window as any).google?.maps?.places) return Promise.resolve();
  if (loaderPromise) return loaderPromise;

  guardGoogleFonts();
  loaderPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-google-maps-sdk]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () =>
        reject(new Error('script load'))
      );
      return;
    }
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places`;
    script.async = true;
    script.defer = true;
    script.dataset.googleMapsSdk = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('script load'));
    document.head.appendChild(script);
  });
  return loaderPromise;
};

export const useGooglePlacesAutocomplete = (
  inputRef: React.RefObject<HTMLInputElement>,
  { onPlaceSelected, country }: Options
) => {
  // Keep the latest callback without re-running the attach effect.
  const callbackRef = useRef(onPlaceSelected);
  useEffect(() => {
    callbackRef.current = onPlaceSelected;
  }, [onPlaceSelected]);
  const countryRef = useRef(country);
  countryRef.current = country;

  // Task 11: track the actual DOM node via state (populated by a callback
  // ref below) instead of relying on the caller's RefObject identity, which
  // never changes and therefore can't signal when the node mounts. This
  // lets the attach effect re-run whenever the node appears — including on
  // a delayed/remounted input — while still writing through to the
  // caller's RefObject so existing consumers (e.g. Address.tsx) keep
  // working unchanged.
  const [node, setNode] = useState<HTMLInputElement | null>(
    inputRef.current ?? null
  );

  const attachNode = useCallback(
    (el: HTMLInputElement | null) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (inputRef as any).current = el;
      setNode(el);
    },
    [inputRef]
  );

  // Guard against double-attaching an Autocomplete instance to the same
  // node (e.g. StrictMode double-invoke or rapid re-renders).
  const attachedNodeRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    if (!apiKey || !node) return;
    if (attachedNodeRef.current === node) return;

    let cancelled = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let listener: any = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let autocomplete: any = null;
    // What the customer typed last. Google overwrites the input with the
    // suggestion text (no input event), so this keeps the typed house
    // number for results that come back without one.
    let typed = node.value;
    const onInput = () => {
      typed = node.value;
    };
    node.addEventListener('input', onInput);

    const attach = () =>
      loadGoogleMapsSdk(apiKey)
        .then(() => {
          if (cancelled || !node) return;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const google = (window as any).google;
          if (!google?.maps?.places?.Autocomplete) return;

          const restrict = countryRef.current;
          autocomplete = new google.maps.places.Autocomplete(node, {
            types: ['address'],
            fields: ['address_components', 'formatted_address'],
            ...(restrict
              ? { componentRestrictions: { country: restrict.toLowerCase() } }
              : {}),
          });
          attachedNodeRef.current = node;
          // Testable seam: autocomplete itself can't be e2e-tested (external
          // Google API), but this attribute lets a test or manual check
          // confirm the hook actually attached to the node.
          node.dataset.placesAutocomplete = 'attached';

          listener = autocomplete.addListener('place_changed', () => {
            const place = autocomplete.getPlace();
            if (!place?.address_components) return;
            const parsed = parsePlace(place.address_components, typed);
            // No street in the result (city-only pick): keep what was typed.
            if (!parsed.streetAndNumber) parsed.streetAndNumber = typed.trim();
            callbackRef.current(parsed);
          });
        })
        .catch(() => {
          // Silent fallback — the input still works as a plain text field.
        });

    // Load Google only once the customer reaches for the field (already
    // loaded: attach straight away).
    const onFirstUse = () => {
      node.removeEventListener('focus', onFirstUse);
      node.removeEventListener('pointerdown', onFirstUse);
      attach();
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (
      (window as any).google?.maps?.places ||
      document.activeElement === node
    ) {
      attach();
    } else {
      node.addEventListener('focus', onFirstUse);
      node.addEventListener('pointerdown', onFirstUse);
    }

    return () => {
      cancelled = true;
      node.removeEventListener('input', onInput);
      node.removeEventListener('focus', onFirstUse);
      node.removeEventListener('pointerdown', onFirstUse);
      if (listener && listener.remove) listener.remove();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const google = (window as any).google;
      if (google?.maps?.event && autocomplete) {
        google.maps.event.clearInstanceListeners(autocomplete);
      }
      // Google's Autocomplete widget appends a `.pac-container` dropdown
      // div directly to document.body (not inside `node`), and
      // clearInstanceListeners doesn't remove it — so it must be cleaned
      // up manually or it's orphaned on every re-attach. Removing every
      // `.pac-container` on the page is safe only because this hook
      // guards against multiple concurrent attaches and Address.tsx is
      // the sole consumer (verified: no other component uses this hook);
      // if multiple autocomplete instances could coexist, this would need
      // to be scoped to the instance being torn down.
      document.querySelectorAll('.pac-container').forEach((el) => el.remove());
      if (attachedNodeRef.current === node) {
        attachedNodeRef.current = null;
        delete node.dataset.placesAutocomplete;
      }
    };
  }, [node]);

  return attachNode;
};
