/**
 * Staff tasks about the date on the certified A1002 (launch handover v1.2:
 * "Compare the A1002 certification date with the planned filing date …
 * Refer unknown dates to staff. Recheck at actual dispatch, including after
 * a delay."). Daily for approved cases and for those with the firm that are
 * not posted, when the firm asks for the pack and when it records the
 * posting. One task per case; it closes when the finding is gone. Nobody is
 * written to and the case stays where it is.
 */

import { createHash } from 'crypto';
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { taskDueDate } from '../utils/staff-tasks';
import { logger } from '../utils/logger';
import { checksOf, type A1002View } from './claim-checks';
import { postedByDate } from './document-signing/pack-current';
import { endedState, type EndedState } from './claim-ended';
import { addCalendarMonths, todayIso } from './client-updates/schedule';
import { sinceUpdate, updateStart } from './update-start';
import { formStateOf, held } from './manual-application/state';
import { releaseOriginalsBlock } from './paper-originals/state';
import { OWN_FORM_WARNING } from './drv-pack/pack';
import { OpsSettingsService } from './ops-settings';
import { todayBerlin } from './payout-flow/deadlines';
import { guarded } from './staff-tasks/guarded';
import {
  gprClaim,
  closeReleaseTask,
  openReleaseTask,
  readyToRelease,
  releaseTaskOpen,
} from './staff-tasks/release-ready';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  setReopened,
  type Executor,
} from './staff-tasks/store';

type ClaimRow = typeof claimsTable.$inferSelect;

const KEY = 'a1002_date';
const RULE = 'a1002_date';

interface Finding {
  key: string;
  title: string;
  detail: string;
}

const dated = (a: A1002View) =>
  `The A1002 (${a.basis === 'form' ? 'certified' : 'no date recorded, uploaded'} ${a.date}) can be filed until ${a.validUntil}.`;

/** What staff have to look at now, or null. */
export function a1002Finding(
  a: A1002View,
  claim: Pick<ClaimRow, 'id' | 'fileFrom'>,
  where: {
    withFirm: boolean;
    /** Stopped at the firm: there is no release button. */
    stopped?: boolean;
    today: string;
    postedOn?: string;
  }
): Finding | null {
  if (!a.version) return null;
  const form = createHash('sha1').update(a.version).digest('hex').slice(0, 16);
  const key = (kind: string) => `${KEY}:${claim.id}:${kind}:${form}`;
  const { postedOn } = where;
  if (postedOn) {
    if (!a.basis)
      return {
        key: key('posted_unknown'),
        title: 'Posted without a recorded A1002 certification date',
        detail: `The firm posted the case on ${postedOn}. Nobody recorded the certification date of the A1002. Look at the date on the form and decide what to do.`,
      };
    return postedOn > a.validUntil!
      ? {
          key: key(`posted_too_old:${a.date}`),
          title: 'Posted with a certified A1002 that was too old',
          detail: `${dated(a)} The firm posted the case on ${postedOn}. Decide what to do.`,
        }
      : null;
  }
  if (!a.basis)
    return {
      key: key('missing'),
      title: 'Certification date of the A1002 is missing',
      detail: where.withFirm
        ? 'The case is with the law firm and not posted. Read the certification date on the form and enter it in the ATLAES check.'
        : 'The case cannot be released to the law firm without it. Read the certification date on the form and enter it in the ATLAES check.',
    };
  if (a.tooOld)
    return {
      key: key(`too_old:${a.date}`),
      title: where.withFirm
        ? 'Certified A1002 too old before the firm posted the case'
        : 'Certified A1002 is too old',
      detail: where.withFirm
        ? `${dated(a)} The firm has not recorded a posting. Decide whether the client has to have a new form certified; “Ask the client for a correction” holds the case in the firm’s portal. Nobody has written to the firm.`
        : where.stopped
          ? `${dated(a)} The case cannot be resumed with it. Use “Ask the client for a correction” in the ATLAES check to get a new form.`
          : `${dated(a)} The case cannot be released. The button in the ATLAES check asks the client for a new form.`,
    };
  // Not before a new form would still be young enough on the filing date.
  if (
    a.tooOldWhenFiled &&
    addCalendarMonths(where.today, a.months) >= claim.fileFrom!
  )
    return {
      key: key(`before_filing:${a.date}:${claim.fileFrom}`),
      title: 'Certified A1002 will be too old on the filing date',
      detail: `${dated(a)} The planned filing date is ${claim.fileFrom}. The client needs a new certified form; ask for it with a correction in the ATLAES check.`,
    };
  return null;
}

/** The firm must not post it: a recorded date that is too old by now. */
export async function a1002RanOut(
  claim: ClaimRow,
  now = new Date()
): Promise<boolean> {
  if (resolveCaseType(claim) !== 'drv_refund' || claim.lawFirmSubmittedAt)
    return false;
  // Without a recorded date the case is only listed for staff: cases
  // released before the date was asked for go on.
  const { a1002 } = await checksOf(claim, db, now);
  return a1002.basis === 'form' && a1002.tooOld;
}

/** English like every answer; the portal has the German text. */
export const A1002_RAN_OUT =
  'the certification of the A1002 is too old; ATLAES has been informed';

/**
 * No case from before the update has a recorded date, because nobody asked
 * for it then: the daily job does not raise them all at once. They are listed
 * for a manager (services/move-check), who can have the tasks opened. A case
 * that has such a task already keeps it.
 */
async function fromBefore(
  tx: Executor,
  claim: ClaimRow,
  finding: Finding
): Promise<boolean> {
  if (!finding.key.startsWith(`${KEY}:${claim.id}:missing:`)) return false;
  if (
    sinceUpdate(
      await updateStart(tx),
      claim.lawFirmReleasedAt,
      claim.reviewStatusAt
    )
  )
    return false;
  const [task] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, finding.key));
  return !task;
}

/**
 * One task per case: a case that can be released has "Release to the law
 * firm", with the finding in it. Others get a task of the finding, for the
 * owner and with the target of that one (Settings).
 */
async function settle(
  tx: Executor,
  claim: ClaimRow,
  now: Date,
  opts: { postedOn?: string; daily?: boolean; history?: boolean } = {}
): Promise<{ ready: boolean }> {
  const { postedOn } = opts;
  const withFirm = !!claim.lawFirmReleasedAt && !claim.lawFirmStoppedAt;
  const [end] = await tx
    .select({ state: sql<EndedState | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.id, claim.id));
  // Posted, says the date staff recorded: there is nothing to release.
  const dated =
    !postedOn &&
    !withFirm &&
    (await postedByDate([claim.id], tx)).has(claim.id);
  // In the check, or waiting for the client: the review card shows it.
  const finding =
    !end?.state && !dated && (withFirm || claim.reviewStatus === 'approved')
      ? a1002Finding((await checksOf(claim, tx, now)).a1002, claim, {
          withFirm,
          stopped: !!claim.lawFirmStoppedAt,
          today: todayIso(now),
          postedOn,
        })
      : null;
  if (dated)
    await closeReleaseTask(tx, claim.id, {
      actorId: null,
      reason: 'A posting date is recorded for this application',
    });
  // It has the task "Prepare the application by hand" instead.
  const byHandFirst = !postedOn && !dated && (await held(claim, tx));
  if (byHandFirst)
    await closeReleaseTask(tx, claim.id, {
      actorId: null,
      reason: 'The application is prepared by hand first',
    });
  const ready =
    !postedOn &&
    !dated &&
    !byHandFirst &&
    (await readyToRelease(tx, claim.id, now));
  // Between the daily runs only a task that is there is brought up to date.
  if (ready && (opts.daily || (await releaseTaskOpen(tx, claim.id)))) {
    const originals = await releaseOriginalsBlock(claim, tx);
    await openReleaseTask(
      tx,
      claim.id,
      now,
      [
        claim.lawFirmStoppedAt &&
          'The case is stopped at the firm: it goes back with “Resume submission” under “Hold for a correction”.',
        finding && `${finding.title}. ${finding.detail}`,
        originals && `Not yet: ${originals}.`,
        (await formStateOf(claim, tx)).kind === 'by_hand' && OWN_FORM_WARNING,
      ]
        .filter(Boolean)
        .join(' ') || null
    );
  }
  const own =
    ready || (finding && opts.history && (await fromBefore(tx, claim, finding)))
      ? null
      : finding;
  const old: { key: string | null }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claim.id),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${KEY}:%`),
        own ? ne(staffTasks.dedupeKey, own.key) : undefined
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: old.map((o) => o.key!) },
    { actorId: null, reason: 'Settled, or moved to another task' }
  );
  if (own) {
    const { owners, targets, closures } =
      await OpsSettingsService.forStaffTasks(tx);
    const created = await insertTask(tx, {
      claimId: claim.id,
      type: 'general',
      title: own.title,
      detail: own.detail,
      ownerId: await eligibleOwner(tx, 'firm_release', owners.firm_release),
      dueDate: taskDueDate(
        'general',
        todayBerlin(now),
        closures,
        targets.firm_release
      ),
      dedupeKey: own.key,
      createdBy: null,
      rule: RULE,
    });
    if (!created) {
      // Closed by this job and found again; what staff closed stays closed.
      const [task] = await tx
        .select()
        .from(staffTasks)
        .where(eq(staffTasks.dedupeKey, own.key));
      if (task && task.status !== 'open' && !task.closedBy)
        await setReopened(tx, task, null, own.title);
    }
  }
  return { ready };
}

/** Approved or with the firm, and not posted. */
async function watched(): Promise<ClaimRow[]> {
  const rows: ClaimRow[] = await db
    .select()
    .from(claimsTable)
    .where(
      and(
        gprClaim,
        isNull(claimsTable.lawFirmSubmittedAt),
        or(
          and(
            inArray(claimsTable.status, ['submitted', 'processing']),
            or(
              eq(claimsTable.reviewStatus, 'approved'),
              isNotNull(claimsTable.lawFirmReleasedAt)
            ),
            sql`${endedState} is null`
          ),
          // Ended, or back in the check: its task goes.
          sql`exists (select 1 from ${staffTasks} where ${staffTasks.claimId} = ${claimsTable.id} and ${staffTasks.status} = 'open' and ${staffTasks.dedupeKey} like ${`${KEY}:%`})`
        )
      )
    );
  return rows.filter(
    (c) =>
      resolveCaseType(c) === 'drv_refund' &&
      // Not those filed by ATLAES or the client.
      (!c.handlingRoute || c.handlingRoute === 'law_firm')
  );
}

/** The ids of those whose A1002 has no recorded date; changes nothing. */
export async function withoutA1002Date(now = new Date()): Promise<string[]> {
  const ids: string[] = [];
  for (const claim of await watched()) {
    const { a1002 } = await checksOf(claim, db, now);
    if (a1002.version && !a1002.basis) ids.push(claim.id);
  }
  return ids;
}

/**
 * Daily job: the release tasks and the findings about the A1002. Returns
 * how many claims wait for a person to release them. `older`: also the
 * missing dates of cases from before the update, when a manager asks.
 */
export async function watchReleases(
  now = new Date(),
  { older = false } = {}
): Promise<number> {
  const claims = await watched();
  let waiting = 0;
  for (const claim of claims) {
    await guarded(db, 'release', { claimId: claim.id }, async (tx) => {
      if (
        (await settle(tx, claim, now, { daily: true, history: !older })).ready
      )
        waiting += 1;
    });
  }
  return waiting;
}

/** The same for one claim that can go on now, in the caller's transaction. */
export async function syncReleaseTask(
  tx: Executor,
  claimId: string
): Promise<void> {
  const [claim]: ClaimRow[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (
    claim &&
    resolveCaseType(claim) === 'drv_refund' &&
    (!claim.handlingRoute || claim.handlingRoute === 'law_firm')
  )
    await settle(tx, claim, new Date(), { daily: true });
}

/** Staff recorded a date, or the firm a posting (`postedOn`). */
export async function recheckA1002(
  claimId: string,
  postedOn?: string
): Promise<void> {
  try {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    if (!claim || resolveCaseType(claim) !== 'drv_refund') return;
    await guarded(db, 'A1002 date', { claimId }, async (tx) => {
      await settle(tx, claim, new Date(), { postedOn });
    });
  } catch (error) {
    logger.error('A1002 not rechecked', {
      claimId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
