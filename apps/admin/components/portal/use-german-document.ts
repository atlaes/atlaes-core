'use client';

import { useEffect } from 'react';

/**
 * The app's <html> is English for the staff admin. While a portal screen
 * is open, screen readers and the browser's hyphenation get German. The
 * first page load has it from the server (middleware.ts); this follows the
 * moves between portal and admin inside the app.
 */
export function useGermanDocument(active = true) {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.lang = 'de';
    return () => {
      root.lang = 'en';
    };
  }, [active]);
}
