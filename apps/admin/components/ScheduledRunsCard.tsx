'use client';

import { useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { getScheduledJobs, type ScheduledJob } from '@/lib/scheduled-runs-api';
import {
  ErrorText,
  Spinner,
  StatusDot,
  formatDate,
  type Tone,
} from '@/components/ui';

const STATE: Record<ScheduledJob['state'], [Tone, string]> = {
  ok: ['good', 'OK'],
  problems: ['wait', 'Finished with problems'],
  running: ['info', 'Running'],
  waiting: ['neutral', 'No run yet'],
  off: ['neutral', 'Switched off'],
  failed: ['bad', 'Failed'],
  unfinished: ['bad', 'Did not finish'],
  missing: ['bad', 'Did not run'],
};

/** "06:30" UTC in the reader's own time. */
function localTime(utc: string): string {
  const d = new Date();
  const [h, m] = utc.split(':').map(Number);
  d.setUTCHours(h, m, 0, 0);
  return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

/**
 * The daily jobs of the platform with their last run, and a warning when
 * one failed or did not run. Loads its own data and shows nothing to
 * anyone but managers, so it can be put on any page.
 */
export function ScheduledRunsCard() {
  const manager = useCan()('settings.edit');
  const jobs = useQuery({
    queryKey: ['scheduled-runs'],
    queryFn: getScheduledJobs,
    enabled: manager,
  });
  if (!manager) return null;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Scheduled runs</h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        Work the platform does by itself every day or hour, for all services.
        Tell the developers when one failed, had problems or did not run.
      </p>
      {jobs.isLoading ? (
        <Spinner />
      ) : !jobs.data ? (
        <div className="mt-3">
          <ErrorText
            error={jobs.error}
            fallback="Could not load the scheduled runs"
          />
        </div>
      ) : (
        <ul className="mt-3 divide-y divide-gray-100">
          {jobs.data.map((j) => {
            const [tone, label] = STATE[j.state];
            return (
              <li key={j.job} className="py-2">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                  <p className="text-sm text-gray-900">{j.label}</p>
                  <StatusDot tone={tone}>{label}</StatusDot>
                </div>
                <p className="text-xs text-gray-500">
                  {j.dailyAtUtc
                    ? `Daily at ${localTime(j.dailyAtUtc)}`
                    : `Every hour at minute ${j.hourlyAtMinute}`}{' '}
                  · Last run{' '}
                  {j.lastRun ? formatDate(j.lastRun.startedAt, true) : 'none'} ·
                  Last success{' '}
                  {j.lastSuccessAt ? formatDate(j.lastSuccessAt, true) : 'none'}
                </p>
                {j.warning && (
                  <p role="alert" className="mt-1 text-sm text-red-700">
                    {j.warning}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
