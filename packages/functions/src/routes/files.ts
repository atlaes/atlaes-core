import { Hono, type Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { env } from '../utils/env';
import { openFile } from '../utils/s3';
import { logger, toErrorMeta } from '../utils/logger';
import { AuthService } from '../utils/auth';
import { adminRoleUsable } from '../utils/admin-allowlist';
import { can } from '../utils/staff-roles';
import {
  readFileLink,
  type FileAudience,
  type FileLink,
} from '../utils/file-link';
import { privilegedSessionEnded } from '../middleware/auth';
import { auditLogs, users } from '../drizzle/schema/shared';
import { payoutLines } from '../drizzle/schema/payout-queue';
import { fileOpenToCaseManager } from '../services/closed-cases';
import { LawFirmService } from '../services/law-firm';
import {
  accountFileOpenToClient,
  recordAccountFileOpened,
} from '../services/account-files/client';
import { StaffRolesService } from '../services/staff-roles';
import { FirmIpAllowlistService } from '../services/totp/service';
import { ipAllowed } from '../services/totp/ip-allowlist';
import { portalClientIp } from '../services/totp/portal-guard';

/**
 * Files behind the links staff and the law firm get, and the client for
 * files staff published (utils/file-link.ts).
 * No session header here: the browser opens the link itself. The link names
 * the person, and what that person may do is read again each time.
 */
const files = new Hono();

type Firm = Extract<FileAudience, { kind: 'firm' }>;
type Staff = Extract<FileAudience, { kind: 'staff' }>;

/** Shown in the browser. The firm's refusal is the one of handover ch. 11. */
const TEXTS = {
  firm: {
    refused: 'Sie haben keinen Zugriff auf diesen Bereich.',
    expired:
      'Dieser Link ist abgelaufen. Bitte öffnen Sie das Dokument erneut im Kanzleiportal.',
    missing: 'Das Dokument wurde nicht gefunden.',
    failed:
      'Das Dokument konnte nicht geöffnet werden. Bitte versuchen Sie es später erneut.',
  },
  staff: {
    refused: 'You no longer have access to this file.',
    expired: 'This link has expired. Please open the file again from the case.',
    missing: 'File not found',
    failed: 'The file could not be opened',
  },
  client: {
    refused: 'This file is no longer available.',
    expired:
      'This link has expired. Please open the file again from your account.',
    missing: 'This file is no longer available.',
    failed: 'The file could not be opened. Please try again later.',
  },
};

/**
 * Someone else is signed in where the link is opened. The browser opens a
 * link without a session, so there is usually nothing to compare.
 */
function openedByAnother(c: Context, userId: string): boolean {
  const token = c.req.header('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return false;
  try {
    const session = AuthService.verifyToken(token) as {
      userId?: string;
      type?: string;
    };
    return !session.type && session.userId !== userId;
  } catch {
    return false;
  }
}

async function firmMayOpen(
  c: Context,
  a: Firm,
  key: string,
  role: string
): Promise<boolean> {
  const ctx = await LawFirmService.getFirmContext(a.userId);
  if (!ctx || ctx.firm.id !== a.firmId || !a.claimId) return false;
  const now = ctx.membership.rights;
  const lost = (Object.keys(a.rights) as (keyof typeof now)[]).some(
    (right) => a.rights[right] && !now[right]
  );
  if (lost) return false;
  // As in the portal: an admin checking it is not in the firm's office.
  if (
    role === 'law_firm' &&
    !ipAllowed(portalClientIp(c), await FirmIpAllowlistService.cidrs(a.firmId))
  )
    return false;
  if (a.area !== 'payouts')
    return LawFirmService.fileStillOpen(
      a.firmId,
      a.claimId,
      a.area === 'pack' ? key : null
    );
  const [line] = await db
    .select({ id: payoutLines.id })
    .from(payoutLines)
    .where(
      and(
        eq(payoutLines.claimId, a.claimId),
        eq(payoutLines.lawFirmId, a.firmId)
      )
    )
    .limit(1);
  return !!line;
}

async function staffMayOpen(
  a: Staff,
  key: string,
  user: { email: string; role: string | null }
): Promise<boolean> {
  if (user.role !== 'admin' || !adminRoleUsable(user.email)) return false;
  const role = await StaffRolesService.roleOf({ id: a.userId });
  if (can(role, 'closed_cases.manage')) return true;
  // The caller gets no files; the case manager none of a closed case.
  return can(role, 'cases.work') && fileOpenToCaseManager(key, a.claimId);
}

async function mayOpen(c: Context, link: FileLink): Promise<boolean> {
  const a = link.audience;
  if (a.kind === 'client') return accountFileOpenToClient(a);
  const [user] = await db
    .select({ email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, a.userId))
    .limit(1);
  if (
    !user ||
    (user.role !== 'admin' && user.role !== 'law_firm') ||
    (await privilegedSessionEnded({
      userId: a.userId,
      role: user.role,
      iat: link.issuedAt,
    }))
  )
    return false;
  return a.kind === 'firm'
    ? firmMayOpen(c, a, link.key, user.role)
    : staffMayOpen(a, link.key, user);
}

/** Uploads may be anything: only these open in the browser. */
const INLINE = /^(application\/pdf|image\/(png|jpe?g|webp|gif|heic))$/i;

files.get('/:token', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  c.header('Referrer-Policy', 'no-referrer');
  // The admin app previews files in a frame; nobody else may.
  c.header('X-Frame-Options', undefined);
  c.header('Content-Security-Policy', `frame-ancestors ${env.ADMIN_URL}`);
  const token = c.req.param('token');
  const link = readFileLink(token);
  if (!link) {
    const old = readFileLink(token, { ignoreExpiration: true });
    return c.text(TEXTS[old?.audience.kind ?? 'staff'].expired, 410);
  }
  const text = TEXTS[link.audience.kind];
  try {
    if (openedByAnother(c, link.audience.userId) || !(await mayOpen(c, link))) {
      await db
        .insert(auditLogs)
        .values({
          userId: link.audience.userId,
          action: 'file_link_refused',
          resource: 'claim',
          resourceId: link.audience.claimId,
          details: { kind: link.audience.kind },
          ipAddress: portalClientIp(c)?.slice(0, 45) ?? null,
        })
        .catch(() => undefined);
      return c.text(text.refused, 403);
    }
    const file = await openFile(link.key, {
      headersOnly: c.req.method === 'HEAD',
    });
    if (!file) return c.text(text.missing, 404);
    // Only here a pack counts as downloaded: not when its link is handed
    // out, and not when just the headers are asked for.
    const a = link.audience;
    if (file.stream && a.kind === 'firm' && a.area === 'pack' && a.claimId)
      await LawFirmService.recordPackDownload(
        { userId: a.userId, firmId: a.firmId, claimId: a.claimId },
        link.key,
        portalClientIp(c)
      );
    if (file.stream && a.kind === 'client')
      await recordAccountFileOpened(a, portalClientIp(c));
    const inline = INLINE.test(file.contentType) && !link.downloadName;
    const name = (link.downloadName ?? link.key.split('/').pop()!).replace(
      /[^\w. -]/g,
      '_'
    );
    c.header(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${name}"`
    );
    c.header(
      'Content-Type',
      inline ? file.contentType : 'application/octet-stream'
    );
    if (file.size !== null) c.header('Content-Length', String(file.size));
    return file.stream ? c.body(file.stream) : c.body(null);
  } catch (error) {
    logger.error('File link failed', toErrorMeta(error));
    return c.text(text.failed, 500);
  }
});

export default files;
