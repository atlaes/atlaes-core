'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  assignmentKey,
  getAssignment,
  moneyBackAssignment,
  resumeAssignment,
  stopAssignment,
  undoAssignment,
} from '@/lib/assignment-api';
import {
  assignmentStep,
  moneyBackMissing,
  undoMissing,
  type AssignmentView,
} from '@/lib/assignment-rules';
import { ManagerOnly } from '@/components/ManagerOnly';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * A payment on the wrong case (launch handover ch. 07): stop everything at
 * once, then a manager takes it back or lets it go on. Shows only the step
 * that is next; the server checks every one again.
 */
export function AssignmentPanel({
  claimId,
  releaseId,
  onDone,
}: {
  claimId: string;
  releaseId: string;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const key = assignmentKey(claimId, releaseId);
  const q = useQuery({
    queryKey: key,
    queryFn: () => getAssignment(claimId, releaseId),
  });
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    // A refused undo has stopped the payout, so the state is read again.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: key });
      onDone();
    },
  });
  if (q.isError)
    return <ErrorText error={q.error} fallback="Could not load the payment" />;
  if (!q.data) return null;
  const v = q.data;
  const step = assignmentStep(v);
  if (step === 'none') return null;
  const run = (fn: () => Promise<unknown>) => act.mutate(fn);
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <h4 className="text-sm font-medium text-gray-900">
        Does the payment belong to this case?
      </h4>
      {v.correction && (
        <p className="text-xs text-gray-700">
          Taken back {formatDate(v.correction.at, true)}
          {v.correction.by ? ` by ${v.correction.by}` : ''}:{' '}
          {v.correction.reason}
        </p>
      )}
      {v.stopped && (
        <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">
          Stopped {formatDate(v.stopped.at, true)}: {v.stopped.reason} The
          client sees nothing, and no e-mail, invoice or transfer goes out.
        </p>
      )}
      {step !== 'stop' && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-gray-700">
          {v.started.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
      {step === 'blocked' && (
        <p className="text-xs text-gray-900">
          {v.moneyBack
            ? (v.moneyBack.problem ??
              'It was sent and all of it is back with the law firm. A manager can take it off this case; nothing is sent again.')
            : v.problem?.text}
        </p>
      )}
      {v.moneyBack?.fee && (
        <p className="text-xs text-gray-900">
          {v.moneyBack.fee} When the payout is taken off this case, a manager
          gets a task for it.
        </p>
      )}
      {step === 'old_process' && (
        <p className="text-xs text-gray-900">
          A manager decides under Funds received → Old process whether this
          refund was paid before.
        </p>
      )}
      {step === 'stop' && (
        <StopForm
          busy={act.isPending}
          onSave={(input) =>
            run(() => stopAssignment(claimId, releaseId, input))
          }
        />
      )}
      {(step === 'decide' || step === 'blocked') && (
        <ManagerOnly
          capability="money.reassign"
          text="A manager takes the payment back or lets the payout go on."
        >
          <DecideForm
            v={v}
            busy={act.isPending}
            onUndo={(input) =>
              run(() => undoAssignment(claimId, releaseId, input))
            }
            onMoneyBack={(input) =>
              run(() => moneyBackAssignment(claimId, releaseId, input))
            }
            onResume={(reason) =>
              run(() => resumeAssignment(claimId, releaseId, reason))
            }
          />
        </ManagerOnly>
      )}
      {act.isError && (
        <ErrorText error={act.error} fallback="Could not save the change" />
      )}
    </div>
  );
}

function StopForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (input: { reason: string; uncertain: boolean }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [uncertain, setUncertain] = useState(false);
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        Payment belongs to another case
      </Button>
    );
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ reason: reason.trim(), uncertain });
      }}
    >
      <Field
        label="What does not fit?"
        htmlFor="wa-reason"
        hint="This stops the payout at once. A manager then takes the payment back or lets it go on."
      >
        <input
          id="wa-reason"
          className={inputClass}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <label className="flex items-start gap-2 text-xs text-gray-700">
        <input
          type="checkbox"
          checked={uncertain}
          onChange={(e) => setUncertain(e.target.checked)}
        />
        A transfer may already be under way
      </label>
      <Button
        type="submit"
        variant="primary"
        disabled={busy || reason.trim().length < 5}
      >
        Stop the payout
      </Button>
    </form>
  );
}

function DecideForm({
  v,
  busy,
  onUndo,
  onMoneyBack,
  onResume,
}: {
  v: AssignmentView;
  busy: boolean;
  onUndo: (input: {
    reason: string;
    evidence: string;
    nothingSent: boolean;
  }) => void;
  onMoneyBack: (input: { reason: string; nothingSent: boolean }) => void;
  onResume: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [nothingSent, setNothingSent] = useState(false);
  const form = {
    reason: reason.trim(),
    evidence: evidence.trim(),
    nothingSent,
  };
  // Sent and all of it back: the return ends and the payment is taken back.
  const back = !!v.moneyBack && !v.moneyBack.problem;
  const missing = back ? moneyBackMissing(form) : undoMissing(v, form);
  return (
    <div className="space-y-3">
      <Field label="Reason" htmlFor="wa-why">
        <input
          id="wa-why"
          className={inputClass}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {!v.problem && (
        <Field
          label="What shows that it belongs elsewhere?"
          htmlFor="wa-evidence"
          hint="For example the letter of the DRV or the answer of the law firm. No bank details."
        >
          <input
            id="wa-evidence"
            className={inputClass}
            maxLength={1000}
            value={evidence}
            onChange={(e) => setEvidence(e.target.value)}
          />
        </Field>
      )}
      {(back || (!v.problem && v.confirmNothingSent)) && (
        <label className="flex items-start gap-2 text-xs text-gray-700">
          <input
            type="checkbox"
            checked={nothingSent}
            onChange={(e) => setNothingSent(e.target.checked)}
          />
          I checked with the law firm, and with SummitFX where they convert it:
          nothing {back ? 'else ' : ''}was sent.
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {back && (
          <Button
            variant="primary"
            disabled={busy || !!missing}
            onClick={() => {
              if (
                window.confirm(
                  'Take it off this case? The payout is cancelled and never sent again, an issued invoice is corrected and the payment waits for a case under Funds received.'
                )
              )
                onMoneyBack({ reason: form.reason, nothingSent });
            }}
          >
            The money is back: take it off this case
          </Button>
        )}
        {!v.problem && (
          <Button
            variant="primary"
            disabled={busy || !!missing}
            onClick={() => {
              if (
                window.confirm(
                  'Take the payment back? The payout is cancelled, an issued invoice is corrected and the payment waits for a case under Funds received.'
                )
              )
                onUndo(form);
            }}
          >
            Take the payment back
          </Button>
        )}
        <Button
          disabled={busy || form.reason.length < 5}
          onClick={() => onResume(form.reason)}
        >
          It belongs here, go on
        </Button>
        {(back || !v.problem) && missing && (
          <span className="text-xs text-gray-500">{missing}</span>
        )}
      </div>
    </div>
  );
}
