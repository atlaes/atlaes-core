/**
 * What Home remembers per person (migration 0072): the tab it opens on and
 * the visits behind "New since your last visit".
 *
 * A visit is one stretch of work: opening Home, reloading it or coming back
 * from a claim belongs to the same visit until Home was not looked at for
 * four hours. Then the next look starts a new visit, and "new" is what came
 * after the last look of the one before. So a reload never clears the
 * marker, and nothing that arrived in between is missed.
 */

import { eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import { staffHomeState } from '../../drizzle/schema/staff-home';
import { isMissingTable } from '../staff-roles';

export const HOME_TABS = ['my_work', 'team', 'management'] as const;
export type HomeTab = (typeof HOME_TABS)[number];

export const VISIT_GAP_HOURS = 4;

export interface HomeState {
  landingTab: HomeTab;
  /** ISO time; null on the first visit: nothing to compare with. */
  newSince: string | null;
}

const FIRST: HomeState = { landingTab: 'my_work', newSince: null };

export const mayOpenTab = (viewer: TaskViewer, tab: string): tab is HomeTab =>
  tab === 'my_work' ||
  ((HOME_TABS as readonly string[]).includes(tab) &&
    can(viewer.role, 'team.view'));

function stateOf(
  row: typeof staffHomeState.$inferSelect | undefined,
  viewer: TaskViewer
): HomeState {
  if (!row) return FIRST;
  return {
    // Someone who is no longer a manager is back on My Work.
    landingTab: mayOpenTab(viewer, row.landingTab) ? row.landingTab : 'my_work',
    newSince: row.previousVisitAt?.toISOString() ?? null,
  };
}

/** Between a deploy and its migration Home works without the memory. */
async function orFirst(read: () => Promise<HomeState>): Promise<HomeState> {
  try {
    return await read();
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    return FIRST;
  }
}

export class StaffHomeStateService {
  static async get(viewer: TaskViewer): Promise<HomeState> {
    return orFirst(async () => {
      const [row] = await db
        .select()
        .from(staffHomeState)
        .where(eq(staffHomeState.userId, viewer.id))
        .limit(1);
      return stateOf(row, viewer);
    });
  }

  /** The person looks at Home now. */
  static async visit(
    viewer: TaskViewer,
    now: Date = new Date()
  ): Promise<HomeState> {
    const newVisit = new Date(
      now.getTime() - VISIT_GAP_HOURS * 3_600_000
    ).toISOString();
    return orFirst(async () => {
      const [row] = await db
        .insert(staffHomeState)
        .values({ userId: viewer.id, lastSeenAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: staffHomeState.userId,
          set: {
            previousVisitAt: sql`case when ${staffHomeState.lastSeenAt} <= ${newVisit}::timestamptz then ${staffHomeState.lastSeenAt} else ${staffHomeState.previousVisitAt} end`,
            lastSeenAt: now,
            updatedAt: now,
          },
        })
        .returning();
      return stateOf(row, viewer);
    });
  }

  static async setLandingTab(
    viewer: TaskViewer,
    landingTab: HomeTab
  ): Promise<HomeState> {
    const now = new Date();
    const [row] = await db
      .insert(staffHomeState)
      .values({ userId: viewer.id, landingTab, updatedAt: now })
      .onConflictDoUpdate({
        target: staffHomeState.userId,
        set: { landingTab, updatedAt: now },
      })
      .returning();
    return stateOf(row, viewer);
  }
}
