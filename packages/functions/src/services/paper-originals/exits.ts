/**
 * What is asked each time a case leaves towards the pension office: at the
 * release and the resume (identity-correction-state.ts), when the pack is
 * built, downloaded or opened by its link, and at the posting. Each of the
 * two forms has to be covered by the facts of that moment: by the paper
 * original while the paper route applies, else by a valid signature. A
 * signature that was not asked for earlier, because the paper came by post
 * then, is asked for here when that has ended.
 *
 * Also the staff tasks that go with it. Nobody writes to the firm.
 */
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  like,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { claimsTable } from '../../drizzle/schema/claims';
import { documentAuthorisations } from '../../drizzle/schema/document-authorisations';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { taskDueDate } from '../../utils/staff-tasks';
import { postedByDate, postedOf } from '../document-signing/pack-current';
import {
  claimsMissingSignatures,
  papersMissing,
} from '../identity-correction-state';
import {
  packTaskPrefix,
  SIGNATURES_IN,
  signatureTaskPrefix,
  syncSignatureTask,
} from '../identity-signature-task';
import { OpsSettingsService } from '../ops-settings';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { eligibleOwner, insertTask } from '../staff-tasks/store';
import {
  originalsOf,
  packStillFits,
  refusePostingWithoutOriginals,
  type ClaimRow,
  type OriginalsView,
} from './state';

const FORMS: readonly string[] = ['poa', 'a1310'];

export const SIGN_AGAIN =
  'the client has to sign papers of this case again; please contact ATLAES';

/**
 * A form that carries neither a valid signature nor comes by post now. What
 * was posted is not asked again.
 */
export async function formsUnsigned(
  claim: Pick<ClaimRow, 'id' | 'lawFirmSubmittedAt'>,
  exec: any = db
): Promise<boolean> {
  if (claim.lawFirmSubmittedAt) return false;
  if ((await postedByDate([claim.id], exec)).has(claim.id)) return false;
  return (await papersMissing(claim.id, exec)).some(([k]) => FORMS.includes(k));
}

/**
 * Why the firm gets no pack; null: it may. Staff get the task, and the one
 * for a lapsed decision, too: the firm may post before the daily run.
 */
export async function unsignedStop(claim: ClaimRow): Promise<string | null> {
  const unsigned = await formsUnsigned(claim);
  if (unsigned || (await hasLapsed(claim))) await tellStaff(claim.id);
  return unsigned ? SIGN_AGAIN : null;
}

const hasLapsed = async (claim: ClaimRow, exec: any = db): Promise<boolean> =>
  !claim.lawFirmSubmittedAt &&
  !!(await originalsOf([claim], exec)).get(claim.id)?.lapsed.length;

/**
 * Called by whoever changes nationality, country, number or route of a
 * claim, in the same transaction: a decision that lapses by it gets its
 * task at once.
 */
export async function officeFactsChanged(
  tx: any,
  claimId: string
): Promise<void> {
  const [claim] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (
    !claim ||
    claim.lawFirmSubmittedAt ||
    !['submitted', 'processing'].includes(claim.status ?? '')
  )
    return;
  const view = (await originalsOf([claim], tx)).get(claimId);
  if (view?.lapsed.length) await openCheckTask(tx, claimId, view);
}

/** Under the claim's lock, before a pack becomes or stays the current one. */
export async function refuseUnsignedPack(
  tx: any,
  claim: ClaimRow
): Promise<void> {
  if (await formsUnsigned(claim, tx))
    throw new Error(`Invalid download: ${SIGN_AGAIN}`);
}

/** A copied link: does its pack still stand for the case as it is now? */
export const packLinkStands = async (claim: ClaimRow): Promise<boolean> =>
  (await packStillFits(claim)) && !(await formsUnsigned(claim));

/** Under the claim's lock, or before it by `checkPosting`. */
export async function refusePosting(
  claimId: string,
  exec: any = db
): Promise<void> {
  if (await formsUnsigned({ id: claimId, lawFirmSubmittedAt: null }, exec))
    throw new Error(`Invalid event: ${SIGN_AGAIN}`);
  await refusePostingWithoutOriginals(claimId, exec);
}

/** Before the lock. A refusal or a lapsed decision opens the task for staff. */
export async function checkPosting(claim: ClaimRow): Promise<void> {
  const claimId = claim.id;
  if (await hasLapsed(claim)) await tellStaff(claimId);
  try {
    await refusePosting(claimId);
  } catch (error) {
    await tellStaff(claimId);
    throw error;
  }
}

/** The tasks this claim needs now. Never throws. */
export async function tellStaff(claimId: string): Promise<void> {
  try {
    await db.transaction(async (tx: any) => {
      const [claim] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (!claim) return;
      const view = (await originalsOf([claim], tx)).get(claimId);
      if (view?.lapsed.length) await openCheckTask(tx, claimId, view);
      await syncSignatureTask(tx, claimId, null);
    });
  } catch (error) {
    logger.error('Staff task for an unsigned pack failed', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}

/**
 * Daily: a claim misses a signature, for example because the paper route
 * ended with another pension office. A task a person closed is not opened
 * again here as long as the firm does not have the case.
 */
export async function openSignatureTasks(): Promise<number> {
  const claims: ClaimRow[] = await db
    .select()
    .from(claimsTable)
    .where(
      and(
        inArray(claimsTable.status, ['submitted', 'processing']),
        eq(claimsTable.handlingRoute, 'law_firm'),
        isNull(claimsTable.lawFirmSubmittedAt)
      )
    );
  const ids = claims.map((c) => c.id);
  const posted = await postedByDate(ids);
  const unsigned = await claimsMissingSignatures(
    ids.filter((id) => !posted.has(id))
  );
  let opened = 0;
  for (const claim of claims) {
    if (!unsigned.has(claim.id)) continue;
    const tasks: { status: string; reason: string | null }[] = await db
      .select({ status: staffTasks.status, reason: staffTasks.closeReason })
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, claim.id),
          isNotNull(staffTasks.dedupeKey),
          sql`${staffTasks.dedupeKey} like ${`${signatureTaskPrefix(claim.id)}%`}`
        )
      );
    if (tasks.some((t) => t.status === 'open')) continue;
    if (
      !claim.lawFirmReleasedAt &&
      tasks.some((t) => t.reason !== SIGNATURES_IN)
    )
      continue;
    await tellStaff(claim.id);
    opened++;
  }
  return opened;
}

/**
 * Daily: a posted application still has a task "Sign again" or "Replace the
 * pack", or a link the client can sign with. All of them end. Only the
 * claims that have one are read, and each is settled once.
 */
export async function endSigningOfPosted(): Promise<number> {
  const claims: Pick<
    ClaimRow,
    'id' | 'lawFirmSubmittedAt' | 'submissionDispatchedAt'
  >[] = await db
    .select({
      id: claimsTable.id,
      lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
      submissionDispatchedAt: claimsTable.submissionDispatchedAt,
    })
    .from(claimsTable)
    .where(
      or(
        exists(
          db
            .select({ id: staffTasks.id })
            .from(staffTasks)
            .where(
              and(
                eq(staffTasks.claimId, claimsTable.id),
                eq(staffTasks.status, 'open'),
                or(
                  like(staffTasks.dedupeKey, `${signatureTaskPrefix('%')}%`),
                  like(staffTasks.dedupeKey, `${packTaskPrefix('%')}%`)
                )
              )
            )
        ),
        exists(
          db
            .select({ id: documentAuthorisations.id })
            .from(documentAuthorisations)
            .where(
              and(
                eq(documentAuthorisations.claimId, claimsTable.id),
                eq(documentAuthorisations.state, 'waiting')
              )
            )
        )
      )
    );
  let ended = 0;
  for (const claimId of await postedOf(claims))
    try {
      await db.transaction(async (tx: any) => {
        await tx
          .select({ id: claimsTable.id })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
          .for('update');
        await syncSignatureTask(tx, claimId, null);
      });
      ended++;
    } catch (error) {
      logger.error('Signing again of a posted claim not ended', {
        claimId,
        ...toErrorMeta(error),
      });
    }
  return ended;
}

// ------------------------------------------- the decision about the office

export const CHECK_KEY = 'paper_originals_check';

/** Once per decision and set of details, also when they change back. */
export async function openCheckTask(
  exec: any,
  claimId: string,
  { facts, lapsed, needed, row }: OriginalsView,
  now = new Date()
): Promise<boolean> {
  const { closures } = await OpsSettingsService.forStaffTasks(exec);
  const made = lapsed.length ? `:${row!.decidedAt.getTime()}` : '';
  const task = await insertTask(exec, {
    claimId,
    type: 'general',
    title: 'Decide whether the client has to post paper originals',
    detail: lapsed.length
      ? `Staff decided this before, but the details changed since: ${lapsed.join(', ')}. ${
          row!.needed
            ? 'The originals stay needed'
            : `The rule counts (${needed ? 'originals needed' : 'no originals needed'})`
        } until you decide again. Check the pension office, then decide under "Paper originals" on the claim page.`
      : 'Clients with a link to Australia or an insurance number that starts with 28 may belong to an office that wants originals. Check the pension office, then decide under "Paper originals" on the claim page.',
    ownerId: await eligibleOwner(exec, 'general', null),
    dueDate: taskDueDate('general', addDaysIso(todayBerlin(now), 1), closures),
    dedupeKey: `${CHECK_KEY}:${claimId}:${Object.values(facts).join('-')}${made}`,
    createdBy: null,
    rule: CHECK_KEY,
  });
  return !!task;
}
