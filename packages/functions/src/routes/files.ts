import { Hono, type Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { env } from '../utils/env';
import { openFile } from '../utils/s3';
import { logger, toErrorMeta } from '../utils/logger';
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
import { StaffRolesService } from '../services/staff-roles';
import { FirmIpAllowlistService } from '../services/totp/service';
import { ipAllowed } from '../services/totp/ip-allowlist';
import { portalClientIp } from '../services/totp/portal-guard';

/**
 * Files behind the links staff and the law firm get (utils/file-link.ts).
 * No session header here: the browser opens the link itself. The link names
 * the person, and what that person may do is read again each time.
 */
const files = new Hono();

type Firm = Extract<FileAudience, { kind: 'firm' }>;
type Staff = Extract<FileAudience, { kind: 'staff' }>;

/** Shown in the browser. The firm's text is the one of handover ch. 11. */
const REFUSED = {
  firm: 'Sie haben keinen Zugriff auf diesen Bereich.',
  staff: 'You no longer have access to this file.',
};

async function firmMayOpen(
  c: Context,
  a: Firm,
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
    return LawFirmService.fileStillOpen(a.firmId, a.claimId, a.area === 'pack');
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
    ? firmMayOpen(c, a, user.role)
    : staffMayOpen(a, link.key, user);
}

/** Uploads may be anything: only these open in the browser. */
const INLINE = /^(application\/pdf|image\/(png|jpe?g|webp|gif|heic))$/i;

files.get('/:token', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  c.header('Referrer-Policy', 'no-referrer');
  const link = readFileLink(c.req.param('token'));
  if (!link)
    return c.text(
      'This link has expired. Please open the file again from the case.',
      410
    );
  try {
    if (!(await mayOpen(c, link))) {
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
      return c.text(REFUSED[link.audience.kind], 403);
    }
    const file = await openFile(link.key);
    if (!file) return c.text('File not found', 404);
    const inline = INLINE.test(file.contentType) && !link.downloadName;
    const name = (link.downloadName ?? link.key.split('/').pop()!).replace(
      /[^\w. -]/g,
      '_'
    );
    // The admin app previews files in a frame; nobody else may.
    c.res.headers.delete('X-Frame-Options');
    c.header('Content-Security-Policy', `frame-ancestors ${env.ADMIN_URL}`);
    c.header(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${name}"`
    );
    c.header(
      'Content-Type',
      inline ? file.contentType : 'application/octet-stream'
    );
    return c.body(new Uint8Array(file.bytes));
  } catch (error) {
    logger.error('File link failed', toErrorMeta(error));
    return c.text('The file could not be opened', 500);
  }
});

export default files;
