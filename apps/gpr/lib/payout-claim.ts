/**
 * Which refund the client looks at when the account holds more than one: the
 * case of the link they opened (`?claim=`), kept for the tab, else the one
 * they chose. Null: the server decides, or asks for the choice.
 */
import { useSyncExternalStore } from 'react';

const KEY = 'gpr-payout-claim';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const listeners = new Set<() => void>();
let stored: string | null | undefined;
/** Not this client's (another account on the same tab, an old link). */
let refused: string | null = null;

/** The case a link names; null without one or when it is no id. */
export function claimInQuery(search: string): string | null {
  const id = new URLSearchParams(search).get('claim');
  return id && UUID.test(id) ? id : null;
}

/** The path with the case in it, so that it survives a sign-in. */
export function withClaim(path: string, claim: string | null): string {
  if (!claim) return path;
  return `${path}${path.includes('?') ? '&' : '?'}claim=${claim}`;
}

function save(id: string | null) {
  stored = id;
  try {
    if (id) sessionStorage.setItem(KEY, id);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private mode: kept in memory for this page.
  }
}

export function currentPayoutClaim(): string | null {
  if (typeof window === 'undefined') return null;
  if (stored === undefined) {
    try {
      stored = sessionStorage.getItem(KEY);
    } catch {
      stored = null;
    }
  }
  const linked = claimInQuery(window.location.search);
  if (linked && linked !== refused && linked !== stored) save(linked);
  return stored ?? null;
}

/** The server opened this case; the next screens stay on it. */
export function keepPayoutClaim(id: string) {
  if (id === refused) refused = null;
  save(id);
  listeners.forEach((l) => l());
}

/** The server does not know this case for the client. */
export function dropPayoutClaim(id: string) {
  refused = id;
  if (stored === id) save(null);
  listeners.forEach((l) => l());
}

/** Back to the refund the account opens on; the case can be chosen again. */
export function leavePayoutClaim(id: string) {
  if (claimInQuery(window.location.search) === id) refused = id;
  if (stored === id) save(null);
  listeners.forEach((l) => l());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const usePayoutClaim = () =>
  useSyncExternalStore(subscribe, currentPayoutClaim, () => null);
