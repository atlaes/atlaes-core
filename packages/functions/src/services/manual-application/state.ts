/**
 * Does this claim wait for an application prepared by hand (launch task
 * 181)? The one place that answers; the rule is in ./rules.ts.
 *
 *   ordinary   the V0901 is right: another form is not needed, the setting is
 *              off, or a manager decided so
 *   by_hand    a manager recorded the finished form; it goes into the pack
 *   open       nobody did yet: no new pack is built
 *
 * A record counts while the claim still says what it said then and is on
 * the same route; after a change the form has to be prepared again.
 *
 * Asked only where something new is made. A pack that was built stays, and
 * so does every release: nothing here changes a claim.
 */

import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { downloadFile } from '../../utils/s3';
import {
  claimsTable,
  defaultHandlingRoute,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  manualApplications,
  type ManualApplicationRow,
} from '../../drizzle/schema/manual-applications';
import { documents } from '../../drizzle/schema/shared';
import { endedState, type EndedState } from '../claim-ended';
import { isoToday } from '../claim-review-rules';
import { isPosted, sameAsBuilt } from '../document-signing/pack-current';
import { OpsSettingsService } from '../ops-settings';
import { missingPapersOf } from '../orders';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { needsOtherForm, PREPARED_BY_HAND } from './rules';

export type ClaimRow = typeof claimsTable.$inferSelect;

export const routeOf = (claim: ClaimRow) =>
  claim.handlingRoute ?? defaultHandlingRoute(resolveCaseType(claim));

/** The newest record. None between a deploy and its migration. */
export async function latestRecord(
  claimId: string,
  exec: Executor = db
): Promise<ManualApplicationRow | null> {
  const rows = await whenTableExists<ManualApplicationRow[]>(
    // A savepoint: a missing table must not end the caller's transaction.
    () =>
      exec.transaction((tx: any) =>
        tx
          .select()
          .from(manualApplications)
          .where(eq(manualApplications.claimId, claimId))
          .orderBy(desc(manualApplications.recordedAt))
          .limit(1)
      ),
    []
  );
  return rows[0] ?? null;
}

export const stillFits = async (
  record: ManualApplicationRow,
  claim: ClaimRow
): Promise<boolean> =>
  record.route === routeOf(claim) &&
  (record.outcome === 'ordinary_form' || !!record.documentId) &&
  (await sameAsBuilt(record.content, claim));

export type FormState =
  | { kind: 'ordinary' | 'open' }
  | { kind: 'by_hand'; record: ManualApplicationRow };

export async function formStateOf(
  claim: ClaimRow,
  exec: Executor = db
): Promise<FormState> {
  if (resolveCaseType(claim) !== 'drv_refund' || !needsOtherForm(claim))
    return { kind: 'ordinary' };
  if (!(await OpsSettingsService.manualApplicationOn(exec)))
    return { kind: 'ordinary' };
  const record = await latestRecord(claim.id, exec);
  if (!record || !(await stillFits(record, claim))) return { kind: 'open' };
  return record.outcome === 'by_hand'
    ? { kind: 'by_hand', record }
    : { kind: 'ordinary' };
}

/** No new pack may be built for this claim. */
export const formOpen = async (
  claim: ClaimRow,
  exec: Executor = db
): Promise<boolean> => (await formStateOf(claim, exec)).kind === 'open';

/**
 * The same for a claim whose application is still to come: not once a pack
 * exists or it was posted. This is what stops a release.
 */
export async function held(
  claim: ClaimRow,
  exec: Executor = db
): Promise<boolean> {
  return (
    !claim.submissionPackS3Key &&
    (await formOpen(claim, exec)) &&
    !(await isPosted(claim, exec))
  );
}

export async function heldById(
  claimId: string,
  exec: Executor = db
): Promise<boolean> {
  const [claim] = await exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return !!claim && held(claim, exec);
}

/** For the law firm, on a case without a pack. */
export const firmStop = async (claim: ClaimRow): Promise<string | null> =>
  (await held(claim)) ? PREPARED_BY_HAND : null;

/** Why nothing can be signed online on the direct route, or null. */
export async function signingStop(claim: ClaimRow): Promise<string | null> {
  if (claim.handlingRoute !== 'direct') return null;
  return (await formStateOf(claim)).kind === 'ordinary'
    ? null
    : 'The application form of this claim is prepared and signed by hand.';
}

export interface OwnForm {
  recordId: string;
  pdf: Uint8Array;
}

/**
 * For whoever builds a pack: the form that takes the place of the V0901, or
 * null for the V0901. Throws while the form is still to be prepared, and
 * tells staff. `packExists`: staff look at a pack that was built before.
 */
export async function ownFormFor(
  claim: ClaimRow,
  opts: { packExists?: boolean } = {}
): Promise<OwnForm | null> {
  const state = await formStateOf(claim);
  if (state.kind !== 'by_hand') {
    if (state.kind === 'ordinary' || opts.packExists) return null;
    await syncManualTask(db, claim.id, {
      actorId: null,
      reason: 'The pack was refused',
    });
    throw new Error(`Invalid download: ${PREPARED_BY_HAND}`);
  }
  const [file] = await db
    .select({ s3Key: documents.s3Key })
    .from(documents)
    .where(eq(documents.id, state.record.documentId!));
  if (!file)
    throw new Error(
      'Invalid download: the application prepared by hand is not on file'
    );
  return {
    recordId: state.record.id,
    pdf: new Uint8Array(await downloadFile(file.s3Key)),
  };
}

/** Under the claim's lock: was the pack made with the form of now? */
export async function refuseOtherForm(
  exec: Executor,
  claim: ClaimRow,
  manifest: unknown
): Promise<void> {
  const state = await formStateOf(claim, exec);
  const built =
    (manifest as { ownFormId?: string } | null)?.ownFormId ?? undefined;
  const now = state.kind === 'by_hand' ? state.record.id : undefined;
  if (state.kind === 'open' || built !== now)
    throw new Error(
      'Invalid download: the application form changed at the same moment; reload the case and try again'
    );
}

// ----------------------------------------------------------------- the task

const taskKey = (claimId: string) => `application_by_hand:${claimId}`;

/** The form can be prepared now: nothing is awaited, the date has come. */
async function due(tx: Executor, claimId: string): Promise<boolean> {
  const [row]: { claim: ClaimRow; ended: EndedState | null }[] = await tx
    .select({
      claim: claimsTable,
      ended: sql<EndedState | null>`${endedState}`,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!row || row.ended) return false;
  const { claim } = row;
  return (
    ['submitted', 'processing'].includes(claim.status ?? '') &&
    !(claim.fileFrom && claim.fileFrom > isoToday()) &&
    (await held(claim, tx)) &&
    (await missingPapersOf(claim, tx)).length === 0
  );
}

/** One task per claim: opened, or closed when there is nothing to prepare. */
export function syncManualTask(
  exec: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string }
): Promise<void> {
  return guarded(exec, 'application by hand', { claimId }, async (tx) => {
    if (!(await due(tx, claimId))) {
      await closeForSource(tx, { dedupeKeys: [taskKey(claimId)] }, by);
      return;
    }
    await openForSource(tx, {
      type: 'application_by_hand',
      dedupeKey: taskKey(claimId),
      source: { type: 'manual_application', id: claimId },
      claimId,
      detail:
        'The client is a Turkish citizen who lives in Türkiye and applies on another form than the V0901. Prepare that form; a manager then records it on the claim.',
      receivedAt: new Date(),
      rule: 'other_form_needed',
      actorId: by.actorId,
      reopenReason: 'The application has to be prepared by hand',
    });
  });
}

/** Daily: claims that no event brought up. Returns how many were looked at. */
export async function syncManualTasks(): Promise<number> {
  const rows: Pick<
    ClaimRow,
    'id' | 'claimType' | 'nationality' | 'currentCountry' | 'lateSpouse'
  >[] = await db
    .select({
      id: claimsTable.id,
      claimType: claimsTable.claimType,
      nationality: claimsTable.nationality,
      currentCountry: claimsTable.currentCountry,
      lateSpouse: claimsTable.lateSpouse,
    })
    .from(claimsTable)
    .where(
      and(
        inArray(claimsTable.status, ['submitted', 'processing']),
        isNull(claimsTable.submissionPackS3Key),
        or(eq(claimsTable.caseType, 'drv_refund'), isNull(claimsTable.caseType))
      )
    );
  const found = rows.filter((r) => needsOtherForm(r));
  for (const { id } of found)
    await syncManualTask(db, id, {
      actorId: null,
      reason: 'Nothing to prepare by hand any more',
    });
  return found.length;
}
