/**
 * Staff tasks about the date on the certified A1002 (launch handover v1.2:
 * "Compare the A1002 certification date with the planned filing date …
 * Refer unknown dates to staff. Recheck at actual dispatch, including after
 * a delay."). Daily for approved cases and for those with the firm that are
 * not posted, and once more when the firm records the posting. One task per
 * finding and certificate; it closes when the finding is gone. Nobody is
 * written to and the case stays where it is.
 */

import { createHash } from 'crypto';
import { and, eq, inArray, isNull, like, notInArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { taskDueDate } from '../utils/staff-tasks';
import { logger } from '../utils/logger';
import { checksOf, type A1002View } from './claim-checks';
import { addCalendarMonths, todayIso } from './client-updates/schedule';
import { OpsSettingsService } from './ops-settings';
import { todayBerlin } from './payout-flow/deadlines';
import { guarded } from './staff-tasks/guarded';
import { closeForSource, insertTask, type Executor } from './staff-tasks/store';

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
  where: { withFirm: boolean; today: string; postedOn?: string }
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
        ? `${dated(a)} The firm has not recorded a posting. Decide whether the client has to have a new form certified; “Ask the client for a correction” takes the case back from the firm. Nobody has written to the firm.`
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

/** Opens the task of the finding and closes those of earlier ones. */
async function settle(
  tx: Executor,
  claim: ClaimRow,
  now: Date,
  postedOn?: string
): Promise<boolean> {
  const withFirm = !!claim.lawFirmReleasedAt && !claim.lawFirmStoppedAt;
  // In the check, or waiting for the client: the review card shows it.
  const finding =
    withFirm || claim.reviewStatus === 'approved'
      ? a1002Finding((await checksOf(claim, tx, now)).a1002, claim, {
          withFirm,
          today: todayIso(now),
          postedOn,
        })
      : null;
  const old: { key: string | null }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claim.id),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${KEY}:%`),
        finding ? notInArray(staffTasks.dedupeKey, [finding.key]) : undefined
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: old.map((o) => o.key!) },
    { actorId: null, reason: 'The A1002 or its date changed' }
  );
  if (!finding) return false;
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  const task = await insertTask(tx, {
    claimId: claim.id,
    type: 'general',
    title: finding.title,
    detail: finding.detail,
    ownerId: null,
    dueDate: taskDueDate('general', todayBerlin(now), closures, 1),
    dedupeKey: finding.key,
    createdBy: null,
    rule: RULE,
  });
  return !!task;
}

/** Daily job. Returns how many tasks were opened. */
export async function watchA1002(now = new Date()): Promise<number> {
  const claims = await db
    .select()
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.caseType, 'drv_refund'),
        inArray(claimsTable.status, ['submitted', 'processing']),
        isNull(claimsTable.lawFirmSubmittedAt)
      )
    );
  let opened = 0;
  for (const claim of claims) {
    // Filed by ATLAES or the client, not through the firm.
    if (claim.handlingRoute && claim.handlingRoute !== 'law_firm') continue;
    await guarded(db, 'A1002 date', { claimId: claim.id }, async (tx) => {
      if (await settle(tx, claim, now)) opened += 1;
    });
  }
  return opened;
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
    if (claim?.caseType !== 'drv_refund') return;
    await guarded(db, 'A1002 date', { claimId }, async (tx) => {
      await settle(tx, claim, new Date(), postedOn);
    });
  } catch (error) {
    logger.error('A1002 not rechecked', {
      claimId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
