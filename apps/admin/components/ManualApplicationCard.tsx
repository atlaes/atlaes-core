'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import {
  getManualApplication,
  recordManualApplication,
  type ManualApplication,
  type ManualOutcome,
} from '@/lib/manual-application-api';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const OUTCOME: Record<ManualOutcome, string> = {
  by_hand: 'The application was prepared by hand',
  ordinary_form: 'The V0901 is the right form for this claim',
  taken_back: 'The decision for the V0901 was taken back',
};
const CHOICES: ManualOutcome[] = ['by_hand', 'ordinary_form'];

function summary(a: ManualApplication): {
  tone: 'good' | 'wait' | 'neutral';
  text: string;
} {
  if (a.state === 'by_hand')
    return {
      tone: 'good',
      text: `Prepared by hand. The pack encloses the form ${a.record?.formName ?? ''} instead of the V0901, and the cover letter names it.`,
    };
  if (a.state === 'ordinary_form')
    return { tone: 'good', text: 'A manager decided that the V0901 is right.' };
  if (a.state === 'off')
    return {
      tone: 'neutral',
      text: 'The stop is switched off in the settings. A pack is built with the V0901.',
    };
  if (a.held)
    return {
      tone: 'wait',
      text: 'Held: no pack is built and the claim is not released until the application was prepared by hand.',
    };
  return {
    tone: 'neutral',
    text: 'What was built or posted before stays as it is. A new pack is not built with the V0901.',
  };
}

/**
 * Claim page (GPR): Turkish citizens who live outside Germany apply on
 * another form than the V0901. Renders nothing for everybody else.
 */
export function ManualApplicationCard({
  claimId,
  wrap,
  onChanged,
}: {
  claimId: string;
  wrap: (body: React.ReactNode) => React.ReactNode;
  onChanged: () => void;
}) {
  const can = useCan();
  const queryClient = useQueryClient();
  const key = ['admin-claim', claimId, 'manual-application'];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getManualApplication(claimId),
  });
  const [outcome, setOutcome] = useState<ManualOutcome>('by_hand');
  const [formName, setFormName] = useState('');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const save = useMutation({
    mutationFn: () =>
      recordManualApplication(claimId, {
        outcome,
        reason: reason.trim(),
        formName: formName.trim(),
        file,
      }),
    onSuccess: (next) => {
      setReason('');
      setFormName('');
      setFile(null);
      queryClient.setQueryData(key, next);
      onChanged();
    },
  });
  if (query.isError)
    return wrap(
      <ErrorText
        error={query.error}
        fallback="Could not load whether another form is needed"
      />
    );
  const a = query.data;
  if (!a?.needed) return null;
  const { tone, text } = summary(a);
  const complete =
    !!reason.trim() &&
    (outcome === 'ordinary_form' || (!!file && !!formName.trim())) &&
    !a.locked;

  return wrap(
    <div className="space-y-3 text-sm text-gray-700">
      <StatusDot tone={tone}>{text}</StatusDot>
      <p>
        {a.survivor
          ? 'The surviving spouse lives outside Germany, and one of the two is a Turkish citizen.'
          : 'The client is a Turkish citizen and lives outside Germany.'}{' '}
        They apply on another form than the V0901, which the platform cannot
        fill in.
      </p>
      {a.record && (
        <p className="break-words">
          {OUTCOME[a.record.outcome]} · {formatDate(a.record.at, true)}
          {a.record.by ? ` · ${a.record.by}` : ''}
          {a.record.formName ? ` · ${a.record.formName}` : ''}
          {a.record.fileName ? ` · ${a.record.fileName}` : ''}:{' '}
          {a.record.reason}
          {!a.record.counts && a.record.outcome !== 'taken_back' && (
            <strong className="block font-medium">
              This no longer counts: the claim’s details or the route changed
              since. Prepare and record it again.
              {a.route === 'direct' &&
                ' After that, ask the client under “Sign again” to sign the other documents if they changed.'}
            </strong>
          )}
        </p>
      )}
      {a.warning && (
        <p className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-900">
          {a.warning}
        </p>
      )}
      {a.takeBack && can('applications.by_hand') && (
        <TakeBack
          claimId={claimId}
          locked={a.takeBack.locked}
          onSaved={(next) => {
            queryClient.setQueryData(key, next);
            onChanged();
          }}
        />
      )}
      {a.state !== 'off' &&
        (a.locked ? (
          <p>{a.locked}</p>
        ) : !can('applications.by_hand') ? (
          <p>A manager records the finished form here.</p>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (complete) save.mutate();
            }}
          >
            <Field label="What was done" htmlFor="by-hand-outcome">
              <select
                id="by-hand-outcome"
                className={inputClass}
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as ManualOutcome)}
              >
                {CHOICES.map((o) => (
                  <option key={o} value={o}>
                    {OUTCOME[o]}
                  </option>
                ))}
              </select>
            </Field>
            {outcome === 'by_hand' && (
              <Field
                label="Short name of the form"
                htmlFor="by-hand-name"
                hint="For example E5816. The cover letter names the form by it instead of the V0901."
              >
                <input
                  id="by-hand-name"
                  className={inputClass}
                  maxLength={30}
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                />
              </Field>
            )}
            {outcome === 'by_hand' && (
              <Field
                label="Finished form (PDF)"
                htmlFor="by-hand-file"
                hint={
                  a.route === 'direct'
                    ? 'It goes into the pack as it is. The client has to have signed it: the platform adds no signature to it.'
                    : 'It goes into the pack as it is. The platform adds neither the law firm’s Aktenzeichen nor a signature to it.'
                }
              >
                <input
                  id="by-hand-file"
                  type="file"
                  accept="application/pdf"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </Field>
            )}
            <Field label="Reason" htmlFor="by-hand-reason">
              <textarea
                id="by-hand-reason"
                className={inputClass}
                rows={2}
                maxLength={2000}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            {save.isError && (
              <ErrorText error={save.error} fallback="Could not save" />
            )}
            <Button
              type="submit"
              size="sm"
              disabled={!complete || save.isPending}
            >
              {save.isPending ? 'Saving…' : 'Record'}
            </Button>
          </form>
        ))}
    </div>
  );
}

/** Managers: "the V0901 is right" was wrong. Until the pack is posted. */
function TakeBack({
  claimId,
  locked,
  onSaved,
}: {
  claimId: string;
  locked: string | null;
  onSaved: (next: ManualApplication) => void;
}) {
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () =>
      recordManualApplication(claimId, {
        outcome: 'taken_back',
        reason: reason.trim(),
      }),
    onSuccess: onSaved,
  });
  if (locked) return <p>{locked}</p>;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim()) save.mutate();
      }}
    >
      <Field
        label="Take the decision for the V0901 back: reason"
        htmlFor="by-hand-take-back"
        hint="The claim then waits for the form prepared by hand. A pack that was built with the V0901 is discarded; nobody writes to the law firm."
      >
        <textarea
          id="by-hand-take-back"
          className={inputClass}
          rows={2}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
      <Button
        type="submit"
        size="sm"
        disabled={!reason.trim() || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Take back'}
      </Button>
    </form>
  );
}
