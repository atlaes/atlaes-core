import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FRIEND_KEY,
  applyFriendConsent,
  asksForCode,
  captureFriendCode,
  cleanFriendCode,
  forgetFriendCode,
  friendCodeField,
  friendLink,
  getFriendCode,
  setFriendCode,
} from './friend-referral';

const accepted = { action: 'accept' as const, categories: ['targeting'] };
let consent: { action: string; categories: string[] } | null;
let stored: Map<string, string>;
const g = globalThis as unknown as { window?: unknown };

const visit = (search: string) => {
  (g.window as { location: object }).location = { search };
  captureFriendCode();
};

beforeEach(() => {
  consent = null;
  stored = new Map();
  g.window = {
    location: { search: '' },
    CookieScript: { instance: { currentState: () => consent } },
    localStorage: {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
      removeItem: (k: string) => void stored.delete(k),
    },
  };
  forgetFriendCode();
});
afterEach(() => {
  delete g.window;
});

describe('friend code', () => {
  it('is read from the link and as people type it', () => {
    expect(friendLink('https://example.com', 'ABCD2345')).toBe(
      'https://example.com/check/3-step?friend=ABCD2345'
    );
    expect(cleanFriendCode(' abcd-2345 ')).toBe('ABCD2345');
    expect(cleanFriendCode('ABCD')).toBeNull();
    expect(cleanFriendCode('<script>')).toBeNull();
    visit('?friend=abcd2345');
    expect(friendCodeField()).toEqual({ friendCode: 'ABCD2345' });
    // Another page of the same visit.
    visit('');
    expect(getFriendCode()).toBe('ABCD2345');
  });

  it('is not stored before consent, and is on acceptance', () => {
    visit('?friend=ABCD2345');
    expect(stored.size).toBe(0);
    applyFriendConsent(accepted);
    expect(stored.get(FRIEND_KEY)).toContain('ABCD2345');
  });

  it('is deleted on rejection and kept for this visit only', () => {
    consent = accepted;
    visit('?friend=ABCD2345');
    expect(stored.size).toBe(1);
    applyFriendConsent({ action: 'reject', categories: [] });
    expect(stored.size).toBe(0);
    expect(getFriendCode()).toBe('ABCD2345');
    // A stored code without consent is neither read nor kept.
    forgetFriendCode();
    stored.set(
      FRIEND_KEY,
      JSON.stringify({ code: 'ABCD2345', at: Date.now() })
    );
    consent = null;
    expect(getFriendCode()).toBeNull();
    visit('');
    expect(stored.size).toBe(0);
  });

  it('comes back on a later visit, for 90 days', () => {
    consent = accepted;
    const day = 24 * 60 * 60 * 1000;
    const put = (days: number) =>
      stored.set(
        FRIEND_KEY,
        JSON.stringify({ code: 'ABCD2345', at: Date.now() - days * day })
      );
    put(89);
    expect(getFriendCode()).toBe('ABCD2345');
    put(91);
    expect(getFriendCode()).toBeNull();
  });

  it('is asked for only while the programme is on', () => {
    const q = { open: true, pending: false, code: null };
    expect(asksForCode(q, true)).toBe(true);
    // After the order only to confirm one that was given before.
    expect(asksForCode(q, false)).toBe(false);
    expect(asksForCode({ ...q, pending: true }, false)).toBe(true);
    expect(asksForCode({ ...q, open: false, pending: true }, true)).toBe(false);
    expect(asksForCode(null, true)).toBe(false);
  });

  it('can be typed over or cleared', () => {
    visit('?friend=ABCD2345');
    setFriendCode('wxyz-6789');
    expect(getFriendCode()).toBe('WXYZ6789');
    setFriendCode('');
    expect(friendCodeField()).toEqual({});
  });
});
