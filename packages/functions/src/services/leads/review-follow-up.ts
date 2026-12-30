/**
 * Free reviews (handover v1.2 ch. 03): the one staff task of the enquiry
 * (owner, due date) and who marked it as replied. Read with the list; the
 * task itself follows the enquiry (services/staff-tasks/sources.ts).
 */
import { inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import type { Lead } from '../../drizzle/schema/leads';
import { people } from '../staff-tasks';

export interface ReviewFollowUp {
  /** Null: the enquiry is older than the staff tasks. */
  task: {
    id: string;
    status: string;
    dueDate: string;
    /** Name, else e-mail; null = nobody has it. */
    owner: string | null;
  } | null;
  /** Null: not replied, or replied before this was recorded. */
  repliedBy: string | null;
}

export async function reviewFollowUps(
  rows: Pick<Lead, 'id' | 'repliedBy'>[]
): Promise<Map<string, ReviewFollowUp>> {
  const out = new Map<string, ReviewFollowUp>();
  if (!rows.length) return out;
  const tasks: (typeof staffTasks.$inferSelect)[] = await db
    .select()
    .from(staffTasks)
    .where(
      inArray(
        staffTasks.dedupeKey,
        rows.map((r) => `eligibility_review:${r.id}`)
      )
    );
  const byId = await people([
    ...tasks.map((t) => t.ownerId),
    ...rows.map((r) => r.repliedBy),
  ]);
  const nameOf = (id: string | null | undefined) => {
    const p = id ? byId.get(id) : undefined;
    return p ? (p.name ?? p.email) : null;
  };
  for (const row of rows) {
    const t = tasks.find((x) => x.dedupeKey === `eligibility_review:${row.id}`);
    out.set(row.id, {
      task: t
        ? {
            id: t.id,
            status: t.status,
            dueDate: t.dueDate,
            owner: nameOf(t.ownerId),
          }
        : null,
      repliedBy: nameOf(row.repliedBy),
    });
  }
  return out;
}
