/**
 * Texts and rules for the deletion of approved items. Pure; tested in
 * packages/functions/src/utils/retention-delete-rules.test.ts.
 */
import type {
  DeletionKind,
  DeletionNotice,
  DeletionView,
} from './privacy-deletion-api';
import { REASONS, labelOf } from './privacy-rules';

export const DELETE_PHRASE = 'DELETE';
export const TURN_ON_PHRASES = {
  retention: 'TURN ON DELETION',
  test_data: 'TURN ON TEST DATA DELETION',
} as const;

/** The words of the two switches. */
export const SWITCHES: Record<
  DeletionKind,
  { title: string; on: string; off: string }
> = {
  retention: {
    title: 'Live deletion',
    on: 'On: a manager can delete approved items for good',
    off: 'Off: no approved item can be deleted',
  },
  test_data: {
    title: 'Deletion of test data',
    on: 'On: a manager can delete selected test claims and accounts for good',
    off: 'Off: no test data can be deleted',
  },
};

/** Files whose records are gone; null: none is left. */
export const filesWaitingText = (n: number): string | null =>
  n
    ? `${n} stored ${n === 1 ? 'file' : 'files'} of deleted records ${n === 1 ? 'is' : 'are'} still to be deleted`
    : null;

/** Why an approved item was not deleted, or what stayed (utils/retention-delete-rules.ts). */
export const DELETION_REASONS: Record<string, string> = {
  ...REASONS,
  period_changed: 'The period changed since the approval',
  records_kept: 'Records that are still kept would go with it',
  set_aside:
    'A manager set it aside in this run, in one that was open when this run was prepared, or later',
  set_aside_before:
    'A manager set it aside before this run, and it was not confirmed separately',
  reference_kept: 'Another record that is kept still refers to it',
  other_claim: 'A record of another claim would go with it',
  shared_kept: 'What another claim still uses was kept',
  shared_gone:
    'Something another claim still used was kept at first and is deleted since',
  unconfirmed_kept:
    'Kept: a record this claim shared was set aside and not confirmed then',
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
  d: Pick<DeletionView, 'approved' | 'deleted' | 'partly'>
): string | null {
  if (!live)
    return 'Live deletion is turned off. Nothing is deleted, also not after an approval.';
  if (d.deleted + d.partly >= d.approved)
    return d.partly
      ? 'Every approved item of this run is done. Something was kept, see the list.'
      : 'Every approved item of this run is deleted.';
  return null;
}

export function deletionSummary(d: DeletionView): string {
  const parts = [
    `${d.deleted} of ${d.approved} approved items deleted`,
    ...(d.partly ? [`${d.partly} partly deleted`] : []),
    ...(d.skipped ? [`${d.skipped} skipped`] : []),
    ...(d.failed ? [`${d.failed} failed`] : []),
    ...(d.filesWaiting ? [`${d.filesWaiting} files still to be deleted`] : []),
  ];
  return parts.join(', ');
}

/** What of an item is still there, and why. */
export function keptText(
  kept: DeletionView['log'][number]['kept']
): string | null {
  if (!kept) return null;
  const what = `${kept.records} ${kept.records === 1 ? 'record' : 'records'}`;
  return kept.claims.length
    ? `Kept: ${what}, still used by claim ${kept.claims.map((id) => id.slice(0, 8)).join(', ')}`
    : `Kept: ${what}, not confirmed for deletion; no claim uses it any more`;
}

/** "Deleted" only when nothing of the item is left. */
export function resultText(
  l: Pick<DeletionView['log'][number], 'result' | 'counts'>
): string {
  if (l.result === 'deleted') return 'Deleted';
  if (l.result === 'failed') return 'Failed';
  if (l.result === 'skipped') return 'Skipped';
  return Object.values(l.counts).some((n) => n > 0) ? 'Partly deleted' : 'Kept';
}

export function logText(
  l: DeletionView['log'][number],
  date: (d: string | null) => string = (d) => d ?? ''
): string {
  const reasons = l.reasons.map((r) => labelOf(DELETION_REASONS, r));
  if (l.result === 'skipped' || l.result === 'failed')
    return reasons.join('; ');
  const kept = keptText(l.kept);
  const rows = Object.values(l.counts).reduce((a, b) => a + b, 0);
  return [
    ...(kept ? [kept] : []),
    ...(l.result === 'partly' && !rows
      ? []
      : [
          `${l.result === 'partly' ? 'Deleted: ' : ''}${rows} ${rows === 1 ? 'record' : 'records'}, ${l.files} ${l.files === 1 ? 'file' : 'files'}`,
        ]),
    ...reasons,
    ...(l.notice
      ? [
          `Client told on ${date(l.notice.toldOn)}${l.notice.how === 'informed' ? ' another way' : ''}, for ${date(l.notice.deleteOn)}`,
        ]
      : []),
  ].join('; ');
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
