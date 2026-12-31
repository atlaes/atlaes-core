import {
  emptyPromise,
  promiseView,
} from '../../../../apps/admin/lib/promise-rules';
import { ClientUpdatesService } from '../services/client-updates';
import { todayIso } from '../services/client-updates/schedule';

/**
 * What the admin sends with this text: the date the field is filled in with,
 * and a tick for every other date.
 */
export function asShown(body: string | null, ended = false) {
  const view = promiseView(
    emptyPromise,
    { subject: '', body: body ?? '' },
    { current: null, ended },
    todayIso()
  );
  return {
    ...view.answer,
    otherDates: view.others.map((o) => o.iso),
  };
}

/** Send an open draft as the admin does. */
export async function sendDraft(
  taskId: string,
  actor: { id: string; email: string },
  options: Parameters<typeof ClientUpdatesService.sendTask>[2] = {}
) {
  const task = await ClientUpdatesService.getTask(taskId);
  return ClientUpdatesService.sendTask(taskId, actor, {
    ...asShown(task?.draftBody ?? ''),
    ...options,
  });
}
