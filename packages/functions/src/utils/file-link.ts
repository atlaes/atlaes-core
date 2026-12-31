import { AsyncLocalStorage } from 'node:async_hooks';
import jwt from 'jsonwebtoken';
import type { LawFirmRights } from '../drizzle/schema/shared';
import { env, getJwtSecret } from './env';
import type { StaffRole } from './staff-roles';

/**
 * Download links for staff and the law firm (handover v1.2 ch. 02 and 11:
 * access is checked on every request, "previously copied links" included).
 * The link opens GET /api/files/:token, which checks the person again and
 * then serves the file (routes/files.ts).
 *
 * The middleware that let the request in says for whom links are made
 * (`withFileAudience`); utils/s3 getPresignedUrl reads it. Requests of
 * clients have no audience and keep their presigned URLs, except for files
 * staff can withdraw (kind 'client', services/account-files).
 */
export type FileAudience =
  | {
      kind: 'staff';
      userId: string;
      staffRole: StaffRole;
      claimId: string | null;
    }
  | {
      kind: 'firm';
      userId: string;
      firmId: string;
      claimId: string | null;
      /** What the file was opened from; decides which check is repeated. */
      area: 'pack' | 'case' | 'payouts';
      /** The rights at that time: one taken away since ends the link. */
      rights: LawFirmRights;
    }
  | {
      /** A file staff put into the account (services/account-files). */
      kind: 'client';
      userId: string;
      claimId: string;
      documentId: string;
    };

export interface FileLink {
  audience: FileAudience;
  key: string;
  downloadName: string | null;
  issuedAt: number;
}

const FILE_LINK_TYPE = 'file_link';
export const FILE_LINK_PATH = '/api/files/';

const storage = new AsyncLocalStorage<FileAudience>();

export const withFileAudience = <T>(audience: FileAudience, fn: () => T): T =>
  storage.run(audience, fn);

export const currentFileAudience = (): FileAudience | undefined =>
  storage.getStore();

export function fileLinkUrl(
  audience: FileAudience,
  key: string,
  expiresIn: number,
  downloadName?: string
): string {
  const token = jwt.sign(
    { type: FILE_LINK_TYPE, audience, key, downloadName: downloadName ?? null },
    getJwtSecret(),
    { expiresIn }
  );
  const base = (env.PUBLIC_API_URL || 'http://localhost:3001').replace(
    /\/+$/,
    ''
  );
  return `${base}${FILE_LINK_PATH}${token}`;
}

/** Null for anything but a file link, and for an expired one. */
export function readFileLink(
  token: string,
  opts: { ignoreExpiration?: boolean } = {}
): FileLink | null {
  try {
    const p = jwt.verify(token, getJwtSecret(), opts) as Record<
      string,
      unknown
    >;
    if (p.type !== FILE_LINK_TYPE || typeof p.key !== 'string') return null;
    return {
      audience: p.audience as FileAudience,
      key: p.key,
      downloadName: (p.downloadName as string | null) ?? null,
      issuedAt: p.iat as number,
    };
  } catch {
    return null;
  }
}

/** The storage key behind one of our links in a response, else null. */
export function keyOfFileLink(url: string): string | null {
  const at = url.indexOf(FILE_LINK_PATH);
  return at < 0
    ? null
    : (readFileLink(url.slice(at + FILE_LINK_PATH.length))?.key ?? null);
}
