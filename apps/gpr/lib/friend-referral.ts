'use client';

/**
 * A friend's referral code (`/check/3-step?friend=CODE`, or typed in).
 *
 * It goes to the server with a form the visitor sends themself; opening the
 * link alone records nothing. In the browser it follows the rules of the
 * partner attribution (lib/attribution.ts): in memory for this visit, and
 * stored only while the visitor accepts the `targeting` category. Rejection
 * or withdrawal deletes it.
 */
import { useEffect } from 'react';
import {
  ATTRIBUTION_CATEGORY,
  consentGranted,
  hasConsent,
  onConsentChange,
  type ConsentState,
} from './consent';

export const FRIEND_PARAM = 'friend';
export const FRIEND_KEY = 'gpr_friend_code';
/** As long as the attribution record; the server keeps the date for good. */
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

/** Pure: the code in what somebody typed, or null when it cannot be one. */
export function cleanFriendCode(value: string | null | undefined) {
  const code = (value ?? '').replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{8}$/.test(code) ? code : null;
}

export const friendLink = (origin: string, code: string) =>
  `${origin}/check/3-step?${FRIEND_PARAM}=${encodeURIComponent(code)}`;

let memory: string | null = null;

function readStored(now = Date.now()): string | null {
  try {
    const raw = window.localStorage.getItem(FRIEND_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { code?: string; at?: number };
    const fresh = typeof v.at === 'number' && now - v.at < KEEP_MS;
    if (!fresh) window.localStorage.removeItem(FRIEND_KEY);
    return fresh ? cleanFriendCode(v.code) : null;
  } catch {
    return null;
  }
}

function store(code: string | null): void {
  try {
    if (code)
      window.localStorage.setItem(
        FRIEND_KEY,
        JSON.stringify({ code, at: Date.now() })
      );
    else window.localStorage.removeItem(FRIEND_KEY);
  } catch {
    /* storage blocked: the code stays in memory */
  }
}

/** A consent decision: store what this visit brought, or delete it. */
export function applyFriendConsent(state: ConsentState | null): void {
  if (!consentGranted(state, ATTRIBUTION_CATEGORY)) store(null);
  else if (memory) store(memory);
}

/** The code in the address, if there is one. The latest link counts. */
export function captureFriendCode(): void {
  if (typeof window === 'undefined') return;
  const code = cleanFriendCode(
    new URLSearchParams(window.location.search).get(FRIEND_PARAM)
  );
  if (code) memory = code;
  if (!hasConsent(ATTRIBUTION_CATEGORY)) store(null);
  else if (code) store(code);
}

export function getFriendCode(): string | null {
  if (typeof window === 'undefined') return null;
  return memory ?? (hasConsent(ATTRIBUTION_CATEGORY) ? readStored() : null);
}

/** Typed in, or cleared, by the visitor: for this visit. */
export function setFriendCode(value: string): void {
  memory = cleanFriendCode(value);
  if (!memory) store(null);
}

/** The code was used, or refused: it is not offered again. */
export function forgetFriendCode(): void {
  memory = null;
  store(null);
}

/** For the body of a form: nothing without a code. */
export const friendCodeField = (): { friendCode?: string } => {
  const friendCode = getFriendCode();
  return friendCode ? { friendCode } : {};
};

/** Whether the client's pages ask for a friend's code (from the server). */
export interface CodeQuestion {
  /** "Refer a friend" is switched on. */
  open: boolean;
  /** A code was given with their address and waits for them to confirm it. */
  pending: boolean;
  /** That code, when there is only one. */
  code: string | null;
}

/** Before the order everybody can add a code; later only to confirm one. */
export const asksForCode = (q: CodeQuestion | null, mayAdd: boolean): boolean =>
  !!q?.open && (q.pending || mayAdd);

/** In the root layout; renders nothing. */
export function FriendCodeCapture(): null {
  useEffect(() => {
    captureFriendCode();
    return onConsentChange(applyFriendConsent);
  }, []);
  return null;
}
