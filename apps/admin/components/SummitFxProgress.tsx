'use client';

import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  answerPortalQuestion,
  getPortalProgress,
  takeBookingBack,
} from '@/lib/summitfx-portal-api';
import { staffView } from '@/lib/summitfx-portal-rules';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * What SummitFX's operator recorded in the payment portal, their question,
 * and the way to take a wrong booking back. While the portal is on and the
 * payment is not sent, the staff form (children) stays away: the server
 * refuses it then. The form is told whether SummitFX confirmed the payment:
 * then only a manager corrects it.
 */
export function SummitFxProgress({
  claimId,
  releaseId,
  dispatched,
  children,
}: {
  claimId: string;
  releaseId: string;
  dispatched: boolean;
  children: (confirmed: boolean) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['admin-summitfx-progress', claimId];
  const progress = useQuery({
    queryKey,
    queryFn: () => getPortalProgress(claimId),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const view = staffView(progress.data, releaseId);
  if (progress.isLoading) return <Spinner />;
  // The form stays reachable: the server decides whether it may be used.
  if (!view)
    return (
      <>
        {progress.isError && (
          <ErrorText
            error={progress.error}
            fallback="Could not load what SummitFX recorded"
          />
        )}
        {children(false)}
      </>
    );
  const { release: r, hideForm } = view;
  return (
    <>
      <div className="space-y-2 rounded-md border border-gray-200 p-3 text-sm">
        <h4 className="text-xs font-medium text-gray-700">SummitFX portal</h4>
        <ul className="space-y-1">
          {(
            [
              ['Recipient set up', r.setUpOn],
              ['Payment booked', r.bookedOn],
              ['Dispatch confirmed', r.sentOn],
            ] as const
          ).map(([label, on]) => (
            <li key={label}>
              <StatusDot tone={on ? 'good' : 'neutral'}>
                {label}
                {on ? ` on ${formatDate(on)}` : ': not yet'}
              </StatusDot>
            </li>
          ))}
        </ul>
        {r.confirmed && (
          <p className="text-xs text-gray-600">
            SummitFX confirmed {r.confirmed.currency}{' '}
            {r.confirmed.amount.toLocaleString('en-GB', {
              minimumFractionDigits: 2,
            })}
            , sent on {formatDate(r.confirmed.sentOn)}
            {r.confirmed.expectedArrival
              ? `, expected on ${formatDate(r.confirmed.expectedArrival)}`
              : ''}
            .
          </p>
        )}
        {r.question && (
          <AnswerForm
            key={r.question.id}
            claimId={claimId}
            question={r.question}
            onDone={refresh}
          />
        )}
        {r.answered.map((a, i) => (
          <p key={i} className="text-xs text-gray-600">
            Asked: {a.message} · Answered {formatDate(a.answeredOn)}: {a.answer}
          </p>
        ))}
        {r.bookedOn && !r.sentOn && !dispatched && (
          <TakeBack claimId={claimId} releaseId={releaseId} onDone={refresh} />
        )}
        {hideForm && !dispatched && (
          <p className="text-xs text-gray-500">
            The dispatch is recorded by SummitFX in the payment portal.
          </p>
        )}
      </div>
      {hideForm && !dispatched ? null : children(!!r.confirmed)}
    </>
  );
}

function AnswerForm({
  claimId,
  question,
  onDone,
}: {
  claimId: string;
  question: { id: string; message: string; askedOn: string };
  onDone: () => void;
}) {
  const [answer, setAnswer] = useState('');
  const save = useMutation({
    mutationFn: () => answerPortalQuestion(claimId, question.id, answer.trim()),
    onSuccess: onDone,
  });
  return (
    <div className="space-y-2 rounded-md bg-amber-50 p-3">
      <p className="font-medium text-amber-900">
        Details needed, asked on {formatDate(question.askedOn)}
      </p>
      <p className="whitespace-pre-wrap text-amber-900">{question.message}</p>
      <Field
        label="Answer to SummitFX"
        htmlFor={`answer-${question.id}`}
        hint="SummitFX reads this text and the payout goes on. A changed bank account needs a new signed instruction, not an answer here."
      >
        <textarea
          id={`answer-${question.id}`}
          rows={2}
          maxLength={2000}
          className={inputClass}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not send the answer" />
      )}
      <Button
        size="sm"
        disabled={answer.trim().length < 2 || save.isPending}
        onClick={() => save.mutate()}
      >
        Send answer
      </Button>
    </div>
  );
}

function TakeBack({
  claimId,
  releaseId,
  onDone,
}: {
  claimId: string;
  releaseId: string;
  onDone: () => void;
}) {
  const manager = useCan()('payout_hold.release');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => takeBookingBack(claimId, releaseId, reason.trim()),
    onSuccess: onDone,
  });
  if (!manager) return null;
  if (!open)
    return (
      <Button size="sm" onClick={() => setOpen(true)}>
        Take the booking back
      </Button>
    );
  return (
    <div className="space-y-2">
      <Field
        label="Why is the booking wrong?"
        htmlFor={`void-${releaseId}`}
        hint="Only the record here is taken back, not the payment at SummitFX. The operator then books again."
      >
        <input
          id={`void-${releaseId}`}
          className={inputClass}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not take it back" />
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="danger"
          disabled={reason.trim().length < 3 || save.isPending}
          onClick={() => save.mutate()}
        >
          Take back
        </Button>
        <Button size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
