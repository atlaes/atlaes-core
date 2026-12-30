import { useEffect } from 'react';

const STOP = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Goes to the section or row the address names (#…) once the page has its
 * data. The cards load one after the other and push each other down, so it
 * keeps the place for two seconds, or until the person moves.
 */
export function useScrollToHash(
  ready: boolean,
  key = '',
  /** Another element than the one in the address. */
  target?: string | null
) {
  useEffect(() => {
    const id = target || decodeURIComponent(window.location.hash.slice(1));
    if (!ready || !id) return;
    let ticks = 0;
    let found = 0;
    const stop = () => {
      clearInterval(timer);
      STOP.forEach((e) => window.removeEventListener(e, stop));
    };
    const timer = setInterval(() => {
      const element = document.getElementById(id);
      element?.scrollIntoView({ block: 'start' });
      if (element) found += 1;
      ticks += 1;
      if (found >= 10 || ticks >= 40) stop();
    }, 200);
    STOP.forEach((e) => window.addEventListener(e, stop, { passive: true }));
    return stop;
  }, [ready, key, target]);
}
