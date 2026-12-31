import { expect, it } from 'vitest';
import {
  firmExceptionText,
  monitorLabel,
  monitorState,
  shortFirmName,
  uploadAgeText,
} from '../../../../apps/admin/lib/law-firm-monitor-rules';

const t = { postingDays: 7, lettersDays: 7, statementsDays: 7 };

it('uses the words of the handover, with the threshold that is set', () => {
  const labels = (
    ['released', 'submitted', 'awaiting', 'overdue'] as const
  ).map((l) => monitorLabel(l, 'Vividius', t));
  expect(labels).toEqual([
    'Released to Vividius this month',
    'Of those, submitted to DRV',
    'Awaiting submission (all months)',
    'Awaiting submission for 7+ days',
  ]);
  expect(monitorLabel('overdue', 'x', { ...t, postingDays: 10 })).toContain(
    '10+ days'
  );
  expect(shortFirmName('Vividius Rechtsanwälte')).toBe('Vividius');
  expect(shortFirmName(null)).toBe('the law firm');
});

it('says how long ago an upload was', () => {
  const age = (days: number | null) =>
    uploadAgeText({ lastOn: null, days, late: false });
  expect([null, 0, 1, 9].map(age)).toEqual([
    'No upload yet',
    'Today',
    '1 day ago',
    '9 days ago',
  ]);
});

it('says why an application is not posted', () => {
  const c = { postedOn: null, ended: null, onHold: false, downloadedOn: null };
  expect(monitorState(c)).toBe('Not downloaded yet');
  expect(monitorState({ ...c, downloadedOn: '2026-12-01' })).toBe(
    'Downloaded, not posted'
  );
  expect(monitorState({ ...c, onHold: true })).toBe('On hold');
  expect(monitorState({ ...c, waitsForOriginals: true })).toBe(
    'Waiting for paper originals'
  );
  expect(monitorState({ ...c, postedOn: '2026-12-01', onHold: true })).toBe(
    'Submitted to DRV'
  );
});

it('says what is late at the firm on the list of the managers', () => {
  const say = (e: Parameters<typeof firmExceptionText>[0]) =>
    firmExceptionText(e, 'Vividius', 7);
  expect(say({ reason: 'firm_posting', count: 1, days: null })).toBe(
    'Vividius: 1 application awaiting submission for 7+ days'
  );
  expect(say({ reason: 'firm_letters', count: null, days: 9 })).toBe(
    'Vividius: no DRV correspondence uploaded for 9 days'
  );
  expect(say({ reason: 'firm_statements', count: null, days: 1 })).toBe(
    'Vividius: no account statement uploaded for 1 day'
  );
});
