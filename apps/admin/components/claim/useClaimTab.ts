import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  claimTabOf,
  claimTabQuery,
  releaseOfHash,
  tabOfElement,
  type ClaimTab,
} from '@/lib/claim-tabs';

const readHash = () => {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return '';
  }
};

const MOVED = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * The open tab, from the address of the page. `page`: the claim; `ready`:
 * its sections are on the page.
 */
export function useClaimTab(
  page: string,
  ready: boolean
): {
  tab: ClaimTab;
  /** The section the address names, without the #. */
  hash: string;
  /** The payout the address names. */
  releaseId: string | null;
  setTab: (tab: ClaimTab) => void;
} {
  const query = useSearchParams().toString();
  // Not known while the page is rendered on the server.
  const [hash, setHash] = useState('');
  useEffect(() => {
    const read = () => setHash(readHash());
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [page, query]);

  // Where that section is. Cards load late, so look for eight seconds, or
  // until the person does something: then the tab must not change any more.
  const [found, setFound] = useState<{ hash: string; tab: ClaimTab } | null>(
    null
  );
  useEffect(() => {
    if (!ready || !hash) return;
    let ticks = 0;
    const stop = () => {
      clearInterval(timer);
      MOVED.forEach((e) => window.removeEventListener(e, stop));
    };
    const look = () => {
      const tab = tabOfElement(document.getElementById(hash));
      if (tab) setFound({ hash, tab });
      ticks += 1;
      if (tab || ticks >= 40) stop();
    };
    const timer = setInterval(look, 200);
    MOVED.forEach((e) => window.addEventListener(e, stop, { passive: true }));
    look();
    return stop;
  }, [ready, hash, page]);

  const setTab = useCallback(
    (tab: ClaimTab) => {
      // No navigation: what was typed on the page stays.
      window.history.replaceState(null, '', `?${claimTabQuery(query, tab)}`);
      setHash('');
    },
    [query]
  );
  return {
    tab: claimTabOf(
      hash,
      new URLSearchParams(query).get('tab'),
      hash && found?.hash === hash ? found.tab : null
    ),
    hash,
    releaseId: releaseOfHash(hash),
    setTab,
  };
}
