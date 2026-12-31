/**
 * The one switch for live deletion (shared.retention_settings). OFF unless
 * the row says otherwise; read fresh from the database every time, never
 * from a cache.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { retentionSettings } from '../../drizzle/schema/retention-deletion';
import { auditLogs } from '../../drizzle/schema/shared';
import { TURN_ON_PHRASE } from '../../utils/retention-delete-rules';
import type { TaskViewer } from '../../utils/staff-tasks';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import type { Tx } from './erase';

export interface LiveDeletionView {
  on: boolean;
  changed: { at: string; by: TaskPerson | null; reason: string } | null;
}

/**
 * Inside a transaction that deletes: the switch cannot be turned off
 * between this and the end of it. A problem reading it is thrown, so
 * nothing is deleted.
 */
export async function liveDeletionOn(tx: Tx): Promise<boolean> {
  const [row] = await tx
    .select({ on: retentionSettings.liveDeletion })
    .from(retentionSettings)
    .where(eq(retentionSettings.id, 1))
    .for('share');
  return row?.on === true;
}

export const deletionIsOff = () =>
  new StaffTaskError(
    'Live deletion is turned off. Nothing was deleted.',
    409,
    'live_deletion_off'
  );

export class DeletionSettingsService {
  static async live(): Promise<LiveDeletionView> {
    const [row] = await db.select().from(retentionSettings);
    if (!row) return { on: false, changed: null };
    const by = row.liveDeletionChangedBy;
    return {
      on: row.liveDeletion,
      changed: row.liveDeletionChangedAt && {
        at: row.liveDeletionChangedAt.toISOString(),
        by: (by && (await people([by])).get(by)) || null,
        reason: row.liveDeletionReason ?? '',
      },
    };
  }

  static async setLive(
    input: { on: boolean; reason: string; confirm?: string | null },
    actor: TaskViewer
  ): Promise<LiveDeletionView> {
    const reason = input.reason.trim();
    if (!reason) throw new StaffTaskError('Say why, and who agreed', 400);
    if (input.on && input.confirm?.trim() !== TURN_ON_PHRASE)
      throw new StaffTaskError(
        `Type ${TURN_ON_PHRASE} to turn live deletion on`,
        400
      );
    await db.transaction(async (tx: Tx) => {
      const set = {
        liveDeletion: input.on,
        liveDeletionChangedAt: new Date(),
        liveDeletionChangedBy: actor.id,
        liveDeletionReason: reason,
      };
      await tx
        .insert(retentionSettings)
        .values({ id: 1, ...set })
        .onConflictDoUpdate({ target: retentionSettings.id, set });
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: input.on ? 'live_deletion_on' : 'live_deletion_off',
        resource: 'retention_settings',
        details: { reason },
      });
    });
    return this.live();
  }
}
