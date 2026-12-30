import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  claimTabOf,
  claimTabQuery,
  releaseOfHash,
  type ClaimTab,
} from '@/lib/claim-tabs';

const readHash = () => {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return '';
  }
};

/** The open tab, from the address of the page. `page`: the claim. */
export function useClaimTab(page: string): {
  tab: ClaimTab;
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

  const setTab = useCallback(
    (tab: ClaimTab) => {
      // No navigation: what was typed on the page stays.
      window.history.replaceState(null, '', `?${claimTabQuery(query, tab)}`);
      setHash('');
    },
    [query]
  );
  return {
    tab: claimTabOf(hash, new URLSearchParams(query).get('tab')),
    releaseId: releaseOfHash(hash),
    setTab,
  };
}
