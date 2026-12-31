/**
 * Versions of the submission pack the law firm gets (launch handover v1.2
 * ch. 11 and ch. 03). The claim names the current file
 * (`submission_pack_s3_key`); here is every file there ever was, why it was
 * replaced and which one the firm posted.
 *
 * Whoever clears or replaces the pack of a claim calls `lockCurrent` before
 * the change and `supersede` after it, in the same transaction. A posted
 * version is never superseded or rewritten. Old files stay in storage.
 *
 * Packs of the direct route are not recorded (services/direct-submission).
 */

import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { getPresignedUrl } from '../utils/s3';
import { auditLogs, users } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import {
  submissionPackVersions as versions,
  type PackSupersedeReason,
  type PackVersionRow,
} from '../drizzle/schema/submission-packs';
import {
  PACK_OUT_OF_DATE,
  packOutOfDate,
} from './document-signing/pack-current';
import { submissionPackFileName } from './law-firm-rules';

type Executor = Pick<typeof db, 'select' | 'insert' | 'update'>;

/** Written each time the firm really fetched a pack (services/law-firm). */
export const PACK_DOWNLOADED = 'law_firm_package_downloaded';

export class PackOutOfDateError extends Error {
  constructor() {
    super(PACK_OUT_OF_DATE);
  }
}

export interface PackVersionView {
  id: string;
  version: number;
  /** current: what the firm gets now; posted: what it sent. */
  state: 'current' | 'posted' | 'superseded';
  lawFirmRef: string | null;
  generatedAt: Date;
  firstDownloadedAt: Date | null;
  /** How often the file was fetched, and when last. */
  downloads: number;
  lastDownloadedAt: Date | null;
  documents: { key: string; label: string; pages?: number }[] | null;
  totalPages: number | null;
  supersededAt: Date | null;
  supersededBy: string | null;
  supersededReason: PackSupersedeReason | null;
  supersededNote: string | null;
  postedRecordedAt: Date | null;
}

export class PackVersionsService {
  /**
   * Adds the version of a pack just built. The caller holds the lock on the
   * claim and stores the key there in the same transaction.
   */
  static async record(
    tx: Executor,
    pack: {
      claimId: string;
      lawFirmId: string | null;
      s3Key: string;
      lawFirmRef: string | null;
      manifest: unknown;
      generatedAt: Date;
      generatedBy: string | null;
      firstDownloadedAt?: Date | null;
      postedRecordedAt?: Date | null;
    }
  ): Promise<PackVersionRow> {
    const [last] = await tx
      .select({ version: versions.version })
      .from(versions)
      .where(eq(versions.claimId, pack.claimId))
      .orderBy(desc(versions.version))
      .limit(1);
    const [row] = await tx
      .insert(versions)
      .values({ ...pack, version: (last?.version ?? 0) + 1 })
      .returning();
    return row;
  }

  /**
   * Locks the claim and returns the version of its current pack, or null
   * without one. A pack built by the version of the platform before this
   * one gets its row here.
   */
  static async lockCurrent(
    tx: Executor,
    claimId: string
  ): Promise<PackVersionRow | null> {
    const [claim] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    const key = claim?.submissionPackS3Key;
    const manifest = claim?.submissionPackManifest as {
      route?: string;
    } | null;
    if (!key || claim.handlingRoute !== 'law_firm') return null;
    if (manifest?.route === 'direct') return null;
    const [row] = await tx
      .select()
      .from(versions)
      .where(and(eq(versions.claimId, claimId), eq(versions.s3Key, key)))
      .limit(1);
    if (row) return row;
    const generatedAt = claim.submissionPackGeneratedAt ?? new Date();
    // Another open row would be of a pack replaced without a record.
    await this.supersede(tx, claimId, { reason: 'pack_reset', actorId: null });
    return this.record(tx, {
      claimId,
      lawFirmId: claim.lawFirmId,
      s3Key: key,
      lawFirmRef: claim.lawFirmRef,
      manifest,
      generatedAt,
      generatedBy: null,
      // A pack was only ever built because the firm downloaded it.
      firstDownloadedAt: claim.lawFirmDownloadedAt ?? generatedAt,
      postedRecordedAt: claim.lawFirmSubmittedAt
        ? (claim.lawFirmSubmissionSavedAt ?? claim.lawFirmSubmittedAt)
        : null,
    });
  }

  /** The current pack is replaced or taken back. Never a posted one. */
  static async supersede(
    tx: Executor,
    claimId: string,
    why: {
      reason: PackSupersedeReason;
      note?: string | null;
      actorId: string | null;
    }
  ): Promise<void> {
    await tx
      .update(versions)
      .set({
        supersededAt: new Date(),
        supersededBy: why.actorId,
        supersededReason: why.reason,
        supersededNote: why.note?.trim() || null,
      })
      .where(
        and(
          eq(versions.claimId, claimId),
          isNull(versions.supersededAt),
          isNull(versions.postedRecordedAt)
        )
      );
  }

  /** The pack was handed to the firm. The first time counts. */
  static async markDownloaded(
    exec: Executor,
    claimId: string,
    s3Key: string
  ): Promise<void> {
    await exec
      .update(versions)
      .set({ firstDownloadedAt: new Date() })
      .where(
        and(
          eq(versions.claimId, claimId),
          eq(versions.s3Key, s3Key),
          isNull(versions.firstDownloadedAt)
        )
      );
  }

  static async markPosted(
    tx: Executor,
    version: PackVersionRow
  ): Promise<void> {
    await tx
      .update(versions)
      .set({ postedRecordedAt: new Date() })
      .where(eq(versions.id, version.id));
  }

  /** The last version the firm had, for a posting after the pack was taken back. */
  static async lastDownloaded(
    tx: Executor,
    claimId: string,
    /** The version the firm says it posted. */
    version?: number | null
  ): Promise<PackVersionRow | null> {
    const [row] = await tx
      .select()
      .from(versions)
      .where(
        and(
          eq(versions.claimId, claimId),
          isNotNull(versions.firstDownloadedAt),
          version ? eq(versions.version, version) : undefined
        )
      )
      .orderBy(desc(versions.version))
      .limit(1);
    return row ?? null;
  }

  /** Number of the claim's current pack; null without one. */
  static async currentNumber(
    claimId: string,
    s3Key: string | null
  ): Promise<number | null> {
    if (!s3Key) return null;
    const [row] = await db
      .select({ version: versions.version })
      .from(versions)
      .where(and(eq(versions.claimId, claimId), eq(versions.s3Key, s3Key)))
      .limit(1);
    return row?.version ?? null;
  }

  /** Every version, newest first, with how often it was fetched. */
  static async list(claimId: string): Promise<PackVersionView[]> {
    const rows = await db
      .select({ v: versions, by: users.email })
      .from(versions)
      .leftJoin(users, eq(users.id, versions.supersededBy))
      .where(eq(versions.claimId, claimId))
      .orderBy(desc(versions.version));
    if (!rows.length) return [];
    const fetched = await db
      .select({
        key: sql<string>`${auditLogs.details}->>'s3Key'`,
        n: sql<number>`count(*)::int`,
        last: sql`max(${auditLogs.createdAt})`.mapWith(auditLogs.createdAt),
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, PACK_DOWNLOADED),
          eq(auditLogs.resourceId, claimId),
          sql`${auditLogs.details}->>'kind' = 'package'`
        )
      )
      .groupBy(sql`1`);
    const byKey = new Map(fetched.map((f) => [f.key, f]));
    return rows.map(({ v, by }) => {
      const manifest = v.manifest as {
        documents?: PackVersionView['documents'];
        totalPages?: number;
      } | null;
      const f = byKey.get(v.s3Key);
      return {
        id: v.id,
        version: v.version,
        state: v.postedRecordedAt
          ? 'posted'
          : v.supersededAt
            ? 'superseded'
            : 'current',
        lawFirmRef: v.lawFirmRef,
        generatedAt: v.generatedAt,
        firstDownloadedAt: v.firstDownloadedAt,
        downloads: f?.n ?? 0,
        lastDownloadedAt: f ? f.last : null,
        documents: manifest?.documents ?? null,
        totalPages: manifest?.totalPages ?? null,
        supersededAt: v.supersededAt,
        supersededBy: by,
        supersededReason: v.supersededReason,
        supersededNote: v.supersededNote,
        postedRecordedAt: v.postedRecordedAt,
      };
    });
  }

  /**
   * A link to one version for staff; the opening is logged. The current one
   * is refused while it is out of date, as for the firm; replaced ones stay
   * readable as history. Throws `PackOutOfDateError`.
   */
  static async openForStaff(
    claimId: string,
    versionId: string,
    actorId: string
  ): Promise<{ downloadUrl: string | null; fileName: string } | null> {
    const [row] = await db
      .select({
        v: versions,
        lastName: claimsTable.lastName,
        firstName: claimsTable.firstName,
        currentKey: claimsTable.submissionPackS3Key,
      })
      .from(versions)
      .innerJoin(claimsTable, eq(claimsTable.id, versions.claimId))
      .where(and(eq(versions.id, versionId), eq(versions.claimId, claimId)))
      .limit(1);
    if (!row) return null;
    if (row.v.s3Key === row.currentKey && (await packOutOfDate(claimId)))
      throw new PackOutOfDateError();
    const downloadUrl = await getPresignedUrl(row.v.s3Key, 15 * 60);
    await db.insert(auditLogs).values({
      userId: actorId,
      action: 'pack_version_opened',
      resource: 'claim',
      resourceId: claimId,
      details: { version: row.v.version, s3Key: row.v.s3Key },
    });
    const name = submissionPackFileName(
      row.v.lawFirmRef ?? '',
      row.lastName,
      row.firstName
    );
    return {
      downloadUrl,
      fileName: name.replace(/\.pdf$/, `_v${row.v.version}.pdf`),
    };
  }
}
