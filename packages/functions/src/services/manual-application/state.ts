/**
 * Does this claim wait for an application prepared by hand (launch task
 * 181)? The one place that answers; the rule is in ./rules.ts.
 *
 *   by_hand    a manager recorded the finished form; it goes into the pack,
 *              whatever the setting says
 *   ordinary   the V0901 is right: another form is not needed, a manager
 *              decided so, or the setting is off and no form was recorded
 *   open       none of these: no new pack is built
 *
 * A record counts while the claim still says what it said then and is on
 * the same route; after a change the form has to be prepared again.
 *
 * A pack that was built before stays, while it still fits the claim
 * (`packStands`), and so does every release: nothing here changes a claim.
 */

import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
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
import { claimRefilings } from '../../drizzle/schema/claim-refilings';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { documents } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { submissionPackVersions } from '../../drizzle/schema/submission-packs';
import { endedState, type EndedState } from '../claim-ended';
import { isoToday } from '../claim-review-rules';
import {
  fits as contentFits,
  isPosted,
  packContent,
  sameAsBuilt,
} from '../document-signing/pack-current';
import { OpsSettingsService } from '../ops-settings';
import { missingPapersOf } from '../orders';
import { guarded } from '../staff-tasks/guarded';
import { closeReleaseTask } from '../staff-tasks/release-ready';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { isSurvivorClaim, withInsuredPerson } from '../survivor-claim';
import { sinceUpdate, updateStart } from '../update-start';
import { needsOtherForm, PREPARED_BY_HAND, type FormFacts } from './rules';

export type ClaimRow = typeof claimsTable.$inferSelect;

export const routeOf = (claim: ClaimRow) =>
  claim.handlingRoute ?? defaultHandlingRoute(resolveCaseType(claim));

/** The update start the daily job goes by. None before its migration. */
const startOfUpdate = (exec: Executor): Promise<Date | null> =>
  whenTableExists<Date | null>(
    () => exec.transaction((tx: any) => updateStart(tx)),
    null
  );

/** The rule in ./rules.ts for one claim, with the update start. */
export const otherFormNeeded = async (
  claim: FormFacts,
  exec: Executor = db
): Promise<boolean> =>
  // No whatever the start is, as for most claims: it is not read.
  needsOtherForm(claim, new Date(0)) &&
  needsOtherForm(claim, await startOfUpdate(exec));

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

/**
 * What a record is compared with. A surviving spouse's always with the late
 * spouse as the insured person: whether survivor packs are switched on does
 * not change what stands on a form prepared by hand.
 */
export async function formContent(
  claim: ClaimRow
): Promise<Record<string, string>> {
  if (!isSurvivorClaim(claim)) return packContent(claim);
  const nationality = claim.lateSpouse?.nationality ?? null;
  return {
    ...(await packContent({
      ...withInsuredPerson(claim),
      survivorPack: true,
    } as ClaimRow)),
    lateSpouseNationality: (await packContent({ ...claim, nationality }))
      .nationality,
  };
}

export const stillFits = async (
  record: ManualApplicationRow,
  claim: ClaimRow
): Promise<boolean> =>
  record.outcome !== 'taken_back' &&
  record.route === routeOf(claim) &&
  (record.outcome === 'ordinary_form' || !!record.documentId) &&
  contentFits(record.content, await formContent(claim));

export type FormState =
  | { kind: 'ordinary' }
  | { kind: 'open'; record: ManualApplicationRow | null }
  | { kind: 'by_hand'; record: ManualApplicationRow };

export async function formStateOf(
  claim: ClaimRow,
  exec: Executor = db
): Promise<FormState> {
  if (
    resolveCaseType(claim) !== 'drv_refund' ||
    !(await otherFormNeeded(claim, exec))
  )
    return { kind: 'ordinary' };
  const record = await latestRecord(claim.id, exec);
  const fits = !!record && (await stillFits(record, claim));
  // Before the setting: the switch never puts the V0901 back where a form
  // was prepared by hand, not even once that form is out of date.
  if (record?.outcome === 'by_hand')
    return fits ? { kind: 'by_hand', record } : { kind: 'open', record };
  return fits || !(await OpsSettingsService.manualApplicationOn(exec))
    ? { kind: 'ordinary' }
    : { kind: 'open', record };
}

/** No new pack may be built for this claim. */
export const formOpen = async (
  claim: ClaimRow,
  exec: Executor = db
): Promise<boolean> => (await formStateOf(claim, exec)).kind === 'open';

/**
 * The claim has a pack from before that can go out as it is; for the law
 * firm also one that was put aside only for a new Aktenzeichen, and is built
 * again with it. Not after the claim's details changed, and not when a
 * manager recorded something since.
 */
async function packStands(
  claim: ClaimRow,
  record: ManualApplicationRow | null,
  exec: Executor
): Promise<boolean> {
  const fits = (manifest: unknown) =>
    sameAsBuilt(
      (manifest as { content?: Record<string, string> } | null)?.content,
      claim
    );
  const before = (built: Date | null) =>
    !record || (!!built && record.recordedAt <= built);
  const builtAt = claim.submissionPackGeneratedAt;
  if (claim.submissionPackS3Key) {
    // Not released yet: any change asks for a new pack (direct-submission).
    const mustBeNew =
      claim.handlingRoute === 'direct' &&
      !claim.directPackReleasedAt &&
      !!builtAt &&
      !!claim.updatedAt &&
      claim.updatedAt > builtAt;
    return (
      !mustBeNew &&
      before(builtAt) &&
      (await fits(claim.submissionPackManifest))
    );
  }
  if (routeOf(claim) !== 'law_firm' || !claim.lawFirmReleasedAt) return false;
  const [last] = await exec
    .select()
    .from(submissionPackVersions)
    .where(eq(submissionPackVersions.claimId, claim.id))
    .orderBy(desc(submissionPackVersions.version))
    .limit(1);
  return (
    last?.supersededReason === 'reference_changed' &&
    !(last.manifest as { ownFormId?: string } | null)?.ownFormId &&
    before(last.generatedAt) &&
    (await fits(last.manifest))
  );
}

/** Open, and nothing from before can go out either. */
async function waits(claim: ClaimRow, exec: Executor): Promise<boolean> {
  const state = await formStateOf(claim, exec);
  return (
    state.kind === 'open' && !(await packStands(claim, state.record, exec))
  );
}

/**
 * The same for an application that was not posted. This is what stops a
 * release.
 */
export const held = async (
  claim: ClaimRow,
  exec: Executor = db
): Promise<boolean> =>
  (await waits(claim, exec)) && !(await isPosted(claim, exec));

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
  !claim.submissionPackS3Key && (await waits(claim, db))
    ? PREPARED_BY_HAND
    : null;

/** For the list of a pack that is still to be built. */
export async function formNameFor(
  claim: ClaimRow
): Promise<{ ownForm: boolean; ownFormName?: string }> {
  const state = await formStateOf(claim);
  return state.kind === 'by_hand'
    ? { ownForm: true, ownFormName: state.record.formName! }
    : { ownForm: await waits(claim, db) };
}

/**
 * Why the client cannot sign online on the direct route, or null. With the
 * form recorded they sign the other papers, which name it.
 */
export async function signingStop(
  claim: ClaimRow,
  exec: Executor = db
): Promise<string | null> {
  return claim.handlingRoute === 'direct' && (await formOpen(claim, exec))
    ? 'The application form of this claim is prepared by hand first (“Application by hand”). Once a manager recorded it, the client can be asked to sign the other documents.'
    : null;
}

/** Names the form the client reads about; it changes with every record. */
export async function formKey(
  claim: ClaimRow,
  exec: Executor = db
): Promise<string> {
  const state = await formStateOf(claim, exec);
  return state.kind === 'by_hand' ? state.record.id : state.kind;
}

export interface OwnForm {
  recordId: string;
  name: string;
  pdf: Uint8Array;
}

/**
 * For whoever builds a pack: the form that takes the place of the V0901, or
 * null for the V0901. Throws while the form is still to be prepared, and
 * tells staff.
 *   preview  staff look at the pack; one that was built before is shown
 *   again    a full second application: nothing from before counts for it
 */
export async function ownFormFor(
  claim: ClaimRow,
  opts: { preview?: boolean; again?: boolean } = {}
): Promise<OwnForm | null> {
  const state = await formStateOf(claim);
  if (state.kind !== 'by_hand') {
    if (state.kind !== 'open') return null;
    if (
      !opts.again &&
      (claim.submissionPackS3Key
        ? opts.preview
        : await packStands(claim, state.record, db))
    )
      return null;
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
    name: state.record.formName!,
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
  if (
    built !== now ||
    (state.kind === 'open' && !(await packStands(claim, state.record, exec)))
  )
    throw new Error(
      'Invalid download: the application form changed at the same moment; reload the case and try again'
    );
}

// ----------------------------------------------------------------- the task

const taskKey = (claimId: string) => `application_by_hand:${claimId}`;

/** A full second application is in preparation (services/refilings). */
const fullRefiling = async (exec: Executor, claimId: string) =>
  whenTableExists<boolean>(
    () =>
      exec.transaction(async (tx: any) => {
        const rows = await tx
          .select({ id: claimRefilings.id })
          .from(claimRefilings)
          .innerJoin(
            drvRejections,
            eq(drvRejections.id, claimRefilings.rejectionId)
          )
          .where(
            and(
              eq(claimRefilings.claimId, claimId),
              eq(claimRefilings.state, 'preparing'),
              isNotNull(claimRefilings.fullPackReason),
              eq(drvRejections.state, 'recorded'),
              eq(drvRejections.nextAction, 'schedule_resubmission')
            )
          )
          .limit(1);
        return rows.length > 0;
      }),
    false
  );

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
    ((await held(claim, tx)) ||
      ((await formOpen(claim, tx)) && (await fullRefiling(tx, claimId)))) &&
    (await missingPapersOf(claim, tx)).length === 0
  );
}

const CHECK_THE_FORM = {
  law_firm:
    'The platform adds neither the Aktenzeichen of the law firm nor a signature to it: check that the form carries both.',
  direct:
    'The client signs it by hand: the platform adds no signature to it. If other documents need a new signature too, ask for it under “Sign again” once the form is recorded.',
};

/**
 * One task per claim: opened, or closed when there is nothing to prepare. It
 * stands instead of "Release to the law firm", which comes back with it.
 */
export function syncManualTask(
  exec: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string }
): Promise<void> {
  return guarded(exec, 'application by hand', { claimId }, async (tx) => {
    if (!(await due(tx, claimId))) {
      const closed = await closeForSource(
        tx,
        { dedupeKeys: [taskKey(claimId)] },
        by
      );
      if (closed) {
        // Loaded on use: that file imports this one.
        const { syncReleaseTask } = await import('../a1002-watch');
        await syncReleaseTask(tx, claimId);
      }
      return;
    }
    await closeReleaseTask(tx, claimId, {
      actorId: by.actorId,
      reason: 'The application is prepared by hand first',
    });
    const [claim]: ClaimRow[] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    await openForSource(tx, {
      type: 'application_by_hand',
      dedupeKey: taskKey(claimId),
      source: { type: 'manual_application', id: claimId },
      claimId,
      detail: `${
        isSurvivorClaim(claim)
          ? 'The client lives outside Germany, and the client or the late spouse is a Turkish citizen: they apply'
          : 'The client is a Turkish citizen who lives outside Germany and applies'
      } on another form than the V0901. Prepare that form; a manager then records it on the claim. ${
        CHECK_THE_FORM[claim.handlingRoute === 'direct' ? 'direct' : 'law_firm']
      }`,
      receivedAt: new Date(),
      rule: 'other_form_needed',
      actorId: by.actorId,
      reopenReason: 'The application has to be prepared by hand',
    });
  });
}

type FormRow = Pick<
  ClaimRow,
  | 'id'
  | 'claimType'
  | 'nationality'
  | 'currentCountry'
  | 'lateSpouse'
  | 'submittedAt'
  | 'fileFrom'
>;

const onOtherForm = async (): Promise<FormRow[]> => {
  const rows: FormRow[] = await db
    .select({
      id: claimsTable.id,
      claimType: claimsTable.claimType,
      nationality: claimsTable.nationality,
      currentCountry: claimsTable.currentCountry,
      lateSpouse: claimsTable.lateSpouse,
      submittedAt: claimsTable.submittedAt,
      fileFrom: claimsTable.fileFrom,
    })
    .from(claimsTable)
    .where(
      and(
        inArray(claimsTable.status, ['submitted', 'processing']),
        or(eq(claimsTable.caseType, 'drv_refund'), isNull(claimsTable.caseType))
      )
    );
  const start = await startOfUpdate(db);
  return rows.filter((r) => needsOtherForm(r, start));
};

/** The ids of claims whose form is to be prepared now; changes nothing. */
export async function formsToPrepare(): Promise<string[]> {
  const ids: string[] = [];
  for (const { id } of await onOtherForm()) if (await due(db, id)) ids.push(id);
  return ids;
}

/**
 * Daily: claims that no event brought up. Returns how many were looked at.
 * A claim that was ready before the update gets its first task from an event
 * (an approval, a recorded form) or when a manager asks (`older`), not from
 * here: they would all come at once (services/move-check lists them).
 */
export async function syncManualTasks({ older = false } = {}): Promise<number> {
  const start = older ? null : await updateStart();
  const known = new Set(
    start
      ? (
          await db
            .select({ claimId: staffTasks.claimId })
            .from(staffTasks)
            .where(eq(staffTasks.type, 'application_by_hand'))
        ).map((t: { claimId: string | null }) => t.claimId)
      : []
  );
  const found = (await onOtherForm()).filter(
    (r) =>
      // The filing date can come after the update, or on its day.
      sinceUpdate(
        start,
        r.submittedAt,
        r.fileFrom ? new Date(`${r.fileFrom}T23:59:59Z`) : null
      ) || known.has(r.id)
  );
  for (const { id } of found)
    await syncManualTask(db, id, {
      actorId: null,
      reason: 'Nothing to prepare by hand any more',
    });
  return found.length;
}
