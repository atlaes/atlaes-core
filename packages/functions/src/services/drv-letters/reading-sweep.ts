/**
 * Takes up letters whose reading or translation got stuck (handover v1.2
 * ch. 05), e.g. because the server was restarted in between. Safe to
 * repeat and to run in several places at once. The backend service runs it
 * every few minutes; once a day it is a recorded job (Settings → Scheduled
 * runs), which also shows when it does not run.
 */

import {
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { isMissingTable } from '../../utils/missing-table';
import { claimsTable } from '../../drizzle/schema/claims';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { letterTexts } from '../../drizzle/schema/letter-texts';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { readLetter } from './intake';
import {
  givenUpLetters,
  missedLetters,
  openMissedTask,
  takeInMissed,
} from './transfer';
import { OpsSettingsService } from '../ops-settings';
import {
  isRuleActive,
  MAX_READ_ATTEMPTS,
  originalKey,
  syncOriginalTask,
} from './original-check';
import {
  countReading,
  giveUpReading,
  isReadingDue,
  MAX_ATTEMPTS,
  translateLetter,
} from './translation';

const MINUTE = 60_000;
/** Longer than one reading and one page take. */
const STUCK_AFTER_MS = 15 * MINUTE;
const EVERY_MS = 5 * MINUTE;
const PER_RUN = 20;

const claimOfLetter = sql`coalesce(${lawFirmLetters.claimId}, ${lawFirmLetters.knownClaimId})`;
/** resolveCaseType() in SQL: letters of other services are left alone. */
const gprOrUnassigned = sql`(${claimsTable.id} is null or ${claimsTable.caseType} = 'drv_refund' or (${claimsTable.caseType} is null and ${claimsTable.pensionType} is distinct from 'private' and ${claimsTable.applicationId} is not null))`;

export interface SweepResult {
  /** Uploads that had not got into the queue. */
  takenIn: number;
  /** Letters read (again). */
  read: number;
  translated: number;
  /**
   * Tasks opened for a German reader (or closed with the rule), and for an
   * upload that never got into the queue.
   */
  tasks: number;
  failed: number;
}

export async function sweepLetterReading(
  now = new Date()
): Promise<SweepResult> {
  const result: SweepResult = {
    takenIn: 0,
    read: 0,
    translated: 0,
    tasks: 0,
    failed: 0,
  };
  const before = new Date(now.getTime() - STUCK_AFTER_MS);
  const each = async (
    ids: { id: string }[],
    count: keyof SweepResult,
    fn: (id: string) => Promise<unknown>
  ) => {
    for (const { id } of ids)
      try {
        if ((await fn(id)) !== false) result[count] += 1;
      } catch (error) {
        result.failed += 1;
        logger.error('Stuck letter not taken up', {
          letterId: id,
          ...toErrorMeta(error),
        });
      }
  };

  // Uploaded, and a fault kept it out of the queue: nobody would see it.
  const notFound = (error: unknown) => {
    // The letters in the queue are still worked on.
    result.failed += 1;
    logger.error('Uploads outside the queue not found', toErrorMeta(error));
    return [];
  };
  const missed = new Map(
    (await missedLetters(now).catch(notFound))
      .slice(0, PER_RUN)
      .map((l) => [l.source!.id, l] as const)
  );
  await each(
    [...missed.keys()].map((id) => ({ id })),
    'takenIn',
    (id) => takeInMissed(missed.get(id)!)
  );
  // Tried for two days: now a person has to look at it.
  const givenUpUploads = new Map(
    (await givenUpLetters(now).catch(notFound)).map(
      (l) => [l.source!.id, l] as const
    )
  );
  await each(
    [...givenUpUploads.keys()].map((id) => ({ id })),
    'tasks',
    (id) => openMissedTask(givenUpUploads.get(id)!, now)
  );

  // Stored, and not read yet or not readable so far: a limited number of
  // tries.
  await each(
    await db
      .select({ id: letterTexts.letterId })
      .from(letterTexts)
      .where(isReadingDue(now))
      .orderBy(asc(letterTexts.updatedAt))
      .limit(PER_RUN),
    'read',
    async (id) => {
      // No try left: the last one never ended. Or another sweep has it.
      if (!(await countReading(id, now))) {
        if (await giveUpReading(id)) result.failed += 1;
        return false;
      }
      try {
        await readLetter(id, { counted: true });
      } finally {
        // Only when that was the last try, and there is still no text.
        await giveUpReading(id);
      }
      const [row] = await db
        .select({ pages: letterTexts.pages })
        .from(letterTexts)
        .where(eq(letterTexts.letterId, id));
      if (row && !row.pages) throw new Error('No text was stored');
    }
  );

  // Null: not known now. Then no task opens or closes by the rule.
  const setting = await OpsSettingsService.letterTranslationIfKnown();
  const active = !!setting && isRuleActive(setting);
  const open = and(
    ne(lawFirmLetters.status, 'outside'),
    or(
      eq(lawFirmLetters.status, 'needs_review'),
      eq(lawFirmLetters.nextStepStatus, 'pending')
    ),
    gprOrUnassigned
  );

  // Came in while the translation was turned off.
  if (setting?.enabled)
    await each(
      await db
        .select({ id: letterTexts.letterId })
        .from(letterTexts)
        .innerJoin(lawFirmLetters, eq(lawFirmLetters.id, letterTexts.letterId))
        .leftJoin(claimsTable, eq(claimsTable.id, claimOfLetter))
        .where(
          and(
            eq(letterTexts.translationStatus, 'off'),
            isNotNull(letterTexts.pages),
            isNull(letterTexts.originalCheckedAt),
            lt(letterTexts.translationAttempts, MAX_ATTEMPTS),
            open
          )
        )
        .orderBy(asc(letterTexts.createdAt))
        .limit(PER_RUN),
      'translated',
      (id) => translateLetter(id, { statuses: ['off'] })
    );

  // Not started, or started and not finished.
  await each(
    await db
      .select({ id: letterTexts.letterId })
      .from(letterTexts)
      .where(
        and(
          sql`${letterTexts.pages} is not null`,
          inArray(letterTexts.translationStatus, ['waiting', 'running']),
          // Every page moves it: a long letter is not stuck.
          lt(letterTexts.updatedAt, before)
        )
      )
      .limit(PER_RUN),
    'translated',
    async (id) =>
      (await translateLetter(id, {
        statuses: ['waiting', 'running'],
        updatedBefore: before,
      })) || giveUp(id, before)
  );

  // The task failed to open, or the rule was turned off and on again.
  const openTask = db
    .select({ one: sql`1` })
    .from(staffTasks)
    .where(
      and(
        sql`${staffTasks.dedupeKey} = 'letter_original:' || ${letterTexts.letterId}`,
        eq(staffTasks.status, 'open')
      )
    );
  const givenUp = and(
    eq(letterTexts.translationStatus, 'failed'),
    isNull(letterTexts.pages),
    gte(letterTexts.readAttempts, MAX_READ_ATTEMPTS)
  );
  const required = active ? eq(letterTexts.checkRequired, true) : undefined;
  await each(
    await db
      .select({ id: letterTexts.letterId })
      .from(letterTexts)
      .innerJoin(lawFirmLetters, eq(lawFirmLetters.id, letterTexts.letterId))
      .leftJoin(claimsTable, eq(claimsTable.id, claimOfLetter))
      .where(
        and(
          inArray(letterTexts.translationStatus, [
            'off',
            'failed',
            'incomplete',
          ]),
          isNull(letterTexts.originalCheckedAt),
          lt(letterTexts.updatedAt, before),
          ne(lawFirmLetters.channel, 'client_decision'),
          open,
          or(required, givenUp),
          notExists(openTask)
        )
      )
      .orderBy(asc(letterTexts.createdAt))
      .limit(PER_RUN),
    'tasks',
    (id) => syncTask(id, 'No complete translation', true)
  );

  // The rule is turned off: its open tasks go.
  if (setting && !active)
    await each(
      await db
        .select({ id: letterTexts.letterId })
        .from(letterTexts)
        .where(and(exists(openTask), not(givenUp!)))
        .orderBy(asc(letterTexts.createdAt))
        .limit(PER_RUN),
      'tasks',
      (id) => syncTask(id, 'The check of the original is turned off', false)
    );
  return result;
}

/** Brings the task up to date; false: it did not become as `open` says. */
async function syncTask(
  id: string,
  reason: string,
  open: boolean
): Promise<boolean> {
  await db.transaction((tx: any) =>
    syncOriginalTask(tx, id, { actorId: null, reason })
  );
  const [task] = await db
    .select({ status: staffTasks.status })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, originalKey(id)));
  return (task?.status === 'open') === open;
}

/** Both tries are used up and the last one never ended. */
async function giveUp(id: string, before: Date): Promise<boolean> {
  return db.transaction(async (tx: any) => {
    const rows = await tx
      .update(letterTexts)
      .set({
        translationStatus: sql`case when ${letterTexts.translation} is null then 'failed' else 'incomplete' end`,
        translationError: 'The translation did not finish',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(letterTexts.letterId, id),
          eq(letterTexts.translationStatus, 'running'),
          sql`${letterTexts.translationAttempts} >= ${MAX_ATTEMPTS}`,
          lt(letterTexts.updatedAt, before)
        )
      )
      .returning({ id: letterTexts.letterId });
    if (!rows.length) return false;
    await syncOriginalTask(tx, id, {
      actorId: null,
      reason: 'The translation did not finish',
    });
    return true;
  });
}

const runSweep = () =>
  sweepLetterReading().then(
    () => undefined,
    (error) => {
      // Between a deploy and its migration.
      if (!isMissingTable(error))
        logger.error('Letter sweep failed', toErrorMeta(error));
    }
  );

let settingRun: Promise<void> = Promise.resolve();

/**
 * After a manager changed the setting: open letters follow at once, without
 * making the request wait. What does not fit into one run follows later.
 */
export function letterSettingChanged(): void {
  settingRun = settingRun.then(runSweep);
}

/** For tests: what letterSettingChanged began is over. */
export const settingRunDone = () => settingRun;

/** In the backend service, between the daily runs. */
export function startLetterSweep(): void {
  setInterval(runSweep, EVERY_MS).unref();
}
