import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import {
  SCHEDULED_JOBS,
  itemProblems,
  jobState,
  lastPlannedRun,
} from './scheduled-jobs';

const at = (iso: string) => new Date(`${iso}:00Z`);
const run = (
  startedAt: string,
  status = 'ok',
  error: string | null = null
) => ({
  startedAt: at(startedAt),
  finishedAt: status === 'running' ? null : at(startedAt),
  status,
  error,
});
const since = at('2027-01-01T00:00');
const state = (
  last: ReturnType<typeof run> | null,
  now: string,
  from: Date | null = since
) => jobState('client_updates', last, from, at(now)).state;

describe('scheduled jobs', () => {
  it('repeat the times in resources/services/index.ts', () => {
    const infra = readFileSync(
      fileURLToPath(
        new URL('../../../../resources/services/index.ts', import.meta.url)
      ),
      'utf8'
    );
    const planned = [...infra.matchAll(/cron\((\d+) (\d+) \* \* \? \*\)/g)].map(
      ([, m, h]) => `${h.padStart(2, '0')}:${m.padStart(2, '0')}`
    );
    const hourly = [...infra.matchAll(/cron\((\d+) \* \* \* \? \*\)/g)].map(
      ([, m]) => Number(m)
    );
    const jobs = Object.values(SCHEDULED_JOBS);
    expect(planned.sort()).toEqual(
      jobs.flatMap((j) => ('dailyAtUtc' in j ? [j.dailyAtUtc] : [])).sort()
    );
    expect(hourly).toEqual(
      jobs.flatMap((j) => ('hourlyAtMinute' in j ? [j.hourlyAtMinute] : []))
    );
    expect(infra.match(/new sst\.aws\.Cron/g)).toHaveLength(jobs.length);
  });

  it('expects the run of today half an hour after its time', () => {
    const planned = (now: string) =>
      lastPlannedRun('client_updates', at(now)).toISOString().slice(0, 16);
    expect(planned('2027-01-12T06:59')).toBe('2027-01-11T06:30');
    expect(planned('2027-01-12T07:00')).toBe('2027-01-12T06:30');
  });

  it('an hourly job: every hour, half an hour after its minute', () => {
    const planned = (now: string) =>
      lastPlannedRun('application_reminders', at(now))
        .toISOString()
        .slice(0, 16);
    expect(planned('2027-01-12T07:44')).toBe('2027-01-12T06:15');
    expect(planned('2027-01-12T07:45')).toBe('2027-01-12T07:15');
    expect(planned('2027-01-12T00:10')).toBe('2027-01-11T23:15');
    const last = run('2027-01-12T05:15');
    expect(
      jobState('application_reminders', last, since, at('2027-01-12T07:00'))
        .state
    ).toBe('missing');
  });

  it('ok, failed, running, crashed', () => {
    const now = '2027-01-12T07:05';
    expect(state(run('2027-01-12T06:30'), now)).toBe('ok');
    const failed = run('2027-01-12T06:30', 'failed', 'Staff task check: down');
    expect(jobState('client_updates', failed, since, at(now))).toEqual({
      state: 'failed',
      warning: 'The last run failed: Staff task check: down',
    });
    const started = run('2027-01-12T06:30', 'running');
    expect(state(started, '2027-01-12T06:33')).toBe('running');
    expect(state(started, now)).toBe('unfinished');
  });

  it('finished, but not everything worked', () => {
    expect(itemProblems('leads_reminders', { sent: 0, failed: 12 })).toBe(
      '12 of 12 due reminders were not sent'
    );
    expect(
      itemProblems('leads_reminders', { due: 5, sent: 5, failed: 0 })
    ).toBeNull();
    expect(
      itemProblems('payout_emails', { invoices: { found: 3, missing: 1 } })
    ).toBe('1 of 3 missing invoices still missing');
    expect(itemProblems('payout_emails', { invoices: null })).toBeNull();
    expect(itemProblems('client_updates', null)).toBeNull();
    const last = run('2027-01-12T06:30', 'ok', '2 of 3 due');
    expect(
      jobState('client_updates', last, since, at('2027-01-12T07:05'))
    ).toEqual({
      state: 'problems',
      warning: 'The last run finished with problems: 2 of 3 due.',
    });
  });

  it('missing: no run at the last planned time, whatever came before', () => {
    const now = '2027-01-12T07:05';
    expect(state(run('2027-01-11T06:30'), now)).toBe('missing');
    expect(state(run('2027-01-11T06:30', 'failed'), now)).toBe('missing');
    expect(state(null, now)).toBe('missing');
    // Not yet: the run of today may still come.
    expect(state(run('2027-01-11T06:30'), '2027-01-12T06:45')).toBe('ok');
  });

  it('no alarm before the first planned time after the deploy', () => {
    const deployed = at('2027-01-12T10:00');
    expect(state(null, '2027-01-12T12:00', deployed)).toBe('waiting');
    expect(state(null, '2027-01-13T07:05', deployed)).toBe('missing');
  });
});
