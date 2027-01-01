'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ArrowUpRight, FileClock } from 'lucide-react';
import {
  OUTSTANDING_COUNT_KEY,
  OUTSTANDING_KEY,
  PARTIAL_KEY,
  followUpPartialPayment,
  getOutstandingRefunds,
  getPartialPayments,
  recordRefundFollowUp,
  type OutstandingRefund,
  type PartialPayment,
} from '@/lib/refund-documents-api';
import {
  Button,
  EmptyState,
  ErrorText,
  Field,
  PageHeader,
  Pill,
  Spinner,
  Table,
  TableBody,
  TableHead,
  Td,
  Th,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Outstanding refund documents (refund decision & payout release v1.5,
 * part C). The list is computed from the cases, so an item disappears by
 * itself once the missing side is matched; staff only record what they did.
 */

type Filter = 'all' | 'today' | 'escalated';
type Shown = Filter | 'partial';

const euro = (n: number | null) =>
  n === null
    ? ''
    : new Intl.NumberFormat('en-GB', {
        style: 'currency',
        currency: 'EUR',
      }).format(n);

const present = (i: OutstandingRefund) =>
  i.kind === 'payment'
    ? ['Decision', euro(i.amountEur)]
    : ['Payment', euro(i.amountEur)];

const missing = (i: OutstandingRefund) =>
  i.kind === 'decision'
    ? 'Decision (Bescheid)'
    : i.kind === 'payment'
      ? 'Payment'
      : 'Match with the decision';

function Status({ i }: { i: OutstandingRefund }) {
  if (i.phase === 'escalated') return <Pill tone="bad">Escalated</Pill>;
  if (i.phase === 'reconcile') return <Pill tone="bad">Reconcile</Pill>;
  if (i.phase === 'due') return <Pill tone="wait">Due</Pill>;
  return (
    <Pill tone="neutral">
      {i.kind === 'payment' ? 'Awaiting payment' : 'Awaiting decision'}
    </Pill>
  );
}

function help(i: OutstandingRefund): string {
  if (i.rematch)
    return `${i.rematch} A manager matches the payment again on the case, with a reason.`;
  if (i.kind === 'reconcile' && i.uncheckedNewer)
    return 'A newer decision waits for its check. Verify and publish it, or reject it, on the case; the payment is compared again then.';
  if (i.kind === 'reconcile')
    return i.otherAmountEur === null
      ? 'The decision is on file without a refund amount. Enter it on the case, or confirm the match there.'
      : i.managerReason
        ? `The amounts agree now, but not before the decision was corrected or replaced. ${i.managerReason} A manager has to approve the match on the case.`
        : i.otherAmountEur === i.amountEur
          ? 'The amounts agree, but it is unclear which payment the decision belongs to. Confirm the match on the case.'
          : `The decision awards ${euro(i.otherAmountEur)}. Check both and confirm the match, or correct the record, on the case.`;
  const wait =
    i.phase === 'waiting'
      ? `Nothing to do before ${formatDate(i.alertOn)}.`
      : i.kind === 'decision'
        ? 'Check the unmatched documents first, then ask Vividius or your usual contact for a copy.'
        : 'Check Funds received before asking anyone.';
  return i.unverifiedUpload
    ? `A decision was uploaded and is not verified yet. Check it on the case. ${wait}`
    : wait;
}

export function MissingFundsOrBescheid() {
  const [filter, setFilter] = useState<Shown>('all');
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: OUTSTANDING_KEY,
    queryFn: getOutstandingRefunds,
  });
  const partial = useQuery({
    queryKey: PARTIAL_KEY,
    queryFn: getPartialPayments,
  });
  const all = q.data?.items ?? [];
  const lists: Record<Filter, OutstandingRefund[]> = {
    all,
    today: all.filter((i) => i.dueToday),
    escalated: all.filter((i) => i.phase === 'escalated'),
  };
  const items = filter === 'partial' ? [] : lists[filter];

  return (
    <div>
      <PageHeader
        title="Missing funds or Bescheid"
        subtitle="The payment or the verified decision of a GPR refund has arrived without the other. One side alone starts no invoice, no invitation and no extra e-mail; updates already promised to the client go out as planned. Working days (Berlin) from the day after the first side arrived."
      />
      <div className="mb-3 inline-flex rounded-md border border-gray-300 bg-white p-0.5">
        {(
          [
            ['all', 'All'],
            ['today', 'Due today'],
            ['escalated', 'Escalated'],
            ['partial', 'Part of the money missing'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setFilter(key)}
            aria-pressed={filter === key}
            className={`rounded px-2.5 py-1 text-sm ${
              filter === key
                ? 'bg-brand-light font-medium text-brand-dark'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            {label}{' '}
            <span className="tabular-nums">
              {key === 'partial'
                ? (partial.data?.length ?? '')
                : lists[key].length}
            </span>
          </button>
        ))}
      </div>

      {filter === 'partial' ? (
        <PartialPayments q={partial} />
      ) : q.isLoading ? (
        <Spinner full />
      ) : q.isError ? (
        <ErrorText
          error={q.error}
          fallback="Could not load the outstanding documents"
        />
      ) : items.length === 0 ? (
        <div className="border-t border-gray-200">
          <EmptyState
            icon={<FileClock className="h-8 w-8" />}
            title={
              filter === 'all'
                ? 'No Bescheid or payment is missing'
                : filter === 'today'
                  ? 'Nothing to follow up today'
                  : 'Nothing escalated'
            }
          />
        </div>
      ) : (
        <Table minWidth={980}>
          <TableHead>
            <Th>Case</Th>
            <Th>Present</Th>
            <Th>Missing</Th>
            <Th>Arrived</Th>
            <Th>Owner</Th>
            <Th>Last follow-up</Th>
            <Th>Next follow-up</Th>
            <Th>Status</Th>
            <Th align="right"></Th>
          </TableHead>
          <TableBody>
            {items.map((i) => (
              <Row
                key={i.key}
                i={i}
                today={q.data!.today}
                open={open === i.key}
                toggle={() => setOpen(open === i.key ? null : i.key)}
              />
            ))}
          </TableBody>
        </Table>
      )}
      <p className="mt-3 text-xs text-gray-500">
        An item closes by itself when the missing side is recorded and matched.
        The alert days, the escalation days and who takes over then are under
        Settings.
      </p>
    </div>
  );
}

function PartialPayments({
  q,
}: {
  q: UseQueryResult<PartialPayment[], unknown>;
}) {
  const queryClient = useQueryClient();
  const open = useMutation({
    mutationFn: followUpPartialPayment,
    onSettled: () => queryClient.invalidateQueries({ queryKey: PARTIAL_KEY }),
  });
  if (q.isLoading) return <Spinner full />;
  if (q.isError)
    return <ErrorText error={q.error} fallback="Could not load the payments" />;
  const items = q.data ?? [];
  return (
    <>
      <p className="mb-2 text-sm text-gray-700">
        Less money arrived than the decision pays out, and no task follows the
        rest. Nothing is sent from here.
      </p>
      {open.isError && (
        <ErrorText error={open.error} fallback="Could not open the task" />
      )}
      {items.length === 0 ? (
        <div className="border-t border-gray-200">
          <EmptyState
            icon={<FileClock className="h-8 w-8" />}
            title="No such payment without a task"
          />
        </div>
      ) : (
        <Table minWidth={820}>
          <TableHead>
            <Th>Case</Th>
            <Th align="right">Decision</Th>
            <Th align="right">Received</Th>
            <Th align="right">Missing</Th>
            <Th>Last payment</Th>
            <Th align="right"></Th>
          </TableHead>
          <TableBody>
            {items.map((i) => (
              <tr key={i.releaseId} className="align-top hover:bg-gray-50">
                <Td>
                  <div className="font-medium text-gray-900">{i.reference}</div>
                  <div className="text-xs text-gray-500">{i.client}</div>
                </Td>
                <Td align="right" className="tabular-nums">
                  {euro(Number(i.payableEur))}
                </Td>
                <Td align="right" className="tabular-nums">
                  {euro(Number(i.receivedEur))}
                  {i.credits > 1 && (
                    <div className="text-xs text-gray-500">
                      {i.credits} payments
                    </div>
                  )}
                </Td>
                <Td align="right" className="tabular-nums text-gray-900">
                  {euro(Number(i.missingEur))}
                </Td>
                <Td className="whitespace-nowrap tabular-nums">
                  {formatDate(i.lastOn)}
                </Td>
                <Td align="right" className="whitespace-nowrap">
                  <Button
                    size="sm"
                    disabled={open.isPending}
                    onClick={() => open.mutate(i)}
                  >
                    Open a task
                  </Button>
                  <Link
                    href={`/claims/${i.claimId}`}
                    className="ml-3 inline-flex items-center gap-1 text-xs text-gray-500 hover:text-brand-dark"
                  >
                    Open <ArrowUpRight className="h-3 w-3" />
                  </Link>
                </Td>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

function Row({
  i,
  today,
  open,
  toggle,
}: {
  i: OutstandingRefund;
  today: string;
  open: boolean;
  toggle: () => void;
}) {
  const [what, amount] = present(i);
  const overdue = i.nextFollowUpOn && i.nextFollowUpOn <= today;
  return (
    <>
      <tr className="align-top hover:bg-gray-50">
        <Td>
          <div className="font-medium text-gray-900">{i.reference}</div>
          <div className="text-xs text-gray-500">{i.client}</div>
        </Td>
        <Td className="text-gray-900">
          <div>{what}</div>
          <div className="text-xs tabular-nums text-gray-500">{amount}</div>
        </Td>
        <Td className="text-gray-900">{missing(i)}</Td>
        <Td className="whitespace-nowrap">
          <div className="tabular-nums text-gray-900">
            {formatDate(i.receivedOn)}
          </div>
          <div className="text-xs text-gray-500">
            Working day {i.workingDay}
          </div>
        </Td>
        <Td className="text-gray-700">{i.owner ?? 'Unassigned'}</Td>
        <Td nowrap={false} className="max-w-[14rem] text-gray-700">
          {i.lastFollowUp ? (
            <>
              <div className="line-clamp-2">{i.lastFollowUp.action}</div>
              <div className="text-xs text-gray-500">
                {formatDate(i.lastFollowUp.at)}
              </div>
            </>
          ) : (
            '—'
          )}
        </Td>
        <Td className="whitespace-nowrap tabular-nums text-gray-900">
          {i.nextFollowUpOn ? (
            <span className={overdue ? 'text-red-700' : ''}>
              {i.nextFollowUpOn === today
                ? 'Today'
                : formatDate(i.nextFollowUpOn)}
            </span>
          ) : i.phase === 'waiting' ? (
            formatDate(i.alertOn)
          ) : (
            'Today'
          )}
        </Td>
        <Td>
          <Status i={i} />
        </Td>
        <Td align="right" className="whitespace-nowrap">
          <Button size="sm" aria-expanded={open} onClick={toggle}>
            {open ? 'Close' : 'Follow up'}
          </Button>
          <Link
            href={`/claims/${i.claimId}`}
            className="ml-3 inline-flex items-center gap-1 text-xs text-gray-500 hover:text-brand-dark"
          >
            Open <ArrowUpRight className="h-3 w-3" />
          </Link>
        </Td>
      </tr>
      {open && (
        <tr className="bg-gray-50">
          <td colSpan={9} className="px-3 py-4">
            <FollowUpForm i={i} today={today} onDone={toggle} />
          </td>
        </tr>
      )}
    </>
  );
}

const plusDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

function FollowUpForm({
  i,
  today,
  onDone,
}: {
  i: OutstandingRefund;
  today: string;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [action, setAction] = useState('');
  const [next, setNext] = useState('');
  const [owner, setOwner] = useState(i.owner ?? '');
  const newOwner = owner.trim() !== (i.owner ?? '') ? owner.trim() : '';
  const save = useMutation({
    mutationFn: () =>
      recordRefundFollowUp(i.claimId, {
        key: i.key,
        ...(action.trim() ? { action: action.trim() } : {}),
        ...(newOwner ? { owner: newOwner } : {}),
        ...(next ? { nextFollowUpOn: next } : {}),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: OUTSTANDING_KEY });
      queryClient.invalidateQueries({ queryKey: OUTSTANDING_COUNT_KEY });
      onDone();
    },
  });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-sm text-gray-700">{help(i)}</p>
        <Field label="What was done">
          <textarea
            rows={2}
            maxLength={1000}
            value={action}
            onChange={(e) => setAction(e.target.value)}
            className={inputClass}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Next follow-up">
            <input
              type="date"
              min={plusDay(today)}
              required={!!action.trim()}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label="Owner">
            <input
              maxLength={100}
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              className={inputClass}
            />
          </Field>
        </div>
        {save.isError && (
          <ErrorText error={save.error} fallback="Could not save" />
        )}
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={save.isPending || (!action.trim() && !newOwner)}
        >
          {save.isPending ? 'Saving…' : 'Save follow-up'}
        </Button>
      </form>
      <div>
        <h3 className="text-xs font-medium text-gray-500">History</h3>
        {i.history.length === 0 ? (
          <p className="mt-1 text-sm text-gray-500">Nothing recorded yet.</p>
        ) : (
          <ul className="mt-1 space-y-2 text-sm">
            {i.history.map((h) => (
              <li key={h.id}>
                <div className="text-gray-900">
                  {h.action ?? `Assigned to ${h.owner}`}
                </div>
                <div className="text-xs text-gray-500">
                  {formatDate(h.at, true)}
                  {h.by ? ` · ${h.by}` : ''}
                  {h.action && h.owner ? ` · assigned to ${h.owner}` : ''}
                  {h.nextFollowUpOn
                    ? ` · next ${formatDate(h.nextFollowUpOn)}`
                    : ''}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
