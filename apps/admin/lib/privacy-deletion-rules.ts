/**
 * Texts and rules for the deletion of approved items. Pure; tested in
 * packages/functions/src/utils/retention-delete-rules.test.ts.
 */
import type { DeletionNotice, DeletionView } from './privacy-deletion-api';
import { REASONS, labelOf } from './privacy-rules';

export const DELETE_PHRASE = 'DELETE';
export const TURN_ON_PHRASE = 'TURN ON DELETION';

/** Why an approved item was not deleted (utils/retention-delete-rules.ts). */
export const DELETION_REASONS: Record<string, string> = {
  ...REASONS,
  period_changed: 'The period changed since the approval',
  records_kept: 'Records that are still kept would go with it',
  reference_kept: 'Another record that is kept still refers to it',
  notice_missing: 'The client was not told about the deletion yet',
  notice_waiting: 'The date named to the client is not reached yet',
  notice_failed: 'The notice to the client did not arrive: a person decides',
  notice_kept: 'A person decided to keep the account',
  signed_in: 'The client signed in after the notice',
  error: 'Technical error, nothing was deleted; it can be tried again',
};

/** Why nothing can be deleted now; null: a manager can start. */
export function deletionBlock(
  live: boolean,
  d: Pick<DeletionView, 'approved' | 'deleted'>
): string | null {
  if (!live)
    return 'Live deletion is turned off. Nothing is deleted, also not after an approval.';
  if (d.deleted >= d.approved)
    return 'Every approved item of this run is deleted.';
  return null;
}

export function deletionSummary(d: DeletionView): string {
  const parts = [
    `${d.deleted} of ${d.approved} approved items deleted`,
    ...(d.skipped ? [`${d.skipped} skipped`] : []),
    ...(d.failed ? [`${d.failed} failed`] : []),
    ...(d.filesWaiting ? [`${d.filesWaiting} files still to be deleted`] : []),
  ];
  return parts.join(', ');
}

export function logText(l: DeletionView['log'][number]): string {
  if (l.result !== 'deleted')
    return l.reasons.map((r) => labelOf(DELETION_REASONS, r)).join('; ');
  const rows = Object.values(l.counts).reduce((a, b) => a + b, 0);
  return `${rows} ${rows === 1 ? 'record' : 'records'}, ${l.files} ${l.files === 1 ? 'file' : 'files'}`;
}

const NOTICE_PROBLEMS: Record<
  NonNullable<DeletionNotice['problem']>,
  string
> = {
  not_sent: 'The e-mail could not be sent',
  returned: 'The e-mail came back',
  no_mail: 'No automatic e-mail because of a privacy request',
  unknown: 'Not known whether the e-mail was sent',
};

export function noticeText(
  n: Pick<DeletionNotice, 'state' | 'problem' | 'deleteOn'>,
  date: (d: string | null) => string
): { tone: 'good' | 'bad' | 'wait' | 'neutral'; text: string } {
  switch (n.state) {
    case 'sending':
      return { tone: 'wait', text: 'Being sent' };
    case 'sent':
      return {
        tone: 'good',
        text: `Sent, deletion from ${date(n.deleteOn)}`,
      };
    case 'informed':
      return {
        tone: 'good',
        text: `Told another way, deletion from ${date(n.deleteOn)}`,
      };
    case 'kept':
      return { tone: 'neutral', text: 'Account is kept' };
    case 'problem':
      return {
        tone: 'bad',
        text: n.problem ? NOTICE_PROBLEMS[n.problem] : 'Problem',
      };
  }
}
