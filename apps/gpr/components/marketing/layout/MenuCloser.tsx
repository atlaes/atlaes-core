'use client';

import { useEffect } from 'react';

const MENUS = '.mk-header details[open]';

/**
 * Closes the header menus (`<details>`) once a link in them is followed,
 * on a click elsewhere and on Escape. The header stays mounted between
 * pages, so an open menu would otherwise cover the next page (GPR Report,
 * Dec 2026).
 */
export function MenuCloser() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      const onLink = !!target?.closest('a');
      document.querySelectorAll<HTMLDetailsElement>(MENUS).forEach((menu) => {
        if (onLink || !target || !menu.contains(target)) menu.open = false;
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const open = Array.from(
        document.querySelectorAll<HTMLDetailsElement>(MENUS)
      );
      // The innermost menu only; focus goes back to what opened it.
      const menu = open[open.length - 1];
      if (!menu) return;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  return null;
}
