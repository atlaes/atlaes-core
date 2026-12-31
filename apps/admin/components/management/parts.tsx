'use client';

import { useState, type ReactNode } from 'react';
import { PERIOD_LABELS, type PeriodKind } from '@/lib/management-figures-rules';
import { ErrorText, Spinner } from '@/components/ui';

/** Shared by the figures blocks of this folder. */

export interface PeriodProps {
  /** Set by the page around the block; without it the block has a switch. */
  period?: PeriodKind;
  /** Any day of the reporting period; today without it. */
  day?: string;
}

export function usePeriod(props: PeriodProps) {
  const [own, setOwn] = useState<PeriodKind>('month');
  const period = props.period ?? own;
  return {
    query: { period, ...(props.day ? { day: props.day } : {}) },
    control: props.period ? null : (
      <Choice
        label="Period"
        options={Object.entries(PERIOD_LABELS) as [PeriodKind, string][]}
        value={period}
        onChange={setOwn}
      />
    ),
  };
}

export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: [T, string][];
  value: T | null;
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === value}
          onClick={() => onChange(key)}
          className={`rounded-md px-3 py-1.5 text-sm ${
            key === value
              ? 'bg-gray-900 text-white'
              : 'bg-gray-100 text-gray-700'
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** Heading, observation time, and one place for loading and failing. */
export function FiguresBlock({
  title,
  intro,
  observedAt,
  control,
  query,
  children,
}: {
  title: string;
  intro: string;
  observedAt?: string;
  control?: ReactNode;
  query: { isLoading: boolean; error: unknown };
  children: ReactNode;
}) {
  return (
    <section>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-base font-semibold text-gray-900">{title}</h2>
        {control}
      </div>
      <p className="mb-3 text-sm text-gray-500">
        German pension refund. {intro}
        {observedAt && ` As of ${berlin(observedAt)} (Berlin).`}
      </p>
      {query.isLoading ? (
        <Spinner />
      ) : query.error ? (
        <ErrorText error={query.error} fallback="Could not load the figures" />
      ) : (
        children
      )}
    </section>
  );
}

const berlin = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Europe/Berlin',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

/** What the figures above do not cover. */
export function Limits({ lines }: { lines: readonly string[] }) {
  return (
    <ul className="mt-2 text-xs text-gray-500">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** The records behind a figure, under it. */
export function Records({
  title,
  query,
  total,
  onClose,
  children,
}: {
  title: string;
  query: { isLoading: boolean; error: unknown };
  total?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="mt-3 rounded-lg border border-gray-200 bg-white">
      <div className="flex items-center justify-between px-3 py-2">
        <h3 className="text-sm font-medium text-gray-900">
          {title}
          {total !== undefined && ` (${total})`}
        </h3>
        <button
          type="button"
          onClick={onClose}
          className="text-sm text-gray-500 hover:underline"
        >
          Close
        </button>
      </div>
      {query.isLoading ? (
        <Spinner />
      ) : query.error ? (
        <div className="p-3">
          <ErrorText error={query.error} fallback="Could not load the list" />
        </div>
      ) : total === 0 ? (
        <p className="border-t border-gray-200 p-3 text-sm text-gray-500">
          Nothing here.
        </p>
      ) : (
        children
      )}
    </div>
  );
}
