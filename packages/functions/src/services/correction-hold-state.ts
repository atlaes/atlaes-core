/**
 * Reads of the correction hold (services/correction-holds.ts) for the law
 * firm's portal and the release gate. Kept apart: those import nothing of
 * the service.
 */

import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
} from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { claimsTable } from '../drizzle/schema/claims';
import {
  correctionHolds,
  type CorrectionHoldRow,
} from '../drizzle/schema/correction-holds';
import {
  submissionPackVersions,
  type PackVersionRow,
} from '../drizzle/schema/submission-packs';

/**
 * The open hold of a claim. In a savepoint when it runs in a transaction:
 * between a deploy and its migration the table is missing.
 */
export function openCorrectionHold(
  claimId: string,
  exec: any = db
): Promise<CorrectionHoldRow | null> {
  return whenTableExists(
    () =>
      exec.transaction(async (tx: any) => {
        const [row] = await tx
          .select()
          .from(correctionHolds)
          .where(
            and(
              eq(correctionHolds.claimId, claimId),
              isNull(correctionHolds.endedAt)
            )
          )
          .limit(1);
        return row ?? null;
      }),
    null
  );
}

/** Of these claims, those held where the firm answered that it posted. */
export function heldAsPosted(
  claimIds: string[],
  exec: any = db
): Promise<Set<string>> {
  return whenTableExists(
    () =>
      exec.transaction(async (tx: any) => {
        const rows: { id: string }[] = await tx
          .select({ id: correctionHolds.claimId })
          .from(correctionHolds)
          .where(
            and(
              inArray(correctionHolds.claimId, claimIds),
              isNull(correctionHolds.endedAt),
              eq(correctionHolds.firmAnswer, 'posted')
            )
          );
        return new Set(rows.map((r) => r.id));
      }),
    new Set<string>()
  );
}

/**
 * Has the firm a pack it did not confirm as set aside? It counts also after
 * the pack was reset or taken back.
 */
export async function firmHasCopies(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  const [last] = await exec
    .select({ version: submissionPackVersions.version })
    .from(submissionPackVersions)
    .where(
      and(
        eq(submissionPackVersions.claimId, claimId),
        isNotNull(submissionPackVersions.firstDownloadedAt)
      )
    )
    .orderBy(desc(submissionPackVersions.version))
    .limit(1);
  if (!last) {
    const [claim] = await exec
      .select({ at: claimsTable.lawFirmDownloadedAt })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    return !!claim?.at;
  }
  const aside = await whenTableExists(
    () =>
      exec.transaction(async (tx: any) => {
        const [row] = await tx
          .select({ version: correctionHolds.downloadedVersion })
          .from(correctionHolds)
          .where(
            and(
              eq(correctionHolds.claimId, claimId),
              eq(correctionHolds.copiesSetAside, true),
              isNotNull(correctionHolds.endedAt)
            )
          )
          .orderBy(desc(correctionHolds.downloadedVersion))
          .limit(1);
        return row?.version ?? 0;
      }),
    0
  );
  return aside < last.version;
}

/** The same details of the client; false when one pack does not say. */
function sameContent(a: unknown, b: unknown): boolean {
  const of = (m: unknown) =>
    (m as { content?: Record<string, string> } | null)?.content;
  const [one, two] = [of(a), of(b)];
  if (!one || !two) return false;
  const fields = new Set([...Object.keys(one), ...Object.keys(two)]);
  return [...fields].every((f) => one[f] === two[f]);
}

/**
 * Since when the firm could post this version: the latest of the release of
 * the case, the end of a hold and the day the version before was replaced,
 * as far as they are not after its download (a case released again keeps an
 * older one). Not the day the firm corrected its own Aktenzeichen, if nothing
 * else in the pack changed: a posting of the version before is a true one.
 */
export async function packReleasedAt(
  tx: any,
  claim: Pick<typeof claimsTable.$inferSelect, 'id' | 'lawFirmReleasedAt'>,
  version: PackVersionRow | null
): Promise<Date | null> {
  if (!version) return claim.lawFirmReleasedAt;
  const had = version.firstDownloadedAt ?? version.generatedAt;
  const earlier: {
    at: Date | null;
    reason: string | null;
    manifest: unknown;
  }[] = await tx
    .select({
      at: submissionPackVersions.supersededAt,
      reason: submissionPackVersions.supersededReason,
      manifest: submissionPackVersions.manifest,
    })
    .from(submissionPackVersions)
    .where(
      and(
        eq(submissionPackVersions.claimId, claim.id),
        lt(submissionPackVersions.version, version.version)
      )
    )
    .orderBy(desc(submissionPackVersions.version));
  const before = earlier.find(
    (v) =>
      v.reason !== 'reference_changed' ||
      !sameContent(v.manifest, version.manifest)
  );
  const resumed: Date | null = await whenTableExists(
    () =>
      tx.transaction(async (sub: any) => {
        const [hold] = await sub
          .select({ at: correctionHolds.endedAt })
          .from(correctionHolds)
          .where(
            and(
              eq(correctionHolds.claimId, claim.id),
              eq(correctionHolds.endKind, 'resumed'),
              lte(correctionHolds.endedAt, had)
            )
          )
          .orderBy(desc(correctionHolds.endedAt))
          .limit(1);
        return hold?.at ?? null;
      }),
    null
  );
  const times = [claim.lawFirmReleasedAt, before?.at, resumed].flatMap((d) =>
    d && d <= had ? [d.getTime()] : []
  );
  return times.length ? new Date(Math.max(...times)) : had;
}

/**
 * The case must not go back to the firm by itself: it is held, or it was
 * stopped and nobody recorded yet whether the firm posted its pack. Not when
 * it was taken out of the portal during a hold and the firm never had a pack:
 * a person releases it like a new one, and that ends the hold.
 */
export async function waitsForFirm(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  const hold = await openCorrectionHold(claimId, exec);
  const [claim] = await exec
    .select({
      releasedAt: claimsTable.lawFirmReleasedAt,
      stoppedAt: claimsTable.lawFirmStoppedAt,
      submittedAt: claimsTable.lawFirmSubmittedAt,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (hold) return !!claim?.releasedAt || !(await neverHadPack(exec, hold));
  return (
    !!claim?.stoppedAt &&
    !claim.submittedAt &&
    (await firmHasCopies(claimId, exec))
  );
}

/**
 * May the firm record a posting? During a correction only after it told
 * ATLAES that it posted the pack; also from a page that was open before the
 * hold. A posting of an ended case is a fact and is always recorded.
 */
export const postingRefused = (
  hold: CorrectionHoldRow | null,
  ended: boolean
): boolean =>
  !!hold &&
  hold.cause === 'correction' &&
  hold.firmAnswer !== 'posted' &&
  !ended;

export function refusePostingDuringHold(
  hold: CorrectionHoldRow | null,
  ended: boolean
): void {
  if (!postingRefused(hold, ended)) return;
  throw new Error(
    'Invalid event: ATLAES has put this case on hold, so the submission cannot be recorded; please contact ATLAES'
  );
}

/**
 * The route in front of a claim stays as it is while it is held, and while
 * the firm may still post the pack it has. A hold ends here once the firm
 * confirmed that it did not post and set its copies aside, or when it never
 * downloaded a pack: the caller then takes the case out of its portal.
 */
export async function guardRouteChange(
  tx: any,
  claimId: string,
  /** GPR claim that leaves the law firm. */
  leavesFirm: boolean,
  actorId: string
): Promise<void> {
  const hold = await openCorrectionHold(claimId, tx);
  if (!hold) {
    if (leavesFirm && (await firmHasCopies(claimId, tx)))
      throw new Error(`Invalid routing change: ${FIRM_HAS_PACK}`);
    return;
  }
  if (!leavesFirm || !(hold.copiesSetAside || (await neverHadPack(tx, hold))))
    throw new Error(
      `Invalid routing change: ${
        hold.filingState === 'downloaded' && !hold.copiesSetAside
          ? FIRM_HAS_PACK
          : 'the claim is on hold for a correction; end that hold first'
      }`
    );
  await tx
    .update(correctionHolds)
    .set({ endKind: 'route_changed', endedBy: actorId, endedAt: new Date() })
    .where(eq(correctionHolds.id, hold.id));
}

/**
 * Held before the firm downloaded any pack. Not with a posting date on the
 * claim: staff record first that nothing was posted. Lazy import: that
 * module reads from here.
 */
async function neverHadPack(exec: any, hold: CorrectionHoldRow) {
  if (
    hold.filingState !== 'released' ||
    hold.firmAnswer === 'posted' ||
    (await firmHasCopies(hold.claimId, exec))
  )
    return false;
  const { postedByDate } = await import('./document-signing/pack-current');
  return !(await postedByDate([hold.claimId], exec)).has(hold.claimId);
}

export const FIRM_HAS_PACK =
  'the law firm has the pack and its portal shows the case as stopped. Record its answer under “Hold for a correction” first: not posted, and all copies set aside';

/**
 * The pack the firm downloaded last is not valid any more and it has not
 * fetched a new one since. Either the case was resumed, whatever stopped it,
 * or the pack was discarded without a hold.
 */
export async function mustDownloadAgain(claimId: string): Promise<boolean> {
  const [had] = await db
    .select({ why: submissionPackVersions.supersededReason })
    .from(submissionPackVersions)
    .where(
      and(
        eq(submissionPackVersions.claimId, claimId),
        isNotNull(submissionPackVersions.firstDownloadedAt)
      )
    )
    .orderBy(desc(submissionPackVersions.version))
    .limit(1);
  if (had?.why === 'pack_reset') return true;
  return whenTableExists(async () => {
    const [last] = await db
      .select()
      .from(correctionHolds)
      .where(eq(correctionHolds.claimId, claimId))
      .orderBy(desc(correctionHolds.openedAt))
      .limit(1);
    if (last?.endKind !== 'resumed' || !last.downloadedVersion) return false;
    const [fresh] = await db
      .select({ id: submissionPackVersions.id })
      .from(submissionPackVersions)
      .where(
        and(
          eq(submissionPackVersions.claimId, claimId),
          gt(submissionPackVersions.firstDownloadedAt, last.endedAt!)
        )
      )
      .limit(1);
    return !fresh;
  }, false);
}
