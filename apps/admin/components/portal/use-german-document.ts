'use client';

import { useEffect } from 'react';

/**
 * The app's <html> is English for the staff admin. While a portal screen
 * is open, screen readers and the browser's hyphenation get German.
 */
export function useGermanDocument(active = true) {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const before = root.lang;
    root.lang = 'de';
    return () => {
      root.lang = before;
    };
  }, [active]);
}
