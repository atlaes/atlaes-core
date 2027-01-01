/**
 * Words of the law firm figures, the same on the card and on the lists.
 * Tested in packages/functions/src/utils/law-firm-monitor-rules.test.ts.
 */
import type {
  FirmException,
  MonitorCase,
  MonitorChoice,
  MonitorList,
  MonitorThresholds,
  UploadAge,
} from './law-firm-monitor-api';

export const MONITOR_LISTS: MonitorList[] = [
  'released',
  'submitted',
  'awaiting',
  'overdue',
  'originals',
  'letters',
  'statements',
];

export const monitorHref = (list: MonitorList, choice: MonitorChoice = {}) =>
  `/law-firm-monitor?list=${list}${
    choice.month ? `&month=${choice.month}` : ''
  }${choice.posted ? `&posted=${choice.posted}` : ''}`;

/** `firm`: its short name, "Vividius". */
export function monitorLabel(
  list: MonitorList,
  firm: string,
  t: MonitorThresholds,
  /** Another reporting month, "November 2026". */
  month?: string
): string {
  switch (list) {
    case 'released':
      return `Released to ${firm} ${month ? `in ${month}` : 'this month'}`;
    case 'submitted':
      return 'Of those, submitted to DRV';
    case 'awaiting':
      return 'Awaiting submission (all months)';
    case 'overdue':
      return `Awaiting submission for ${t.postingDays}+ days`;
    case 'originals':
      return 'Waiting for paper originals';
    case 'letters':
      return 'Last DRV correspondence uploaded';
    case 'statements':
      return 'Last account statement uploaded';
  }
}

/** The name staff use: the firm without its legal form. */
export const shortFirmName = (name: string | null): string =>
  name?.trim().split(/\s+/)[0] || 'the law firm';

export function uploadAgeText(age: UploadAge): string {
  if (age.days === null) return 'No upload yet';
  if (age.days <= 0) return 'Today';
  return `${age.days} ${age.days === 1 ? 'day' : 'days'} ago`;
}

/** What a line of the intervention list says. */
export function firmExceptionText(
  e: Pick<FirmException, 'reason' | 'count' | 'days'>,
  firm: string,
  postingDays: number | null
): string {
  const ago = `${e.days} ${e.days === 1 ? 'day' : 'days'}`;
  switch (e.reason) {
    case 'firm_posting':
      return `${firm}: ${e.count} ${e.count === 1 ? 'application' : 'applications'} awaiting submission for ${postingDays}+ days`;
    case 'firm_letters':
      return `${firm}: no DRV correspondence uploaded for ${ago}`;
    case 'firm_statements':
      return `${firm}: no account statement uploaded for ${ago}`;
  }
}

/** Where an application of the lists stands. */
export function monitorState(
  c: Pick<MonitorCase, 'postedOn' | 'ended' | 'onHold' | 'downloadedOn'> &
    Partial<Pick<MonitorCase, 'waitsForOriginals' | 'posted'>>
): string {
  if (c.postedOn || c.posted) return 'Submitted to DRV';
  if (c.ended) return `Ended (${c.ended})`;
  if (c.onHold) return 'On hold';
  if (c.waitsForOriginals) return 'Waiting for paper originals';
  return c.downloadedOn ? 'Downloaded, not posted' : 'Not downloaded yet';
}
