'use client';

import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import {
  PRIVACY_KEY,
  actOnBatch,
  getBatch,
  getBatchItems,
  getPeriods,
  getRetention,
  prepareBatch,
  savePeriod,
  setAutomaticRuns,
  setItemAside,
  type BatchView,
  type Cadence,
  type ItemFilter,
  type ItemState,
  type PeriodView,
  type RetentionItem,
} from '@/lib/privacy-api';
import {
  CLOCK_BASES,
  REASONS,
  approvalBlock,
  batchState,
  eligibleItems,
  isDefault,
  labelOf,
  periodText,
  recordsText,
  subjectHref,
} from '@/lib/privacy-rules';
import { BatchDeletion, DeletionSwitch } from '@/components/RetentionDeletion';
import {
  HoldRow,
  nameOf,
  useRefreshPrivacy,
} from '@/components/PrivacyRequestsCard';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  Pagination,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

const CADENCE: Record<Cadence, string> = {
  quarterly: 'Quarter',
  annual: 'Year',
};
const STATES: Record<ItemState, string> = {
  eligible: 'Would be affected',
  excluded: 'Left out',
  set_aside: 'Set aside',
  approved: 'Approved',
};

/** Managers: what the retention rules would affect, and the deletion. */
export function RetentionPanel({
  batchId,
  onBatch,
}: {
  batchId: string | null;
  onBatch: (id: string | null) => void;
}) {
  const refresh = useRefreshPrivacy();
  const retention = useQuery({
    queryKey: [...PRIVACY_KEY, 'retention'],
    queryFn: getRetention,
  });
  const automatic = useMutation({
    mutationFn: setAutomaticRuns,
    onSuccess: refresh,
  });
  const prepare = useMutation({
    mutationFn: prepareBatch,
    onSuccess: (b) => {
      refresh();
      onBatch(b.id);
    },
  });
  if (batchId)
    return <Batch key={batchId} id={batchId} onClose={() => onBatch(null)} />;
  const d = retention.data;
  if (!d)
    return retention.isError ? (
      <ErrorText
        error={retention.error}
        fallback="Could not load the trial runs"
      />
    ) : (
      <Spinner />
    );
  return (
    <div className="space-y-8">
      <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">
        A trial run only lists what would be affected. An approval deletes
        nothing: that is a separate step, and it works only while live deletion
        is turned on.
      </p>
      <DeletionSwitch kind="retention" />

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-gray-900">Trial runs</h2>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={prepare.isPending}
              onClick={() => prepare.mutate('quarterly')}
            >
              Prepare run for periods up to 12 months
            </Button>
            <Button
              size="sm"
              disabled={prepare.isPending}
              onClick={() => prepare.mutate('annual')}
            >
              Prepare run for longer periods
            </Button>
          </div>
        </div>
        {prepare.isError && (
          <ErrorText
            error={prepare.error}
            fallback="Could not prepare the run"
          />
        )}
        <label className="flex items-start gap-2 text-sm text-gray-800">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={d.automatic}
            disabled={automatic.isPending}
            onChange={(e) => automatic.mutate(e.target.checked)}
          />
          Prepare trial runs automatically: once a quarter, and once in January
          for the longer periods. A manager gets a task.
        </label>
        {automatic.isError && (
          <ErrorText error={automatic.error} fallback="Could not save" />
        )}
        {d.batches.length ? (
          <Table>
            <TableHead>
              <Th>Run</Th>
              <Th>As of</Th>
              <Th>Prepared by</Th>
              <Th align="right">Would be affected</Th>
              <Th align="right">Left out</Th>
              <Th>Status</Th>
            </TableHead>
            <TableBody>
              {d.batches.map((b) => (
                <BatchRow key={b.id} batch={b} onOpen={() => onBatch(b.id)} />
              ))}
            </TableBody>
          </Table>
        ) : (
          <EmptyState title="No trial runs yet" />
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-gray-900">Active holds</h2>
        {d.holds.length ? (
          d.holds.map((h) => {
            const href = subjectHref(h.subject);
            const name = h.subject.name ?? h.subject.id.slice(0, 8);
            return (
              <HoldRow
                key={h.id}
                hold={h}
                subject={
                  <span className="mr-2 font-medium">
                    {href ? (
                      <Link href={href} className="hover:underline">
                        {name}
                      </Link>
                    ) : (
                      name
                    )}
                  </span>
                }
              />
            );
          })
        ) : (
          <p className="text-sm text-gray-500">
            None. Place a hold on the claim page, under “Privacy requests”.
          </p>
        )}
      </section>

      <Periods />
    </div>
  );
}

function BatchRow({
  batch: b,
  onOpen,
}: {
  batch: BatchView;
  onOpen: () => void;
}) {
  const state = batchState(b);
  return (
    <tr>
      <Td>
        <button
          onClick={onOpen}
          className="font-medium text-brand-dark hover:underline"
        >
          {CADENCE[b.cadence]} {b.periodKey}
        </button>
      </Td>
      <Td>{formatDate(b.asOf)}</Td>
      <Td>{b.trigger === 'automatic' ? 'Daily job' : nameOf(b.preparedBy)}</Td>
      <Td align="right">
        {b.classes.reduce(
          (n, c) => n + c.approved + (b.status === 'approved' ? 0 : c.eligible),
          0
        )}
      </Td>
      <Td align="right">
        {b.classes.reduce(
          (n, c) =>
            n +
            c.excluded +
            c.setAside +
            (b.status === 'approved' ? c.eligible : 0),
          0
        )}
      </Td>
      <Td>
        <StatusDot tone={state.tone}>{state.text}</StatusDot>
      </Td>
    </tr>
  );
}

function Batch({ id, onClose }: { id: string; onClose: () => void }) {
  const refresh = useRefreshPrivacy();
  const [filter, setFilter] = useState<{
    class?: string;
    state?: ItemFilter;
    page: number;
  }>({ page: 1 });
  const [note, setNote] = useState('');
  // The ids behind the tick: it is gone when the list is another one.
  const [ticked, setTicked] = useState<string | null>(null);
  const batch = useQuery({
    queryKey: [...PRIVACY_KEY, 'batch', id],
    queryFn: () => getBatch(id),
  });
  const items = useQuery({
    queryKey: [...PRIVACY_KEY, 'batch-items', id, filter],
    queryFn: () => getBatchItems(id, filter),
    placeholderData: keepPreviousData,
  });
  const act = useMutation({
    mutationFn: ({
      action,
      body,
    }: {
      action: 'approve' | 'dismiss' | 'recheck';
      body?: object;
    }) => actOnBatch(id, action, body),
    onSuccess: () => {
      setNote('');
      setTicked(null);
      refresh();
    },
    // The run may have changed meanwhile: show it as it is now.
    onError: () => {
      setTicked(null);
      refresh();
    },
  });
  const b = batch.data;
  const back = (
    <Button size="sm" variant="ghost" onClick={onClose}>
      ← Back to the trial runs
    </Button>
  );
  if (!b)
    return (
      <div className="space-y-3">
        {back}
        {batch.isError ? (
          <ErrorText error={batch.error} fallback="Could not load the run" />
        ) : (
          <Spinner />
        )}
      </div>
    );
  const state = batchState(b);
  const again = b.setAsideBefore ?? [];
  const before = again.length;
  const shown = again.map((i) => i.id).join();
  const confirmed = before > 0 && ticked === shown;
  const block = approvalBlock(b, confirmed);
  const expected = eligibleItems(b);
  const count = expected - (confirmed ? 0 : before);
  return (
    <div className="space-y-5">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-gray-900">
            Trial run {b.periodKey}, as of {formatDate(b.asOf)}
          </h2>
          <p className="text-xs text-gray-500">
            {b.decidedAt
              ? `${b.status === 'approved' ? 'Approved' : 'Not used'}: ${nameOf(b.decidedBy)}, ${formatDate(b.decidedAt, true)}${b.decisionNote ? `. ${b.decisionNote}` : ''}`
              : 'Only a list. Nothing is deleted or changed.'}
          </p>
        </div>
        <StatusDot tone={state.tone}>{state.text}</StatusDot>
      </div>

      {before > 0 && b.status !== 'dismissed' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>
            {b.status === 'approved'
              ? `${before} ${before === 1 ? 'item was' : 'items were'} set aside before and not confirmed separately. ${before === 1 ? 'It is' : 'They are'} not approved and will not be deleted.`
              : `${before} ${before === 1 ? 'item' : 'items'} in this run ${before === 1 ? 'was' : 'were'} set aside before by a manager.`}
          </span>
          <Button
            size="sm"
            onClick={() => setFilter({ state: 'set_aside_before', page: 1 })}
          >
            Show {before === 1 ? 'it' : 'them'}
          </Button>
        </div>
      )}

      <Table>
        <TableHead>
          <Th>Records</Th>
          <Th>Period</Th>
          <Th align="right">
            {b.status === 'approved' ? 'Approved' : 'Would be affected'}
          </Th>
          <Th align="right">Set aside</Th>
          <Th align="right">Left out</Th>
        </TableHead>
        <TableBody>
          {b.classes.map((c) => (
            <tr key={c.class}>
              <Td nowrap={false}>{c.label}</Td>
              <Td nowrap={false}>
                {periodText(c.amount, c.unit)}
                {!c.confirmed && (
                  <span className="ml-1 text-xs text-amber-800">
                    not confirmed
                  </span>
                )}
                {c.changed && (
                  <span className="ml-1 text-xs text-amber-800">
                    changed since
                  </span>
                )}
              </Td>
              <Td align="right">
                {b.status === 'approved'
                  ? `${c.approved}${c.skipped ? ` (${c.skipped} would be skipped)` : ''}`
                  : `${c.eligible} (${c.eligibleRecords} records)`}
              </Td>
              <Td align="right">{c.setAside}</Td>
              <Td align="right">
                {c.excluded + (b.status === 'approved' ? c.eligible : 0)}
              </Td>
            </tr>
          ))}
        </TableBody>
      </Table>

      {b.status === 'prepared' && (
        <div className="space-y-3 rounded-md border border-gray-200 bg-white p-3">
          <Field
            label="Note, or why this run is not used"
            htmlFor="retention-note"
          >
            <input
              id="retention-note"
              maxLength={1000}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {before > 0 && (
            <ul className="max-h-60 space-y-1 overflow-y-auto border-l border-amber-300 pl-3 text-sm text-gray-800">
              {again.map((i) => (
                <li key={i.id} className="break-words">
                  {i.subject.name ?? i.subject.id.slice(0, 8)}:{' '}
                  {b.classes.find((c) => c.class === i.class)?.label ?? i.class}{' '}
                  ({recordsText(i.records)})
                  <EarlierText item={i} />
                </li>
              ))}
            </ul>
          )}
          {before > 0 && (
            <label className="flex items-start gap-2 text-sm text-gray-800">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={confirmed}
                disabled={act.isPending}
                onChange={(e) => setTicked(e.target.checked ? shown : null)}
              />
              I checked the {before} {before === 1 ? 'item' : 'items'} listed
              here. Approve {before === 1 ? 'it' : 'them'} too. Without this
              tick {before === 1 ? 'it stays' : 'they stay'} out of the
              deletion.
            </label>
          )}
          {block && <p className="text-sm text-amber-800">{block}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={!!block || act.isPending}
              onClick={() =>
                act.mutate({
                  action: 'approve',
                  body: {
                    expected,
                    setAsideBefore: confirmed ? again.map((i) => i.id) : null,
                    note: note.trim() || null,
                  },
                })
              }
            >
              Approve {count} items (nothing is deleted)
            </Button>
            <Button
              disabled={act.isPending || !note.trim()}
              onClick={() =>
                act.mutate({ action: 'dismiss', body: { reason: note.trim() } })
              }
            >
              Do not use this run
            </Button>
          </div>
        </div>
      )}
      {b.status === 'approved' && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            disabled={act.isPending}
            onClick={() => act.mutate({ action: 'recheck' })}
          >
            Check approved items again
          </Button>
          <span className="text-xs text-gray-500">
            {b.recheckedAt
              ? `Last checked ${formatDate(b.recheckedAt, true)}`
              : 'Shows which items became protected since the approval.'}
          </span>
        </div>
      )}
      {b.status === 'approved' && <BatchDeletion batch={b} />}
      {act.isError && <ErrorText error={act.error} fallback="Could not save" />}

      <div className="flex flex-wrap gap-3">
        <select
          aria-label="Records"
          className={`${inputClass} max-w-xs`}
          value={filter.class ?? ''}
          onChange={(e) =>
            setFilter((f) => ({
              ...f,
              class: e.target.value || undefined,
              page: 1,
            }))
          }
        >
          <option value="">All records</option>
          {b.classes.map((c) => (
            <option key={c.class} value={c.class}>
              {c.label}
            </option>
          ))}
        </select>
        <select
          aria-label="State"
          className={`${inputClass} max-w-xs`}
          value={filter.state ?? ''}
          onChange={(e) =>
            setFilter((f) => ({
              ...f,
              state: (e.target.value || undefined) as ItemFilter | undefined,
              page: 1,
            }))
          }
        >
          <option value="">Every state</option>
          {Object.entries(STATES).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
          <option value="set_aside_before">Set aside before this run</option>
        </select>
      </div>
      {!items.data ? (
        items.isError ? (
          <ErrorText error={items.error} fallback="Could not load the items" />
        ) : (
          <Spinner />
        )
      ) : items.data.items.length ? (
        <>
          <Table minWidth={900}>
            <TableHead>
              <Th>Person</Th>
              <Th>Records</Th>
              <Th>Date that counts</Th>
              <Th>Kept until</Th>
              <Th>State</Th>
              <Th />
            </TableHead>
            <TableBody>
              {items.data.items.map((i) => (
                <ItemRow
                  key={i.id}
                  item={i}
                  label={b.classes.find((c) => c.class === i.class)?.label}
                  status={b.status}
                />
              ))}
            </TableBody>
          </Table>
          <Pagination
            page={items.data.page}
            limit={items.data.limit}
            total={items.data.total}
            onPage={(page) => setFilter((f) => ({ ...f, page }))}
          />
        </>
      ) : (
        <EmptyState title="Nothing here" />
      )}
    </div>
  );
}

function EarlierText({ item: { setAsideBefore: s } }: { item: RetentionItem }) {
  if (!s) return null;
  return (
    <span className="block break-words text-xs text-amber-800">
      Set aside before, on {formatDate(s.at)}, by{' '}
      {s.by ? nameOf(s.by) : 'a manager'}
      {s.reason && `: ${s.reason}`}
    </span>
  );
}

function ItemRow({
  item: i,
  label,
  status,
}: {
  item: RetentionItem;
  label?: string;
  status: BatchView['status'];
}) {
  const open = status === 'prepared';
  const refresh = useRefreshPrivacy();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: (text: string | null) => setItemAside(i.id, text),
    onSuccess: () => {
      setAsking(false);
      setReason('');
      refresh();
    },
  });
  const href = subjectHref(i.subject);
  const name = i.subject.name ?? 'No longer there';
  const why = i.recheck && !i.recheck.ok ? i.recheck.reasons : i.reasons;
  return (
    <tr className="align-top">
      <Td nowrap={false}>
        {href ? (
          <Link href={href} className="text-brand-dark hover:underline">
            {name}
          </Link>
        ) : (
          name
        )}
      </Td>
      <Td nowrap={false}>
        {label ?? i.class}
        <span className="block text-xs text-gray-500">
          {recordsText(i.records)}
        </span>
      </Td>
      <Td nowrap={false}>
        {formatDate(i.clockOn)}
        <span className="block text-xs text-gray-500">
          {labelOf(CLOCK_BASES, i.clockBasis)}
        </span>
      </Td>
      <Td>{formatDate(i.keepUntil)}</Td>
      <Td nowrap={false}>
        {i.recheck && !i.recheck.ok
          ? 'Approved, would be skipped'
          : status === 'approved' && i.state === 'eligible'
            ? 'Not approved'
            : STATES[i.state]}
        {why.map((r) => (
          <span key={r} className="block text-xs text-gray-500">
            {labelOf(REASONS, r)}
          </span>
        ))}
        <EarlierText item={i} />
        {i.setAside && (
          <span className="block break-words text-xs text-gray-500">
            {i.setAside.reason} ({nameOf(i.setAside.by)})
          </span>
        )}
      </Td>
      <Td nowrap={false}>
        {open && i.state === 'set_aside' && (
          <Button
            size="sm"
            disabled={save.isPending}
            onClick={() => save.mutate(null)}
          >
            Put back
          </Button>
        )}
        {open && i.state === 'eligible' && !asking && (
          <Button size="sm" onClick={() => setAsking(true)}>
            Set aside
          </Button>
        )}
        {asking && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(reason.trim());
            }}
          >
            <input
              aria-label="Why it is set aside"
              placeholder="Reason"
              required
              maxLength={1000}
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <Button
              size="sm"
              type="submit"
              disabled={save.isPending || !reason.trim()}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => setAsking(false)}
            >
              Cancel
            </Button>
          </form>
        )}
        {save.isError && (
          <ErrorText error={save.error} fallback="Could not save" />
        )}
      </Td>
    </tr>
  );
}

function Periods() {
  const periods = useQuery({
    queryKey: [...PRIVACY_KEY, 'periods'],
    queryFn: getPeriods,
  });
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold text-gray-900">Periods</h2>
        <p className="mt-0.5 text-xs text-gray-500">
          The lawyer has the last word. A run can only be approved once its
          periods are confirmed; a changed number has to be confirmed again.
        </p>
      </div>
      {periods.data ? (
        <ul className="divide-y divide-gray-100 border-t border-gray-200">
          {periods.data.map((p) => (
            <PeriodRow
              key={`${p.key}-${p.amount}-${p.confirmed?.at}`}
              period={p}
            />
          ))}
        </ul>
      ) : periods.isError ? (
        <ErrorText
          error={periods.error}
          fallback="Could not load the periods"
        />
      ) : (
        <Spinner />
      )}
    </section>
  );
}

function PeriodRow({ period: p }: { period: PeriodView }) {
  const refresh = useRefreshPrivacy();
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(String(p.amount));
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: (confirm: boolean) =>
      savePeriod(p.key, {
        amount: Number(amount),
        confirm,
        note: note.trim() || undefined,
      }),
    onSuccess: refresh,
  });
  const id = (field: string) => `period-${p.key}-${field}`;
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-gray-900">
            {p.label}:{' '}
            <span className="font-medium">{periodText(p.amount, p.unit)}</span>
            {!isDefault(p) && (
              <span className="text-xs text-gray-500">
                {' '}
                (proposed: {periodText(p.defaultAmount, p.unit)})
              </span>
            )}
          </p>
          <p className="text-xs text-gray-500">Counts from {p.starts}</p>
        </div>
        <div className="flex items-center gap-3">
          {p.confirmed ? (
            <StatusDot tone="good" wrap>
              Confirmed {formatDate(p.confirmed.at)}, {nameOf(p.confirmed.by)}
              {p.confirmed.note ? `: ${p.confirmed.note}` : ''}
            </StatusDot>
          ) : (
            <StatusDot tone="wait">Not confirmed</StatusDot>
          )}
          <Button size="sm" onClick={() => setEditing(!editing)}>
            {editing ? 'Cancel' : 'Change or confirm'}
          </Button>
        </div>
      </div>
      {editing && (
        <form
          className="flex flex-wrap items-end gap-3 rounded-md border border-gray-200 bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(true);
          }}
        >
          <Field label={p.unit} htmlFor={id('amount')}>
            <input
              id={id('amount')}
              type="number"
              min={1}
              max={p.max}
              required
              className={`${inputClass} max-w-[7rem]`}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          <Field
            label="Confirmed by whom"
            htmlFor={id('note')}
            hint="For example: the lawyer, by e-mail, with the date"
          >
            <input
              id={id('note')}
              maxLength={500}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            type="submit"
            disabled={save.isPending || !note.trim() || !amount}
          >
            Save as confirmed
          </Button>
          <Button
            type="button"
            disabled={save.isPending || !amount || Number(amount) === p.amount}
            onClick={() => save.mutate(false)}
          >
            Save, not confirmed
          </Button>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </form>
      )}
    </li>
  );
}
