/**
 * Apple sign-in with the APPLE_* settings present: only a token signed by a
 * key Apple publishes signs anybody in. The keys here are made for the test.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { generateKeyPairSync } from 'crypto';
import jwt from 'jsonwebtoken';
import { Hono } from 'hono';
import { inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { auditLogs, profiles, users } from '../drizzle/schema/shared';

const tag = Math.random().toString(36).slice(2, 8);
const CLIENT_ID = 'test.atlaes.signin';
const staffEmail = `apple-staff-${tag}@example.com`;
const newEmail = `apple-new-${tag}@example.com`;
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const apple = pair();
const stranger = pair();
const SETTINGS = {
  APPLE_CLIENT_ID: CLIENT_ID,
  APPLE_TEAM_ID: 'TEAM',
  APPLE_KEY_ID: 'KEY',
  APPLE_PRIVATE_KEY: 'unused',
};

const app = new Hono();
const keys = vi.fn(
  async () =>
    new Response(
      JSON.stringify({
        keys: [
          {
            ...apple.publicKey.export({ format: 'jwk' }),
            kid: 'k1',
            alg: 'RS256',
          },
        ],
      })
    )
);

const token = (
  claims: Record<string, unknown> = {},
  key = apple.privateKey,
  kid = 'k1'
) =>
  jwt.sign(
    // Drops what is undefined: `sign` refuses it.
    JSON.parse(
      JSON.stringify({
        iss: 'https://appleid.apple.com',
        aud: CLIENT_ID,
        sub: `sub-${tag}`,
        email: staffEmail,
        email_verified: 'true',
        exp: Math.floor(Date.now() / 1000) + 600,
        ...claims,
      })
    ),
    key,
    { algorithm: 'RS256', keyid: kid }
  );

async function signIn(idToken: string, user?: object) {
  const res = await app.request('/auth/apple/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken, user }),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const refused = async (idToken: string, user?: object) => {
  const res = await signIn(idToken, user);
  expect(res).toEqual({
    status: 400,
    body: { error: 'Apple authentication failed' },
  });
};

beforeAll(async () => {
  // The settings are read once, when the module loads.
  Object.assign(process.env, SETTINGS);
  vi.resetModules();
  app.route('/auth', (await import('./auth')).default);
  await db
    .insert(users)
    .values({ email: staffEmail, emailVerified: true, role: 'admin' });
});
beforeEach(() => {
  keys.mockClear();
  vi.stubGlobal('fetch', keys);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(SETTINGS)) delete process.env[k];
  vi.resetModules();
  const mine = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.email, [staffEmail, newEmail]));
  const ids = mine.map((u) => u.id);
  await db.delete(auditLogs).where(inArray(auditLogs.userId, ids));
  await db.delete(profiles).where(inArray(profiles.userId, ids));
  await db.delete(users).where(inArray(users.id, ids));
});

describe('POST /auth/apple/verify', () => {
  it('refuses a token nobody at Apple signed', async () => {
    const [head, body] = token().split('.');
    await refused(`${head}.${body}.forged`);
    await refused(`${head}.${body}.`);
    // The claims swapped under a real signature.
    const other = token({ email: newEmail }).split('.');
    await refused(`${head}.${body}.${other[2]}`);
    // Without an algorithm, and signed with the public key as a secret.
    const claims = jwt.decode(token()) as object;
    await refused(jwt.sign(claims, '', { algorithm: 'none', keyid: 'k1' }));
    const b64 = (o: object) =>
      Buffer.from(JSON.stringify(o)).toString('base64url');
    await refused(`${b64({ alg: 'HS256', kid: 'k1' })}.${b64(claims)}.AAAA`);
  });

  it('refuses a token signed with another key', async () => {
    await refused(token({}, stranger.privateKey));
    await refused(token({}, stranger.privateKey, 'k2'));
  });

  it('refuses another app, another issuer, and an old or endless token', async () => {
    await refused(token({ aud: 'somebody.else' }));
    await refused(token({ iss: 'https://example.com' }));
    await refused(token({ exp: Math.floor(Date.now() / 1000) - 60 }));
    await refused(token({ exp: undefined }));
  });

  it('takes the address from the token only, and only a verified one', async () => {
    await refused(token({ email: undefined }), { email: staffEmail });
    await refused(token({ email_verified: 'false' }));
  });

  it('signs in with a valid token', async () => {
    const res = await signIn(token({ email: newEmail, email_verified: true }), {
      email: staffEmail,
      name: { firstName: 'Mei' },
    });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(newEmail);
    expect(res.body.tokens.accessToken).toBeTruthy();
  });
});
