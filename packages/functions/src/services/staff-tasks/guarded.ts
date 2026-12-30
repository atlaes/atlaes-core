import { logger, toErrorMeta } from '../../utils/logger';
import type { Executor } from './store';

/**
 * Runs a task hook in the event's transaction, in a savepoint: a problem
 * with the task is logged and never stops the event.
 */
export async function guarded(
  exec: Executor,
  what: string,
  meta: Record<string, unknown>,
  fn: (tx: Executor) => Promise<void>
): Promise<void> {
  try {
    await exec.transaction((tx: any) => fn(tx));
  } catch (error) {
    logger.error(`Staff task not updated: ${what}`, {
      ...meta,
      ...toErrorMeta(error),
    });
  }
}
