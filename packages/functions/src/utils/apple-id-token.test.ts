/** Apple's keys: loaded when needed, kept, and no sign-in without them. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'crypto';
import jwt from 'jsonwebtoken';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const token = (kid: string) =>
  jwt.sign({ email: 'mei@example.com', email_verified: true }, privateKey, {
    algorithm: 'RS256',
    keyid: kid,
    issuer: 'https://appleid.apple.com',
    audience: 'app',
    subject: 's',
    expiresIn: 7200,
  });
const answer = (...kids: string[]) =>
  new Response(
    JSON.stringify({
      keys: kids.map((kid) => ({
        ...publicKey.export({ format: 'jwk' }),
        kid,
      })),
    })
  );
const fetched = vi.fn();
let verify: (typeof import('./apple-id-token'))['verifyAppleIdToken'];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-04T10:00:00Z'));
  vi.resetModules();
  fetched.mockReset();
  vi.stubGlobal('fetch', fetched);
  ({ verifyAppleIdToken: verify } = await import('./apple-id-token'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('asks Apple only when a token comes, and keeps the keys', async () => {
  expect(fetched).not.toHaveBeenCalled();
  fetched.mockImplementation(async () => answer('a'));
  for (let i = 0; i < 2; i++)
    expect(await verify(token('a'), 'app')).toEqual({
      appleId: 's',
      email: 'mei@example.com',
    });
  expect(fetched).toHaveBeenCalledTimes(1);
  // Made-up key ids do not send a request each.
  for (const kid of ['x', 'y', 'z'])
    await expect(verify(token(kid), 'app')).rejects.toThrow('unknown key');
  expect(fetched).toHaveBeenCalledTimes(1);
});

it('finds a new key of Apple after a minute', async () => {
  fetched.mockImplementation(async () => answer('a'));
  await verify(token('a'), 'app');
  fetched.mockImplementation(async () => answer('a', 'b'));
  vi.setSystemTime(new Date('2027-01-04T10:01:01Z'));
  expect((await verify(token('b'), 'app')).appleId).toBe('s');
});

it('refuses when the keys cannot be loaded', async () => {
  fetched.mockRejectedValue(new Error('offline'));
  await expect(verify(token('a'), 'app')).rejects.toThrow('offline');
  fetched.mockResolvedValue(new Response('', { status: 503 }));
  await expect(verify(token('a'), 'app')).rejects.toThrow('503');
});
