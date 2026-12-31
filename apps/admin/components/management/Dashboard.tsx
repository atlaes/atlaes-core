'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  MANAGEMENT_KEY,
  getManagementSection,
  type Metric,
  type Scope,
  type Section,
  type SectionData,
} from '@/lib/management-api';
import {
  SERVICE_LABELS,
  blocksAt,
  bucketLabel,
  dashboardHref,
  eurText,
  metricLabel,
  monthLabel,
  monthOptions,
  observedText,
  parseScope,
  recordsHref,
  shareText,
  thisMonth,
  type BlockPlace,
} from '@/lib/management-rules';
import { NO_TEST_ACCOUNTS } from '@/lib/management-figures-rules';
import { homeHref } from '@/lib/staff-home-rules';
import { LawFirmMonitorCard } from '@/components/home/LawFirmMonitorCard';
import { ErrorText, Field, Spinner, inputClass } from '@/components/ui';
import { MANAGEMENT_BLOCKS } from './registry';

/**
 * The figures of Home → Management (handover v1.2 ch. 12). Service and
 * month are in the address; every figure opens the cases it counts.
 */
export function ManagementDashboard() {
  const router = useRouter();
  const scope = parseScope(useSearchParams());
  const can = useCan();
  const figures = can('finance.view');
  const choose = (next: Partial<Scope>) =>
    router.replace(dashboardHref({ ...scope, ...next }), { scroll: false });
  return (
    <>
      <div className="flex flex-wrap items-end gap-3 border-t border-gray-200 pt-6">
        <Field label="Service">
          <select
            className={inputClass}
            value={scope.service}
            onChange={(e) =>
              choose({ service: e.target.value as Scope['service'] })
            }
          >
            {Object.entries(SERVICE_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Reporting month">
          <select
            className={inputClass}
            value={scope.month}
            onChange={(e) => choose({ month: e.target.value })}
          >
            {monthOptions().map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </Field>
        <Link
          href={homeHref({ tab: 'team' })}
          className="ml-auto pb-2 text-sm text-brand-dark hover:underline"
        >
          Team Overview
        </Link>
      </div>
      <p className="text-xs text-gray-500">{NO_TEST_ACCOUNTS}</p>
      {figures && <MonthSection scope={scope} />}
      <Blocks place="leads" scope={scope} />
      {figures && <OpenSection scope={scope} />}
      <LawFirmMonitorCard
        month={scope.month === thisMonth() ? undefined : scope.month}
      />
      {figures && (
        <>
          <PaymentsSection scope={scope} />
          <DrvSection scope={scope} />
        </>
      )}
      <Blocks place="drv" scope={scope} />
      <Blocks place="revenue" scope={scope} />
    </>
  );
}

function Blocks({ place, scope }: { place: BlockPlace; scope: Scope }) {
  const can = useCan();
  return (
    <>
      {blocksAt(MANAGEMENT_BLOCKS, place, scope.service, can).map(
        ({ key, component: Block, props }) =>
          Block && <Block key={key} {...props(scope)} />
      )}
    </>
  );
}

// ------------------------------------------------------------------ helpers

/** One section: read on its own, so that one failure leaves the others. */
function Figures({
  section,
  scope,
  title,
  note,
  children,
}: {
  section: Section;
  scope: Scope;
  title: string;
  note: string;
  children: (d: SectionData) => ReactNode;
}) {
  const q = useQuery({
    queryKey: [...MANAGEMENT_KEY, section, scope.service, scope.month],
    queryFn: () => getManagementSection(section, scope),
    refetchInterval: 5 * 60_000,
  });
  return (
    <section>
      <h2 className="text-base font-semibold text-gray-900">{title}</h2>
      <p className="mb-3 text-sm text-gray-500">
        {note}
        {q.data?.available && ` As of ${observedText(q.data.observedAt)}.`}
      </p>
      {q.isLoading ? (
        <Spinner />
      ) : !q.data ? (
        <ErrorText error={q.error} fallback="Could not load the figures" />
      ) : !q.data.available ? (
        <p className="text-sm text-gray-400">
          Only German pension refunds have these figures.
        </p>
      ) : (
        children(q.data)
      )}
    </section>
  );
}

function Tile({
  href,
  value,
  label,
  note,
}: {
  href: string;
  value: string | number;
  label: string;
  note?: string;
}) {
  return (
    <Link
      href={href}
      className="block rounded-lg border border-gray-200 bg-white p-4 hover:border-gray-400"
    >
      <span className="block text-2xl font-semibold tabular-nums text-gray-900">
        {value}
      </span>
      <span className="block text-sm text-gray-600">{label}</span>
      {note && <span className="block text-xs text-gray-500">{note}</span>}
    </Link>
  );
}

const Grid = ({ children }: { children: ReactNode }) => (
  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
);

function MetricTile({
  metric,
  data,
  note,
}: {
  metric: Metric;
  data: SectionData;
  note?: string;
}) {
  return (
    <Tile
      href={recordsHref(metric, data)}
      value={data.counts?.[metric] ?? 0}
      label={metricLabel(metric, data.service)}
      note={note}
    />
  );
}

// ----------------------------------------------------------------- sections

function MonthSection({ scope }: { scope: Scope }) {
  return (
    <Figures
      section="month"
      scope={scope}
      title={monthLabel(scope.month)}
      note="Each event on its own date. The figures can concern different people, so they give no rate. A release that was taken back is left out; a new one counts in its own month."
    >
      {(d) => (
        <>
          <Grid>
            <MetricTile metric="orders" data={d} />
            <MetricTile metric="releases" data={d} />
            <MetricTile metric="completed" data={d} />
          </Grid>
          {!!d.counts?.completed_undated && (
            <p className="mt-2 text-xs text-gray-500">
              <Link
                href={recordsHref('completed_undated', d)}
                className="hover:underline"
              >
                Completed at an unknown time and in no month:{' '}
                {d.counts.completed_undated}
              </Link>
            </p>
          )}
        </>
      )}
    </Figures>
  );
}

function OpenSection({ scope }: { scope: Scope }) {
  return (
    <Figures
      section="open"
      scope={scope}
      title="Open cases now"
      note="Where every open case is at this moment, whatever the reporting month."
    >
      {(d) => (
        <>
          <Grid>
            <MetricTile metric="open_intake" data={d} note="Before the order" />
            <MetricTile metric="open_eligibility" data={d} />
            <MetricTile metric="open_client" data={d} />
            <MetricTile metric="open_atlaes" data={d} />
            <MetricTile metric="open_firm" data={d} />
            <MetricTile metric="open_office" data={d} />
            <MetricTile
              metric="open_office_6m"
              data={d}
              note="Part of the figure before it, without a decision"
            />
            <MetricTile metric="open_payout" data={d} />
          </Grid>
          {!!d.counts?.open_eligibility && (
            <div className="mt-3 rounded-lg border border-gray-200 bg-white p-4">
              <h3 className="text-sm font-medium text-gray-900">
                Future eligibility by earliest filing month
              </h3>
              <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                {d.buckets?.map((b) => (
                  <li key={b.key}>
                    <Link
                      href={recordsHref('open_eligibility', d, {
                        bucket: b.key,
                      })}
                      className="text-brand-dark hover:underline"
                    >
                      {bucketLabel(b)}: {b.count}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-gray-500">
                The date a case can first be filed is no promise of submission
                or payment.
              </p>
            </div>
          )}
        </>
      )}
    </Figures>
  );
}

const PAYMENT_TILES: Metric[] = [
  'funds_only',
  'decision_only',
  'to_reconcile',
  'awaiting_ze',
  'awaiting_transfer',
  'outstanding',
  'payout_on_hold',
  'investigations',
  'matched_in_month',
];

function PaymentsSection({ scope }: { scope: Scope }) {
  return (
    <Figures
      section="payments"
      scope={scope}
      title="Decisions and payments"
      note={`Open now, except the matched incoming payments of ${monthLabel(scope.month)}. This is no account balance.`}
    >
      {(d) => (
        <Grid>
          {PAYMENT_TILES.map((m) => {
            const missing = d.withoutAmount?.[m];
            const amount = eurText(d.amounts?.[m] ?? 0);
            return (
              <MetricTile
                key={m}
                metric={m}
                data={d}
                note={
                  missing ? `${amount} · ${missing} without an amount` : amount
                }
              />
            );
          })}
          <Tile
            href="/payments?tab=statements"
            value={d.statementGaps ?? 0}
            label="Gaps between bank statements"
            note="Working days no statement covers"
          />
        </Grid>
      )}
    </Figures>
  );
}

function DrvSection({ scope }: { scope: Scope }) {
  return (
    <Figures
      section="drv"
      scope={scope}
      title="DRV performance"
      note="From the first submission to the date on the Bescheid, all pension offices together."
    >
      {(d) => (
        <>
          <p className="mb-3 text-sm text-gray-700">
            Submitted from {monthLabel(d.from!)} to {monthLabel(d.to!)}
          </p>
          <Grid>
            <MetricTile metric="drv_posted" data={d} />
            <Tile
              href={recordsHref('drv_decided', d)}
              value={d.medianDays == null ? '—' : `${d.medianDays} days`}
              label="Median time to the Bescheid"
              note={`${d.counts?.drv_decided ?? 0} decided cases`}
            />
            {d.windows?.map((w) => {
              const metric = `drv_${w.days}` as Metric;
              return (
                <div
                  key={w.days}
                  className="rounded-lg border border-gray-200 bg-white p-4"
                >
                  <Link
                    href={recordsHref(metric, d)}
                    className="block text-lg font-semibold text-gray-900 hover:underline"
                  >
                    {shareText(w.within, w.of)}
                  </Link>
                  <span className="block text-sm text-gray-600">
                    {metricLabel(metric, d.service)}
                  </span>
                  <Link
                    href={recordsHref(`${metric}_base` as Metric, d)}
                    className="block text-xs text-gray-500 hover:underline"
                  >
                    Of {w.of} submitted at least {w.days} days ago. {w.pending}{' '}
                    more are too recent.
                  </Link>
                </div>
              );
            })}
            <MetricTile metric="drv_open" data={d} />
            <MetricTile
              metric="drv_undated"
              data={d}
              note="In no time or percentage"
            />
            <MetricTile
              metric="drv_withdrawn"
              data={d}
              note="In no time or percentage"
            />
            <MetricTile
              metric="drv_closed"
              data={d}
              note="In no time or percentage"
            />
          </Grid>
        </>
      )}
    </Figures>
  );
}
