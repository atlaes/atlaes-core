/**
 * "Assign to me" and "Reassign selected" (handover v1.2 ch. 02): one or
 * several open tasks to one person. Only the owner changes. Every task is
 * checked and saved on its own through StaffTasksService.assign, with its
 * own history entry, so one that changed in the meantime or is refused does
 * not hold up the others; the answer says which.
 */

import { logger, toErrorMeta } from '../../utils/logger';
import type { TaskViewer } from '../../utils/staff-tasks';
import { StaffTaskError, StaffTasksService } from './index';

export interface BulkAssignInput {
  ownerId: string;
  reason?: string | null;
  tasks: {
    id: string;
    /** Whose task it was on the screen; null: nobody's. */
    expectedOwnerId: string | null;
  }[];
}

export interface BulkAssignResult {
  id: string;
  result: 'assigned' | 'unchanged' | 'refused';
  /** Refused: why, in words for the screen, and the code. */
  error?: string;
  code?: string;
}

export async function assignTasks(
  input: BulkAssignInput,
  actor: TaskViewer
): Promise<{ results: BulkAssignResult[]; assigned: number; refused: number }> {
  const reason = input.reason?.trim() || null;
  const tasks = [...new Map(input.tasks.map((t) => [t.id, t])).values()];
  if (
    !reason &&
    tasks.some((t) => t.expectedOwnerId && t.expectedOwnerId !== input.ownerId)
  )
    throw new StaffTaskError(
      'Give the reason for the change',
      400,
      'reason_required'
    );
  const results: BulkAssignResult[] = [];
  // One after the other: each locks its task for a moment only.
  for (const { id, expectedOwnerId } of tasks) {
    try {
      await StaffTasksService.assign(
        id,
        { ownerId: input.ownerId, reason, expectedOwnerId },
        actor
      );
      results.push({
        id,
        result: expectedOwnerId === input.ownerId ? 'unchanged' : 'assigned',
      });
    } catch (error) {
      if (!(error instanceof StaffTaskError))
        logger.error('Staff task not assigned', {
          taskId: id,
          ...toErrorMeta(error),
        });
      results.push({
        id,
        result: 'refused',
        ...(error instanceof StaffTaskError
          ? { error: error.message, code: error.code }
          : { error: 'Could not be saved. Please try again.', code: 'failed' }),
      });
    }
  }
  const count = (r: BulkAssignResult['result']) =>
    results.filter((x) => x.result === r).length;
  return { results, assigned: count('assigned'), refused: count('refused') };
}
