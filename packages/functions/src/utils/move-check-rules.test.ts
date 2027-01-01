import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MOVE_LINES,
  byKind,
  canOpenTasks,
  confirmMails,
  confirmTasks,
  lineText,
  mailsState,
  momentMissing,
  moveSummary,
  needsPerson,
  tasksResult,
} from '../../../../apps/admin/lib/move-check-rules';

const line = (key: string, count: number, action = true) => ({
  key,
  kind: 'payouts' as const,
  action,
  count,
  items: [],
});

describe('After the update', () => {
  it('has a text for every line of the service, and no other', () => {
    const source = readFileSync(
      join(__dirname, '../services/move-check/index.ts'),
      'utf8'
    );
    const keys = [
      ...source.matchAll(/(?:^ {4}'|add\(\s*')([a-z0-9_]+)',\s*'/gm),
    ].map((m) => m[1]);
    expect(keys.sort()).toEqual(Object.keys(MOVE_LINES).sort());
  });

  it('a count needs a person only where one has to act', () => {
    expect(needsPerson(line('payouts_held', 2))).toBe(true);
    expect(needsPerson(line('payouts_held', 0))).toBe(false);
    expect(needsPerson(line('payouts_invited', 2, false))).toBe(false);
    expect(moveSummary([line('payouts_invited', 2, false)])).toBe(
      'Nothing needs a person.'
    );
    expect(moveSummary([line('a', 1), line('b', 3)])).toBe(
      '2 lines below need a person.'
    );
    expect(lineText(line('new_line', 1)).label).toBe('new_line');
  });

  it('groups by kind in the order of the page', () => {
    const groups = byKind([
      line('payouts_held', 1),
      { ...line('update_drafts', 1), kind: 'updates' },
    ]);
    expect(groups.map((g) => g.label)).toEqual(['Client updates', 'Payouts']);
  });

  it('offers the tasks only while some are missing', () => {
    expect(canOpenTasks([line('payouts_held', 3)])).toBe(false);
    expect(canOpenTasks([line('tasks_missing', 0)])).toBe(false);
    expect(canOpenTasks([line('a1002_date_missing', 1)])).toBe(true);
    expect(tasksResult({ opened: 0, stillMissing: 0 })).toBe(
      'No new tasks: all of them are open already.'
    );
    expect(tasksResult({ opened: 4, stillMissing: 1 })).toBe(
      '4 tasks were opened. 1 could not be opened. Tell the developers.'
    );
  });

  it('says before the confirmation how much will happen', () => {
    expect(
      confirmTasks([
        line('tasks_missing', 4),
        line('a1002_date_missing', 3),
        line('payouts_held', 9),
      ])
    ).toContain('Up to 7 new tasks.');
    const check = {
      lines: [line('payout_mails_held', 1), line('payout_mails_waiting', 2)],
      updatedAt: '2027-01-05T09:00:00Z',
      mails: { sending: false, nextRun: '', seen: 'x' },
    };
    expect(confirmMails(check, '2 Jan 2027, 08:00')).toContain(
      '1 e-mail at the next daily run (2 Jan 2027, 08:00), 2 e-mails as soon as'
    );
    expect(mailsState(check)).toContain('are on hold');
    expect(
      mailsState({ ...check, mails: { ...check.mails, sending: true } })
    ).not.toContain('on hold');
    expect(momentMissing(check)).toBeNull();
    const unknown = { ...check, updatedAt: null };
    expect(mailsState(unknown)).toContain('no payout e-mails to clients');
    expect(momentMissing(unknown)).toContain('not recorded');
  });
});
