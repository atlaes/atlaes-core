'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  OFFICE_TIMES_KEY,
  getOfficeClaims,
  getOfficeTimes,
  type OfficeFigures,
  type OfficePeriod,
  type OfficeRow,
  type OfficeSelection,
} from '@/lib/office-times-api';
import {
  GAP_LABEL,
  PERIOD_CHOICES,
  STATE_LABEL,
  berlinMonth,
  daysText,
  monthLabel,
  officeLabel,
  periodOf,
  sameSelection,
  selectionLabel,
  share,
  tooFew,
  windowNote,
  type PeriodChoice,
} from '@/lib/office-times-rules';
import {
  Button,
  ErrorText,
  Pagination,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

type Open = (selection: OfficeSelection, office: string) => void;

const berlinTime = (iso: string) =>
  new Date(iso).toLocaleString('de-DE', {
    timeZone: 'Europe/Berlin',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

/** A figure that opens its claims; plain text when there are none. */
function Figure({
  count,
  onClick,
  active,
  children,
}: {
  count: number;
  onClick: () => void;
  active: boolean;
  children: ReactNode;
}) {
  if (count === 0) return <span className="text-gray-400">{children}</span>;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`underline decoration-gray-300 underline-offset-2 hover:decoration-gray-700 ${
        active ? 'font-semibold text-brand-dark' : ''
      }`}
    >
      {children}
    </button>
  );
}

interface Line {
  id: string;
  label: string;
  note?: string;
  row: OfficeRow;
  period: OfficePeriod;
}

/** Handling times or complaints, one line per office or month. */
function FiguresTable({
  measure,
  first,
  lines,
  selected,
  onOpen,
}: {
  measure: 'handling' | 'complaints';
  first: string;
  lines: Line[];
  selected: OfficeSelection | null;
  onOpen: Open;
}) {
  const windows = lines[0]?.row[measure].windows ?? [];
  const complaints = measure === 'complaints';
  return (
    <Table minWidth={complaints ? 1160 : 1080}>
      <TableHead>
        <Th>{first}</Th>
        <Th align="right">
          {complaints ? 'Claims complained about' : 'Claims'}
        </Th>
        {complaints && <Th align="right">Complaints sent</Th>}
        {complaints && <Th align="right">More than one</Th>}
        <Th align="right">Decided</Th>
        <Th align="right">Median time</Th>
        {windows.map((w) => (
          <Th key={w.days} align="right">
            Within {w.days} days
          </Th>
        ))}
        <Th align="right">No decision yet</Th>
        <Th align="right">Transferred</Th>
        <Th align="right">Date missing / wrong</Th>
        <Th align="right">Ended</Th>
      </TableHead>
      <TableBody>
        {lines.map(({ id, label, note, row, period }) => {
          const f: OfficeFigures = row[measure];
          const figure = (list: string, count: number, text?: ReactNode) => {
            const selection = { measure, list, office: row.key, period };
            return (
              <Figure
                count={count}
                active={sameSelection(selected, selection)}
                onClick={() => onOpen(selection, officeLabel(row))}
              >
                {text ?? count}
              </Figure>
            );
          };
          return (
            <tr key={id} className={row.key === null ? 'font-medium' : ''}>
              <Td nowrap={false}>
                {label}
                {note && (
                  <span className="block text-xs font-normal text-gray-500">
                    {note}
                  </span>
                )}
              </Td>
              <Td align="right">
                {figure(
                  'all',
                  f.total,
                  complaints ? share(f.total, row.handling.total) : undefined
                )}
                {f.states.later > 0 && (
                  <span className="block text-xs font-normal text-gray-500">
                    {figure('later', f.states.later)} after the first decision
                  </span>
                )}
              </Td>
              {complaints && <Td align="right">{row.complaints.dispatches}</Td>}
              {complaints && (
                <Td align="right">{figure('repeat', row.complaints.repeat)}</Td>
              )}
              <Td align="right">{figure('decided', f.states.decided)}</Td>
              <Td align="right">{daysText(f.medianDays)}</Td>
              {f.windows.map((w) => (
                <Td key={w.days} align="right">
                  {figure(
                    // With none in time, the claims it was asked of.
                    w.within > 0 ? `within_${w.days}` : `mature_${w.days}`,
                    w.mature,
                    share(w.within, w.mature)
                  )}
                  {windowNote(w) && (
                    <span className="block text-xs font-normal text-gray-500">
                      {windowNote(w)}
                    </span>
                  )}
                </Td>
              ))}
              <Td align="right">{figure('open', f.states.open)}</Td>
              <Td align="right">{figure('moved', f.moved)}</Td>
              <Td align="right">
                {figure('missing_date', f.states.missing_date)}
                {' / '}
                {figure('inconsistent_date', f.states.inconsistent_date)}
              </Td>
              <Td align="right">{figure('ended', f.states.ended)}</Td>
            </tr>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** The claims behind the figure that was clicked. */
function ClaimList({
  selection,
  title,
  onClose,
}: {
  selection: OfficeSelection;
  title: string;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: [...OFFICE_TIMES_KEY, 'claims', selection, page],
    queryFn: () => getOfficeClaims(selection, page),
    placeholderData: keepPreviousData,
  });
  const complaints = selection.measure === 'complaints';
  return (
    <div className="rounded-lg border border-gray-300 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <h4 className="text-sm font-semibold text-gray-900">
          {title}
          {q.data && (
            <span className="ml-2 font-normal text-gray-500">
              {q.data.total}
            </span>
          )}
        </h4>
        <Button size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      {q.isLoading ? (
        <div className="p-3">
          <Spinner />
        </div>
      ) : q.isError ? (
        <div className="p-3">
          <ErrorText error={q.error} fallback="Could not load the claims" />
        </div>
      ) : !q.data?.rows.length ? (
        <p className="p-3 text-sm text-gray-500">No claims.</p>
      ) : (
        <>
          <Table minWidth={960}>
            <TableHead>
              <Th>Claim</Th>
              <Th>Pension office</Th>
              <Th>First posted</Th>
              <Th>{complaints ? 'Complaints sent' : 'Counted from'}</Th>
              <Th>State</Th>
              <Th>Decision</Th>
              <Th align="right">Time</Th>
              <Th>Records to check</Th>
            </TableHead>
            <TableBody>
              {q.data.rows.map((r) => (
                <tr key={`${r.claimId}-${r.office}`}>
                  <Td>
                    <Link
                      href={`/claims/${r.claimId}`}
                      className="font-medium text-brand-dark hover:underline"
                    >
                      {r.claimant}
                    </Link>
                  </Td>
                  <Td nowrap={false}>{r.officeName ?? 'Not recorded'}</Td>
                  <Td>{formatDate(r.filedOn)}</Td>
                  <Td nowrap={false}>
                    {complaints
                      ? r.sentOn.map((d) => formatDate(d)).join(', ')
                      : formatDate(r.startedOn)}
                  </Td>
                  <Td nowrap={false}>
                    {STATE_LABEL[r.state]}
                    {r.transferredOn && (
                      <span className="block text-xs text-gray-500">
                        Transferred {formatDate(r.transferredOn)}
                      </span>
                    )}
                  </Td>
                  <Td>{formatDate(r.decidedOn)}</Td>
                  <Td align="right">{daysText(r.days)}</Td>
                  <Td nowrap={false} className="text-xs">
                    {r.gaps.map((g) => GAP_LABEL[g]).join('; ') || '—'}
                  </Td>
                </tr>
              ))}
            </TableBody>
          </Table>
          <Pagination
            page={q.data.page}
            limit={q.data.limit}
            total={q.data.total}
            onPage={setPage}
          />
        </>
      )}
    </div>
  );
}

/**
 * Pension office times and complaints, complete in itself: loads its own
 * figures and opens the claims behind each one. With `month`, "YYYY-MM", the
 * page around it writes the title and the period ends with that month; without,
 * with the current one. Shows nothing to staff who may not see it.
 */
export function OfficeTimesBlock({
  month,
}: {
  /** Pension refunds only; accepted so that it fits the dashboard's slots. */
  service?: string;
  month?: string;
}) {
  const allowed = useCan()('team.view');
  const [choice, setChoice] = useState<PeriodChoice>('12');
  const last = month ?? berlinMonth(new Date());
  const { from, to } = periodOf(choice, last);
  const [opened, setOpened] = useState<{
    selection: OfficeSelection;
    title: string;
    /** The period the figures had; another one closes the list. */
    shown: string;
  } | null>(null);
  const q = useQuery({
    queryKey: [...OFFICE_TIMES_KEY, from, to],
    queryFn: () => getOfficeTimes({ from, to }),
    enabled: allowed,
  });
  if (!allowed) return null;

  const shown = `${from}/${to}`;
  const current = opened?.shown === shown ? opened : null;
  const open: Open = (selection, office) =>
    setOpened({ selection, title: selectionLabel(selection, office), shown });
  const o = q.data;
  const lines = (o ? [o.overall, ...o.offices] : []).map(
    (row): Line => ({
      id: row.key ?? 'all offices',
      label: officeLabel(row),
      note:
        o && tooFew(row, o.comparableFrom)
          ? `Fewer than ${o.comparableFrom} claims: too few to compare`
          : undefined,
      row,
      period: { from, to },
    })
  );
  const months = (o?.months ?? []).map(
    ({ month, row }): Line => ({
      id: month,
      label: monthLabel(month),
      row,
      period: { from: month, to: month },
    })
  );
  const table = (
    measure: 'handling' | 'complaints',
    first: string,
    rows: Line[]
  ) => (
    <FiguresTable
      measure={measure}
      first={first}
      lines={rows}
      selected={current?.selection ?? null}
      onOpen={open}
    />
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {!month && (
            <h2 className="text-base font-semibold text-gray-900">
              Pension offices and complaints
            </h2>
          )}
          <p className="text-sm text-gray-500">
            German pension refunds only, by the month the application was first
            posted. Days are calendar days.
            {from &&
              to &&
              ` ${monthLabel(from)} to ${monthLabel(to)}.`}
            {o && ` As of ${berlinTime(o.observedAt)} (Berlin).`}
          </p>
        </div>
        <select
          aria-label="Period"
          className={`${inputClass} sm:w-64`}
          value={choice}
          onChange={(e) => setChoice(e.target.value as PeriodChoice)}
        >
          {PERIOD_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </div>

      {q.isLoading ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorText
          error={q.error}
          fallback="Could not load the pension office figures"
        />
      ) : !o || o.overall.handling.total === 0 ? (
        <p className="text-sm text-gray-500">
          No application was posted in this period.
        </p>
      ) : (
        <>
          {current && (
            <ClaimList
              key={JSON.stringify(current.selection)}
              selection={current.selection}
              title={current.title}
              onClose={() => setOpened(null)}
            />
          )}

          <div>
            <h3 className="mb-2 text-sm font-semibold text-gray-900">
              From posting to the decision
            </h3>
            {table('handling', 'Pension office', lines)}
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-gray-900">
              From the first complaint to the decision
            </h3>
            {o.overall.complaints.total === 0 ? (
              <p className="text-sm text-gray-500">
                No complaint was sent for these claims.
              </p>
            ) : (
              table('complaints', 'Pension office', lines)
            )}
          </div>

          <details>
            <summary className="cursor-pointer text-sm font-semibold text-gray-900">
              By month of posting
            </summary>
            <div className="mt-2 space-y-4">
              {table('handling', 'Posted in', months)}
              {o.overall.complaints.total > 0 &&
                table('complaints', 'Posted in', months)}
            </div>
          </details>

          {o.gaps.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-gray-900">
                Records to check
              </h3>
              <ul className="space-y-1 text-sm text-gray-700">
                {o.gaps.map(({ gap, count }) => {
                  const selection: OfficeSelection = {
                    measure: 'gaps',
                    list: gap,
                    office: null,
                    period: { from, to },
                  };
                  return (
                    <li key={gap}>
                      {GAP_LABEL[gap]}:{' '}
                      <Figure
                        count={count}
                        active={sameSelection(
                          current?.selection ?? null,
                          selection
                        )}
                        onClick={() => open(selection, '')}
                      >
                        {count}
                      </Figure>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <details className="text-sm text-gray-600">
            <summary className="cursor-pointer">How this is counted</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                The time ends with the date on the decision, a refund decision
                or a rejection. The day the money arrived is never used.
              </li>
              <li>
                All offices: from the first posting. One office: from the day it
                took the claim on, so a claim that moved is in more than one
                line.
              </li>
              <li>
                “Within 90 days” is asked only of claims at least 90 days old.
                Claims without a usable decision date count in the second number
                but not in the first.
              </li>
              <li>
                A complaint belongs to the office that had the claim on that
                day. If the claim moves on before the decision, it leaves that
                office’s times and is counted under Transferred.
              </li>
              <li>
                A decision after a complaint does not prove that the complaint
                was the reason.
              </li>
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
