/**
 * Words of the law firm figures, the same on the card and on the lists.
 * Tested in packages/functions/src/utils/law-firm-monitor-rules.test.ts.
 */
import type {
  MonitorCase,
  MonitorList,
  MonitorThresholds,
  UploadAge,
} from './law-firm-monitor-api';

export const MONITOR_LISTS: MonitorList[] = [
  'released',
  'submitted',
  'awaiting',
  'overdue',
  'letters',
  'statements',
];

export const monitorHref = (list: MonitorList) =>
  `/law-firm-monitor?list=${list}`;

/** `firm`: its short name, "Vividius". */
export function monitorLabel(
  list: MonitorList,
  firm: string,
  t: MonitorThresholds
): string {
  switch (list) {
    case 'released':
      return `Released to ${firm} this month`;
    case 'submitted':
      return 'Of those, submitted to DRV';
    case 'awaiting':
      return 'Awaiting submission (all months)';
    case 'overdue':
      return `Awaiting submission for ${t.postingDays}+ days`;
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

/** Where an application of the lists stands. */
export function monitorState(
  c: Pick<MonitorCase, 'postedOn' | 'ended' | 'onHold' | 'downloadedOn'>
): string {
  if (c.postedOn) return 'Submitted to DRV';
  if (c.ended) return `Ended (${c.ended})`;
  if (c.onHold) return 'On hold';
  return c.downloadedOn ? 'Downloaded, not posted' : 'Not downloaded yet';
}
