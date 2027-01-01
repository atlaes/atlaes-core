'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  askForDetails,
  confirmDispatch,
  getPortalPayout,
  getRecipientDetails,
  markSetUp,
  recordBooking,
  type PortalItem,
} from '@/lib/summitfx-portal-api';
import {
  bookingBlocked,
  dispatchBlocked,
  nextStep,
  parseAmount,
  rateText,
} from '@/lib/summitfx-portal-rules';
import { copyText } from '@/components/portal/ui';
import {
  Button,
  ErrorText,
  Fact,
  FactGroup,
  Field,
  PageHeader,
  Pill,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

export const money = (n: number, currency: string) =>
  `${currency} ${n.toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
export const eur = (n: number) => money(n, 'EUR');

const box = 'rounded-lg border border-gray-200 bg-white p-4';

/** One payout: the recipient, the funding and the step in turn. */
export function PayoutPanel({
  releaseId,
  onBack,
  onChanged,
}: {
  releaseId: string;
  onBack: () => void;
  onChanged: () => void;
}) {
  const query = useQuery({
    queryKey: ['payment-portal', 'payout', releaseId],
    queryFn: () => getPortalPayout(releaseId),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
  const back = (
    <Button size="sm" onClick={onBack}>
      Back to the list
    </Button>
  );
  if (query.isLoading) return <Spinner full />;
  // Also after a refetch: what was shown before is taken away.
  if (query.isError || !query.data)
    return (
      <div className={`${box} space-y-3`}>
        <ErrorText error={query.error} fallback="Could not load the payout" />
        {back}
      </div>
    );
  const { item, sent, today } = query.data;
  if (sent)
    return (
      <div className="space-y-4">
        <PageHeader title={`Payout ${sent.payoutId}`} actions={back} />
        <div className={box}>
          <StatusDot tone="good">Dispatch confirmed</StatusDot>
          <dl className="mt-3 grid gap-3 sm:grid-cols-2">
            <Fact label="Recipient" value={sent.recipient?.holder} />
            <Fact label="Account" value={sent.recipient?.accountEnding} />
            <Fact label="Exchanged" value={eur(sent.amountEur)} />
            <Fact label="Sent" value={money(sent.amount, sent.currency)} />
            <Fact label="Date" value={formatDate(sent.sentOn)} />
            <Fact
              label="Expected arrival"
              value={formatDate(sent.expectedArrival)}
            />
          </dl>
        </div>
      </div>
    );
  if (!item) return null;
  return (
    <div className="space-y-4">
      <PageHeader
        title={`Payout ${item.payoutId}`}
        subtitle={nextStep(item)}
        actions={back}
      />
      <Notices item={item} />
      <div className="grid gap-4 lg:grid-cols-2">
        <RecipientBox
          key={`r${item.instructionVersion}`}
          item={item}
          onChanged={onChanged}
        />
        <FundingBox item={item} />
      </div>
      {item.setUpOn && !item.bookedOn && item.funding.receivedEur > 0 && (
        <BookingBox
          key={`b${item.instructionVersion}`}
          item={item}
          today={today}
          onChanged={onChanged}
        />
      )}
      {item.bookedOn && (
        <DispatchBox
          key={`d${item.instructionVersion}-${item.attempt}`}
          item={item}
          today={today}
          onChanged={onChanged}
        />
      )}
      {!item.question && <QuestionBox item={item} onChanged={onChanged} />}
    </div>
  );
}

function Notices({ item }: { item: PortalItem }) {
  return (
    <>
      {item.question && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-medium">
            Details needed, asked on {formatDate(item.question.askedOn)}. Do not
            carry out this payout until it is answered here.
          </p>
          <p className="whitespace-pre-wrap">{item.question.message}</p>
        </div>
      )}
      {item.recipientChanged && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          The recipient has changed. Do not use the one you set up before; set
          up the recipient below.
        </div>
      )}
      {item.sendAgain && (
        <div className="rounded-md border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          This payment came back and is to be sent once more.
        </div>
      )}
      {item.answers.map((a, i) => (
        <div
          key={i}
          className="rounded-md border border-gray-200 bg-white p-3 text-sm"
        >
          <p className="text-gray-500">{a.message}</p>
          <p className="whitespace-pre-wrap">
            Answer of {formatDate(a.answeredOn)}: {a.answer}
          </p>
        </div>
      ))}
    </>
  );
}

function RecipientBox({
  item,
  onChanged,
}: {
  item: PortalItem;
  onChanged: () => void;
}) {
  // Kept in this box only: gone when it closes.
  const [rows, setRows] = useState<{ label: string; value: string }[] | null>(
    null
  );
  const [copied, setCopied] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const { releaseId, instructionVersion: version } = item;
  const refused = () => {
    setRows(null);
    onChanged();
  };
  const show = useMutation({
    mutationFn: () => getRecipientDetails(releaseId, version),
    gcTime: 0,
    onSuccess: (r) => setRows(r.rows),
    onError: refused,
  });
  const copy = useMutation({
    mutationFn: async (label: string) => {
      // Asked for again: the payout may have been stopped meanwhile.
      const [row] = (await getRecipientDetails(releaseId, version, label)).rows;
      if (!row || !(await copyText(row.value)))
        throw new Error('Could not copy');
      return label;
    },
    gcTime: 0,
    onSuccess: setCopied,
    onError: refused,
  });
  const save = useMutation({
    mutationFn: () => markSetUp(releaseId, version),
    onSettled: onChanged,
  });
  return (
    <section className={box}>
      <FactGroup title="Recipient">
        <Fact
          label="Account holder"
          value={
            <>
              {item.recipient.holder}{' '}
              {item.thirdParty && (
                <Pill tone="info">Third party, approved</Pill>
              )}
            </>
          }
        />
        <Fact label="Bank" value={item.recipient.bank} />
        <Fact label="Country" value={item.recipient.country} />
        <Fact label="Currency" value={item.recipient.currency} />
        <Fact
          label={item.recipient.accountLabel}
          value={item.recipient.accountEnding}
        />
      </FactGroup>
      {rows && (
        <ul className="mt-3 divide-y divide-gray-100 border-t border-gray-100">
          {rows.map((r) => (
            <li
              key={r.label}
              className="flex items-center justify-between gap-3 py-1.5 text-sm"
            >
              <span className="min-w-0">
                <span className="block text-xs text-gray-500">{r.label}</span>
                <span className="break-all">{r.value}</span>
              </span>
              <Button
                size="sm"
                aria-label={`Copy ${r.label}`}
                disabled={copy.isPending}
                onClick={() => copy.mutate(r.label)}
              >
                {copied === r.label ? 'Copied' : 'Copy'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 space-y-3">
        <Button
          size="sm"
          disabled={show.isPending}
          onClick={() => (rows ? setRows(null) : show.mutate())}
        >
          {rows ? 'Hide full details' : 'Show full details'}
        </Button>
        {(show.isError || copy.isError) && (
          <ErrorText
            error={show.error ?? copy.error}
            fallback="Could not load the details"
          />
        )}
        {item.setUpOn ? (
          <div>
            <StatusDot tone="good">
              Set up on {formatDate(item.setUpOn)}
            </StatusDot>
          </div>
        ) : item.question ? null : (
          <div className="space-y-2">
            <Check
              checked={checked}
              onChange={setChecked}
              label="The recipient exists at SummitFX with exactly these details."
            />
            <Button
              variant="primary"
              disabled={!checked || save.isPending}
              onClick={() => save.mutate()}
            >
              Mark recipient as set up
            </Button>
            {save.isError && (
              <ErrorText error={save.error} fallback="Could not save" />
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function FundingBox({ item }: { item: PortalItem }) {
  const f = item.funding;
  return (
    <section className={box}>
      <FactGroup title="Funding">
        <Fact label="To exchange in full" value={eur(item.amountEur)} />
        <Fact label="Sent by the law firm" value={eur(f.receivedEur)} />
        <Fact label="Still to come" value={eur(f.remainingEur)} />
      </FactGroup>
      <ul className="mt-3 divide-y divide-gray-100 border-t border-gray-100 text-sm">
        {f.transfers.map((t) => (
          <li key={t.lineId} className="py-2">
            <div className="flex justify-between gap-3">
              <span>
                {t.parts > 1 ? `Transfer ${t.part} of ${t.parts}` : 'Transfer'}
              </span>
              <span className="tabular-nums">{eur(t.amountEur)}</span>
            </div>
            <p className="text-xs text-gray-500">
              {t.paidOn
                ? `Sent on ${formatDate(t.paidOn)}`
                : t.expectedOn
                  ? `Expected on ${formatDate(t.expectedOn)}`
                  : 'Not sent yet'}
              {t.reference ? ` · Reference: ${t.reference}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Check({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-gray-800">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

function BookingBox({
  item,
  today,
  onChanged,
}: {
  item: PortalItem;
  today: string;
  onChanged: () => void;
}) {
  const [bookedOn, setBookedOn] = useState('');
  const [received, setReceived] = useState<string[]>([]);
  const blocked = bookingBlocked(item, { bookedOn, received }, today);
  const save = useMutation({
    mutationFn: () =>
      recordBooking(item.releaseId, {
        instructionVersion: item.instructionVersion,
        bookedOn,
        allocations: item.funding.transfers.map((t) => ({
          lineId: t.lineId,
          amountEur: t.amountEur,
        })),
        receiptConfirmed: true,
      }),
    onSettled: onChanged,
  });
  return (
    <section className={`${box} space-y-3`}>
      <h2 className="text-sm font-semibold text-gray-900">Record booking</h2>
      <p className="text-xs text-gray-500">
        One booking for the whole amount, once every transfer is in the SummitFX
        account. The client is not told about it.
      </p>
      {item.funding.transfers.map((t) => (
        <Check
          key={t.lineId}
          disabled={!t.paidOn}
          checked={received.includes(t.lineId)}
          onChange={(v) =>
            setReceived((ids) =>
              v ? [...ids, t.lineId] : ids.filter((x) => x !== t.lineId)
            )
          }
          label={
            t.paidOn
              ? `${eur(t.amountEur)}, sent on ${formatDate(t.paidOn)}, has arrived in full`
              : `${eur(t.amountEur)} has not been sent yet`
          }
        />
      ))}
      <div className="max-w-xs">
        <Field label="Booked on" htmlFor="booked-on">
          <input
            id="booked-on"
            type="date"
            min={item.funding.completedOn ?? undefined}
            max={today}
            className={inputClass}
            value={bookedOn}
            onChange={(e) => setBookedOn(e.target.value)}
          />
        </Field>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the booking" />
      )}
      <Button
        variant="primary"
        disabled={!!blocked || save.isPending}
        onClick={() => save.mutate()}
      >
        Record booking
      </Button>
      {blocked && <p className="text-xs text-gray-500">{blocked}</p>}
    </section>
  );
}

function DispatchBox({
  item,
  today,
  onChanged,
}: {
  item: PortalItem;
  today: string;
  onChanged: () => void;
}) {
  const [form, setForm] = useState({
    amount: '',
    sentOn: '',
    expectedArrival: '',
    recipientChecked: false,
    fullAmountChecked: false,
  });
  const set = (over: Partial<typeof form>) => setForm({ ...form, ...over });
  const currency = item.recipient.currency;
  const amount = parseAmount(form.amount);
  const blocked = dispatchBlocked(item, form, today);
  const save = useMutation({
    mutationFn: () =>
      confirmDispatch(item.releaseId, {
        instructionVersion: item.instructionVersion,
        attempt: item.attempt,
        amountEur: item.amountEur,
        amount: amount!,
        currency,
        sentOn: form.sentOn,
        expectedArrival: form.expectedArrival || null,
        recipientConfirmed: true,
      }),
    onSettled: onChanged,
  });
  return (
    <section className={`${box} space-y-3`}>
      <h2 className="text-sm font-semibold text-gray-900">Confirm dispatch</h2>
      <p className="text-xs text-gray-500">
        Booked on {formatDate(item.bookedOn)}. Confirm only after SummitFX has
        sent the payment to the recipient: the client is told at once.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field
          label={`Final amount in ${currency}`}
          htmlFor="final-amount"
          hint={rateText(amount, item.amountEur, currency) ?? undefined}
        >
          <input
            id="final-amount"
            inputMode="decimal"
            autoComplete="off"
            className={inputClass}
            value={form.amount}
            onChange={(e) => set({ amount: e.target.value })}
          />
        </Field>
        <Field label="Sent on" htmlFor="sent-on">
          <input
            id="sent-on"
            type="date"
            min={item.earliestDispatch ?? undefined}
            max={today}
            className={inputClass}
            value={form.sentOn}
            onChange={(e) => set({ sentOn: e.target.value })}
          />
        </Field>
        <Field
          label="Expected arrival"
          htmlFor="arrival"
          hint="Only if SummitFX states it"
        >
          <input
            id="arrival"
            type="date"
            min={form.sentOn || undefined}
            className={inputClass}
            value={form.expectedArrival}
            onChange={(e) => set({ expectedArrival: e.target.value })}
          />
        </Field>
      </div>
      <Check
        checked={form.recipientChecked}
        onChange={(v) => set({ recipientChecked: v })}
        label={`The payment went to ${item.recipient.holder}, ${item.recipient.accountLabel} ${item.recipient.accountEnding ?? ''}`}
      />
      <Check
        checked={form.fullAmountChecked}
        onChange={(v) => set({ fullAmountChecked: v })}
        label={`The full ${eur(item.amountEur)} was exchanged`}
      />
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the dispatch" />
      )}
      <Button
        variant="primary"
        disabled={!!blocked || save.isPending}
        onClick={() => save.mutate()}
      >
        {save.isPending ? 'Saving…' : 'Confirm dispatch'}
      </Button>
      {blocked && <p className="text-xs text-gray-500">{blocked}</p>}
    </section>
  );
}

function QuestionBox({
  item,
  onChanged,
}: {
  item: PortalItem;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const save = useMutation({
    mutationFn: () =>
      askForDetails(item.releaseId, item.instructionVersion, message.trim()),
    onSettled: onChanged,
  });
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        Something is missing or unclear
      </Button>
    );
  return (
    <section className={`${box} space-y-3`}>
      <Field
        label="Details needed"
        htmlFor="details-needed"
        hint="Customer service gets this and answers here. Until then the payout waits. Do not enter account numbers."
      >
        <textarea
          id="details-needed"
          rows={3}
          maxLength={2000}
          className={inputClass}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not send" />
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={message.trim().length < 3 || save.isPending}
          onClick={() => save.mutate()}
        >
          Ask customer service
        </Button>
        <Button onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </section>
  );
}
