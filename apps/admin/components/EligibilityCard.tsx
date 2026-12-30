'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  getEligibility,
  saveEligibility,
  type EligibilityEntry,
  type EligibilityOutcome,
  type EligibilityState,
} from '@/lib/eligibility-decisions-api';
import {
  KIND_LABELS,
  OUTCOME_LABELS,
  decisionBody,
  filingWarning,
  isClosing,
  outcomes,
} from '@/lib/eligibility-decision-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

type FormKind = 'requests' | 'decisions' | 'reopen';

const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

/**
 * Claim page (GPR): ask a manager whether the claim is eligible, decide it,
 * close it with a reason, open it again. The server decides who may do what
 * (backend services/eligibility-decisions.ts). No e-mail goes out.
 */
export function EligibilityCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode, action?: React.ReactNode) => React.ReactNode;
}) {
  const query = useQuery({
    queryKey: ['admin-claim', claimId, 'eligibility'],
    queryFn: () => getEligibility(claimId),
  });
  const [form, setForm] = useState<FormKind | null>(null);
  if (query.isLoading) return wrap(<Spinner />);
  const state = query.data;
  if (!state)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load eligibility" />
    );
  const { allowed } = state;
  const saved = () => {
    setForm(null);
    query.refetch();
    onChanged();
  };
  const props = { state, onSaved: saved, onClose: () => setForm(null) };

  return wrap(
    <div className="space-y-3">
      {state.label && (
        <StatusDot tone={state.waitingUntil ? 'info' : 'neutral'}>
          {state.label}
          {state.waitingUntil
            ? ` · earliest filing date ${formatDate(state.waitingUntil)}`
            : ''}
        </StatusDot>
      )}
      {state.openRequest && (
        <p role="status" className="text-sm text-amber-700">
          A review is open. A manager has to decide.
        </p>
      )}
      {form === 'requests' && <RequestForm {...props} />}
      {form === 'decisions' && <DecideForm {...props} />}
      {form === 'reopen' && <ReopenForm {...props} />}
      {state.entries.length > 0 ? (
        <ul className="divide-y divide-gray-100">
          {state.entries.map((e) => (
            <EntryRow key={e.id} entry={e} />
          ))}
        </ul>
      ) : (
        !form && (
          <p className="text-sm text-gray-500">
            No eligibility review since the order.
          </p>
        )
      )}
    </div>,
    !form && (
      <div className="flex flex-wrap justify-end gap-2">
        {allowed.request && !allowed.decide && !state.openRequest && (
          <Button size="sm" onClick={() => setForm('requests')}>
            Request eligibility review
          </Button>
        )}
        {allowed.decide && (
          <Button size="sm" onClick={() => setForm('decisions')}>
            Decide eligibility
          </Button>
        )}
        {allowed.reopen && (
          <Button size="sm" onClick={() => setForm('reopen')}>
            Reopen claim
          </Button>
        )}
      </div>
    )
  );
}

function EntryRow({ entry: e }: { entry: EligibilityEntry }) {
  return (
    <li className="space-y-1 py-3">
      <p className="text-sm font-medium text-gray-900">
        {KIND_LABELS[e.kind]}
        {e.earliestFilingDate
          ? ` · from ${formatDate(e.earliestFilingDate)}`
          : ''}
      </p>
      <p className="whitespace-pre-wrap break-words text-sm text-gray-700">
        {e.reason}
      </p>
      {e.nextAction && (
        <p className="break-words text-sm text-gray-700">
          Next: {e.nextAction}
        </p>
      )}
      <p className="text-xs text-gray-500">
        {e.by ? (e.by.name ?? e.by.email) : 'Former staff member'} ·{' '}
        {formatDate(e.at, true)}
      </p>
    </li>
  );
}

interface FormProps {
  state: EligibilityState;
  onSaved: () => void;
  onClose: () => void;
}

function FormShell({
  path,
  body,
  label,
  danger,
  state,
  onSaved,
  onClose,
  children,
}: FormProps & {
  path: FormKind;
  /** null while the form is incomplete. */
  body: Record<string, unknown> | null;
  label: string;
  danger?: boolean;
  children: React.ReactNode;
}) {
  const save = useMutation({
    mutationFn: () => saveEligibility(state.claimId, path, body!),
    onSuccess: onSaved,
  });
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (body && !save.isPending) save.mutate();
      }}
    >
      {children}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant={danger ? 'danger' : 'primary'}
          disabled={!body || save.isPending}
        >
          {save.isPending ? 'Saving…' : label}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}

function RequestForm(props: FormProps) {
  const [finding, setFinding] = useState('');
  // One key per opened form: a second click saves nothing twice.
  const [requestId] = useState(() => crypto.randomUUID());
  return (
    <FormShell
      {...props}
      path="requests"
      label="Request review"
      body={finding.trim() ? { finding: finding.trim(), requestId } : null}
    >
      <Field
        label="What speaks against the claim, and where is the evidence?"
        htmlFor="eligibility-finding"
      >
        <textarea
          id="eligibility-finding"
          rows={3}
          value={finding}
          onChange={(e) => setFinding(e.target.value)}
          className={inputClass}
        />
      </Field>
      <p className="text-xs text-gray-500">
        A manager gets a task and decides. The claim goes on as it is until
        then, and the client is not told.
      </p>
    </FormShell>
  );
}

function DecideForm(props: FormProps) {
  const { state } = props;
  const [outcome, setOutcome] = useState<EligibilityOutcome>('eligible');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const closing = isClosing(outcome);
  const warning =
    outcome === 'eligible' ? null : filingWarning(state.filingState);
  return (
    <FormShell
      {...props}
      path="decisions"
      label={closing ? 'Close claim' : 'Save decision'}
      danger={closing}
      body={decisionBody(
        { outcome, reason, date, confirmed },
        state.filingState,
        todayBerlin()
      )}
    >
      <Field label="Decision" htmlFor="eligibility-outcome">
        <select
          id="eligibility-outcome"
          value={outcome}
          onChange={(e) => {
            setOutcome(e.target.value as EligibilityOutcome);
            setConfirmed(false);
          }}
          className={inputClass}
        >
          {outcomes(state).map((o) => (
            <option key={o} value={o}>
              {OUTCOME_LABELS[o]}
            </option>
          ))}
        </select>
      </Field>
      {outcome === 'eligible_later' && (
        <Field label="Earliest filing date" htmlFor="eligibility-date">
          <input
            id="eligibility-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      <Field label="Reason (stays internal)" htmlFor="eligibility-reason">
        <textarea
          id="eligibility-reason"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={inputClass}
        />
      </Field>
      {warning && <p className="text-sm text-amber-700">{warning}</p>}
      {closing && (
        <>
          <p className="text-sm text-gray-700">
            Updates, releases and routine tasks stop. The order, evidence and
            history stay. No e-mail goes out: write to the client under Client
            e-mails.
          </p>
          <label className="flex items-start gap-2 text-sm text-gray-900">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5"
            />
            Yes, close this claim
          </label>
        </>
      )}
    </FormShell>
  );
}

function ReopenForm(props: FormProps) {
  const [reason, setReason] = useState('');
  const [nextAction, setNextAction] = useState('');
  const body =
    reason.trim() && nextAction.trim()
      ? { reason: reason.trim(), nextAction: nextAction.trim() }
      : null;
  return (
    <FormShell {...props} path="reopen" label="Reopen claim" body={body}>
      <Field label="Why is it opened again?" htmlFor="eligibility-reopen">
        <textarea
          id="eligibility-reopen"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={inputClass}
        />
      </Field>
      <Field label="Next action (becomes a task)" htmlFor="eligibility-next">
        <input
          id="eligibility-next"
          maxLength={200}
          value={nextAction}
          onChange={(e) => setNextAction(e.target.value)}
          className={inputClass}
        />
      </Field>
    </FormShell>
  );
}
