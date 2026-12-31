/**
 * The two switches for deletion (shared.retention_settings): one for
 * approved retention items, one for test data. Each is OFF unless the row
 * says otherwise; read fresh from the database every time, never from a
 * cache.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  retentionSettings,
  type DeletionKind,
} from '../../drizzle/schema/retention-deletion';
import { auditLogs } from '../../drizzle/schema/shared';
import { TURN_ON_PHRASES } from '../../utils/retention-delete-rules';
import { whenTableExists } from '../../utils/missing-table';
import type { TaskViewer } from '../../utils/staff-tasks';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import type { Tx } from './erase';
import { PrivacyPeriodsService } from './periods';

export interface LiveDeletionView {
  on: boolean;
  changed: { at: string; by: TaskPerson | null; reason: string } | null;
}

/**
 * Inside a transaction that deletes: the switch cannot be turned off
 * between this and the end of it. A problem reading it is thrown, so
 * nothing is deleted.
 */
export async function deletionOn(tx: Tx, kind: DeletionKind): Promise<boolean> {
  const [row] = await tx
    .select({
      on:
        kind === 'retention'
          ? retentionSettings.liveDeletion
          : retentionSettings.testDataDeletion,
    })
    .from(retentionSettings)
    .where(eq(retentionSettings.id, 1))
    .for('share');
  return row?.on === true;
}

/** First day for notices to inactive accounts; null: none is sent. */
export async function noticesStartOn(): Promise<IsoDate | null> {
  // The list of scheduled jobs asks too, also before the migration ran.
  const [row] = await whenTableExists(
    () =>
      db
        .select({ on: retentionSettings.noticesStartOn })
        .from(retentionSettings)
        .where(eq(retentionSettings.id, 1)),
    []
  );
  return row?.on ?? null;
}

export const deletionIsOff = (kind: DeletionKind) =>
  kind === 'retention'
    ? new StaffTaskError(
        'Live deletion is turned off. Nothing was deleted.',
        409,
        'live_deletion_off'
      )
    : new StaffTaskError(
        'The deletion of test data is turned off. Nothing was deleted.',
        409,
        'test_data_deletion_off'
      );

export class DeletionSettingsService {
  static async switch(kind: DeletionKind): Promise<LiveDeletionView> {
    const [row] = await db.select().from(retentionSettings);
    if (!row) return { on: false, changed: null };
    const [on, at, by, reason] =
      kind === 'retention'
        ? [
            row.liveDeletion,
            row.liveDeletionChangedAt,
            row.liveDeletionChangedBy,
            row.liveDeletionReason,
          ]
        : [
            row.testDataDeletion,
            row.testDataDeletionChangedAt,
            row.testDataDeletionChangedBy,
            row.testDataDeletionReason,
          ];
    return {
      on,
      changed: at && {
        at: at.toISOString(),
        by: (by && (await people([by])).get(by)) || null,
        reason: reason ?? '',
      },
    };
  }

  static async setLive(
    input: {
      kind: DeletionKind;
      on: boolean;
      reason: string;
      confirm?: string | null;
    },
    actor: TaskViewer
  ): Promise<LiveDeletionView> {
    const reason = input.reason.trim();
    if (!reason) throw new StaffTaskError('Say why, and who agreed', 400);
    const phrase = TURN_ON_PHRASES[input.kind];
    if (input.on && input.confirm?.trim() !== phrase)
      throw new StaffTaskError(`Type ${phrase} to turn it on`, 400);
    await db.transaction(async (tx: Tx) => {
      const set =
        input.kind === 'retention'
          ? {
              liveDeletion: input.on,
              liveDeletionChangedAt: new Date(),
              liveDeletionChangedBy: actor.id,
              liveDeletionReason: reason,
            }
          : {
              testDataDeletion: input.on,
              testDataDeletionChangedAt: new Date(),
              testDataDeletionChangedBy: actor.id,
              testDataDeletionReason: reason,
            };
      await tx
        .insert(retentionSettings)
        .values({ id: 1, ...set })
        .onConflictDoUpdate({ target: retentionSettings.id, set });
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: `${input.kind === 'retention' ? 'live' : 'test_data'}_deletion_${input.on ? 'on' : 'off'}`,
        resource: 'retention_settings',
        details: { reason },
      });
    });
    return this.switch(input.kind);
  }

  /** Null turns the notices off. */
  static async setNoticesStart(
    startOn: IsoDate | null,
    actor: TaskViewer,
    today: IsoDate = todayBerlin()
  ): Promise<IsoDate | null> {
    if (startOn !== null) {
      if (!isIsoDate(startOn)) throw new StaffTaskError('Enter a date', 400);
      if (startOn < today && startOn !== (await noticesStartOn()))
        throw new StaffTaskError('The start date is in the past', 400);
      if (!(await PrivacyPeriodsService.one('deletion_notice')).confirmed)
        throw new StaffTaskError(
          'Confirm the period “Notice to the client before an account is deleted” first.',
          409,
          'period_not_confirmed'
        );
    }
    await db.transaction(async (tx: Tx) => {
      await tx
        .insert(retentionSettings)
        .values({ id: 1, noticesStartOn: startOn })
        .onConflictDoUpdate({
          target: retentionSettings.id,
          set: { noticesStartOn: startOn },
        });
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'deletion_notices_start',
        resource: 'retention_settings',
        details: { startOn },
      });
    });
    return noticesStartOn();
  }
}
