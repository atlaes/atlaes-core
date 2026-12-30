/**
 * Takes up letters whose reading or translation got stuck (handover v1.2
 * ch. 05), e.g. because the server was restarted in between. Safe to
 * repeat and to run in several places at once. The backend service runs it
 * every few minutes; once a day it is a recorded job (Settings → Scheduled
 * runs), which also shows when it does not run.
 */

import { and, eq, inArray, isNull, lt, notExists, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { isMissingTable } from '../../utils/missing-table';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { letterTexts } from '../../drizzle/schema/letter-texts';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { readLetter } from './intake';
import { syncOriginalTask } from './original-check';
import { MAX_ATTEMPTS, translateLetter } from './translation';

const MINUTE = 60_000;
/** Longer than one reading and one page take. */
const STUCK_AFTER_MS = 15 * MINUTE;
const EVERY_MS = 5 * MINUTE;
const PER_RUN = 20;

export interface SweepResult {
  /** Letters read (again). */
  read: number;
  translated: number;
  /** Missing tasks for a German reader. */
  tasks: number;
  failed: number;
}

export async function sweepLetterReading(
  now = new Date()
): Promise<SweepResult> {
  const result: SweepResult = { read: 0, translated: 0, tasks: 0, failed: 0 };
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

  // Stored, and never read to the end.
  await each(
    await db
      .select({ id: letterTexts.letterId })
      .from(letterTexts)
      .where(
        and(
          eq(letterTexts.translationStatus, 'waiting'),
          isNull(letterTexts.pages),
          lt(letterTexts.updatedAt, before)
        )
      )
      .limit(PER_RUN),
    'read',
    async (id) => {
      // Taken by moving its time: another sweep leaves it alone.
      const mine = await db
        .update(letterTexts)
        .set({ updatedAt: new Date() })
        .where(
          and(
            eq(letterTexts.letterId, id),
            isNull(letterTexts.pages),
            lt(letterTexts.updatedAt, before)
          )
        )
        .returning({ id: letterTexts.letterId });
      if (!mine.length) return false;
      await readLetter(id);
    }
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

  // The task failed to open, or the letter was read by an older version.
  await each(
    await db
      .select({ id: letterTexts.letterId })
      .from(letterTexts)
      .innerJoin(lawFirmLetters, eq(lawFirmLetters.id, letterTexts.letterId))
      .where(
        and(
          inArray(letterTexts.translationStatus, [
            'off',
            'failed',
            'incomplete',
          ]),
          isNull(letterTexts.originalCheckedAt),
          lt(letterTexts.updatedAt, before),
          sql`${lawFirmLetters.status} <> 'outside'`,
          sql`${lawFirmLetters.channel} <> 'client_decision'`,
          or(
            eq(lawFirmLetters.status, 'needs_review'),
            eq(lawFirmLetters.nextStepStatus, 'pending')
          ),
          notExists(
            db
              .select({ one: sql`1` })
              .from(staffTasks)
              .where(
                sql`${staffTasks.dedupeKey} = 'letter_original:' || ${letterTexts.letterId}`
              )
          )
        )
      )
      .limit(PER_RUN),
    'tasks',
    (id) =>
      db.transaction((tx: any) =>
        syncOriginalTask(tx, id, {
          actorId: null,
          reason: 'No complete translation',
        })
      )
  );
  return result;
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

/** In the backend service, between the daily runs. */
export function startLetterSweep(): void {
  setInterval(() => {
    sweepLetterReading().catch((error) => {
      // Between a deploy and its migration.
      if (!isMissingTable(error))
        logger.error('Letter sweep failed', toErrorMeta(error));
    });
  }, EVERY_MS).unref();
}
