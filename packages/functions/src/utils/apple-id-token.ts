/**
 * Checks an Apple ID token before anybody is signed in with it: signed by
 * one of Apple's published keys, issued by Apple for this app, not expired,
 * and with an e-mail address Apple has verified. Throws otherwise, also when
 * the keys cannot be loaded.
 */
import { createPublicKey, type JsonWebKey, type KeyObject } from 'crypto';
import jwt from 'jsonwebtoken';

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_KEYS_URL = `${APPLE_ISSUER}/auth/keys`;
const KEYS_FRESH_MS = 60 * 60 * 1000;
/** An unknown key id loads the keys again, but not more often than this. */
const KEYS_RELOAD_MS = 60 * 1000;

let cache: { at: number; keys: Map<string, KeyObject> } | null = null;

async function loadKeys(): Promise<Map<string, KeyObject>> {
  const res = await fetch(APPLE_KEYS_URL, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Apple keys: HTTP ${res.status}`);
  const body = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
  const keys = new Map(
    body.keys
      .filter((k) => k.kty === 'RSA')
      .map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })] as const)
  );
  cache = { at: Date.now(), keys };
  return keys;
}

async function appleKey(kid: string): Promise<KeyObject> {
  const age = cache ? Date.now() - cache.at : Infinity;
  const known = age < KEYS_FRESH_MS ? cache!.keys.get(kid) : undefined;
  const key =
    known ?? (age < KEYS_RELOAD_MS ? undefined : (await loadKeys()).get(kid));
  if (!key) throw new Error('Apple ID token: unknown key');
  return key;
}

export async function verifyAppleIdToken(
  idToken: string,
  clientId: string
): Promise<{ appleId: string; email: string }> {
  const kid = jwt.decode(idToken, { complete: true })?.header.kid;
  if (!kid) throw new Error('Apple ID token: no key id');
  const payload = jwt.verify(idToken, await appleKey(kid), {
    algorithms: ['RS256'],
    issuer: APPLE_ISSUER,
    audience: clientId,
  });
  if (typeof payload === 'string' || !payload.exp || !payload.sub)
    throw new Error('Apple ID token: incomplete');
  // Apple sends the flag as a boolean or as text.
  if (!payload.email || String(payload.email_verified) !== 'true')
    throw new Error('Apple ID token: no verified e-mail address');
  return { appleId: payload.sub, email: String(payload.email) };
}
