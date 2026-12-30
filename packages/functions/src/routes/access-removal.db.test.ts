/**
 * Removing a law firm member against PostgreSQL (handover v1.2 ch. 11:
 * "Recheck on every request, including an already open session and
 * previously copied links"). Each way in works before the removal and is
 * refused right after it.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Hono } from 'hono';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import * as emails from '../services/email';
import { AuthService } from '../utils/auth';
import { currentFileAudience, fileLinkUrl } from '../utils/file-link';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import { claimCorrespondence, claimsTable } from '../drizzle/schema/claims';
import { LawFirmService } from '../services/law-firm';
import { createChallengeToken } from '../services/totp/service';
import { securityHeaders } from '../middleware/security';
import { env } from '../utils/env';
import admin from './admin';
import auth from './auth';
import authTwoFactor from './auth-2fa';
import files from './files';
import lawFirm from './law-firm';

const tag = `rm${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.use('*', securityHeaders);
app.route('/api/auth/2fa', authTwoFactor);
app.route('/api/auth', auth);
app.route('/api/admin', admin);
app.route('/api/law-firm', lawFirm);
app.route('/api/files', files);

const userIds: string[] = [];
let firmId = '';
let claimId = '';
let docId = '';
let corrId = '';
let managerId = '';
let manager = '';
let n = 0;

async function makeUser(role: string) {
  const [u] = await db
    .insert(users)
    .values({
      email: `${tag}-${role}-${n++}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(u.id);
  return u;
}

const session = (u: { id: string; email: string; role: string | null }) =>
  AuthService.generateTokens({
    userId: u.id,
    email: u.email,
    emailVerified: true,
    role: u.role ?? 'user',
    mfa: Math.floor(Date.now() / 1000),
  });

async function makeMember(role = 'law_firm') {
  const user = await makeUser(role);
  const [member] = await db
    .insert(lawFirmMembers)
    .values({ lawFirmId: firmId, userId: user.id })
    .returning();
  return { user, member, tokens: session(user) };
}

const get = (path: string, token?: string) =>
  app.request(path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
const post = (path: string, body: object) =>
  app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const start2fa = (token: string) =>
  app.request('/api/auth/2fa/enrol/start', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
const remove = async (memberId: string) => {
  const res = await app.request(
    `/api/admin/law-firms/${firmId}/members/${memberId}`,
    { method: 'DELETE', headers: { Authorization: `Bearer ${manager}` } }
  );
  expect(res.status).toBe(200);
};

/** The link the portal hands out for the one file of the case. */
async function fileLink(token: string): Promise<string> {
  const res = await get(
    `/api/law-firm/claims/${claimId}/correspondence/${corrId}/download`,
    token
  );
  expect(res.status).toBe(200);
  const { downloadUrl } = (await res.json()) as { downloadUrl: string };
  return new URL(downloadUrl).pathname;
}

beforeAll(async () => {
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, active: true })
    .returning();
  firmId = firm.id;
  const m = await makeUser('admin');
  managerId = m.id;
  manager = session(m).accessToken;
  const client = await makeUser('user');
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: client.id,
      // The portal shows letters on the case for the other services only.
      caseType: 'bav_cashout',
      status: 'processing',
      firstName: 'Mei',
      lastName: 'Tanaka',
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date(),
      submittedAt: new Date(),
    })
    .returning();
  claimId = claim.id;
  const [doc] = await db
    .insert(documents)
    .values({
      userId: client.id,
      fileName: 'brief.pdf',
      fileType: 'application/pdf',
      fileSize: 4,
      s3Key: `test/${tag}/brief.pdf`,
      documentType: 'letter',
    })
    .returning();
  docId = doc.id;
  const [corr] = await db
    .insert(claimCorrespondence)
    .values({
      claimId,
      documentId: docId,
      direction: 'provider_in',
      source: 'law_firm',
      lawFirmId: firmId,
    })
    .returning();
  corrId = corr.id;
});

beforeEach(async () => {
  // There is no bucket in tests; the link itself is the real one.
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key, expiresIn = 3600, name) => {
      const audience = currentFileAudience();
      return audience
        ? fileLinkUrl(audience, key, expiresIn, name)
        : `https://s3.test/${key}`;
    }
  );
  vi.spyOn(s3, 'openFile').mockImplementation(async () => ({
    stream: new Blob(['%PDF']).stream() as ReadableStream,
    size: 4,
    contentType: 'application/pdf',
  }));
  await db
    .update(claimsTable)
    .set({
      lawFirmSubmittedAt: null,
      lawFirmSubmissionSavedAt: null,
      lawFirmRereleasedUntil: null,
    })
    .where(eq(claimsTable.id, claimId));
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
  await db.delete(documents).where(eq(documents.id, docId));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('a removed law firm member', () => {
  it('loses the open session at once, on the portal and elsewhere', async () => {
    const { member, tokens } = await makeMember();
    const paths = ['/api/law-firm/me', '/api/auth/me'];
    for (const path of paths)
      expect((await get(path, tokens.accessToken)).status).toBe(200);
    await remove(member.id);
    for (const path of paths)
      expect((await get(path, tokens.accessToken)).status).toBe(401);
  });

  it('cannot renew the session, nor use the remembered second factor', async () => {
    const { member, tokens } = await makeMember();
    await remove(member.id);
    const res = await post('/api/auth/refresh', {
      refreshToken: tokens.refreshToken,
    });
    expect(res.status).toBe(401);
  });

  it('cannot use a sign-in link that was sent before', async () => {
    const { user, member } = await makeMember();
    const token = AuthService.generateMagicLinkToken(user.email);
    await remove(member.id);
    const res = await post('/api/auth/magic-link/verify', { token });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Invalid or expired magic link',
    });
  });

  it('cannot finish a sign-in that waits for the code', async () => {
    const { user, member } = await makeMember();
    const { challengeToken } = createChallengeToken({
      userId: user.id,
      email: user.email,
      emailVerified: true,
      role: 'law_firm',
    });
    await remove(member.id);
    const res = await post('/api/auth/2fa/verify', {
      challengeToken,
      code: '123456',
    });
    expect(res.status).toBe(401);
  });

  it('cannot open a download link that was copied before', async () => {
    const { user, member, tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    const before = await get(link);
    expect(before.status).toBe(200);
    expect(before.headers.get('content-type')).toBe('application/pdf');
    expect(await before.text()).toBe('%PDF');

    await remove(member.id);
    const after = await get(link);
    expect(after.status).toBe(403);
    expect(await after.text()).toBe(
      'Sie haben keinen Zugriff auf diesen Bereich.'
    );
    const logged = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, user.id),
          eq(auditLogs.action, 'file_link_refused')
        )
      );
    expect(logged).toHaveLength(1);
  });

  it('invited again: links and sign-ins from before stay dead', async () => {
    vi.spyOn(emails, 'sendLawFirmInviteEmail').mockResolvedValue(
      undefined as never
    );
    const { user, member, tokens } = await makeMember();
    const { challengeToken } = createChallengeToken({
      userId: user.id,
      email: user.email,
      emailVerified: true,
      role: 'law_firm',
    });
    // Sent a few seconds before the removal.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now - 5000);
    const oldLink = AuthService.generateMagicLinkToken(user.email);
    vi.mocked(Date.now).mockRestore();
    await remove(member.id);
    const invited = await LawFirmService.inviteMember(firmId, managerId, {
      email: user.email,
      firstName: 'Kim',
      lastName: 'Example',
    });
    // The rights and the first sign-in change the membership row as well.
    await LawFirmService.setMemberRights(firmId, member.id, managerId, {
      letters: false,
    });
    const old = await post('/api/auth/magic-link/verify', { token: oldLink });
    expect(old.status).toBe(400);
    for (const res of [
      await start2fa(tokens.accessToken),
      await post('/api/auth/2fa/enrol/start', { challengeToken }),
    ])
      expect(res.status).toBe(401);
    const token = new URL(invited.magicLinkUrl!).searchParams.get('token')!;
    const fresh = await post('/api/auth/magic-link/verify', { token });
    expect(fresh.status).toBe(200);
  });

  it('gets in again with a new invitation, not with the old links', async () => {
    vi.spyOn(emails, 'sendLawFirmInviteEmail').mockResolvedValue(
      undefined as never
    );
    const { user, member, tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    await remove(member.id);
    const invited = await LawFirmService.inviteMember(firmId, managerId, {
      email: user.email,
      firstName: 'Kim',
      lastName: 'Example',
    });
    expect((await get(link)).status).toBe(403);
    expect((await get('/api/law-firm/me', tokens.accessToken)).status).toBe(
      401
    );
    const token = new URL(invited.magicLinkUrl!).searchParams.get('token')!;
    const res = await post('/api/auth/magic-link/verify', { token });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ twoFactorRequired: true });
  });

  it('who is also staff keeps the staff session and loses the portal', async () => {
    const { member, tokens } = await makeMember('admin');
    const link = await fileLink(tokens.accessToken);
    await remove(member.id);
    expect((await get('/api/auth/me', tokens.accessToken)).status).toBe(200);
    expect((await get('/api/law-firm/me', tokens.accessToken)).status).toBe(
      403
    );
    expect((await get(link)).status).toBe(403);
  });
});

describe('a copied download link of an active member', () => {
  it('ends with the 24 hours after posting', async () => {
    const { tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    const saved = (hoursAgo: number) =>
      db
        .update(claimsTable)
        .set({
          lawFirmSubmittedAt: new Date(),
          lawFirmSubmissionSavedAt: new Date(Date.now() - hoursAgo * 3_600_000),
        })
        .where(eq(claimsTable.id, claimId));
    await saved(23);
    expect((await get(link)).status).toBe(200);
    await saved(25);
    expect((await get(link)).status).toBe(403);
  });

  it('ends when a right is taken away', async () => {
    const { member, tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    await LawFirmService.setMemberRights(firmId, member.id, managerId, {
      letters: false,
    });
    expect((await get(link)).status).toBe(403);
  });
});

describe('staff', () => {
  it('whose admin role is gone lose session and copied links at once', async () => {
    const user = await makeUser('admin');
    const { accessToken } = session(user);
    const res = await get(
      `/api/admin/claims/${claimId}/correspondence/${corrId}/download`,
      accessToken
    );
    const { downloadUrl } = (await res.json()) as { downloadUrl: string };
    const link = new URL(downloadUrl).pathname;
    expect((await get(link)).status).toBe(200);
    await db.update(users).set({ role: 'user' }).where(eq(users.id, user.id));
    expect((await get('/api/admin/stats', accessToken)).status).toBe(401);
    const refused = await get(link);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe(
      'You no longer have access to this file.'
    );
  });
});

describe('a session that was signed out', () => {
  it('does not come back through two-factor set-up', async () => {
    const user = await makeUser('admin');
    const { accessToken } = session(user);
    expect((await start2fa(accessToken)).status).toBe(200);
    const out = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(out.status).toBe(200);
    expect((await get('/api/admin/stats', accessToken)).status).toBe(401);
    for (const step of ['enrol/start', 'enrol/confirm', 'verify']) {
      const res = await app.request(`/api/auth/2fa/${step}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ code: '123456' }),
      });
      expect(res.status, step).toBe(401);
      expect(await res.json()).toMatchObject({ code: 'challenge_invalid' });
    }
  });
});

describe('a database fault', () => {
  it('answers 503, so that nobody loses the session', async () => {
    const { tokens } = await makeMember();
    const broken = () => {
      throw new Error('connection lost');
    };
    const select = vi.spyOn(db, 'select').mockImplementation(broken as never);
    const answers = [
      await get('/api/law-firm/me', tokens.accessToken),
      await get('/api/admin/stats', manager),
      await post('/api/auth/refresh', { refreshToken: tokens.refreshToken }),
      await start2fa(tokens.accessToken),
    ];
    const bad = [
      await get('/api/law-firm/me', 'no-token'),
      await post('/api/auth/refresh', { refreshToken: 'no-token' }),
    ];
    select.mockRestore();
    expect(answers.map((r) => r.status)).toEqual([503, 503, 503, 503]);
    expect(bad.map((r) => r.status)).toEqual([401, 401]);
    expect((await get('/api/law-firm/me', tokens.accessToken)).status).toBe(
      200
    );
  });
});

describe('file links', () => {
  it('tell staff when they have expired', async () => {
    const res = await get(
      `/api/admin/claims/${claimId}/correspondence/${corrId}/download`,
      manager
    );
    const { downloadUrl } = (await res.json()) as { downloadUrl: string };
    const link = new URL(downloadUrl).pathname;
    expect((await get(link)).status).toBe(200);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000);
    const late = await get(link);
    expect(late.status).toBe(410);
    expect(await late.text()).toMatch(/^This link has expired/);
  });

  it('answer the firm in German', async () => {
    const { tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    vi.mocked(s3.openFile).mockResolvedValueOnce(null);
    const missing = await get(link);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('Das Dokument wurde nicht gefunden.');
    vi.mocked(s3.openFile).mockRejectedValueOnce(new Error('S3 down'));
    const failed = await get(link);
    expect(failed.status).toBe(500);
    expect(await failed.text()).toMatch(/^Das Dokument konnte nicht/);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
    const late = await get(link);
    expect(late.status).toBe(410);
    expect(await late.text()).toBe(
      'Dieser Link ist abgelaufen. Bitte öffnen Sie das Dokument erneut im Kanzleiportal.'
    );
  });

  it('answer HEAD without opening the file', async () => {
    const { member, tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    let opened = 0;
    vi.mocked(s3.openFile).mockImplementation(async (_key, opts) => {
      if (!opts?.headersOnly) opened += 1;
      return {
        stream: opts?.headersOnly ? null : (new ReadableStream() as never),
        size: 4,
        contentType: 'application/pdf',
      };
    });
    const head = () => app.request(link, { method: 'HEAD' });
    const res = await head();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('4');
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(/filename=/);
    expect(res.body).toBeNull();
    expect(opened).toBe(0);
    // The checks come first, as for GET.
    await remove(member.id);
    vi.mocked(s3.openFile).mockClear();
    expect((await head()).status).toBe(403);
    expect(s3.openFile).not.toHaveBeenCalled();
  });

  it('are refused to another signed-in person', async () => {
    const one = await makeMember();
    const two = await makeMember();
    const link = await fileLink(one.tokens.accessToken);
    expect((await get(link, two.tokens.accessToken)).status).toBe(403);
    expect((await get(link, one.tokens.accessToken)).status).toBe(200);
  });

  it('are no session, and a session token is no file link', async () => {
    const { tokens } = await makeMember();
    expect((await get(`/api/files/${tokens.accessToken}`)).status).toBe(410);
    const link = await fileLink(tokens.accessToken);
    const token = link.split('/').pop()!;
    expect((await get('/api/law-firm/me', token)).status).toBe(401);
  });

  it('can be previewed in the admin app only, the refusal too', async () => {
    const { member, tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    for (const status of [200, 403]) {
      if (status === 403) await remove(member.id);
      const res = await get(link);
      expect(res.status).toBe(status);
      expect(res.headers.get('x-frame-options')).toBeNull();
      expect(res.headers.get('content-security-policy')).toBe(
        `frame-ancestors ${env.ADMIN_URL}`
      );
    }
  });

  it('never show an uploaded page inside the browser', async () => {
    const { tokens } = await makeMember();
    const link = await fileLink(tokens.accessToken);
    vi.mocked(s3.openFile).mockResolvedValue({
      stream: new Blob(['<script>']).stream() as ReadableStream,
      size: 8,
      contentType: 'text/html',
    });
    const res = await get(link);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
  });
});
